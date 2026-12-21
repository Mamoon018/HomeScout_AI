"""Live-runner wiring tests use deterministic HTTP and forbid all database access."""

import json
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest

from src.clients.google_geocoding import GoogleGeocodingAsyncClient
from src.schemas.apartment_collection import QueueGeocoding
from src.services.apartment_search_sites.feature_sample_runs import listing_geocoding_sample_run as runner


def input_file(tmp_path, *, with_queue=True, exported=False):
    data = runner.fixture_data()
    queue = {"kind": "queue", "entries": [{"url": listing["url"], "ss_id": str(uuid4())} for listing in reversed(data["listings"])],
             "evidence": "total_reconciled", "expected_total": len(data["listings"]), "explanation": "Captured listing input"}
    body = {"queue_content": queue, "data_content": data} if with_queue else data
    path = tmp_path / "received-listings.json"
    path.write_text(json.dumps([body] if exported else body), encoding="utf-8")
    return path, data, queue


def forbid_database(monkeypatch):
    forbidden = Mock(side_effect=AssertionError("Live preview must not access any database or task"))
    monkeypatch.setattr(runner, "ApartmentTaskStore", forbidden)
    monkeypatch.setattr(runner, "ApartmentSearchCoordinator", forbidden)
    monkeypatch.setattr(runner.asyncio, "create_subprocess_exec", forbidden)
    return forbidden


def live_wrapper(monkeypatch, provider):
    http = httpx.AsyncClient(transport=httpx.MockTransport(provider))
    wrapper = GoogleGeocodingAsyncClient(http, api_key="fixture-secret-do-not-log", max_attempts=1)
    factory = Mock(return_value=wrapper)
    monkeypatch.setattr(runner, "get_settings", lambda: object())
    monkeypatch.setattr(runner, "create_geocoding_async_client", factory)
    return http, factory


def result(latitude=50.1, partial_match=True):
    return {"formatted_address": "Fixture address", "place_id": "fixture", "geometry": {
        "location": {"lat": latitude, "lng": 8.6}, "location_type": "APPROXIMATE"},
        "partial_match": partial_match, "address_components": [], "types": ["street_address"]}


async def test_live_path_prints_enriched_queue_preserving_identity_without_database(tmp_path, monkeypatch, capsys):
    path, data, queue = input_file(tmp_path, exported=True)
    original = path.read_bytes()
    forbidden = forbid_database(monkeypatch)
    addresses = []
    def provider(request):
        addresses.append(request.url.params["address"])
        number = int(request.url.params["address"].split()[1].rstrip(","))
        return httpx.Response(200, json={"status": "OK", "results": [result(50.0 + number / 100), result(51.0, False)]})
    http, factory = live_wrapper(monkeypatch, provider)
    report = await runner.run(SimpleNamespace(input=path, offline_db=False))
    assert len(addresses) == 6 and factory.call_count == 1 and http.is_closed
    forbidden.assert_not_called()
    assert report["database_writes"] is False and report["mode"] == "LIVE_GOOGLE_NO_DATABASE"
    assert report["raw_data_unchanged"] and report["with_coordinates"] == 6 and report["without_coordinates"] == 1
    assert report["queue_identity_source"] == "provided_queue"
    entries = report["queue_content"]["entries"]
    assert [(entry["url"], entry["ss_id"]) for entry in entries] == [(entry["url"], entry["ss_id"]) for entry in queue["entries"]]
    assert entries[0]["geocoding_status"] == "no_address"
    for entry in entries[1:]:
        number = int(entry["address"].split()[1].rstrip(","))
        assert entry["latitude"] == 50.0 + number / 100 and entry["partial_match"] is True
        QueueGeocoding.model_validate({key: value for key, value in entry.items() if key != "ss_id"})
    printed = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert len([line for line in printed if line["event"] == "listing_geocoding_result"]) == len(data["listings"])
    assert "fixture-secret-do-not-log" not in json.dumps(printed)
    assert path.read_bytes() == original


async def test_errors_and_zero_results_still_produce_all_queue_entries(tmp_path, monkeypatch):
    path, _, _ = input_file(tmp_path)
    forbid_database(monkeypatch)
    def provider(request):
        if "Amselweg 1," in request.url.params["address"]:
            return httpx.Response(200, json={"status": "ZERO_RESULTS", "results": []})
        return httpx.Response(200, json={"status": "REQUEST_DENIED", "error_message": "private provider message"})
    http, _ = live_wrapper(monkeypatch, provider)
    report = await runner.run_live(SimpleNamespace(input=path))
    assert report["completed"] and not report["ok"] and http.is_closed
    assert report["geocoding_status_counts"] == {"error": 5, "no_address": 1, "no_results": 1}
    assert all(entry["latitude"] is None and entry["longitude"] is None and entry["partial_match"] is None
               for entry in report["queue_content"]["entries"])


def test_raw_data_input_gets_explicitly_sample_only_screenshot_ids(tmp_path):
    path, data, _ = input_file(tmp_path, with_queue=False)
    captures, queue, provided = runner.load_received_input(path)
    assert not provided and captures.kind == "data"
    assert [entry.url for entry in queue.entries] == [listing["url"] for listing in data["listings"]]
    assert all(entry.ss_id for entry in queue.entries)


def test_previous_queue_enrichment_is_recomputed_without_changing_original_ids(tmp_path):
    path, _, queue = input_file(tmp_path)
    body = json.loads(path.read_text())
    for entry in body["queue_content"]["entries"]:
        entry.update(latitude=1.0, longitude=2.0, partial_match=False, address="Old address", geocoding_status="available")
    path.write_text(json.dumps(body), encoding="utf-8")
    _, cleaned, provided = runner.load_received_input(path)
    assert provided and cleaned.model_dump(mode="json") == queue


async def test_bad_queue_coverage_fails_before_client_creation(tmp_path, monkeypatch):
    path, _, _ = input_file(tmp_path)
    body = json.loads(path.read_text())
    body["queue_content"]["entries"].pop()
    body["queue_content"]["expected_total"] -= 1
    path.write_text(json.dumps(body), encoding="utf-8")
    factory = Mock(side_effect=AssertionError("No live call for invalid coverage"))
    monkeypatch.setattr(runner, "create_geocoding_async_client", factory)
    with pytest.raises(ValueError, match="exactly match"):
        await runner.run_live(SimpleNamespace(input=path))
    factory.assert_not_called()


async def test_client_is_closed_if_enrichment_raises_unexpected_error(tmp_path, monkeypatch):
    path, _, _ = input_file(tmp_path)
    def broken(request):
        raise RuntimeError("Unexpected bug")
    http, _ = live_wrapper(monkeypatch, broken)
    with pytest.raises(RuntimeError, match="Unexpected bug"):
        await runner.run_live(SimpleNamespace(input=path))
    assert http.is_closed


def test_cli_saves_complete_queue_and_prints_results_without_database(tmp_path, monkeypatch, capsys):
    path, _, queue = input_file(tmp_path)
    output = tmp_path / "live-result.json"
    forbidden = forbid_database(monkeypatch)
    def provider(request):
        return httpx.Response(200, json={"status": "OK", "results": [result(partial_match=None)]})
    http, _ = live_wrapper(monkeypatch, provider)
    assert runner.main(["--live", "--input", str(path), "--output", str(output)]) == 0
    assert http.is_closed
    forbidden.assert_not_called()
    report = json.loads(output.read_text(encoding="utf-8"))
    assert report["queue_content"]["entries"][1]["partial_match"] is None
    assert report["queue_content"]["entries"][1]["ss_id"] == queue["entries"][1]["ss_id"]
    assert report["database_writes"] is False
    printed = capsys.readouterr().out
    for field in ("latitude", "longitude", "partial_match", "geocoding_status"):
        assert field in printed
    assert "fixture-secret-do-not-log" not in printed


def test_cli_error_status_keeps_report_and_returns_nonzero(tmp_path, monkeypatch, capsys):
    path, _, _ = input_file(tmp_path)
    output = tmp_path / "errors.json"
    forbid_database(monkeypatch)
    def denied(request):
        return httpx.Response(200, json={"status": "REQUEST_DENIED", "error_message": "fixture-secret-do-not-log"})
    live_wrapper(monkeypatch, denied)
    assert runner.main(["--input", str(path), "--output", str(output)]) == 1
    report = json.loads(output.read_text(encoding="utf-8"))
    assert len(report["queue_content"]["entries"]) == 7
    assert report["geocoding_status_counts"]["error"] == 6
    assert "fixture-secret-do-not-log" not in capsys.readouterr().out


def test_live_cli_requires_real_input_before_constructing_client(monkeypatch):
    factory = Mock()
    monkeypatch.setattr(runner, "create_geocoding_async_client", factory)
    with pytest.raises(SystemExit) as exc:
        runner.main(["--live"])
    assert exc.value.code == 2
    factory.assert_not_called()


def test_setup_error_does_not_print_exception_secrets(tmp_path, monkeypatch, capsys):
    path, _, _ = input_file(tmp_path)
    monkeypatch.setattr(runner, "get_settings", Mock(side_effect=ValueError("fixture-secret-do-not-log")))
    assert runner.main(["--input", str(path), "--output", str(tmp_path / "unused.json")]) == 2
    assert "fixture-secret-do-not-log" not in capsys.readouterr().out
