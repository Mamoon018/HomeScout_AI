"""HTTP projection only. The coordinator owns lifecycle behavior."""

from uuid import UUID
import json
import logging

from fastapi.responses import JSONResponse

from src.app.api.dependencies.apartment_search_sites import ApartmentTaskService
from src.core.logging import run_id_var, APARTMENT_SEARCH_LOGGER_NAME
from src.exceptions.apartment_search_sites import ApartmentTaskError
from src.schemas.apartment_search_sites import ExtensionEvent, StartTaskRequest, TaskError
from src.schemas.authenticated_user import AuthenticatedUser
from src.schemas.apartment_collection import CollectionSave, StuckReport

logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)


async def _respond(operation, *, status_code=200) -> JSONResponse:
    try:
        result = await operation
    except ApartmentTaskError as exc:
        return JSONResponse(status_code=exc.http_status, content=TaskError(
            code=exc.code, error=str(exc), task_id=exc.task_id,
        ).model_dump(mode="json", exclude_none=True))
    return JSONResponse(status_code=status_code, content=None if result is None else result.model_dump(mode="json"))


async def start_task(body: StartTaskRequest, user: AuthenticatedUser, coordinator: ApartmentTaskService):
    token = run_id_var.set(str(body.idempotency_key))
    try:
        return await _respond(coordinator.start_task(UUID(user.user_id), body), status_code=202)
    finally:
        run_id_var.reset(token)


async def get_latest_task(user: AuthenticatedUser, coordinator: ApartmentTaskService):
    return await _respond(coordinator.get_latest_task(UUID(user.user_id)))


async def get_task_status(task_id: UUID, user: AuthenticatedUser, coordinator: ApartmentTaskService):
    return await _respond(coordinator.get_task_status(UUID(user.user_id), task_id))


async def cancel_task(task_id: UUID, user: AuthenticatedUser, coordinator: ApartmentTaskService):
    return await _respond(coordinator.cancel_task(UUID(user.user_id), task_id))


async def get_task_results(task_id: UUID, user: AuthenticatedUser, coordinator: ApartmentTaskService):
    return await _respond(coordinator.get_task_results(UUID(user.user_id), task_id))


async def handle_extension_event(task_id: UUID, body: ExtensionEvent, user: AuthenticatedUser, coordinator: ApartmentTaskService):
    return await _respond(coordinator.handle_extension_event(UUID(user.user_id), task_id, body))


async def save_collection(task_id: UUID, body: CollectionSave, user: AuthenticatedUser, coordinator: ApartmentTaskService):
    token = run_id_var.set(str(task_id))
    try:
        response = await _respond(coordinator.save_collection(UUID(user.user_id), task_id, body))
        logger.info(json.dumps({"event": "apartment.collection_http_response", "task_id": str(task_id), "user_id": user.user_id,
                                "kind": body.kind, "http_status": response.status_code}))
        return response
    finally:
        run_id_var.reset(token)


async def report_stuck(task_id: UUID, body: StuckReport, user: AuthenticatedUser, coordinator: ApartmentTaskService):
    token = run_id_var.set(str(task_id))
    try:
        response = await _respond(coordinator.report_stuck(UUID(user.user_id), task_id, body))
        logger.info(json.dumps({"event": "apartment.stuck_http_response", "task_id": str(task_id), "ss_id": str(body.ss_id),
                                "user_id": user.user_id, "phase": body.phase, "http_status": response.status_code}))
        return response
    finally:
        run_id_var.reset(token)
