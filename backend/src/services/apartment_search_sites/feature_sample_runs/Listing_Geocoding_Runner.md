# Live listing geocoding preview

This runner accepts real, already collected listing page text from a local JSON file,
extracts addresses using the production parser, and calls the live Google Geocoding API
using `backend/.env` and `GOOGLE_MAPS_API`. It uses the production `ListingGeocoder` and
wrapper, including ten concurrent calls and a 90-second total enrichment deadline.

Live mode performs **no database reads or writes**, starts no task, and requires no running
backend server, Node, browser or Supabase connection. It prints the enriched queue and
writes only a local JSON report. It does not fetch listing pages itself; supply the page
captures you already received.

## Run locally

A ready-to-run export is saved locally at `.tmp/geocoding/received-listings.json` at
repository root. It contains eight real collected entries with their original queue
identities; six addresses pass extraction. Preparing it used a read-only query and did
not modify the source task. You can replace it with another real received JSON export.
From `backend`, run:

```powershell
.\.venv\Scripts\python.exe -m src.services.apartment_search_sites.feature_sample_runs.listing_geocoding_sample_run --live --input ..\.tmp\geocoding\received-listings.json
```

Live is the default mode; `--live` makes the intent explicit. `--input` is mandatory:
live mode never substitutes synthetic listings if the input is missing.
The runner loads the existing backend Settings, so required settings in `backend/.env`
must be valid. Geocoding API access must be enabled for the configured Google key.

To choose the report location:

```powershell
.\.venv\Scripts\python.exe -m src.services.apartment_search_sites.feature_sample_runs.listing_geocoding_sample_run --live --input ..\.tmp\geocoding\received-listings.json --output ..\.tmp\geocoding\my-listing-preview.json
```

## Accepted input

- An object containing the existing `queue_content` and `data_content` fields. Other task
  row fields are ignored. A one-row JSON export array around that object is also accepted.
- A raw final data-save object, `{ "kind": "data", "listings": [...] }`.

Listing captures must satisfy the existing DataSave schema: URL, timezone-aware capture
time, capture status and, for successes, readable text plus PNG screenshot. Failed captures
retain their reason. The input file is never rewritten or uploaded to a database. Only
extracted address strings are sent to Google, not page text or screenshots.

When `queue_content` is supplied, queue URL coverage must exactly match data URLs before
any API call. Original URL, ss_id, order and queue metadata are retained. Prior backend-owned
enrichment fields in an exported queue are recomputed for the preview. If only data is
supplied, preview-only ss_id values are generated and logs explicitly say `sample_ss_ids`.
Supply the real queue if you want to inspect the original screenshot/listing association.

## Output and behavior

The terminal prints one JSON record per queue entry with `event: listing_geocoding_result`:
`url`, `ss_id`, `address`, `latitude`, `longitude`, `partial_match`, `geocoding_status`.
Records appear in the original queue order, followed by status counts and the report path.

The local report defaults to `.tmp/geocoding/listing-live-result.json` at repository root.
Its `queue_content.entries` contains the complete enriched queue objects. Raw captures and
screenshots are omitted from this output. `database_writes` is false and `raw_data_unchanged`
is true. This is an in-memory preview of the URL merge performed by the production save RPC;
the runner does not call the route, coordinator, store or RPC in live mode.

The first Google candidate supplies coordinates, including partial matches. `partial_match`
is true/false when supplied by Google and null when Google omits it. Missing addresses,
empty results, API failures and deadlines leave null coordinates with `no_address`,
`no_results`, `error` or `timeout`; failed captures use `capture_failed`. Every listing
remains in the queue. An omitted house number does not prevent address extraction.

The same bounded wrapper retries as production are enabled, up to three HTTP attempts
per address; the total deadline also includes waiting and retries. No replay or intentional
coordinate-change calls are made in live mode. Each invocation performs a fresh lookup
for each extractable successful capture. HTTP transport logging is suppressed so the
Google API key in request query parameters is not printed.

Exit codes: 0 means the preview completed without API error/timeout (nulls from no address
or no results are valid); 1 means results were still printed/saved but include error/timeout;
2 means invalid input/configuration or inability to save the local output.

## Deterministic regression checks

The live wiring tests use mocked HTTP responses and explicitly forbid task/store creation
and subprocess/database access. From `backend`:

```powershell
.\.venv\Scripts\python.exe -m pytest tests/services/apartment_search_sites/test_listing_geocoding_runner.py tests/services/apartment_search_sites/test_listing_geocoding.py tests/services/apartment_search_sites/test_geocoding.py -q
```

The earlier mocked-Google/embedded-PostgreSQL regression is retained only behind the
explicit `--offline-db` flag. That mode uses synthetic listings if --input is absent,
creates a disposable embedded database, and checks save/replay/conflict behavior. It never
calls live Google or the hosted database:

```powershell
.\.venv\Scripts\python.exe -m src.services.apartment_search_sites.feature_sample_runs.listing_geocoding_sample_run --offline-db
```

Only that explicit regression mode needs Node and the existing local PGlite installation
under `.tmp/queue-sql-tools/node_modules/@electric-sql/pglite`. Its report remains
`.tmp/geocoding/listing-save-result.json`. The production database migration was already
applied separately; live preview requires no migration or database access.
