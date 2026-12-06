"""The only apartment module that speaks Supabase. RPCs are atomic and owner-scoped."""

import json
import logging
from uuid import UUID

import httpx
from postgrest.exceptions import APIError
from pydantic import ValidationError
from supabase import AsyncClient

from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME
from src.exceptions.apartment_search_sites import (
    ProcessingUnavailableError, ResultsNotReadyError, TaskConflictError,
    TaskNotFoundError, TaskResultError, TaskStoreError,
)
from src.schemas.apartment_search_sites import (
    AnalysisHandoff, AnalysisOutcome, ExtensionEvent, ExtensionUpdate,
    StartTaskRequest, TaskReference, TaskResults, TaskStatus,
)

logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
TASK_TABLE = "apartment_search_tasks"
RPC_NAME = "apartment_task_operation"


class ApartmentTaskStore:
    def __init__(self, client: AsyncClient):
        self._client = client

    async def _call(self, operation: str, user_id: UUID, task_id: UUID | None = None, payload: dict | None = None) -> dict:
        try:
            response = await self._client.rpc(RPC_NAME, {
                "p_operation": operation, "p_user_id": str(user_id),
                "p_task_id": str(task_id) if task_id else None, "p_payload": payload or {},
            }).execute()
            body = response.data
            if not isinstance(body, dict) or ("error" not in body and "value" not in body):
                raise ValueError("Invalid lifecycle RPC response")
        except (APIError, httpx.HTTPError, ValueError, TypeError) as exc:
            # HTTP requests log their handled reject at the boundary. Owned analysis errors
            # are observed by its coordinator, avoiding duplicate failure logs here.
            raise TaskStoreError("Task storage is unavailable", task_id=task_id) from exc

        if code := body.get("error"):
            try:
                resource = UUID(body["task_id"]) if body.get("task_id") else task_id
            except (TypeError, ValueError, AttributeError) as exc:
                raise TaskStoreError("Task storage returned invalid identity") from exc
            errors = {
                "task_not_found": (TaskNotFoundError, "Task not found"),
                "results_not_ready": (ResultsNotReadyError, "Results are not ready"),
                "processing_unavailable": (ProcessingUnavailableError, "Analysis is not configured"),
                "idempotency_key_reused": (TaskConflictError, "The start key was already used with different input"),
                "task_already_active": (TaskConflictError, "A search is already running"),
                "terminal_task": (TaskConflictError, "The task is already terminal"),
                "invalid_transition": (TaskConflictError, "This event is not allowed in the current state"),
                "invalid_extension_event": (TaskConflictError, "Invalid extension event"),
            }
            error_class, message = errors.get(code, (TaskStoreError, "Task storage is unavailable"))
            raise error_class(message, code=code, task_id=resource)

        context = {"task_id": body.get("task_id") or (str(task_id) if task_id else None), "user_id": str(user_id), "operation": operation}
        if operation == "start":
            logger.info(json.dumps({"event": "apartment.task_created" if body.get("created") else "apartment.task_replayed",
                                    **context, "state": body["value"]["state"]}))
        if change := body.get("mutation"):
            logger.log(logging.WARNING if change["to"] == "stalled" else logging.INFO,
                       json.dumps({"event": "apartment.task_stalled" if change["to"] == "stalled" else "apartment.state_changed",
                                   **context, **change, "updated_at": body.get("value", {}).get("updated_at")
                                   if isinstance(body.get("value"), dict) else body.get("updated_at")}))
        if discarded := body.get("discard"):
            logger.warning(json.dumps({"event": "apartment.late_outcome_discarded", **context,
                                       "analysis_token": (payload or {}).get("analysis_token"), **discarded}))
        return body

    @staticmethod
    def _parse(model, value):
        try:
            return model.model_validate(value)
        except (ValidationError, TypeError, ValueError) as exc:
            raise TaskStoreError("Task storage returned invalid data") from exc

    async def create_or_replay(self, user_id: UUID, request: StartTaskRequest, fingerprint: str) -> TaskReference:
        body = await self._call("start", user_id, payload={**request.model_dump(mode="json"), "fingerprint": fingerprint})
        return self._parse(TaskReference, body["value"])

    async def apply_extension_event(self, user_id: UUID, task_id: UUID, event: ExtensionEvent,
                                    *, processing_available: bool = True) -> ExtensionUpdate:
        body = await self._call("event", user_id, task_id, {**event.model_dump(mode="json"),
                                                         "processing_available": processing_available})
        return self._parse(ExtensionUpdate, body["value"])

    async def cancel(self, user_id: UUID, task_id: UUID) -> TaskReference:
        return self._parse(TaskReference, (await self._call("cancel", user_id, task_id))["value"])

    async def read_status(self, user_id: UUID, task_id: UUID) -> TaskStatus:
        return self._parse(TaskStatus, (await self._call("status", user_id, task_id))["value"])

    async def read_latest(self, user_id: UUID) -> TaskReference | None:
        value = (await self._call("latest", user_id))["value"]
        return None if value is None else self._parse(TaskReference, value)

    async def finish(self, handoff: AnalysisHandoff, outcome: AnalysisOutcome) -> bool:
        value = (await self._call("finish", handoff.user_id, handoff.task_id,
                                 {**outcome.model_dump(mode="json"), "analysis_token": str(handoff.analysis_token)}))["value"]
        if not isinstance(value, bool):
            raise TaskStoreError("Task storage returned an invalid completion acknowledgement")
        return value

    async def read_results(self, user_id: UUID, task_id: UUID) -> TaskResults:
        body = (await self._call("results", user_id, task_id))["value"]
        try:
            result = TaskResults.model_validate(body["results"])
            if body["result_version"] != result.version:
                raise ValueError("Result version mismatch")
            return result
        except (ValidationError, KeyError, TypeError, ValueError) as exc:
            raise TaskResultError("Stored results could not be loaded", task_id=task_id) from exc
