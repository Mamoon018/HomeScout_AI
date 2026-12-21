"""Apartment-search execution infrastructure. Persistence is the sole lifecycle authority."""

import asyncio
import hashlib
import json
import logging
from dataclasses import dataclass
from uuid import UUID

from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME, run_id_var
from src.exceptions.apartment_search_sites import ProcessingUnavailableError, TaskStoreError, TaskConflictError, ApartmentTaskError
from src.schemas.apartment_collection import CollectionSave, SaveAcknowledgement, StuckReport, MAX_SAVE_BYTES
from src.schemas.apartment_search_sites import (
    AnalysisCallable, AnalysisHandoff, AnalysisOutcome, ExtensionDirective, ExtensionEvent,
    StartTaskRequest, TaskReference, TaskResults, TaskStatus,
)
from src.services.apartment_search_sites.task_store import ApartmentTaskStore
from src.services.apartment_search_sites.listing_geocoding import ListingGeocoder
from src.services.apartment_search_sites.ui_agent_action import UIAgentAction

logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
SHUTDOWN_TIMEOUT_SECONDS = 12.0


@dataclass
class _Execution:
    user_id: UUID
    task: asyncio.Task
    handoff: AnalysisHandoff
    started: bool = False


class ApartmentSearchCoordinator:
    def __init__(self, store: ApartmentTaskStore, *, analyze: AnalysisCallable | None = None,
                 ui_agent_action: UIAgentAction | None = None, listing_geocoder: ListingGeocoder | None = None):
        self._store = store
        self.ui_agent_action = ui_agent_action
        self._analyze = analyze
        self._listing_geocoder = listing_geocoder or ListingGeocoder(None)
        self._tasks: dict[UUID, _Execution] = {}
        self._closing = False

    @property
    def tasks(self):
        return self._tasks

    async def start_task(self, user_id: UUID, request: StartTaskRequest) -> TaskReference:
        if self._closing or (self._analyze is None and self.ui_agent_action is None):
            raise ProcessingUnavailableError("Analysis is not configured or is shutting down")
        canonical = json.dumps(request.input.model_dump(mode="json") if request.input else None, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        return await self._store.create_or_replay(user_id, request, hashlib.sha256(canonical.encode()).hexdigest())

    async def save_collection(self, user_id: UUID, task_id: UUID, request: CollectionSave) -> SaveAcknowledgement:
        # Bound work before crossing the database boundary; data is raw evidence, not TaskResults.
        payload_bytes = len(request.model_dump_json().encode())
        logger.info(json.dumps({"event": "apartment.collection_save_received", "task_id": str(task_id), "user_id": str(user_id),
                                "kind": request.kind,
                                "entries": len(request.entries) if request.kind == "queue" else len(request.listings), "payload_bytes": payload_bytes}))
        if payload_bytes > MAX_SAVE_BYTES:
            raise TaskConflictError("Final collection exceeds the 64 MiB save limit; coverage is incomplete",
                                    code="collection_too_large", task_id=task_id)
        if request.kind == "data":
            await self._store.prepare_collection(user_id, task_id, request)
            enrichment = await self._listing_geocoder.enrich(request)
            enrichment_bytes = len(json.dumps([entry.model_dump(mode="json") for entry in enrichment],
                                              ensure_ascii=False, separators=(",", ":")).encode())
            # Reuse the already measured raw payload instead of serializing screenshots again.
            enriched_bytes = payload_bytes + enrichment_bytes + len(b'{"content":,"queue_geocoding":}')
            if enriched_bytes > MAX_SAVE_BYTES:
                raise TaskConflictError("Enriched collection exceeds the 64 MiB save limit",
                                        code="collection_too_large", task_id=task_id)
            counts = {status: sum(entry.geocoding_status == status for entry in enrichment)
                      for status in {entry.geocoding_status for entry in enrichment}}
            logger.info(json.dumps({"event": "apartment.collection_geocoded", "task_id": str(task_id), "statuses": counts}))
            saved = await self._store.save_collection(user_id, task_id, request, queue_geocoding=enrichment)
        else:
            saved = await self._store.save_collection(user_id, task_id, request)
        if request.kind == "data" and self._analyze is not None and not self._closing:
            try:
                await self.handle_extension_event(user_id, task_id, ExtensionEvent(status="done", stage="Collected data saved; analyzing"))
            except ApartmentTaskError as exc:
                # The evidence commit remains valid even when the independent handoff fails.
                logger.warning(json.dumps({"event": "apartment.collection_handoff_unavailable", "task_id": str(task_id),
                                           "user_id": str(user_id), "code": exc.code}))
        return saved

    async def report_stuck(self, user_id: UUID, task_id: UUID, report: StuckReport) -> TaskReference:
        return await self._store.report_stuck(user_id, task_id, report)

    async def handle_extension_event(self, user_id: UUID, task_id: UUID, event: ExtensionEvent) -> ExtensionDirective:
        update = await self._store.apply_extension_event(user_id, task_id, event,
                                                         processing_available=self._analyze is not None and not self._closing)
        if update.handoff is not None:
            coroutine = self._run_analysis(update.handoff)
            try:
                task = asyncio.create_task(coroutine, name=f"apartment-analysis:{task_id}")
            except Exception:
                coroutine.close()
                logger.error(json.dumps({"event": "apartment.analysis_schedule_failed", "task_id": str(task_id), "user_id": str(user_id)}))
                await self.finish_analysis(update.handoff, AnalysisOutcome(kind="fail", failure_code="analysis_schedule_failed"))
                raise ProcessingUnavailableError("Analysis could not be scheduled", task_id=task_id) from None
            self._tasks[task_id] = _Execution(user_id, task, update.handoff)
            task.add_done_callback(lambda completed: self._observe_task(task_id, completed))
            logger.info(json.dumps({"event": "apartment.analysis_dispatched", "task_id": str(task_id),
                                    "user_id": str(user_id), "analysis_token": str(update.handoff.analysis_token),
                                    "processor": getattr(self._analyze, "__name__", type(self._analyze).__name__)}))
        return update.directive

    def _observe_task(self, task_id: UUID, task: asyncio.Task) -> None:
        # Also handles cancellation before the coroutine's first instruction.
        execution = self._tasks.get(task_id)
        if execution and execution.task is task:
            self._tasks.pop(task_id)
        if not task.cancelled() and (exc := task.exception()) is not None:
            logger.error(json.dumps({"event": "apartment.execution_error", "task_id": str(task_id),
                                     "user_id": str(execution.user_id) if execution else None,
                                     "error_class": type(exc).__name__}))

    async def cancel_task(self, user_id: UUID, task_id: UUID) -> TaskReference:
        view = await self._store.cancel(user_id, task_id)
        execution = self._tasks.get(task_id)
        if execution and execution.user_id == user_id and not execution.task.cancelling():
            execution.task.cancel()
        return view

    async def finish_analysis(self, handoff: AnalysisHandoff, outcome: AnalysisOutcome) -> bool:
        return await self._store.finish(handoff, outcome)

    async def get_task_status(self, user_id: UUID, task_id: UUID) -> TaskStatus:
        return await self._store.read_status(user_id, task_id)

    async def get_latest_task(self, user_id: UUID) -> TaskReference | None:
        return await self._store.read_latest(user_id)

    async def get_task_results(self, user_id: UUID, task_id: UUID) -> TaskResults:
        return await self._store.read_results(user_id, task_id)

    async def _run_analysis(self, handoff: AnalysisHandoff) -> None:
        token = run_id_var.set(str(handoff.task_id))
        execution = self._tasks.get(handoff.task_id)
        if execution and execution.task is asyncio.current_task():
            execution.started = True
        try:
            try:
                outcome = await self._analyze(handoff)
                if not isinstance(outcome, AnalysisOutcome):
                    raise TypeError("Analysis must return AnalysisOutcome")
                if outcome.kind == "fail":
                    logger.error(json.dumps({"event": "apartment.analysis_failed", "task_id": str(handoff.task_id),
                                             "user_id": str(handoff.user_id), "analysis_token": str(handoff.analysis_token),
                                             "failure_code": outcome.failure_code}))
            except asyncio.CancelledError:
                if self._closing:
                    logger.warning(json.dumps({"event": "apartment.shutdown_interrupted", "task_id": str(handoff.task_id),
                                               "user_id": str(handoff.user_id)}))
                    await self._shutdown_outcome(handoff)
                raise
            except Exception as exc:
                logger.error(json.dumps({"event": "apartment.analysis_failed", "task_id": str(handoff.task_id),
                                         "user_id": str(handoff.user_id), "error_class": type(exc).__name__}))
                outcome = AnalysisOutcome(kind="fail", failure_code="analysis_failed")
            await self.finish_analysis(handoff, outcome)
        except TaskStoreError:
            logger.error(json.dumps({"event": "apartment.finalization_unavailable", "task_id": str(handoff.task_id),
                                     "user_id": str(handoff.user_id), "operation": "finish"}))
        finally:
            run_id_var.reset(token)

    async def shutdown(self) -> None:
        self._closing = True
        executions = list(self._tasks.values())
        tasks = [execution.task for execution in executions]
        for task in tasks:
            if not task.cancelling():
                task.cancel()
        if tasks:
            done, pending = await asyncio.wait(tasks, timeout=SHUTDOWN_TIMEOUT_SECONDS)
            for task in done:
                if not task.cancelled():
                    task.exception()
            if pending:
                for execution in executions:
                    if execution.task in pending:
                        logger.warning(json.dumps({"event": "apartment.shutdown_timeout", "task_id": str(execution.handoff.task_id),
                                                   "user_id": str(execution.user_id)}))
                for task in pending:
                    task.cancel()
            # A task cancelled before its first instruction cannot run its cleanup.
            unstarted = [self._shutdown_outcome(execution.handoff) for execution in executions if not execution.started]
            if unstarted:
                await asyncio.gather(*unstarted)

    async def _shutdown_outcome(self, handoff: AnalysisHandoff) -> None:
        try:
            async with asyncio.timeout(5):
                await self.finish_analysis(handoff, AnalysisOutcome(kind="fail", failure_code="server_shutdown"))
        except (TaskStoreError, TimeoutError) as exc:
            logger.warning(json.dumps({"event": "apartment.shutdown_finalization_unavailable", "task_id": str(handoff.task_id),
                                       "user_id": str(handoff.user_id), "error_class": type(exc).__name__}))
