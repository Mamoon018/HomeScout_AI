"""Deterministic address extraction and bounded enrichment of collected listing URLs."""

import asyncio
import re

from src.clients.google_geocoding import GoogleGeocodingAsyncClient
from src.exceptions.geocoding import GeocodingClientError, GeocodingTimeoutError
from src.schemas.apartment_collection import DataSave, QueueGeocoding

GEOCODING_CONCURRENCY = 10
GEOCODING_DEADLINE_SECONDS = 90.0
ADDRESS_BLOCK = re.compile(r"^[ \t]*Adresse[ \t]*\n(.*?)^[ \t]*Verfügbarkeit[ \t]*(?=\n|$)", re.M | re.S)
POSTCODE_LINE = re.compile(r"[0-9]{5}[ \t]+\S.*")


def extract_address(text: str | None) -> str | None:
    """Accept only one bounded address block in the supplied page layout."""
    if not isinstance(text, str) or not text:
        return None
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ")
    blocks = list(ADDRESS_BLOCK.finditer(normalized))
    if len(blocks) != 1:
        return None
    lines = [line.strip() for line in blocks[0].group(1).split("\n") if line.strip()]
    if not 2 <= len(lines) <= 4 or not POSTCODE_LINE.fullmatch(lines[-1]):
        return None
    # A nested start heading is ambiguous rather than part of a street address.
    if any(line in ("Adresse", "Verfügbarkeit") or POSTCODE_LINE.fullmatch(line) for line in lines[:-1]):
        return None
    address = ", ".join(lines)
    return address if len(address) <= 1000 else None


class ListingGeocoder:
    """One app-owned instance shares ten permits across all simultaneous saves."""

    def __init__(self, client: GoogleGeocodingAsyncClient | None, *,
                 deadline_seconds: float = GEOCODING_DEADLINE_SECONDS):
        if deadline_seconds <= 0:
            raise ValueError("Geocoding deadline must be positive")
        self._client = client
        self._semaphore = asyncio.Semaphore(GEOCODING_CONCURRENCY)
        self._deadline_seconds = deadline_seconds

    async def enrich(self, request: DataSave) -> list[QueueGeocoding]:
        results = []
        pending = []
        for listing in request.listings:
            address = extract_address(listing.text) if listing.status == "success" else None
            status = "capture_failed" if listing.status == "failure" else "no_address" if address is None else "timeout"
            results.append(QueueGeocoding(url=listing.url, address=address, geocoding_status=status))
            if address is not None:
                pending.append(len(results) - 1)

        cursor = 0

        async def worker():
            nonlocal cursor
            while cursor < len(pending):
                index = pending[cursor]
                cursor += 1
                entry = results[index]
                if self._client is None:
                    results[index] = entry.model_copy(update={"geocoding_status": "error"})
                    continue
                try:
                    async with self._semaphore:
                        response = await self._client.geocode_address(entry.address)
                except GeocodingTimeoutError:
                    results[index] = entry.model_copy(update={"geocoding_status": "timeout"})
                except GeocodingClientError:
                    results[index] = entry.model_copy(update={"geocoding_status": "error"})
                else:
                    if not response.candidates:
                        results[index] = entry.model_copy(update={"geocoding_status": "no_results"})
                    else:
                        candidate = response.candidates[0]
                        results[index] = QueueGeocoding(
                            url=entry.url, address=entry.address, geocoding_status="available",
                            latitude=candidate.latitude, longitude=candidate.longitude,
                            partial_match=candidate.partial_match,
                        )

        # Workers write disjoint result slots. The outer caller sees them only after drain.
        tasks = [asyncio.create_task(worker()) for _ in range(min(GEOCODING_CONCURRENCY, len(pending)))]
        try:
            async with asyncio.timeout(self._deadline_seconds):
                await asyncio.gather(*tasks)
        except TimeoutError:
            # Unfinished slots were initialized to timeout, including permit waiters.
            pass
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        return results
