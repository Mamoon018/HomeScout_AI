"""One extension endpoint; separate lightweight status and completed results."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from src.app.api.controllers import apartment_search_sites as controllers
from src.app.api.dependencies.apartment_search_sites import ApartmentTaskService, get_apartment_search_coordinator
from src.app.api.dependencies.auth import get_authenticated_user
from src.schemas.apartment_search_sites import (
    ExtensionDirective, ExtensionEvent, StartTaskRequest, TaskError, TaskReference, TaskResults, TaskStatus,
)
from src.schemas.authenticated_user import AuthenticatedUser
from src.schemas.apartment_collection import CollectionSave, SaveAcknowledgement, StuckReport

User = Annotated[AuthenticatedUser, Depends(get_authenticated_user)]
Coordinator = Annotated[ApartmentTaskService, Depends(get_apartment_search_coordinator)]
router = APIRouter(prefix="/api/apartment-search/tasks", dependencies=[Depends(get_authenticated_user)], responses={
    401: {"description": "Sign in again; task state is unaffected."},
    404: {"model": TaskError, "description": "Missing or unowned task."},
    409: {"model": TaskError, "description": "Active task, reused key, invalid transition, or results not ready."},
    503: {"model": TaskError, "description": "Storage, processing, or stored results unavailable."},
})


@router.post("", status_code=202, response_model=TaskReference, description="Create or replay using one key per start intent.")
async def start_task(body: StartTaskRequest, user: User, coordinator: Coordinator) -> JSONResponse:
    return await controllers.start_task(body, user, coordinator)


@router.get("/latest", response_model=TaskReference | None, description="Restore latest persisted task and evaluate expiry.")
async def get_latest_task(user: User, coordinator: Coordinator) -> JSONResponse:
    return await controllers.get_latest_task(user, coordinator)


@router.get("/{task_id}/status", response_model=TaskStatus, description="Poll-time expiry; only state, stage, updated_at.")
async def get_task_status(task_id: UUID, user: User, coordinator: Coordinator) -> JSONResponse:
    return await controllers.get_task_status(task_id, user, coordinator)


@router.post("/{task_id}/cancel", response_model=TaskReference, description="Cancel immediately; cancelled replay is idempotent.")
async def cancel_task(task_id: UUID, user: User, coordinator: Coordinator) -> JSONResponse:
    return await controllers.cancel_task(task_id, user, coordinator)


@router.get("/{task_id}/results", response_model=TaskResults, description="Fetch completed output separately; failure does not alter status.")
async def get_task_results(task_id: UUID, user: User, coordinator: Coordinator) -> JSONResponse:
    return await controllers.get_task_results(task_id, user, coordinator)


@router.post("/{task_id}/extension", response_model=ExtensionDirective, description="Send working, needs_login, or done; obey the returned directive.")
async def handle_extension_event(task_id: UUID, body: ExtensionEvent, user: User, coordinator: Coordinator) -> JSONResponse:
    return await controllers.handle_extension_event(task_id, body, user, coordinator)


@router.post("/{task_id}/save", response_model=SaveAcknowledgement)
async def save_collection(task_id: UUID, body: CollectionSave, user: User, coordinator: Coordinator) -> JSONResponse:
    return await controllers.save_collection(task_id, body, user, coordinator)


@router.post("/{task_id}/stuck", response_model=TaskReference)
async def report_stuck(task_id: UUID, body: StuckReport, user: User, coordinator: Coordinator) -> JSONResponse:
    return await controllers.report_stuck(task_id, body, user, coordinator)
