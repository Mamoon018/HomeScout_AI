"""Offline Geocoding boundary and runner verification. All HTTP is mocked."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from src.clients import google_geocoding as module
from src.clients.google_geocoding import GoogleGeocodingAsyncClient
from src.exceptions.geocoding import (
    GeocodingAccessError,
    GeocodingInvalidRequestError,
    GeocodingRateLimitError,
    GeocodingResponseError,
    GeocodingServiceError,
    GeocodingTimeoutError,
)
from src.services.apartment_search_sites.feature_sample_runs import geocoding_sample_run as runner

SECRET = "not-a-real-api-key"


@pytest.fixture
def payload():
    return json.loads(runner.OFFLINE_FIXTURE.read_text(encoding="utf-8"))


def make_client(handler, *, attempts=1):
    return GoogleGeocodingAsyncClient(
        httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        api_key=SECRET, max_attempts=attempts,
    )


async def test_encoded_parameters_candidates_and_close(payload):
    def handler(request):
        assert request.url.params["address"] == "Römerberg 26 & Main, Frankfurt"
        assert request.url.params["components"] == "country:DE"
        assert request.url.params["language"] == "de"
        assert request.url.params["key"] == SECRET
        assert str(request.url).startswith(module.GEOCODING_URL)
        assert request.extensions["timeout"]["read"] == 15.0
        return httpx.Response(200, json=payload)
    client = make_client(handler)
    try:
        result = await client.geocode_address(" Römerberg 26 & Main, Frankfurt ", country="de", language="de")
        assert len(result.candidates) == 2
        first, second = result.candidates
        assert first.latitude == 50.1109
        assert first.longitude == 8.6821
        assert first.address_components[0].short_name == "DE"
        assert first.partial_match is None
        assert second.partial_match is True
        assert second.location_type == "APPROXIMATE"
    finally:
        await client.aclose()
    assert client._client.is_closed


async def test_zero_results():
    client = make_client(lambda _: httpx.Response(200, json={"status": "ZERO_RESULTS", "results": []}))
    try:
        result = await client.geocode_address("no match")
        assert result.candidates == ()
        assert result.status == "ZERO_RESULTS"
    finally:
        await client.aclose()


@pytest.mark.parametrize("code,status,error", [
    (200, "REQUEST_DENIED", GeocodingAccessError),
    (200, "OVER_DAILY_LIMIT", GeocodingAccessError),
    (200, "OVER_QUERY_LIMIT", GeocodingRateLimitError),
    (200, "INVALID_REQUEST", GeocodingInvalidRequestError),
    (200, "UNKNOWN_ERROR", GeocodingServiceError),
    (200, "unexpected", GeocodingResponseError),
    (401, "", GeocodingAccessError),
    (403, "", GeocodingAccessError),
    (429, "", GeocodingRateLimitError),
    (400, "", GeocodingInvalidRequestError),
    (408, "", GeocodingTimeoutError),
    (504, "", GeocodingTimeoutError),
    (503, "", GeocodingServiceError),
    (302, "", GeocodingResponseError),
])
async def test_api_and_http_failures_are_safe(code, status, error, caplog):
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(code, json={"status": status, "error_message": SECRET}, headers={"Location": "https://example.com"})
    client = make_client(handler)
    try:
        with pytest.raises(error) as caught:
            await client.geocode_address("example")
        assert SECRET not in str(caught.value)
        assert SECRET not in caplog.text
        assert len(calls) == 1
    finally:
        await client.aclose()


@pytest.mark.parametrize("kind", ["timeout", "transport"])
async def test_transport_failure_sanitized(kind):
    def handler(request):
        error = httpx.ReadTimeout if kind == "timeout" else httpx.ConnectError
        raise error(f"Sensitive request: {request.url}", request=request)
    client = make_client(handler)
    try:
        expected = GeocodingTimeoutError if kind == "timeout" else GeocodingServiceError
        with pytest.raises(expected) as caught:
            await client.geocode_address("example")
        assert SECRET not in str(caught.value)
        assert caught.value.__suppress_context__
    finally:
        await client.aclose()


@pytest.mark.parametrize("body", [[], {}, {"status": "OK", "results": []}, {"status": "ZERO_RESULTS", "results": [{}]}, {"status": "OK", "results": [{}]}])
async def test_malformed_payload(body):
    client = make_client(lambda _: httpx.Response(200, json=body))
    try:
        with pytest.raises(GeocodingResponseError):
            await client.geocode_address("example")
    finally:
        await client.aclose()


async def test_invalid_json():
    client = make_client(lambda _: httpx.Response(200, content=b"not-json"))
    try:
        with pytest.raises(GeocodingResponseError):
            await client.geocode_address("example")
    finally:
        await client.aclose()


@pytest.mark.parametrize("bad", [91, -91, float("nan"), float("inf"), "50.0", True])
async def test_invalid_latitude_rejected(payload, bad):
    payload["results"][0]["geometry"]["location"]["lat"] = bad
    # Non-finite JSON is intentionally injected as bytes to exercise validation.
    client = make_client(lambda _: httpx.Response(200, content=json.dumps(payload).encode()))
    try:
        with pytest.raises(GeocodingResponseError):
            await client.geocode_address("example")
    finally:
        await client.aclose()


async def test_invalid_longitude_rejected(payload):
    payload["results"][0]["geometry"]["location"]["lng"] = 181
    client = make_client(lambda _: httpx.Response(200, json=payload))
    try:
        with pytest.raises(GeocodingResponseError):
            await client.geocode_address("example")
    finally:
        await client.aclose()


@pytest.mark.parametrize("address,kwargs", [("", {}), ("  ", {}), (None, {}), ("x", {"country": "DE|US"}), ("x", {"language": " "})])
async def test_invalid_inputs_send_nothing(address, kwargs):
    def handler(_):
        pytest.fail("No request should be sent")
    client = make_client(handler)
    try:
        with pytest.raises(GeocodingInvalidRequestError):
            await client.geocode_address(address, **kwargs)
    finally:
        await client.aclose()


async def test_retry_success_and_backoff(payload, monkeypatch):
    sleep = AsyncMock()
    monkeypatch.setattr(module.asyncio, "sleep", sleep)
    responses = iter([httpx.Response(503), httpx.Response(200, json={"status": "OVER_QUERY_LIMIT"}), httpx.Response(200, json=payload)])
    client = make_client(lambda _: next(responses), attempts=3)
    try:
        assert (await client.geocode_address("example")).status == "OK"
        assert [call.args[0] for call in sleep.await_args_list] == [2.0, 3.0]
    finally:
        await client.aclose()


async def test_retry_exhaustion_bounded(monkeypatch):
    monkeypatch.setattr(module.asyncio, "sleep", AsyncMock())
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(503)
    client = make_client(handler, attempts=3)
    try:
        with pytest.raises(GeocodingServiceError):
            await client.geocode_address("example")
        assert len(calls) == 3
    finally:
        await client.aclose()


async def test_access_denial_not_retried():
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(200, json={"status": "REQUEST_DENIED"})
    client = make_client(handler, attempts=3)
    try:
        with pytest.raises(GeocodingAccessError):
            await client.geocode_address("example")
        assert len(calls) == 1
    finally:
        await client.aclose()


def test_factory_constructs_without_network():
    async def verify():
        client = module.create_geocoding_async_client(SimpleNamespace(google_maps_api=SECRET))
        assert not client._client.is_closed
        await client.aclose()
        assert client._client.is_closed
    import asyncio
    asyncio.run(verify())


@pytest.mark.parametrize("key,attempts", [("", 1), (" ", 1), (SECRET, 0), (SECRET, 4), (SECRET, True)])
def test_factory_rejects_bad_config(key, attempts):
    with pytest.raises((GeocodingAccessError, ValueError)):
        module.create_geocoding_async_client(SimpleNamespace(google_maps_api=key), max_attempts=attempts)


def test_offline_runner_needs_no_settings_and_writes_reviewable_report(monkeypatch, tmp_path, capsys):
    def forbidden():
        pytest.fail("Offline runner must not load credentials")
    monkeypatch.setattr(runner, "get_settings", forbidden)
    path = tmp_path / "result.json"
    assert runner.main(["--offline", "--output", str(path)]) == 0
    output = capsys.readouterr().out
    assert "OFFLINE SYNTHETIC DATA" in output
    assert "Latitude: 50.1109000 | Longitude: 8.6821000" in output
    assert "APPROXIMATE" in output
    assert "FULL RESULT JSON" in output
    assert "Client closed" in output
    assert json.loads(path.read_text(encoding="utf-8"))["lookups"][0]["status"] == "OK"


def test_runner_rejects_more_than_three_before_configuration(monkeypatch):
    monkeypatch.setattr(runner, "get_settings", lambda: pytest.fail("No client should be created"))
    assert runner.main(["--address", "a"] * 4) == 2


async def test_live_runner_three_call_cap_and_closes_on_errors(monkeypatch):
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(503)
    client = make_client(handler)
    monkeypatch.setattr(runner, "get_settings", lambda: SimpleNamespace(google_maps_api=SECRET))
    def factory(settings, *, max_attempts):
        assert max_attempts == 1
        return client
    monkeypatch.setattr(runner, "create_geocoding_async_client", factory)
    args = runner.build_parser().parse_args(["--address", "a", "--address", "b", "--address", "c"])
    report, code = await runner.run_sample(args)
    assert code == 1
    assert len(calls) == 3
    assert client._client.is_closed
    assert all(item["error_type"] == "GeocodingServiceError" for item in report["lookups"])
    assert SECRET not in json.dumps(report)


def test_runner_prints_success_using_mocked_live_transport(payload, monkeypatch, capsys):
    calls = []
    def handler(request):
        calls.append(request)
        return httpx.Response(200, json=payload)
    client = make_client(handler)
    monkeypatch.setattr(runner, "get_settings", lambda: SimpleNamespace(google_maps_api=SECRET))
    monkeypatch.setattr(runner, "create_geocoding_async_client", lambda *a, **k: client)
    assert runner.main(["--address", "Example, Germany", "--country", "DE"]) == 0
    output = capsys.readouterr().out
    assert "LIVE GOOGLE API" in output
    assert "Candidates: 2" in output
    assert "Partial match: True" in output
    assert "FULL RESULT JSON" in output
    assert SECRET not in output
    assert client._client.is_closed
    assert len(calls) == 1


def test_runner_output_write_failure_is_clear(tmp_path, capsys):
    assert runner.main(["--offline", "--output", str(tmp_path)]) == 2
    output = capsys.readouterr().out
    assert "FULL RESULT JSON" in output
    assert "OUTPUT ERROR" in output


@pytest.mark.parametrize("arguments", [["--address", " "], ["--country", "DE|US"], ["--language", " "]])
def test_runner_validates_before_settings(arguments, monkeypatch):
    monkeypatch.setattr(runner, "get_settings", lambda: pytest.fail("Settings should not be loaded"))
    assert runner.main(arguments) == 2
