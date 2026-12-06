from fastapi import HTTPException, Request

from src.services.apartment_search_sites.task_coordinator import ApartmentSearchCoordinator


def get_apartment_search_coordinator(request: Request) -> ApartmentSearchCoordinator:
    coordinator = getattr(request.app.state, "apartment_search_coordinator", None)
    if coordinator is None:
        raise HTTPException(status_code=503, detail={"code": "task_storage_unavailable", "error": "Apartment search is unavailable"})
    return coordinator
