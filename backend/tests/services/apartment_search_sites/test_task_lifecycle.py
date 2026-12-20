"""Deterministic execution and transport tests. Real SQL guarantees live in tests_live."""

import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

from src.app.api.dependencies.auth import get_authenticated_user
from src.app.api.routes.apartment_search_sites import router
from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME
from src.exceptions.apartment_search_sites import (
    ProcessingUnavailableError, ResultsNotReadyError, TaskConflictError,
    TaskNotFoundError, TaskResultError, TaskStoreError,
)
from src.schemas.apartment_search_sites import *
from src.schemas.authenticated_user import AuthenticatedUser
from src.services.apartment_search_sites.analysis_simulator import simulate_analysis
from src.services.apartment_search_sites.task_coordinator import ApartmentSearchCoordinator
from src.services.apartment_search_sites.task_store import ApartmentTaskStore


USER = uuid4()
OTHER = uuid4()


def request(key=None, **changes):
    return StartTaskRequest(idempotency_key=key or uuid4(), input=TaskInputSnapshot(
        requirements=changes.get("requirements", "Synthetic Leipzig apartment near a tram stop"),
        target_sites=("Mock Rentals A", "Mock Rentals B")))


class MemoryStore:
    """Test-only transactional model with an injectable clock, shared by coordinators."""
    def __init__(self):
        self.rows = {}
        self.lock = asyncio.Lock()
        self.now = datetime(2026, 12, 6, tzinfo=timezone.utc)
        self.finishes = []

    def owned(self, user_id, task_id):
        row = self.rows.get(task_id)
        if not row or row["user_id"] != user_id:
            raise TaskNotFoundError("Task not found")
        return row

    def view(self, row, reference=True):
        values = {k: row[k] for k in ("state", "stage", "updated_at")}
        return TaskReference(task_id=row["task_id"], **values) if reference else TaskStatus(**values)

    def update(self, row, state=None):
        self.now = max(self.now, row["updated_at"] + timedelta(microseconds=1))
        if state is not None and row["state"] != state:
            row["state_entered_at"] = self.now
            row["state"] = TaskState(state)
        row["updated_at"] = self.now

    async def create_or_replay(self, user_id, body, fingerprint):
        async with self.lock:
            for row in self.rows.values():
                if row["user_id"] == user_id and row["idempotency_key"] == body.idempotency_key:
                    if row["fingerprint"] != fingerprint:
                        raise TaskConflictError("Key changed", code="idempotency_key_reused")
                    return self.view(row)
            if any(r["user_id"] == user_id and r["state"] not in TERMINAL_STATES for r in self.rows.values()):
                raise TaskConflictError("Active", code="task_already_active")
            task_id = uuid4()
            row = dict(task_id=task_id, user_id=user_id, idempotency_key=body.idempotency_key,
                       fingerprint=fingerprint, input_snapshot=body.input, state=TaskState.COLLECTING,
                       stage=None, updated_at=self.now, state_entered_at=self.now, last_seen=self.now,
                       created_at=self.now, analysis_token=None, results=None)
            self.rows[task_id] = row
            return self.view(row)

    async def apply_extension_event(self, user_id, task_id, event, *, processing_available=True):
        async with self.lock:
            row = self.owned(user_id, task_id)
            before = row["state"]
            handoff = None
            if before not in TERMINAL_STATES:
                if (before == "waiting_for_user" and event.status == "done") or (before == "analyzing" and event.status != "done"):
                    raise TaskConflictError("Transition", code="invalid_transition")
                if before == "collecting" and event.status == "done" and not processing_available:
                    raise ProcessingUnavailableError("No processor")
                next_state = "analyzing" if event.status == "done" else "waiting_for_user" if event.status == "needs_login" else "collecting"
                self.update(row, next_state)
                row["last_seen"] = self.now
                if event.stage is not None:
                    row["stage"] = event.stage
                if before == "collecting" and next_state == "analyzing":
                    row["analysis_token"] = uuid4()
                    handoff = AnalysisHandoff(**{k: row[k] for k in ("task_id", "user_id", "analysis_token", "input_snapshot")})
            directive = "continue" if row["state"] == "collecting" else "wait" if row["state"] == "waiting_for_user" else "stop"
            return ExtensionUpdate(directive=ExtensionDirective(directive=directive, state=row["state"], updated_at=row["updated_at"]), handoff=handoff)

    async def cancel(self, user_id, task_id):
        async with self.lock:
            row = self.owned(user_id, task_id)
            if row["state"] in TERMINAL_STATES and row["state"] != "cancelled":
                raise TaskConflictError("Terminal")
            if row["state"] != "cancelled":
                self.update(row, "cancelled")
            return self.view(row)

    async def read_status(self, user_id, task_id):
        async with self.lock:
            row = self.owned(user_id, task_id)
            seconds = {"collecting": 120, "waiting_for_user": 600, "analyzing": 300}.get(row["state"])
            clock = row["last_seen"] if row["state"] == "collecting" else row["state_entered_at"]
            if seconds is not None and (self.now - clock).total_seconds() > seconds:
                self.update(row, "stalled")
            return self.view(row, False)

    async def read_latest(self, user_id):
        rows = [r for r in self.rows.values() if r["user_id"] == user_id]
        if not rows:
            return None
        row = max(rows, key=lambda r: (r["created_at"], r["task_id"]))
        await self.read_status(user_id, row["task_id"])
        return self.view(row)

    async def finish(self, handoff, outcome):
        async with self.lock:
            row = self.rows.get(handoff.task_id)
            matched = bool(row and row["user_id"] == handoff.user_id and row["state"] == "analyzing" and row["analysis_token"] == handoff.analysis_token)
            self.finishes.append((handoff, outcome, matched))
            if matched:
                self.update(row, "completed" if outcome.kind == "complete" else "failed")
                row["results"] = outcome.results
            return matched

    async def read_results(self, user_id, task_id):
        row = self.owned(user_id, task_id)
        if row["state"] != "completed":
            raise ResultsNotReadyError("Not ready")
        return row["results"]


async def drain(coordinator):
    await asyncio.gather(*(x.task for x in list(coordinator.tasks.values())), return_exceptions=True)
    await asyncio.sleep(0)


def processor():
    return AsyncMock(return_value=AnalysisOutcome(kind="complete", results=TaskResults(listings=(), market_summary="test")))


async def test_key_only_reservation_replays_without_fabricated_requirements():
    store = MemoryStore()
    coordinator = ApartmentSearchCoordinator(store, analyze=processor())
    reservation = StartTaskRequest(idempotency_key=uuid4())
    first = await coordinator.start_task(USER, reservation)
    replay = await coordinator.start_task(USER, reservation)
    assert first.task_id == replay.task_id
    assert store.rows[first.task_id]["input_snapshot"] is None
    with pytest.raises(TaskConflictError, match="Key changed"):
        await coordinator.start_task(USER, request(reservation.idempotency_key))


async def test_creation_replay_conflicts_concurrency_and_recovery():
    store = MemoryStore()
    a = ApartmentSearchCoordinator(store, analyze=processor())
    b = ApartmentSearchCoordinator(store, analyze=processor())
    body = request()
    first, replay = await asyncio.gather(a.start_task(USER, body), b.start_task(USER, body))
    assert first.task_id == replay.task_id and len(store.rows) == 1
    with pytest.raises(TaskConflictError, match="Key changed"):
        await a.start_task(USER, request(body.idempotency_key, requirements="different"))
    with pytest.raises(TaskConflictError):
        await a.start_task(USER, request())
    assert (await b.get_latest_task(USER)).task_id == first.task_id
    await a.cancel_task(USER, first.task_id)
    assert (await a.start_task(USER, body)).state == "cancelled"
    assert (await a.start_task(USER, request())).task_id != first.task_id


async def test_happy_path_duplicate_done_and_terminal_immutability():
    store, analyze = MemoryStore(), processor()
    a = ApartmentSearchCoordinator(store, analyze=analyze)
    b = ApartmentSearchCoordinator(store, analyze=analyze)
    task = await a.start_task(USER, request())
    tid = task.task_id
    for event, expected in [("working", "collecting"), ("needs_login", "waiting_for_user"), ("needs_login", "waiting_for_user"), ("working", "collecting")]:
        assert (await a.handle_extension_event(USER, tid, ExtensionEvent(status=event, stage="Synthetic stage"))).state == expected
    await asyncio.gather(a.handle_extension_event(USER, tid, ExtensionEvent(status="done")), b.handle_extension_event(USER, tid, ExtensionEvent(status="done")))
    await drain(a)
    await drain(b)
    assert analyze.await_count == 1
    status = await a.get_task_status(USER, tid)
    assert status.state == "completed" and not a.tasks
    assert (await a.get_task_results(USER, tid)).listings == ()
    before = dict(store.rows[tid])
    assert (await a.handle_extension_event(USER, tid, ExtensionEvent(status="working", stage="late"))).directive == "stop"
    assert store.rows[tid] == before
    with pytest.raises(TaskConflictError):
        await a.cancel_task(USER, tid)


@pytest.mark.parametrize("state,seconds", [("collecting",120), ("waiting_for_user",600), ("analyzing",300)])
async def test_expiry_boundaries_and_fixed_clocks(state, seconds):
    store = MemoryStore()
    coordinator = ApartmentSearchCoordinator(store, analyze=processor())
    task = await coordinator.start_task(USER, request())
    row = store.rows[task.task_id]
    row["state"] = TaskState(state)
    row["analysis_token"] = uuid4()
    origin = store.now
    store.now = origin + timedelta(seconds=seconds)
    assert (await coordinator.get_task_status(USER, task.task_id)).state == state
    if state != "collecting":
        await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status="needs_login" if state == "waiting_for_user" else "done"))
        assert row["state_entered_at"] == origin
    store.now = origin + timedelta(seconds=seconds, microseconds=2)
    assert (await coordinator.get_task_status(USER, task.task_id)).state == "stalled"
    assert (await coordinator.get_latest_task(USER)).state == "stalled"
    assert (await coordinator.start_task(USER, request())).task_id != task.task_id


async def test_invalid_transitions_leave_progress_unchanged():
    store = MemoryStore()
    coordinator = ApartmentSearchCoordinator(store, analyze=processor())
    task = await coordinator.start_task(USER, request())
    await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status="needs_login"))
    before = dict(store.rows[task.task_id])
    with pytest.raises(TaskConflictError):
        await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status="done"))
    assert store.rows[task.task_id] == before
    store.rows[task.task_id]["state"] = TaskState.ANALYZING
    for status in ("working", "needs_login"):
        with pytest.raises(TaskConflictError):
            await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status=status))


async def test_forced_original_outcome_after_cancel_and_new_task():
    store = MemoryStore()
    started, release = asyncio.Event(), asyncio.Event()
    async def late(handoff):
        started.set()
        try:
            await release.wait()
        except asyncio.CancelledError:
            await release.wait()  # Deliberately cancellation-resistant test fixture only.
        return AnalysisOutcome(kind="complete", results=TaskResults(listings=(), market_summary="late"))
    coordinator = ApartmentSearchCoordinator(store, analyze=late)
    task = await coordinator.start_task(USER, request())
    await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status="done"))
    await started.wait()
    await coordinator.cancel_task(USER, task.task_id)
    before = dict(store.rows[task.task_id])
    new = await coordinator.start_task(USER, request())
    release.set()
    await drain(coordinator)
    assert store.finishes[-1][2] is False and store.rows[task.task_id] == before
    assert store.rows[new.task_id]["state"] == "collecting"
    assert store.rows[task.task_id]["results"] is None


async def test_analysis_failure_and_shutdown_are_observed():
    store = MemoryStore()
    coordinator = ApartmentSearchCoordinator(store, analyze=AsyncMock(side_effect=RuntimeError("private detail")))
    task = await coordinator.start_task(USER, request())
    await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status="done"))
    await drain(coordinator)
    assert (await coordinator.get_task_status(USER, task.task_id)).state == "failed"
    started = asyncio.Event()
    async def held(handoff):
        started.set()
        await asyncio.sleep(60)
    coordinator = ApartmentSearchCoordinator(store, analyze=held)
    task = await coordinator.start_task(USER, request())
    await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status="done"))
    await started.wait()
    await coordinator.shutdown()
    await asyncio.sleep(0)
    assert not coordinator.tasks
    assert (await coordinator.get_task_status(USER, task.task_id)).state == "failed"
    assert store.finishes[-1][1].failure_code == "server_shutdown"


async def test_unavailable_processor_does_not_claim_existing_task():
    store = MemoryStore()
    enabled = ApartmentSearchCoordinator(store, analyze=processor())
    disabled = ApartmentSearchCoordinator(store)
    with pytest.raises(ProcessingUnavailableError):
        await disabled.start_task(USER, request())
    task = await enabled.start_task(USER, request())
    with pytest.raises(ProcessingUnavailableError):
        await disabled.handle_extension_event(USER, task.task_id, ExtensionEvent(status="done"))
    assert (await disabled.get_task_status(USER, task.task_id)).state == "collecting"
    assert (await disabled.cancel_task(USER, task.task_id)).state == "cancelled"


async def test_schedule_failure_fails_the_claim():
    store = MemoryStore()
    coordinator = ApartmentSearchCoordinator(store, analyze=processor())
    task = await coordinator.start_task(USER, request())
    with patch("src.services.apartment_search_sites.task_coordinator.asyncio.create_task", side_effect=RuntimeError("closed")):
        with pytest.raises(ProcessingUnavailableError):
            await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status="done"))
    assert (await coordinator.get_task_status(USER, task.task_id)).state == "failed"
    assert not coordinator.tasks


async def test_api_contracts_owner_filtering_and_storage_failure():
    store = MemoryStore()
    coordinator = ApartmentSearchCoordinator(store, analyze=processor())
    app = FastAPI()
    app.include_router(router)
    app.state.apartment_search_coordinator = coordinator
    app.dependency_overrides[get_authenticated_user] = lambda: AuthenticatedUser(user_id=str(USER), email="test@example.com", user_name="Test")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        root = "/api/apartment-search/tasks"
        assert (await client.get(root + "/latest")).json() is None
        response = await client.post(root, json=request().model_dump(mode="json"))
        assert response.status_code == 202
        tid = response.json()["task_id"]
        status = (await client.get(f"{root}/{tid}/status")).json()
        assert set(status) == {"state", "stage", "updated_at"}
        assert status["updated_at"].endswith(".000000Z")
        assert (await client.get(f"{root}/{tid}/results")).status_code == 409
        assert (await client.post(f"{root}/{tid}/extension", json={"status": "bogus"})).status_code == 422
        assert (await client.post(root, json={**request().model_dump(mode="json"), "user_id": str(OTHER)})).status_code == 422
        app.dependency_overrides[get_authenticated_user] = lambda: AuthenticatedUser(user_id=str(OTHER), email="other@example.com", user_name="Other")
        for suffix, method in [("status", "get"), ("results", "get"), ("cancel", "post")]:
            assert (await getattr(client, method)(f"{root}/{tid}/{suffix}")).status_code == 404
        assert (await client.get(root + "/latest")).json() is None
        app.dependency_overrides[get_authenticated_user] = lambda: AuthenticatedUser(user_id=str(USER), email="test@example.com", user_name="Test")
        store.read_status = AsyncMock(side_effect=TaskStoreError("Unavailable"))
        assert (await client.get(f"{root}/{tid}/status")).status_code == 503
        assert store.rows[UUID(tid)]["state"] == "collecting"
        app.dependency_overrides.clear()
        # Existing auth dependency rejects missing cookie before verifier use when supplied.
        app.state.access_token_verifier = SimpleNamespace(verify=lambda _: None)
        assert (await client.get(root + "/latest")).status_code == 401


def test_closed_contracts_and_exclusive_outcomes():
    for body in [dict(requirements=" ",target_sites=["x"]), dict(requirements="x",target_sites=[]),
                 dict(requirements="x",target_sites=[" "]), dict(requirements="x",target_sites=["x"],unknown=1)]:
        with pytest.raises(ValidationError):
            TaskInputSnapshot(**body)
    with pytest.raises(ValidationError):
        ExtensionEvent(status="working", stage="x" * 501)
    for body in [dict(kind="complete"), dict(kind="fail"), dict(kind="fail",results=TaskResults(listings=(),market_summary=""),failure_code="x")]:
        with pytest.raises(ValidationError):
            AnalysisOutcome(**body)


def rpc_store(body=None, error=None):
    execute = AsyncMock(return_value=SimpleNamespace(data=body), side_effect=error)
    client = SimpleNamespace(rpc=lambda *args: SimpleNamespace(execute=execute))
    return ApartmentTaskStore(client), execute


@pytest.mark.parametrize("code,exception", [("task_not_found",TaskNotFoundError), ("results_not_ready",ResultsNotReadyError),
    ("processing_unavailable",ProcessingUnavailableError), ("invalid_transition",TaskConflictError),
    ("task_already_active",TaskConflictError), ("idempotency_key_reused",TaskConflictError)])
async def test_store_error_mapping(code, exception):
    store, _ = rpc_store({"error":code})
    with pytest.raises(exception):
        await store.read_status(USER, uuid4())


async def test_store_timeout_malformed_results_and_late_warning():
    store, _ = rpc_store(error=httpx.ReadTimeout("sensitive URL"))
    with pytest.raises(TaskStoreError):
        await store.read_status(USER, uuid4())
    store, _ = rpc_store({"value":{"results":{"version":99},"result_version":99}})
    with pytest.raises(TaskResultError):
        await store.read_results(USER, uuid4())
    for body in [[], {}, {"value":{"state":"nonsense"}}]:
        store, _ = rpc_store(body)
        with pytest.raises(TaskStoreError):
            await store.read_status(USER, uuid4())
    store, _ = rpc_store({"value":False,"discard":{"reason":"state_or_token_mismatch","state":"cancelled"}})
    handoff = AnalysisHandoff(task_id=uuid4(),user_id=USER,analysis_token=uuid4(),input_snapshot=request().input)
    handler = logging.Handler()
    records = []
    handler.emit = lambda record: records.append(json.loads(record.getMessage()))
    log = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
    log.addHandler(handler)
    try:
        assert await store.finish(handoff, AnalysisOutcome(kind="fail",failure_code="test")) is False
    finally:
        log.removeHandler(handler)
    assert records[-1]["event"] == "apartment.late_outcome_discarded"
    assert records[-1]["task_id"] == str(handoff.task_id)
    assert "requirements" not in records[-1]


async def test_simulator_success_failure_and_cancellation():
    handoff = AnalysisHandoff(task_id=uuid4(),user_id=USER,analysis_token=uuid4(),input_snapshot=request().input)
    assert (await simulate_analysis(handoff, delay_seconds=0)).results.listings[0].rank == 1
    assert (await simulate_analysis(handoff, delay_seconds=0, fail=True)).kind == "fail"
    task = asyncio.create_task(simulate_analysis(handoff,delay_seconds=60))
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_shutdown_before_first_analysis_instruction_finalizes_claim():
    store = MemoryStore()
    coordinator = ApartmentSearchCoordinator(store, analyze=processor())
    task = await coordinator.start_task(USER, request())
    await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status="done"))
    await coordinator.shutdown()  # No scheduling yield before shutdown.
    await asyncio.sleep(0)
    assert not coordinator.tasks
    assert (await coordinator.get_task_status(USER, task.task_id)).state == "failed"
    assert store.finishes[-1][1].failure_code == "server_shutdown"


@pytest.mark.parametrize("terminal", list(TERMINAL_STATES))
@pytest.mark.parametrize("status", ["working", "needs_login", "done"])
async def test_all_terminal_callbacks_are_noops(terminal, status):
    store = MemoryStore()
    coordinator = ApartmentSearchCoordinator(store, analyze=processor())
    task = await coordinator.start_task(USER, request())
    row = store.rows[task.task_id]
    row["state"] = terminal
    before = dict(row)
    assert (await coordinator.handle_extension_event(USER, task.task_id, ExtensionEvent(status=status, stage="late"))).directive == "stop"
    assert row == before and not coordinator.tasks


async def test_wrong_token_and_owner_cannot_finish_current_analysis():
    store = MemoryStore()
    task = await store.create_or_replay(USER, request(), "test")
    claim = await store.apply_extension_event(USER, task.task_id, ExtensionEvent(status="done"))
    outcome = AnalysisOutcome(kind="complete",results=TaskResults(listings=(),market_summary=""))
    assert not await store.finish(claim.handoff.model_copy(update={"analysis_token":uuid4()}),outcome)
    assert not await store.finish(claim.handoff.model_copy(update={"user_id":OTHER}),outcome)
    assert await store.finish(claim.handoff,outcome)
    assert not await store.finish(claim.handoff,outcome)


async def test_finalization_outage_is_observed_without_fabricated_failed_state():
    store = MemoryStore()
    store.finish = AsyncMock(side_effect=TaskStoreError("Unavailable"))
    coordinator = ApartmentSearchCoordinator(store,analyze=processor())
    task = await coordinator.start_task(USER,request())
    await coordinator.handle_extension_event(USER,task.task_id,ExtensionEvent(status="done"))
    await drain(coordinator)
    assert store.rows[task.task_id]["state"] == "analyzing" and not coordinator.tasks


async def test_real_store_sends_verified_owner_and_processing_availability():
    tid = uuid4()
    body = {"value":{"directive":{"state":"collecting","updated_at":"2026-12-06T00:00:00Z","directive":"continue"},"handoff":None}}
    client = SimpleNamespace(rpc=Mock())
    client.rpc.return_value.execute = AsyncMock(return_value=SimpleNamespace(data=body))
    store = ApartmentTaskStore(client)
    await store.apply_extension_event(USER,tid,ExtensionEvent(status="working"),processing_available=False)
    args = client.rpc.call_args.args[1]
    assert args["p_user_id"] == str(USER) and args["p_task_id"] == str(tid)
    assert args["p_payload"]["processing_available"] is False


def test_runner_proof_requires_evidence_and_records_scenario(capsys):
    from src.services.deep_search.feature_sample_runs.apartment_task_lifecycle_sample_run import SampleRun
    sample = SampleRun(None,None,USER,None,None,None)
    sample.scenario = "late_analysis"
    sample.proof("discarded",None,source="missing server events",confirmed=False,missing=True)
    lines = capsys.readouterr().out.splitlines()
    record = json.loads(lines[-1])
    assert record["verdict"] == "unconfirmed" and record["sample_run_id"]
    assert record["scenario"] == "late_analysis" and record["observed"] is None


async def test_sample_late_outcome_runs_through_http_and_internal_finalization(capsys):
    from src.services.deep_search.feature_sample_runs.apartment_task_lifecycle_sample_run import EventCapture, SampleProcessor, SampleRun
    store = MemoryStore()
    original_finish = store.finish
    async def finish(handoff,outcome):
        matched = await original_finish(handoff,outcome)
        if not matched:
            logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME).warning(json.dumps({
                "event":"apartment.late_outcome_discarded","task_id":str(handoff.task_id),
                "analysis_token":str(handoff.analysis_token),"state":"cancelled"}))
        return matched
    store.finish = finish
    sample_processor = SampleProcessor()
    coordinator = ApartmentSearchCoordinator(store,analyze=sample_processor)
    app = FastAPI()
    app.include_router(router)
    app.state.apartment_search_coordinator = coordinator
    app.dependency_overrides[get_authenticated_user] = lambda: AuthenticatedUser(user_id=str(USER),email="test@example.com",user_name="Test")
    capture = EventCapture()
    logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
    previous_level = logger.level
    logger.setLevel(logging.INFO)
    logger.addHandler(capture)
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="https://test") as client:
            sample = SampleRun(client,None,USER,sample_processor,capture,coordinator)
            async def persisted(tid):
                row = store.rows[UUID(tid)]
                return {"task_id":tid,"state":str(row["state"]),"stage":row["stage"],
                        "updated_at":str(row["updated_at"]),"analysis_token":str(row["analysis_token"]),
                        "results_present":row["results"] is not None}
            sample.persisted = persisted
            await sample.execute("late_analysis")
            assert sample.verdicts == [("late_analysis","confirmed")]
            assert store.finishes[-1][2] is False and not coordinator.tasks
            records = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.startswith('{')]
            assert any(r["event"] == "sample.scenario_started" for r in records)
            assert records[-1]["verdict"] == "confirmed"
    finally:
        logger.removeHandler(capture)
        logger.setLevel(previous_level)
        await coordinator.shutdown()
