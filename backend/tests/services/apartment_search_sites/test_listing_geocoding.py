"""Listing ingestion checks. Providers are deterministic and never contact Google."""

import asyncio
import base64
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

from src.app.api.dependencies.auth import get_authenticated_user
from src.app.api.routes.apartment_search_sites import router
from src.clients.google_geocoding import GoogleGeocodingAsyncClient
from src.exceptions.apartment_search_sites import TaskConflictError
from src.exceptions.geocoding import GeocodingAccessError
from src.schemas.apartment_collection import CollectedListing, DataSave, QueueGeocoding, SaveAcknowledgement
from src.schemas.authenticated_user import AuthenticatedUser
from src.services.apartment_search_sites.listing_geocoding import ListingGeocoder, extract_address
from src.services.apartment_search_sites.task_coordinator import ApartmentSearchCoordinator
from src.services.apartment_search_sites.task_store import ApartmentTaskStore


def listing(index=0, text="Adresse\nAmselweg 12\n65479 Frankfurt am Main Flughafen\n\nVerfügbarkeit\n", status="success"):
    return CollectedListing(
        url=f"https://www.wg-gesucht.de/{10000000 + index}.html", captured_at=datetime.now(timezone.utc),
        status=status, text=text if status == "success" else None,
        screenshot="data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nfixture").decode() if status == "success" else None,
        reason="Capture blocked" if status == "failure" else None,
    )


def candidate(latitude=50.1, longitude=8.6, partial_match=None):
    return SimpleNamespace(latitude=latitude, longitude=longitude, partial_match=partial_match)


@pytest.mark.parametrize("text,expected", [
    (None, None), (123, None), ("Provider page", None),
    ("Amselweg in the description\nVerfügbarkeit", None),
    ("Adresse\nAmselweg\n65479 Frankfurt Flughafen\nVerfügbarkeit", "Amselweg, 65479 Frankfurt Flughafen"),
    ("  Adresse \r\n\r\n Amselweg 12 \r\n65479\u00a0Frankfurt\r\n Verfügbarkeit \r\n", "Amselweg 12, 65479 Frankfurt"),
    ("Adresse\n65479 Frankfurt\nVerfügbarkeit", None),
    ("Adresse\nAmselweg\n1234 Frankfurt\nVerfügbarkeit", None),
    ("Adresse\nAmselweg\n123456 Frankfurt\nVerfügbarkeit", None),
    ("Adresse\nAmselweg\n65479\nVerfügbarkeit", None),
    ("Adresse\nAmselweg\n65479 Frankfurt\nVerfügbarkeit später", None),
    ("Adresse\nAdresse\nAmselweg\n65479 Frankfurt\nVerfügbarkeit", None),
    ("Adresse\nAmselweg\n65479 Frankfurt\nVerfügbarkeit\nAdresse\nWeg\n12345 Berlin\nVerfügbarkeit", None),
    ("Adresse\n" + "a" * 1001 + "\n65479 Frankfurt\nVerfügbarkeit", None),
])
def test_extraction_accepts_only_one_complete_bounded_block(text, expected):
    assert extract_address(text) == expected


@pytest.mark.parametrize("changes", [
    {"latitude": None}, {"longitude": 181.0}, {"latitude": float("nan")},
    {"latitude": True}, {"partial_match": "true"}, {"address": " "},
    {"geocoding_status": "error"},
])
def test_enrichment_contract_rejects_invalid_coordinate_pairs(changes):
    with pytest.raises(ValidationError):
        QueueGeocoding.model_validate(dict(url=listing().url, address="Amselweg, 65479 Frankfurt",
                                          latitude=50.1, longitude=8.6, partial_match=True,
                                          geocoding_status="available") | changes)


async def test_real_wrapper_output_first_partial_candidate_is_used():
    seen = []
    def provider(request):
        seen.append(request.url.params["address"])
        def result(lat, lng):
            return {"formatted_address": "Frankfurt", "place_id": "fixture", "geometry": {
                "location": {"lat": lat, "lng": lng}, "location_type": "APPROXIMATE"},
                "partial_match": True, "address_components": [], "types": ["street_address"]}
        return httpx.Response(200, json={"status": "OK", "results": [result(50.1, 8.6), result(51.0, 9.0)]})
    wrapper = GoogleGeocodingAsyncClient(httpx.AsyncClient(transport=httpx.MockTransport(provider)), api_key="fixture")
    try:
        result = await ListingGeocoder(wrapper).enrich(DataSave(kind="data", listings=[listing()]))
    finally:
        await wrapper.aclose()
    assert seen == ["Amselweg 12, 65479 Frankfurt am Main Flughafen"]
    assert (result[0].latitude, result[0].longitude, result[0].partial_match) == (50.1, 8.6, True)
    assert result[0].url == listing().url


async def test_null_outcomes_and_missing_capture_do_not_drop_listings():
    client = SimpleNamespace(geocode_address=AsyncMock(side_effect=[
        SimpleNamespace(candidates=()), GeocodingAccessError("Access denied"),
    ]))
    request = DataSave(kind="data", listings=[listing(0), listing(1), listing(2, "Provider page"), listing(3, status="failure")])
    result = await ListingGeocoder(client).enrich(request)
    assert [entry.geocoding_status for entry in result] == ["no_results", "error", "no_address", "capture_failed"]
    assert [entry.url for entry in result] == [item.url for item in request.listings]
    assert all(entry.latitude is None and entry.longitude is None for entry in result)
    assert client.geocode_address.await_count == 2
    unavailable = await ListingGeocoder(None).enrich(DataSave(kind="data", listings=[listing()]))
    assert unavailable[0].geocoding_status == "error"


async def test_ten_global_calls_across_concurrent_saves_and_preserved_order():
    active = maximum = 0
    async def geocode(address):
        nonlocal active, maximum
        active += 1
        maximum = max(maximum, active)
        try:
            await asyncio.sleep(0.002)
            number = int(address.split()[1].rstrip(","))
            return SimpleNamespace(candidates=(candidate(latitude=float(number)),))
        finally:
            active -= 1
    service = ListingGeocoder(SimpleNamespace(geocode_address=geocode))
    request = DataSave(kind="data", listings=[listing(i, f"Adresse\nStreet {i}\n12345 Berlin\nVerfügbarkeit") for i in range(25)])
    first, second = await asyncio.gather(service.enrich(request), service.enrich(request))
    assert maximum == 10 and active == 0
    assert [entry.latitude for entry in first] == list(range(25))
    assert first == second


async def test_total_deadline_drains_inflight_and_marks_waiters_null():
    active = 0
    async def geocode(address):
        nonlocal active
        active += 1
        try:
            if address.startswith("Quick"):
                return SimpleNamespace(candidates=(candidate(),))
            await asyncio.sleep(5)
        finally:
            active -= 1
    request = DataSave(kind="data", listings=[listing(i) for i in range(20)] + [listing(21, "Provider page")])
    request.listings[0] = listing(0, "Adresse\nQuick Street\n12345 Berlin\nVerfügbarkeit")
    result = await ListingGeocoder(SimpleNamespace(geocode_address=geocode), deadline_seconds=0.03).enrich(request)
    assert active == 0
    assert result[0].geocoding_status == "available"
    assert all(entry.geocoding_status == "timeout" for entry in result[1:-1])
    assert result[-1].geocoding_status == "no_address"


async def test_request_cancellation_drains_workers_and_does_not_save():
    started = asyncio.Event()
    finished = asyncio.Event()
    async def geocode(address):
        started.set()
        try:
            await asyncio.sleep(5)
        finally:
            finished.set()
    store = SimpleNamespace(prepare_collection=AsyncMock(), save_collection=AsyncMock())
    coordinator = ApartmentSearchCoordinator(store, listing_geocoder=ListingGeocoder(SimpleNamespace(geocode_address=geocode)))
    task = asyncio.create_task(coordinator.save_collection(uuid4(), uuid4(), DataSave(kind="data", listings=[listing()])))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert finished.is_set()
    store.save_collection.assert_not_awaited()


async def test_preflight_rejection_stops_paid_calls():
    client = SimpleNamespace(geocode_address=AsyncMock())
    store = SimpleNamespace(prepare_collection=AsyncMock(side_effect=TaskConflictError("coverage")), save_collection=AsyncMock())
    coordinator = ApartmentSearchCoordinator(store, listing_geocoder=ListingGeocoder(client))
    with pytest.raises(TaskConflictError):
        await coordinator.save_collection(uuid4(), uuid4(), DataSave(kind="data", listings=[listing()]))
    client.geocode_address.assert_not_awaited()
    store.save_collection.assert_not_awaited()


async def test_unexpected_error_is_not_silently_saved_as_null():
    store = SimpleNamespace(prepare_collection=AsyncMock(), save_collection=AsyncMock())
    service = ListingGeocoder(SimpleNamespace(geocode_address=AsyncMock(side_effect=RuntimeError("bug"))))
    with pytest.raises(RuntimeError, match="bug"):
        await ApartmentSearchCoordinator(store, listing_geocoder=service).save_collection(
            uuid4(), uuid4(), DataSave(kind="data", listings=[listing()]))
    store.save_collection.assert_not_awaited()


async def test_received_http_data_uses_existing_contract_and_enrichment_rpc_payload():
    user, task = uuid4(), uuid4()
    calls = []
    class Client:
        def rpc(self, name, params):
            calls.append(params)
            reply = {"task_id": str(task)} if params["p_operation"] == "prepare" else {
                "task_id": str(task), "kind": "data", "saved": True, "successful": 1, "failed": 0}
            return SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(data={"value": reply})))
    provider = SimpleNamespace(geocode_address=AsyncMock(return_value=SimpleNamespace(candidates=(candidate(partial_match=True),))))
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_authenticated_user] = lambda: AuthenticatedUser(user_id=str(user), email="fixture@example.com", user_name="Fixture")
    app.state.apartment_search_coordinator = ApartmentSearchCoordinator(ApartmentTaskStore(Client()), listing_geocoder=ListingGeocoder(provider))
    raw = DataSave(kind="data", listings=[listing()]).model_dump(mode="json")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture") as http:
        response = await http.post(f"/api/apartment-search/tasks/{task}/save", json=raw)
    assert response.status_code == 200
    assert set(response.json()) == {"task_id", "kind", "saved", "successful", "failed"}
    assert [call["p_operation"] for call in calls] == ["prepare", "save"]
    assert calls[-1]["p_user_id"] == str(user)
    assert calls[-1]["p_payload"]["content"] == raw
    enrichment = calls[-1]["p_payload"]["queue_geocoding"]
    assert enrichment[0]["url"] == raw["listings"][0]["url"] and enrichment[0]["latitude"] == 50.1
    assert "latitude" not in calls[-1]["p_payload"]["content"]["listings"][0]


async def test_lifespan_injects_and_closes_shared_wrapper(monkeypatch):
    from src.app import main
    from src.core.config import get_settings
    settings = get_settings().model_copy(update={
        "supabase_service_role_key": "fixture", "apartment_search_fake_enabled": False,
        "apartment_ws_origins": "",
    })
    monkeypatch.setattr(main, "get_settings", lambda: settings)
    wrapper = SimpleNamespace(aclose=AsyncMock())
    database = SimpleNamespace(postgrest=SimpleNamespace(aclose=AsyncMock()))
    caller = SimpleNamespace(aclose=AsyncMock())
    places = SimpleNamespace(aclose=AsyncMock())
    routes = SimpleNamespace(aclose=AsyncMock())
    monkeypatch.setattr(main, "create_supabase_db_client", AsyncMock(return_value=database))
    monkeypatch.setattr(main, "create_supabase_client", lambda settings: object())
    monkeypatch.setattr(main, "create_access_token_verifier", lambda settings: object())
    monkeypatch.setattr(main, "create_structured_llm_caller", lambda settings: caller)
    monkeypatch.setattr(main, "create_requirement_interpretation", lambda *a, **k: object())
    monkeypatch.setattr(main, "create_r1_run_coordinator", lambda *a, **k: object())
    monkeypatch.setattr(main, "create_places_async_client", lambda settings: places)
    monkeypatch.setattr(main, "create_routes_async_client", lambda settings: routes)
    monkeypatch.setattr(main, "create_geocoding_async_client", lambda settings: wrapper)
    monkeypatch.setattr(main, "create_mcp_provider_limits", lambda settings: object())
    for name in ("R2RunCoordinator", "R3RunCoordinator"):
        monkeypatch.setattr(main, name, lambda *a, **k: SimpleNamespace(tasks={}, shutdown=AsyncMock()))
    app = FastAPI()
    async with main.lifespan(app):
        coordinator = app.state.apartment_search_coordinator
        assert coordinator._listing_geocoder._client is wrapper
        wrapper.aclose.assert_not_awaited()
    assert coordinator._closing
    wrapper.aclose.assert_awaited_once()
    database.postgrest.aclose.assert_awaited_once()
