"""Offline contract/HTTP/provider boundary tests. No external providers or databases."""
import base64
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from pydantic import TypeAdapter, ValidationError

from src.app.api.dependencies.auth import get_authenticated_user
from src.app.api.routes.apartment_search_sites import router
from src.exceptions.apartment_search_sites import TaskConflictError, TaskNotFoundError, TaskStoreError
from src.schemas.apartment_collection import QueueSave, DataSave, CollectionSave, CollectedListing, SaveAcknowledgement
from src.schemas.apartment_ui_action import UIActionMessage, WorkflowContext, ProgressAssessment
from src.schemas.apartment_ui_action import ActionHeader
from src.schemas.authenticated_user import AuthenticatedUser
from src.services.apartment_search_sites.task_coordinator import ApartmentSearchCoordinator
from src.services.apartment_search_sites.task_store import ApartmentTaskStore
from src.services.apartment_search_sites.ui_agent_action import UIAgentAction, action_output_schema

URL = "https://www.apartments.com/fixture/abc1234/?unit=1"
USER, TASK, SS = uuid4(), uuid4(), uuid4()


def queue(**changes):
    return QueueSave(kind="queue",
                     entries=[{"url": URL, "ss_id": SS}], evidence="total_reconciled",
                     expected_total=1, explanation="All observed results queued", **changes)


def outcome(status="success"):
    return CollectedListing(url=URL, captured_at=datetime.now(timezone.utc), status=status,
        text="Readable listing" if status == "success" else None,
        screenshot="data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nfixture").decode() if status == "success" else None,
        reason=None if status == "success" else "Capture blocked after two attempts")


def rpc_client(reply):
    execute = AsyncMock(return_value=SimpleNamespace(data=reply))
    calls = []
    def rpc(name, payload):
        calls.append((name, payload))
        return SimpleNamespace(execute=execute)
    return SimpleNamespace(rpc=rpc), calls


@pytest.mark.parametrize("change", [
    {"entries": [{"url": URL, "ss_id": str(SS)}] * 2},
    {"entries": [{"url": "https://evil.example/flat", "ss_id": str(SS)}]},
    {"expected_total": 2}, {"evidence": "zero_results"},
])
def test_invalid_queue_coverage_or_source_rejected(change):
    body = queue().model_dump(mode="json") | change
    with pytest.raises(ValidationError):
        TypeAdapter(CollectionSave).validate_python(body)


def test_wg_gesucht_screenshot_input_and_queue_contracts():
    site = "https://www.wg-gesucht.de/"
    header = ActionHeader(type="action", task_id=TASK, ss_id=SS, image_size=8,
                          element_map_size=2, requirements="Berlin shared apartment", target_site=site)
    assert header.target_site == site
    body = queue().model_dump(mode="json")
    body["entries"][0]["url"] = site + "14393093.html"
    assert QueueSave.model_validate(body).entries[0].url == site + "14393093.html"
    with pytest.raises(ValidationError):
        ActionHeader.model_validate(header.model_dump() | {"target_site": "https://evil.example/"})


@pytest.mark.parametrize("url", [
    "http://www.wg-gesucht.de/14393093.html",
    "https://www.wg-gesucht.de.evil.test/14393093.html",
    "https://user:pass@www.wg-gesucht.de/14393093.html",
    "https://www.wg-gesucht.de:9443/14393093.html",
    "https://www.wg-gesucht.de:invalid/14393093.html",
])
def test_wg_gesucht_queue_rejects_unsafe_urls(url):
    body = queue().model_dump(mode="json")
    body["entries"][0]["url"] = url
    with pytest.raises(ValidationError):
        QueueSave.model_validate(body)


@pytest.mark.parametrize("change", [
    {"screenshot": "data:image/png;base64,bm90LXB"}, {"text": " "},
    {"status": "failure"}, {"captured_at": "2026-12-16T00:00:00"},
])
def test_capture_artifact_integrity(change):
    with pytest.raises((ValidationError, ValueError)):
        CollectedListing.model_validate(outcome().model_dump(mode="json") | change)


def test_one_final_outcome_per_url_and_closed_variants():
    with pytest.raises(ValidationError):
        DataSave(kind="data", listings=[outcome(), outcome("failure")])
    with pytest.raises(ValidationError):
        UIActionMessage(task_id=TASK, ss_id=SS, action="collection_ready")
    assert "queue_listings" not in action_output_schema("filtering")["properties"]["action"]["enum"]
    assert "filters_ready" not in action_output_schema("queue_discovery")["properties"]["action"]["enum"]


def test_phase_prompt_examples_match_the_executable_schema():
    from jsonschema import validate
    from src.services.apartment_search_sites.feature_prompts.ui_agent_actions import PHASE_EXAMPLES
    for phase, example in PHASE_EXAMPLES:
        # Target identity and filter observations belong to the LLM-facing envelope,
        # and are consumed separately before constructing the extension action.
        UIActionMessage.model_validate({key: value for key, value in example.items()
                                       if key not in {"target_ss_id", "filter_updates"}})
        validate(example, action_output_schema(phase))


def test_progress_recovery_and_stuck_correlation():
    previous = UIActionMessage(task_id=TASK, ss_id=SS, action="click", element_id=1)
    state = WorkflowContext(last_action=previous, no_progress_count=1)
    assessment = ProgressAssessment(previous_ss_id=SS, status="no_progress", reason="Filter still unchecked")
    decision = UIActionMessage(task_id=TASK, ss_id=uuid4(), action="click", element_id=2, assessment=assessment)
    with pytest.raises(ValueError, match="Exhausted"):
        UIAgentAction._validate_decision(decision, state)
    stopped = UIActionMessage(task_id=TASK, ss_id=uuid4(), action="stop_stuck", text="Filter cannot be applied", assessment=assessment)
    UIAgentAction._validate_decision(stopped, state)
    # Uncertainty is not a failed attempt; demonstrated progress clears prior failures.
    for status in ("uncertain", "progress"):
        recovered = decision.model_copy(update={"assessment": assessment.model_copy(update={"status": status})})
        UIAgentAction._validate_decision(recovered, state)
    with pytest.raises(ValueError, match="preceding"):
        UIAgentAction._validate_decision(decision.model_copy(update={"assessment": assessment.model_copy(update={"previous_ss_id": uuid4()})}), state)


def test_queue_receipt_must_match_preceding_operation_before_claiming_progress():
    previous = UIActionMessage(task_id=TASK, ss_id=SS, action="queue_listings", listing_element_ids=[12])
    state = WorkflowContext(phase="queue_discovery", last_action=previous)
    decision = UIActionMessage(task_id=TASK, ss_id=uuid4(), action="scroll", direction="down", pixels=100,
        assessment=ProgressAssessment(previous_ss_id=SS, status="progress", reason="Saved"))
    with pytest.raises(ValueError, match="matching receipt"):
        UIAgentAction._validate_decision(decision, state)
    stale = WorkflowContext.model_validate(state.model_dump() | {"queue_receipt": {"ss_id": uuid4(), "saved": True}})
    with pytest.raises(ValueError, match="matching receipt"):
        UIAgentAction._validate_decision(decision, stale)
    confirmed = WorkflowContext.model_validate(state.model_dump() | {"queue_receipt": {"ss_id": SS, "saved": True}})
    UIAgentAction._validate_decision(decision, confirmed)


async def test_ack_identity_is_checked_after_commit_and_payload_is_owner_scoped():
    request = queue()
    ack = SaveAcknowledgement(task_id=TASK, kind="queue", saved=True, successful=0, failed=0)
    client, calls = rpc_client({"value": ack.model_dump(mode="json")})
    store = ApartmentTaskStore(client)
    assert await store.save_collection(USER, TASK, request) == ack
    assert calls[0][0] == "apartment_collection_operation"
    assert calls[0][1]["p_user_id"] == str(USER)
    assert calls[0][1]["p_payload"]["content"]["entries"][0]["url"] == URL
    with pytest.raises(TaskStoreError, match="does not match"):
        await store.save_collection(USER, uuid4(), request)
    with pytest.raises(TaskStoreError, match="does not match"):
        await store.save_collection(USER, TASK, DataSave(kind="data", listings=[]))
    incomplete = ack.model_dump(mode="json")
    incomplete.pop("saved")
    broken, _ = rpc_client({"value": incomplete})
    with pytest.raises(TaskStoreError):
        await ApartmentTaskStore(broken).save_collection(USER, TASK, request)


@pytest.mark.parametrize("error,expected", [("task_not_found", TaskNotFoundError), ("terminal_task", TaskConflictError),
    ("queue_not_saved", TaskConflictError), ("coverage_mismatch", TaskConflictError), ("data_conflict", TaskConflictError)])
async def test_failed_or_rejected_commit_never_becomes_ack(error, expected):
    client, _ = rpc_client({"error": error})
    with pytest.raises(expected):
        await ApartmentTaskStore(client).save_collection(USER, TASK, queue())


async def test_shared_save_route_validates_and_authenticates_both_payloads():
    app = FastAPI()
    app.include_router(router)
    store = SimpleNamespace(prepare_collection=AsyncMock(), save_collection=AsyncMock(side_effect=lambda user, task, body, **kwargs:
        SaveAcknowledgement(task_id=task, kind=body.kind, saved=True, successful=0, failed=0)))
    app.state.apartment_search_coordinator = ApartmentSearchCoordinator(store)
    transport = httpx.ASGITransport(app=app)
    app.dependency_overrides[get_authenticated_user] = lambda: AuthenticatedUser(user_id=str(USER), email="offline@example.com", user_name="Offline")
    async with httpx.AsyncClient(transport=transport, base_url="http://offline") as client:
        for body in [queue(), DataSave(kind="data", listings=[outcome("failure")])]:
            response = await client.post(f"/api/apartment-search/tasks/{TASK}/save", json=body.model_dump(mode="json"))
            assert response.status_code == 200, response.text
            assert response.json()["task_id"] == str(TASK)
            assert response.json()["kind"] == body.kind
            assert "filter_revision" not in response.json()
            assert "queue_version" not in response.json()
            assert "fingerprint" not in response.json()
        invalid = await client.post(f"/api/apartment-search/tasks/{TASK}/save", json={"kind": "data"})
        assert invalid.status_code == 422
        for field, value in [("filter_revision", str(uuid4())), ("queue_version", 1)]:
            for body in [queue(), DataSave(kind="data", listings=[])]:
                obsolete = await client.post(f"/api/apartment-search/tasks/{TASK}/save", json=body.model_dump(mode="json") | {field: value})
                assert obsolete.status_code == 422


async def test_done_uses_atomic_data_gate_instead_of_legacy_event_rpc():
    from src.schemas.apartment_search_sites import ExtensionEvent
    client, calls = rpc_client({"error": "queue_not_saved"})
    with pytest.raises(TaskConflictError):
        await ApartmentTaskStore(client).apply_extension_event(USER, TASK, ExtensionEvent(status="done"))
    assert calls[0][0] == "apartment_collection_operation"
    assert calls[0][1]["p_operation"] == "done"


async def test_committed_evidence_ack_survives_independent_analysis_handoff_failure():
    request = DataSave(kind="data", listings=[outcome("failure")])
    store = SimpleNamespace(prepare_collection=AsyncMock(), save_collection=AsyncMock(side_effect=lambda user, task, body, **kwargs:
        SaveAcknowledgement(task_id=task, kind=body.kind, saved=True, successful=0, failed=0)),
        apply_extension_event=AsyncMock(side_effect=TaskStoreError("handoff unavailable")))
    coordinator = ApartmentSearchCoordinator(store, analyze=AsyncMock())
    ack = await coordinator.save_collection(USER, TASK, request)
    assert ack.saved and ack.kind == "data"
    assert not coordinator.tasks


def test_frame_metadata_validation_and_task_correlation():
    import struct
    from src.schemas.apartment_ui_action import decode_action_frame
    from src.exceptions.apartment_search_sites import ActionProtocolError
    from tests.services.apartment_search_sites.test_ui_agent_action import binary_frame
    original = decode_action_frame(binary_frame())
    elements = dict(original.element_map)
    state = WorkflowContext().model_dump(mode="json")
    elements["workflow"] = state
    def frame():
        map_bytes = json.dumps(elements).encode()
        header = original.header.model_dump(mode="json") | {"element_map_size": len(map_bytes)}
        encoded = json.dumps(header).encode()
        return struct.pack('!I', len(encoded)) + encoded + original.screenshot + map_bytes
    restored = decode_action_frame(frame())
    assert restored.element_map["workflow"] == state
    elements["workflow"]["last_action"] = UIActionMessage(task_id=uuid4(), ss_id=SS, action="click", element_id=1).model_dump(mode="json")
    with pytest.raises(ActionProtocolError):
        decode_action_frame(frame())
