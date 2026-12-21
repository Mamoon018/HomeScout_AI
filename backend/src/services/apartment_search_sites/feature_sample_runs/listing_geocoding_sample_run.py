"""Preview real received listings with live Google geocoding, without a database.

Run from backend: .venv/Scripts/python -m
src.services.apartment_search_sites.feature_sample_runs.listing_geocoding_sample_run
Pass --live --input <JSON file>. Output includes each enriched queue entry.
The earlier deterministic database regression is available explicitly as --offline-db.
"""

import argparse
import asyncio
import base64
import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import httpx
from fastapi import FastAPI
from pydantic import ValidationError

from src.app.api.dependencies.auth import get_authenticated_user
from src.app.api.routes.apartment_search_sites import router
from src.clients.google_geocoding import GoogleGeocodingAsyncClient, create_geocoding_async_client
from src.core.config import get_settings
from src.exceptions.geocoding import GeocodingClientError
from src.schemas.apartment_collection import DataSave, QueueGeocoding, QueueSave
from src.schemas.authenticated_user import AuthenticatedUser
from src.services.apartment_search_sites.listing_geocoding import (
    GEOCODING_CONCURRENCY, GEOCODING_DEADLINE_SECONDS, ListingGeocoder, extract_address,
)
from src.services.apartment_search_sites.task_coordinator import ApartmentSearchCoordinator
from src.services.apartment_search_sites.task_store import ApartmentTaskStore

ROOT = Path(__file__).resolve().parents[5]


def fixture_data() -> dict:
    listings = []
    for index in range(7):
        text = f"Adresse\nAmselweg {index + 1}\n65479 Frankfurt am Main Flughafen\n\nVerfügbarkeit\nSofort" if index < 6 else "Provider page without an address"
        listings.append({"url": f"https://www.wg-gesucht.de/{10000000 + index}.html",
                         "captured_at": datetime.now(timezone.utc).isoformat(), "status": "success",
                         "text": text, "screenshot": "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nfixture").decode(), "reason": None})
    return {"kind": "data", "listings": listings}


def load_received_input(path: Path) -> tuple[DataSave, QueueSave, bool]:
    """Validate real exported captures; no synthetic listing fallback in live mode."""
    supplied = json.loads(path.read_text(encoding="utf-8-sig"))
    # Supabase JSON exports commonly wrap a single row in an array.
    if isinstance(supplied, list) and len(supplied) == 1:
        supplied = supplied[0]
    if not isinstance(supplied, dict):
        raise ValueError("Input must be one DataSave object or one exported task row")
    data = DataSave.model_validate(supplied.get("data_content", supplied))
    provided_queue = supplied.get("queue_content") is not None
    if provided_queue:
        body = supplied["queue_content"]
        if not isinstance(body, dict) or not isinstance(body.get("entries"), list):
            raise ValueError("queue_content must contain an entries array")
        if any(not isinstance(entry, dict) for entry in body["entries"]):
            raise ValueError("Queue entries must be objects")
        # A previously enriched export can be previewed again. Preserve its identities,
        # but recompute backend-owned values rather than trusting old coordinates.
        fields = set(QueueGeocoding.model_fields) - {"url"}
        body = body | {"entries": [{key: value for key, value in entry.items() if key not in fields}
                                   for entry in body["entries"]]}
    else:
        body = {"kind": "queue", "entries": [{"url": listing.url, "ss_id": str(uuid4())} for listing in data.listings],
                "evidence": "total_reconciled", "expected_total": len(data.listings),
                "explanation": "Preview-only queue built from received listing URLs"}
    queue = QueueSave.model_validate(body)
    if {entry.url for entry in queue.entries} != {listing.url for listing in data.listings}:
        raise ValueError("Queue URLs must exactly match the received listing URLs")
    return data, queue, provided_queue


async def run_live(args) -> dict:
    data, queue, provided_queue = load_received_input(args.input)
    original_data = data.model_dump(mode="json")
    planned = sum(listing.status == "success" and extract_address(listing.text) is not None for listing in data.listings)
    print(json.dumps({"event": "listing_geocoding_start", "mode": "LIVE_GOOGLE_NO_DATABASE",
                      "received_listings": len(data.listings), "addresses_to_geocode": planned,
                      "concurrency_limit": GEOCODING_CONCURRENCY, "deadline_seconds": GEOCODING_DEADLINE_SECONDS,
                      "max_attempts_per_address": 3, "database_writes": False,
                      "queue_identity_source": "provided_queue" if provided_queue else "sample_ss_ids"}), flush=True)
    client = create_geocoding_async_client(get_settings())
    try:
        enrichment = await ListingGeocoder(client).enrich(data)
    finally:
        await client.aclose()

    by_url = {entry.url: entry.model_dump(mode="json", exclude={"url"}) for entry in enrichment}
    enriched_queue = queue.model_dump(mode="json")
    enriched_queue["entries"] = [entry | by_url[entry["url"]] for entry in enriched_queue["entries"]]
    assert data.model_dump(mode="json") == original_data
    for entry in enriched_queue["entries"]:
        print(json.dumps({"event": "listing_geocoding_result", **entry}, ensure_ascii=False), flush=True)
    counts = {status: sum(entry.geocoding_status == status for entry in enrichment)
              for status in sorted({entry.geocoding_status for entry in enrichment})}
    return {"ok": not any(entry.geocoding_status in ("error", "timeout") for entry in enrichment),
            "completed": True, "mode": "LIVE_GOOGLE_NO_DATABASE", "received_listings": len(data.listings),
            "with_coordinates": counts.get("available", 0), "without_coordinates": len(data.listings) - counts.get("available", 0),
            "geocoding_status_counts": counts, "queue_identity_source": "provided_queue" if provided_queue else "sample_ss_ids",
            "raw_data_unchanged": True, "coordinates_in_queue_only": True, "database_writes": False,
            "live_services": True, "queue_content": enriched_queue}


async def run_offline_db(args) -> dict:
    supplied = json.loads(args.input.read_text(encoding="utf-8-sig")) if args.input else fixture_data()
    data = DataSave.model_validate(supplied.get("data_content", supplied))
    queue_body = supplied.get("queue_content") or {
        "kind": "queue", "entries": [{"url": listing.url, "ss_id": str(uuid4())} for listing in data.listings],
        "evidence": "total_reconciled", "expected_total": len(data.listings), "explanation": "Received data sample fixture",
    }
    queue = QueueSave.model_validate(queue_body)
    raw = data.model_dump(mode="json")
    process = await asyncio.create_subprocess_exec(
        "node", str(ROOT / "backend/tests/check_listing_geocoding.mjs"), "--rpc", cwd=ROOT,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    lock = asyncio.Lock()
    wrapper = None
    async def read_message():
        line = await asyncio.wait_for(process.stdout.readline(), timeout=30)
        if not line:
            raise RuntimeError("Embedded PostgreSQL bridge exited: " + (await process.stderr.read()).decode()[-2000:])
        result = json.loads(line)
        if "bridge_error" in result:
            raise RuntimeError(result["bridge_error"])
        return result

    async def ask(message):
        async with lock:
            process.stdin.write((json.dumps(message) + "\n").encode())
            await process.stdin.drain()
            return (await read_message())["data"]

    try:
        ready = await read_message()
        user, task = ready["user"], ready["task"]
        class Database:
            def rpc(self, name, params):
                async def execute():
                    return SimpleNamespace(data=await ask({"rpc": name, "params": params}))
                return SimpleNamespace(execute=execute)

        addresses = list(dict.fromkeys(address for listing in data.listings
                                     if (address := extract_address(listing.text)) is not None))
        calls = 0
        shifted = False
        async def provider(request):
            nonlocal calls
            calls += 1
            address = request.url.params["address"]
            index = addresses.index(address)
            await asyncio.sleep(0.001)
            candidate = {"formatted_address": address, "place_id": f"fixture-{index}",
                         "geometry": {"location": {"lat": 50.1 + index / 1000, "lng": 8.6 + (0.01 if shifted else 0)},
                                      "location_type": "APPROXIMATE"},
                         "partial_match": bool(index % 2), "address_components": [], "types": ["street_address"]}
            return httpx.Response(200, json={"status": "OK", "results": [candidate, candidate | {
                "geometry": {"location": {"lat": 51.0, "lng": 9.0}, "location_type": "APPROXIMATE"}}]})

        wrapper = GoogleGeocodingAsyncClient(httpx.AsyncClient(transport=httpx.MockTransport(provider)), api_key="fixture-only")
        app = FastAPI()
        app.include_router(router)
        app.dependency_overrides[get_authenticated_user] = lambda: AuthenticatedUser(user_id=user, email="fixture@example.com", user_name="Fixture")
        app.state.apartment_search_coordinator = ApartmentSearchCoordinator(
            ApartmentTaskStore(Database()), listing_geocoder=ListingGeocoder(wrapper))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture") as http:
            async def save(body):
                return await http.post(f"/api/apartment-search/tasks/{task}/save", json=body)
            response = await save(queue.model_dump(mode="json"))
            assert response.status_code == 200, response.text
            response = await save(raw)
            assert response.status_code == 200, response.text
            stored = await ask({"command": "row"})
            assert stored["data_content"] == raw
            entries = stored["queue_content"]["entries"]
            assert [entry["url"] for entry in entries] == [entry.url for entry in queue.entries]
            assert [entry["ss_id"] for entry in entries] == [str(entry.ss_id) for entry in queue.entries]
            by_url = {listing.url: listing for listing in data.listings}
            for entry in entries:
                listing = by_url[entry["url"]]
                address = extract_address(listing.text) if listing.status == "success" else None
                assert entry["address"] == address
                if address:
                    index = addresses.index(address)
                    assert entry["latitude"] == 50.1 + index / 1000
                    assert entry["longitude"] == 8.6 and entry["partial_match"] == bool(index % 2)
                    assert entry["geocoding_status"] == "available"
                else:
                    assert entry["latitude"] is None and entry["longitude"] is None
            assert (await save(raw)).status_code == 200
            assert (await save(queue.model_dump(mode="json"))).status_code == 200
            shifted = True
            changed_response = await save(raw)
            if any(entry["latitude"] is not None for entry in entries):
                assert changed_response.status_code == 409, changed_response.text
                assert changed_response.json()["code"] == "data_conflict"
            else:
                assert changed_response.status_code == 200
            assert await ask({"command": "row"}) == stored

        return {"ok": True, "mode": "fixture Google HTTP + actual embedded PostgreSQL",
                "received_listings": len(data.listings), "with_coordinates": sum(entry["latitude"] is not None for entry in entries),
                "without_coordinates": sum(entry["latitude"] is None for entry in entries), "provider_calls_including_replays": calls,
                "raw_data_unchanged": True, "coordinates_in_queue_only": True,
                "first_saved_data_preserved": True, "changed_coordinate_http_status": changed_response.status_code,
                "queue_entries": entries, "acknowledgement": response.json(), "live_services": False}
    finally:
        if wrapper is not None:
            await wrapper.aclose()
        process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), timeout=10)
        except TimeoutError:
            process.kill()
            await process.wait()


async def run(args) -> dict:
    if getattr(args, "offline_db", False):
        return await run_offline_db(args)
    if args.input is None:
        raise ValueError("Live preview requires --input with real received listing JSON")
    return await run_live(args)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--live", action="store_true", help="Use live Google and print the enriched queue without any DB access (default)")
    mode.add_argument("--offline-db", action="store_true", help="Run the original mocked-Google regression against disposable embedded PostgreSQL")
    parser.add_argument("--input", type=Path, help="Raw DataSave JSON or an object containing queue_content and data_content")
    parser.add_argument("--output", type=Path, help="Also save the report; defaults to .tmp/geocoding/listing-live-result.json in live mode")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not args.offline_db and args.input is None:
        parser.error("--input is required for live mode; use your received listing JSON")
    if args.output is None:
        args.output = ROOT / ".tmp/geocoding" / ("listing-save-result.json" if args.offline_db else "listing-live-result.json")
    # Google v3 sends the credential in the query string. Never print HTTP URLs.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.CRITICAL)
    try:
        report = asyncio.run(run(args))
    except (ValueError, ValidationError, GeocodingClientError, OSError) as exc:
        print(json.dumps({"event": "listing_geocoding_setup_error", "error_type": type(exc).__name__,
                          "message": "Check the input file, matching queue URLs, listing schema and backend/.env settings. No database access occurs in live mode."}), flush=True)
        return 2
    print(json.dumps({"event": "listing_geocoding_summary", **{key: value for key, value in report.items()
                      if key not in ("queue_content", "queue_entries", "acknowledgement")}}, ensure_ascii=False), flush=True)
    try:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except OSError:
        print("Could not save the report file; per-listing results are printed above.", flush=True)
        return 2
    print(f"Report saved: {args.output.resolve()}", flush=True)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
