# Listing save: before and proposed after geocoding

Scope: receiving collected listing data, handling it in the backend, and persisting it. The left column describes the pre-geocoding baseline; the right records the original proposal. The user subsequently chose queue-only enrichment, first-candidate selection and nullable failures. The finalized flow and implemented contracts are in [the iteration report](Listing_Geocoding_Iteration_Report.md) and [implementation plan](Listing_Geocoding_Implementation_Plan.md). Queue discovery and downstream analysis remain outside this trace.

```text
BEFORE: CURRENT IMPLEMENTATION                           AFTER: PROPOSED GEOCODING INTEGRATION
+----------------------------------------------------+  +----------------------------------------------------+
| FRONTEND / EXTENSION                               |  | FRONTEND / EXTENSION                               |
| in: collected listing outcomes                     |  | in: collected listing outcomes                     |
| out: {kind: "data", listings: [...]}                |  | out: {kind: "data", listings: [...]}                |
| Each success: URL, captured_at, text, screenshot    |  | Raw capture remains the input to enrichment        |
| Each failure: URL, captured_at, reason              |  | Capture failures remain recorded as failures       |
+----------------------------------------------------+  +----------------------------------------------------+
                         |                                                       |
                         v                                                       v
+----------------------------------------------------+  +----------------------------------------------------+
| API ROUTE + REQUEST DEPENDENCIES                    |  | API ROUTE + REQUEST DEPENDENCIES                    |
| POST /api/apartment-search/tasks/{task_id}/save      |  | POST /api/apartment-search/tasks/{task_id}/save      |
| authenticate user; validate CollectionSave body     |  | authenticate user; validate CollectionSave body     |
| in: HTTP body -> out: typed DataSave + user         |  | in: HTTP body -> out: typed DataSave + user         |
| Invalid requests stop before coordinator handling  |  | Invalid requests stop before coordinator handling  |
+----------------------------------------------------+  +----------------------------------------------------+
                         |                                                       |
                         v                                                       v
+----------------------------------------------------+  +----------------------------------------------------+
| CONTROLLER: save_collection()                      |  | CONTROLLER: save_collection()                      |
| Set logging context; delegate to coordinator       |  | Set logging context; delegate to coordinator       |
| No address extraction or geocoding                 |  | Enrichment belongs in the service layer below      |
+----------------------------------------------------+  +----------------------------------------------------+
                         |                                                       |
                         v                                                       v
+----------------------------------------------------+  +----------------------------------------------------+
| COORDINATOR: save_collection()                     |  | COORDINATOR: save_collection()                     |
| Log receipt and check 64 MiB payload limit         |  | Log receipt and check input payload limit          |
| in: validated raw capture payload                  |  | Preflight ownership, task state and queue coverage |
| out: same payload passed to store                  |  | before paid geocoding; DB must recheck at commit    |
+----------------------------------------------------+  +----------------------------------------------------+
                         |                                                       |
                         |                                                       v
                         |                              +----------------------------------------------------+
                         |                              | NEW: ADDRESS EXTRACTION / VALIDATION               |
                         |                              | For each successful capture, extract address       |
                         |                              | from its text; retain source text and screenshot   |
                         |                              | out: address + available locality/country context  |
                         |                              | Missing/incomplete address -> unresolved policy    |
                         |                              +----------------------------------------------------+
                         |                                                       |
                         |                                                       v
                         |                              +----------------------------------------------------+
                         |                              | NEW: GEOCODING WRAPPER CALL                        |
                         |                              | await client.geocode_address(address, country=...) |
                         |                              | out: GeocodingResult(status, candidates)           |
                         |                              | Wrapper handles bounded transient retries          |
                         |                              | Empty results / API errors -> unresolved policy    |
                         |                              +----------------------------------------------------+
                         |                                                       |
                         |                                                       v
                         |                              +----------------------------------------------------+
                         |                              | NEW: MATCH ACCEPTANCE + LISTING ENRICHMENT          |
                         |                              | Caller evaluates candidates and partial matches    |
                         |                              | Accepted -> add address, latitude, longitude       |
                         |                              | Ambiguous -> unresolved policy; do not guess       |
                         |                              | Preserve URL, capture outcome and raw evidence     |
                         |                              | out: typed enriched listing payload               |
                         |                              | Recheck serialized size after enrichment           |
                         |                              +----------------------------------------------------+
                         |                                                       |
                         v                                                       v
+----------------------------------------------------+  +----------------------------------------------------+
| STORE: ApartmentTaskStore.save_collection()        |  | STORE: ApartmentTaskStore.save_collection()        |
| Serialize request.model_dump(mode="json")          |  | Serialize enriched persistence model              |
| RPC: apartment_collection_operation("save", ...)   |  | RPC: apartment_collection_operation("save", ...)   |
| in/out: raw evidence payload -> DB request         |  | in/out: evidence + enrichment -> DB request        |
+----------------------------------------------------+  +----------------------------------------------------+
                         |                                                       |
                         v                                                       v
+----------------------------------------------------+  +----------------------------------------------------+
| DATABASE RPC: CHECK + COMMIT                       |  | DATABASE RPC: CHECK + COMMIT                       |
| Check ownership, lifecycle and queue coverage      |  | Recheck ownership, lifecycle and queue coverage    |
| Exact saved content replay -> acknowledge          |  | Preserve idempotency across raw-input replays      |
| Different saved content -> data_conflict           |  | Validate enrichment contract and accepted coords   |
| Persist payload to task.data_content (JSONB)       |  | Persist enriched payload to data_content (JSONB)   |
| No structured address or coordinates in schema     |  | Listing objects now include accepted coordinates   |
+----------------------------------------------------+  +----------------------------------------------------+
                         |                                                       |
                         v                                                       v
+----------------------------------------------------+  +----------------------------------------------------+
| out: SaveAcknowledgement                          |  | out: SaveAcknowledgement                          |
| Store -> coordinator -> controller -> HTTP         |  | Store -> coordinator -> controller -> HTTP         |
| Acknowledgement follows successful persistence     |  | Acknowledgement follows successful persistence     |
+----------------------------------------------------+  +----------------------------------------------------+
```

## Decisions resolved for implementation

- **Address extraction:** use deterministic extraction between standalone `Adresse` and `Verfügbarkeit` headings, validate postcode/city, accept missing house numbers, and return no address for uncertain blocks. Match each result to its listing by exact URL.
- **Unresolved policy:** accept all capture outcomes; persist null coordinate pairs with an explicit status for unresolved geocoding. Consumers can later filter entries with both coordinates present.
- **Match acceptance:** use the first candidate, including partial matches, and store `partial_match`; empty candidates leave coordinates null.
- **Replay consistency:** retain the first commit; identical raw content and enrichment replay successfully, while different coordinates or other enrichment return `data_conflict`. No new fingerprint or address cache is introduced.
- **Persistence contract:** persist enrichment only inside `queue_content.entries`, preserving URL/ss_id. The final data-save transaction also saves raw `data_content` unchanged. The diagram above's original data_content-enrichment proposal is superseded.
- **Work bounds:** share ten simultaneous API permits across saves in one backend process. Apply a 90-second total enrichment deadline, cancel/drain unfinished calls, and record timeout/null. Geocode before opening the commit transaction.

## Code anchors

- Entry and validation: `backend/src/app/api/routes/apartment_search_sites.py`, `backend/src/schemas/apartment_collection.py`.
- HTTP projection: `backend/src/app/api/controllers/apartment_search_sites.py`.
- Implemented orchestration insertion point: `ApartmentSearchCoordinator.save_collection()` in `backend/src/services/apartment_search_sites/task_coordinator.py`, before `_store.save_collection()`.
- Persistence: `backend/src/services/apartment_search_sites/task_store.py`, `backend/supabase/migrations/20261221010000_add_queue_geocoding.sql`.
- Existing standalone wrapper: `backend/src/clients/google_geocoding.py`.

Verification is recorded in [Listing_Geocoding_Verification.md](Listing_Geocoding_Verification.md).
