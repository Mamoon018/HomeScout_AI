"""Standalone Geocoding v3 review runner (no R2, browser, LLM or database calls).

From backend/: python -m src.services.apartment_search_sites.feature_sample_runs.geocoding_sample_run
Use --offline for synthetic responses with no network or credentials.
Live mode makes at most three HTTP requests, without retries or redirects.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
from dataclasses import asdict
from pathlib import Path

import httpx
from pydantic import ValidationError

from src.clients.google_geocoding import (
    GoogleGeocodingAsyncClient,
    create_geocoding_async_client,
)
from src.core.config import get_settings
from src.exceptions.geocoding import GeocodingClientError

DEFAULT_ADDRESS = "Romerberg 26, 60311 Frankfurt am Main, Germany"
OFFLINE_FIXTURE = Path(__file__).with_name("data") / "geocoding_offline_response.json"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--address", action="append", help="Address to resolve; repeat up to three times. Default: Frankfurt city hall.")
    parser.add_argument("--country", help="Optional two-letter country filter, e.g. DE")
    parser.add_argument("--language", default="en", help="Response language (default: en)")
    parser.add_argument("--offline", action="store_true", help="Use explicitly synthetic fixtures; no API calls or credentials")
    parser.add_argument("--output", type=Path, help="Also save the printed report as UTF-8 JSON")
    return parser


async def run_sample(args: argparse.Namespace) -> tuple[dict, int]:
    addresses = args.address or [DEFAULT_ADDRESS]
    if not 1 <= len(addresses) <= 3:
        raise ValueError("Provide at most three addresses; no requests were sent")
    # Validate all inputs before creating a live transport or sending any request.
    if any(not value.strip() for value in addresses):
        raise ValueError("Addresses must not be blank; no requests were sent")
    if args.country is not None and (len(args.country) != 2 or not args.country.isascii() or not args.country.isalpha()):
        raise ValueError("Country must be a two-letter code; no requests were sent")
    if not args.language.strip():
        raise ValueError("Language must not be blank; no requests were sent")
    if args.offline:
        fixture = json.loads(OFFLINE_FIXTURE.read_text(encoding="utf-8"))
        def respond(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, json=fixture)
        client = GoogleGeocodingAsyncClient(
            httpx.AsyncClient(transport=httpx.MockTransport(respond)),
            api_key="offline-placeholder", max_attempts=1,
        )
    else:
        client = create_geocoding_async_client(get_settings(), max_attempts=1)

    report = {"mode": "OFFLINE - SYNTHETIC FIXTURE" if args.offline else "LIVE - Google Geocoding v3",
              "request_limit": 3, "retries_enabled": False, "lookups": []}
    failed = False
    try:
        for index, address in enumerate(addresses, 1):
            print(f"\n[{index}/{len(addresses)}] Address: {address}", flush=True)
            entry = {"input_address": address}
            try:
                result = await client.geocode_address(address, country=args.country, language=args.language)
                entry.update(status=result.status, candidates=[])
                print(f"  Status: {result.status} | Candidates: {len(result.candidates)}", flush=True)
                for number, candidate in enumerate(result.candidates, 1):
                    item = asdict(candidate)
                    item["address_components"] = [component.model_dump() for component in candidate.address_components]
                    entry["candidates"].append(item)
                    print(f"  Candidate {number}: {candidate.formatted_address}", flush=True)
                    print(f"    Latitude: {candidate.latitude:.7f} | Longitude: {candidate.longitude:.7f}", flush=True)
                    print(f"    Precision: {candidate.location_type} | Partial match: {candidate.partial_match if candidate.partial_match is not None else 'not supplied'}", flush=True)
                    print(f"    Place ID: {candidate.place_id}", flush=True)
                if not result.candidates:
                    print("  No matching location returned.", flush=True)
            except GeocodingClientError as exc:
                failed = True
                entry.update(status="ERROR", error_type=type(exc).__name__, error=str(exc))
                print(f"  ERROR [{type(exc).__name__}]: {exc}", flush=True)
            report["lookups"].append(entry)
    finally:
        await client.aclose()
    return report, 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    # v3 puts the credential in the query string; never print HTTP transport logs.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.CRITICAL)
    print("=" * 72, flush=True)
    print("GEOCODING v3 | " + ("OFFLINE SYNTHETIC DATA" if args.offline else "LIVE GOOGLE API"), flush=True)
    print("Maximum 3 requests; retries and redirects disabled. No workflow integration.", flush=True)
    try:
        report, exit_code = asyncio.run(run_sample(args))
    except ValidationError:
        print("SETUP ERROR: Backend Settings could not load. Check backend/.env required settings; no requests were sent.", flush=True)
        return 2
    except (ValueError, GeocodingClientError, OSError):
        print("SETUP ERROR: Check addresses (maximum 3), country, language, credentials and fixture availability. No live lookup was started.", flush=True)
        return 2
    print("\n" + "=" * 72 + "\nFULL RESULT JSON", flush=True)
    text = json.dumps(report, indent=2, ensure_ascii=False)
    print(text, flush=True)
    if args.output:
        try:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(text + "\n", encoding="utf-8")
        except OSError:
            print("OUTPUT ERROR: Could not write report; full result is printed above.", flush=True)
            return 2
        print(f"\nReport saved: {args.output.resolve()}", flush=True)
    print("\nClient closed. " + ("Completed with lookup errors." if exit_code else "Completed."), flush=True)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
