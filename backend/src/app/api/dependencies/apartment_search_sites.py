from typing import Protocol
from uuid import UUID

from fastapi import HTTPException, Request

from src.schemas.apartment_search_sites import (
    ExtensionDirective, ExtensionEvent, StartTaskRequest, TaskReference, TaskResults, TaskStatus,
)
from src.schemas.apartment_collection import CollectionSave, SaveAcknowledgement, StuckReport

class ApartmentTaskService(Protocol):
    """Existing route capabilities, implemented by the coordinator or explicit development fake."""

    async def start_task(self, user_id: UUID, request: StartTaskRequest) -> TaskReference: ...
    async def get_task_status(self, user_id: UUID, task_id: UUID) -> TaskStatus: ...
    async def cancel_task(self, user_id: UUID, task_id: UUID) -> TaskReference: ...
    async def get_latest_task(self, user_id: UUID) -> TaskReference | None: ...
    async def get_task_results(self, user_id: UUID, task_id: UUID) -> TaskResults: ...
    async def handle_extension_event(self, user_id: UUID, task_id: UUID, event: ExtensionEvent) -> ExtensionDirective: ...
    async def save_collection(self, user_id: UUID, task_id: UUID, request: CollectionSave) -> SaveAcknowledgement: ...
    async def report_stuck(self, user_id: UUID, task_id: UUID, report: StuckReport) -> TaskReference: ...


def get_apartment_search_coordinator(request: Request) -> ApartmentTaskService:
    coordinator = getattr(request.app.state, "apartment_search_coordinator", None)
    if coordinator is None:
        raise HTTPException(status_code=503, detail={"code": "task_storage_unavailable", "error": "Apartment search is unavailable"})
    return coordinator
