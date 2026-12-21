"""Standalone async Geocoding v3 REST wrapper; no workflow dependencies.

The caller owns this wrapper and closes it with aclose(). Credentials are sent as
v3 query parameters: do not enable HTTP request/debug logging on this transport.
Provider error text and transport exception strings are deliberately not exposed.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from src.exceptions.geocoding import (
    GeocodingAccessError,
    GeocodingInvalidRequestError,
    GeocodingRateLimitError,
    GeocodingResponseError,
    GeocodingServiceError,
    GeocodingTimeoutError,
)

if TYPE_CHECKING:
    from src.core.config import Settings

logger = logging.getLogger(__name__)
GEOCODING_URL = "https://maps.googleapis.com/maps/api/geocode/json"
DEFAULT_TIMEOUT_SECONDS = 15.0
RETRY_BACKOFFS_SECONDS = (2.0, 3.0)
_TRANSIENT_ERRORS = (GeocodingRateLimitError, GeocodingTimeoutError, GeocodingServiceError)


class _ProviderModel(BaseModel):
    model_config = ConfigDict(strict=True, allow_inf_nan=False)


class AddressComponent(_ProviderModel):
    long_name: str
    short_name: str
    types: list[str]


class _Location(_ProviderModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class _Geometry(_ProviderModel):
    location: _Location
    location_type: str


class _ProviderCandidate(_ProviderModel):
    formatted_address: str
    place_id: str
    geometry: _Geometry
    address_components: list[AddressComponent]
    types: list[str]
    partial_match: bool | None = None


@dataclass(frozen=True)
class GeocodingCandidate:
    latitude: float
    longitude: float
    formatted_address: str
    place_id: str
    location_type: str
    partial_match: bool | None
    address_components: tuple[AddressComponent, ...]
    types: tuple[str, ...]


@dataclass(frozen=True)
class GeocodingResult:
    status: str
    candidates: tuple[GeocodingCandidate, ...]


def create_geocoding_async_client(
    settings: Settings, *, max_attempts: int = 3
) -> GoogleGeocodingAsyncClient:
    """Create an owned transport. Construction makes no network requests."""
    # Validate before allocating an HTTP client.
    _validate_configuration(settings.google_maps_api, max_attempts)
    return GoogleGeocodingAsyncClient(
        httpx.AsyncClient(
            timeout=httpx.Timeout(DEFAULT_TIMEOUT_SECONDS), follow_redirects=False
        ),
        api_key=settings.google_maps_api,
        max_attempts=max_attempts,
    )


def _validate_configuration(api_key: str, max_attempts: int) -> None:
    if not isinstance(api_key, str) or not api_key.strip():
        raise GeocodingAccessError("Google API key is missing")
    if type(max_attempts) is not int or not 1 <= max_attempts <= 3:
        raise ValueError("max_attempts must be between 1 and 3")


class GoogleGeocodingAsyncClient:
    def __init__(
        self, client: httpx.AsyncClient, *, api_key: str, max_attempts: int = 3
    ) -> None:
        _validate_configuration(api_key, max_attempts)
        self._client = client
        self._api_key = api_key
        self._max_attempts = max_attempts

    async def geocode_address(
        self,
        address: str,
        *,
        country: str | None = None,
        language: str | None = None,
    ) -> GeocodingResult:
        """Return every candidate, without choosing an origin or accepting a match.

        country is a v3 hard country component filter, not a region bias.
        """
        if not isinstance(address, str) or not address.strip():
            raise GeocodingInvalidRequestError("Address must be a non-empty string")
        params = {"address": address.strip(), "key": self._api_key}
        if country is not None:
            if not isinstance(country, str) or len(country) != 2 or not country.isascii() or not country.isalpha():
                raise GeocodingInvalidRequestError("Country must be a two-letter code")
            params["components"] = f"country:{country.upper()}"
        if language is not None:
            if not isinstance(language, str) or not language.strip():
                raise GeocodingInvalidRequestError("Language must be non-empty")
            params["language"] = language.strip()

        for attempt in range(self._max_attempts):
            try:
                result = await self._request(params)
                logger.info("geocoding.completed status=%s candidates=%d attempt=%d", result.status, len(result.candidates), attempt + 1)
                return result
            except _TRANSIENT_ERRORS as exc:
                logger.warning("geocoding.transient_failure kind=%s attempt=%d", type(exc).__name__, attempt + 1)
                if attempt + 1 == self._max_attempts:
                    raise
                await asyncio.sleep(RETRY_BACKOFFS_SECONDS[attempt])
        raise AssertionError("Unreachable")

    async def _request(self, params: dict[str, str]) -> GeocodingResult:
        try:
            response = await self._client.get(
                GEOCODING_URL, params=params, follow_redirects=False,
                timeout=DEFAULT_TIMEOUT_SECONDS,
            )
        except httpx.TimeoutException:
            raise GeocodingTimeoutError("Geocoding request timed out") from None
        except httpx.RequestError:
            raise GeocodingServiceError("Geocoding transport failed") from None

        code = response.status_code
        if code in (401, 403):
            raise GeocodingAccessError("Geocoding access denied; check API enablement and key restrictions")
        if code == 429:
            raise GeocodingRateLimitError("Geocoding quota or rate limit exceeded")
        if code in (408, 504):
            raise GeocodingTimeoutError("Geocoding upstream request timed out")
        if code >= 500:
            raise GeocodingServiceError("Geocoding upstream service failed")
        if code == 400:
            raise GeocodingInvalidRequestError("Geocoding rejected the request")
        if code != 200:
            raise GeocodingResponseError("Geocoding returned an unexpected HTTP status")
        try:
            payload = response.json()
        except (ValueError, UnicodeError):
            raise GeocodingResponseError("Geocoding returned invalid JSON") from None
        if not isinstance(payload, dict):
            raise GeocodingResponseError("Geocoding response must be an object")
        status = payload.get("status")
        if not isinstance(status, str):
            raise GeocodingResponseError("Geocoding response has no valid status")
        if status == "REQUEST_DENIED":
            raise GeocodingAccessError("Geocoding access denied; check API enablement and key restrictions")
        if status == "OVER_DAILY_LIMIT":
            raise GeocodingAccessError("Geocoding daily allowance or billing configuration prevents access")
        if status == "OVER_QUERY_LIMIT":
            raise GeocodingRateLimitError("Geocoding quota or rate limit exceeded")
        if status == "INVALID_REQUEST":
            raise GeocodingInvalidRequestError("Geocoding rejected the request")
        if status == "UNKNOWN_ERROR":
            raise GeocodingServiceError("Geocoding upstream service failed")
        if status not in ("OK", "ZERO_RESULTS"):
            raise GeocodingResponseError("Geocoding returned an unsupported API status")
        results = payload.get("results")
        if not isinstance(results, list) or (status == "OK" and not results) or (status == "ZERO_RESULTS" and results):
            raise GeocodingResponseError("Geocoding results contradict the response status")
        candidates = []
        for raw in results:
            try:
                item = _ProviderCandidate.model_validate(raw)
            except ValidationError:
                raise GeocodingResponseError("Geocoding candidate has invalid or missing fields") from None
            candidates.append(GeocodingCandidate(
                latitude=item.geometry.location.lat,
                longitude=item.geometry.location.lng,
                formatted_address=item.formatted_address,
                place_id=item.place_id,
                location_type=item.geometry.location_type,
                partial_match=item.partial_match,
                address_components=tuple(item.address_components),
                types=tuple(item.types),
            ))
        return GeocodingResult(status=status, candidates=tuple(candidates))

    async def aclose(self) -> None:
        await self._client.aclose()
