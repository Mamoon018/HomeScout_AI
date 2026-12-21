# Listing queue geocoding verification

Verified locally on 2026-12-21. Implementation complete. After explicit user authorization,
the hosted migration was also applied and verified on 2026-12-21, as recorded below.

## Resulting behavior

The existing final data-save endpoint now performs an owner/state/coverage preflight,
extracts each address deterministically, awaits geocoding with ten shared permits per
backend process and a 90-second total enrichment deadline, and commits raw data plus
queue enrichment atomically. URL matching preserves authoritative queue `ss_id` and order.
Only `queue_content.entries` receives address, latitude, longitude, partial_match and
geocoding_status; original `data_content` is preserved. First candidate wins, including
partial matches. Missing/failed geocoding leaves null coordinate pairs without rejecting
other outcomes. Changed coordinates on a replay return 409 and preserve the first save.

The wrapper already had typed GeocodingResult/GeocodingCandidate output; no replacement
schema or provider layer was introduced. The new QueueGeocoding contract validates the
backend persistence shape. Frontend/extension request and ACK types are unchanged;
existing extension and nginx save timeouts are 180 seconds.

## Commands and observed results

Run the Python commands from `backend`:

```powershell
.\.venv\Scripts\python.exe -m pytest tests/services/apartment_search_sites/test_listing_geocoding.py tests/services/apartment_search_sites/test_geocoding.py -q
```

**83 passed.** Covers extraction uncertainties, None/provider pages, whitespace and postcode
validation, street without house number, multiple candidate/partial-match output, provider
errors and zero results, ten global calls across concurrent saves, deadline cancellation
and worker draining, request cancellation preventing commit, owner/coverage preflight
rejection before paid calls, unchanged HTTP body/ACKs, and lifespan client injection/close.

Run from repository root:

```powershell
node backend/tests/check_listing_geocoding.mjs
```

**55 checks passed against actual embedded PostgreSQL.** Executes the migration and RPC;
checks identity/order mapping with reversed enrichment, null outcomes, invalid fields,
range/type/pair validation, no writes on rejected payloads, simultaneous replay/conflict
behavior, queue retries after enrichment, completed-task replay without mutation, legacy
data remaining unchanged, cancellation between preflight/commit, empty queues, function
grants, and migration reapplication preserving committed rows.

Run the sample from `backend`:

```powershell
.\.venv\Scripts\python.exe -m src.services.apartment_search_sites.feature_sample_runs.listing_geocoding_sample_run --offline-db
```

**Passed after final code changes.** The fixture feeds seven listing outcomes through the
real HTTP route/controller/coordinator, existing Google wrapper, real store and collection
RPC in embedded PostgreSQL. Only the authenticated-user dependency and provider HTTP
responses are fixtures. Observed: six coordinate pairs, one null pair, first-candidate
partial matches retained, unchanged raw data, queue-only enrichment, identical data/queue
replays accepted, and changed-coordinate replay rejected with `409 data_conflict`.
The saved row was unchanged by replays and rejection.

Output: repository-root `.tmp/geocoding/listing-save-result.json`. The output contains
persisted queue entries and summary assertions, excluding raw text/screenshots.
See [runner instructions](../feature_sample_runs/Listing_Geocoding_Runner.md) for running
your own received JSON fixture.

```powershell
.\.venv\Scripts\python.exe -m pytest tests/services/apartment_search_sites -q
```

**278 passed, 1 failed.** The remaining failure is
`test_queue_collection.py::test_phase_prompt_examples_match_the_executable_schema`:
the existing uncommitted UI-agent prompt example includes `filter_updates`, but
UIActionMessage rejects that extra field. Neither the prompt nor action schema was changed
by this geocoding implementation. The failing test does not call geocoding. The same
failure occurred in the initial focused collection regression run. It remains visible
instead of changing unrelated in-progress UI-agent work.

Scoped `git diff --check` passed for the modified application/store/schema/coordinator
and collection regression test files. Python compile checks passed for the new service,
sample runner and modified composition root.

## Rollout and limits

Apply `backend/supabase/migrations/20261221010000_add_queue_geocoding.sql` through the
normal migration workflow before running the updated backend against the hosted DB.
It replaces the RPC, preserves existing tables/columns/rows/grants, and performs no backfill.
Deploy migration and backend together: old backends do not send the new enrichment payload
and cannot finalize data saves against the new RPC. Existing queue/data HTTP clients need
no upgrade because enrichment is backend-owned.

No live Google request or hosted database write was performed by the original implementation verification.
Fixture coordinates validate data flow, not geographic correctness. Extraction supports
the supplied Adresse/Verfügbarkeit layout and records no_address for uncertain layouts.
Ten concurrent requests is a per-process cap; multiple backend processes each have their
own permits. A 90-second deadline can leave some of a large batch unresolved; those
outcomes are saved with timeout/null as requested. Re-geocoding on retries can produce
data_conflict if enrichment differs, which is the explicitly accepted MVP behavior.

## Hosted migration deployment (2026-12-21)

After the user explicitly requested applying the prepared migration, Supabase CLI applied
only `20261221010000_add_queue_geocoding.sql` to the linked HomeScout_AI production
project (`nsweeeqsynszfbgvzzyh`). The dry run confirmed exactly one pending migration;
vault updates were disabled, and no seeds or custom role files were applied.

Read-only checks before and after deployment verified:

- Migration history records `20261221010000`; a subsequent dry run reports up to date.
- The deployed function body exactly matches the local migration, after newline normalization.
- All 33 task rows are unchanged, including their contents and timestamps, as confirmed by
  aggregate full-row integrity signatures. There were zero active tasks at deployment.
- Execution remains granted to service_role and denied to anon/authenticated.
- SECURITY INVOKER, search_path, three-second lock timeout and eight-second statement
  timeout remain unchanged.

No task operation, backfill, geocoding request or other application workflow was triggered.
This action deployed the database migration; it did not deploy or restart backend code.
Artifacts: `.tmp/queue-geocoding-deployment/before.json`, `after.json`, `inspect.sql`,
and `verification.json` at repository root.

## Live preview runner follow-up

The user subsequently requested real listing input and live Google calls without any
database write. The runner now defaults to that preview path and requires --input.
It validates real DataSave/queue exports, uses the production extraction/enrichment service
and live wrapper factory, then merges results into a copy of the queue by exact URL.
It prints all requested enrichment fields per entry and saves the full queue to a local
report. Existing ss_id values and queue order survive when the input includes queue_content.
No task, server route, store, RPC or database subprocess is used in this path.
The earlier embedded database regression is now explicitly selected with --offline-db.

New tests exercise live-mode wiring with mocked HTTP and forbid task/store/subprocess
creation. They cover URL association, existing queue identities, full terminal/file output,
provider errors, zero results, nullable partial_match, input validation before API calls,
client cleanup and sanitized setup errors. The focused runner/service/wrapper suite
passed all 93 tests, using mocked HTTP. CLI help and scoped whitespace checks passed.

A read-only query exported one existing listing collection from the linked project to
`.tmp/geocoding/received-listings.json`. Validation confirmed eight listing outcomes,
eight original queue identities and six extractable addresses. No task record was changed.
The prepared file was validated without making Google calls; the live lookup starts when
the user executes the documented command. No successful live geocoding run is claimed here.
See the updated [runner instructions](../feature_sample_runs/Listing_Geocoding_Runner.md)
for the exact live command and input shape.
