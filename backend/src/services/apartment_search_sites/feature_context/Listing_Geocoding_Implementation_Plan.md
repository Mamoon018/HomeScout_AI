# Listing queue geocoding implementation plan

Authorized scope: implement the companion iteration report and verify with a sample runner.
Use the existing API, controller, coordinator, store and SQL migration pattern.

## Contracts and ownership

| Component | Responsibility and interface | Dependencies / integration |
|---|---|---|
| Existing HTTP route/controller | Authenticate, validate raw CollectionSave and return existing SaveAcknowledgement. No geocoding decisions. | Calls coordinator; no request/response field changes. |
| Coordinator | Enforce size; preflight; await enrichment; await atomic save; retain existing analysis handoff. | Concrete injected ListingGeocoder and existing ApartmentTaskStore. |
| ListingGeocoder (new concrete service) | `enrich(DataSave)` returns one QueueGeocoding per URL; parse address, call wrapper, choose first candidate and convert typed provider errors to null status. Own shared semaphore and deadline. | Existing GoogleGeocodingAsyncClient; no SDK/auth/DB logic. |
| Existing wrapper | Own HTTP, provider validation/retries; return GeocodingResult. | Async httpx transport. No listing selection or persistence. |
| Store | `prepare_collection` and `save_collection(..., queue_geocoding=...)`; serialize backend-only enrichment beside content; validate ACK. | Existing async Supabase RPC. |
| Collection RPC | Validate owner/state/coverage, enrichment contract, and replay; match URL to authoritative queue entry; atomically update queue_content/data_content. | Existing task table and trigger. No external API waits. |
| main.py composition root | Construct shared wrapper/service, inject into coordinator, close wrapper at shutdown after coordinator. | Existing settings.google_maps_api. |

Existing output schema (no replacement needed): `GeocodingResult(status: str,
candidates: tuple[GeocodingCandidate, ...])`; candidate has `latitude: float`,
`longitude: float`, `partial_match: bool | None`, `formatted_address`, `place_id`,
`location_type`, `address_components`, and `types`. The wrapper maps Google geometry
lat/lng into named latitude/longitude and validates finite geographic ranges.

Backend-only QueueGeocoding fields: url, address (nullable), latitude (nullable),
longitude (nullable), partial_match (nullable boolean), geocoding_status. Statuses:
`available`, `no_address`, `no_results`, `error`, `timeout`, `capture_failed`.
Available requires address and both finite coordinates; other states require a null pair
and null partial_match. Missing Google partial_match remains null, not an invented false.
Use candidates[0] even when partial_match is true. Do not require a house number.

The RPC receives `{content: <original DataSave>, queue_geocoding: [...]}`.
It merges each result excluding its URL into the matching queue entry, preserving URL,
ss_id, ordering and queue completion evidence. Only queue_content receives new fields.
Client QueueEntry and CollectedListing remain unchanged and reject extra fields.

## Async map

The event loop (the thread scheduling waiting functions) runs the existing async route,
controller, coordinator, store and wrapper. Each function awaits its dependent child.

| Operation group | Dependency / placement / ordering | Shared state and blocking check |
|---|---|---|
| Validate and preflight | Raw input required; sequential await on event loop. DB is async native. | Read-only preflight transaction ends before HTTP waits; commit rechecks. |
| Extract bounded text | Each listing independent; short deterministic CPU work inline. | No blocking I/O; no worker/process serialization of screenshots. |
| Enrich listings | Each listing independent; up to ten workers gathered concurrently; each API call awaits a shared semaphore. | Workers return/write separate indexed results; merge after gather. One service-wide semaphore caps overlapping saves too. |
| Wrapper retries | Each retry depends on previous failure; sequential await, including async backoff. | Existing HTTP timeout/retry limits. No thread offload. |
| Total deadline | 90 seconds includes semaphore wait and retries. | Cancel and drain workers; unfinished address results become timeout/null. Request cancellation propagates and never causes an intentional save. |
| Persistence | Requires all enrichment outcomes; sequential await. | One transaction rechecks and merges by URL; no API call holds a row lock. |

Missing wrapper configuration becomes error/null for valid addresses. Parsing failures and
typed provider errors are nonfatal; unexpected programming exceptions are not swallowed.
Log status counts and task IDs, never full page text, images, addresses or credentials.

## Project structure and dependency flow

New service `services/apartment_search_sites/listing_geocoding.py` owns extraction/enrichment.
New contract stays in `schemas/apartment_collection.py`. New SQL migration is
`20261221010000_add_queue_geocoding.sql`. Tests stay under
`tests/services/apartment_search_sites/`; SQL checks follow `tests/queue_persistence_check.mjs`.
Runner and instructions stay under this feature's `feature_sample_runs/`.

Dependency flow: route/controller -> coordinator -> concrete enrichment service -> existing
wrapper; coordinator -> existing store -> RPC. Schema types are shared across service/store.
Frontend and extension transport types require no edits because backend-only enrichment
does not travel in client requests or ACKs. Existing consumers can later filter queue entries
for non-null latitude and longitude without changing this save contract.

## Abstraction guard

Only one new concrete service is introduced: listing extraction/selection/concurrency must
have an owner outside the HTTP adapter and database store. No new interface, repository,
provider abstraction, strategy, wrapper factory or generic framework is introduced.
The existing wrapper is injected so the lifespan owns and closes its network transport.
The shared semaphore enforces the named ten-call requirement across simultaneous saves.

## Implementation sequence

1. Define the backend-only enrichment contract; implement extraction and bounded service.
2. Add preflight/save payload handling to the store; wire coordinator and composition root.
3. Add a replacement RPC migration validating URL/status/coordinate contracts, merging
   queue fields atomically, accepting identical queue retries after enrichment, and comparing
   raw data plus enrichment for data replays. Preserve grants and lifecycle behavior.
4. Add meaningful parser/service/HTTP tests, actual SQL migration checks and a fixture runner.
5. Run feature regressions, SQL checks, and runner; record commands/results in verification.

## Verification acceptance

Cover six addresses plus a provider page; street without house number; None/malformed or
ambiguous text; first of multiple/partial candidates; zero results; provider errors; deadline;
max ten global calls; request cancellation; queue-only coordinates; URL/ss_id/order integrity;
atomic rollback on bad enrichment; owner/coverage/state rejection; identical replays;
changed coordinates preserving first commit; queue replay after enrichment; migration
reapplication preserving rows and grants; unchanged ACK/raw frontend request behavior.
Use local deterministic provider responses and embedded PostgreSQL. Hosted migration and
live Google execution remain separate from this credential-free verification.
