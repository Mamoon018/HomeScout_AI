# Listing geocoding iteration report

## 1. Confirmation

Inputs read: old specification `apartment_sites.md` (S); old plan
`Task_Management_Lifecycle_Implementation_Plan.md` (T, sections 1 and 2);
`WebSocket_UI_Agent_Action_Implementation_Plan.md` (W, section 1);
the implemented contract in `Queue_Discovery_End_to_End_Iteration_Report.md`
(Q, sections 10 and 11); and the user's six decisions and queue-only requirement
(N). Current source and migrations reconcile the plans with the actual build.
The earlier `Listing_Geocoding_Before_After_Traceflow.md` is a proposal, not built behavior.
New files and existing files absent from T/W are marked (illustrative).
Result: 3 ADD, 2 MODIFY, 0 REMOVE, 0 unresolved DECISION-GATED points.
The user explicitly authorized both implementation and verification after this report;
the separate implementation plan therefore proceeds without a further approval pause.

## 2. Current flow and change locations

```text
POST /api/apartment-search/tasks/{task_id}/save
├─ Authenticate and validate CollectionSave
├─ Controller delegates to coordinator
├─ Coordinator checks payload size                    ◄── A1, A2
├─ Store calls collection RPC                         ◄── M1
│  ├─ queue: save URL and ss_id entries                ◄── M2
│  └─ data: validate coverage and save raw outcomes    ◄── M1, M2
└─ Return existing SaveAcknowledgement                ◄── A3
```

| ID | Class | Summary |
|---|---|---|
| A1 | ADD | Deterministic address extraction attached to each source URL |
| A2 | ADD | Bounded async geocoding using first candidate, nullable failures |
| A3 | ADD | Runner and checks for received data through queue persistence |
| M1 | MODIFY | Preflight and atomic raw-data/queue-enrichment save |
| M2 | MODIFY | Typed queue enrichment and database validation/replay checks |

## 3. ADD

### A1: Address extraction with listing identity

| Artifact | Change |
|---|---|
| `listing_geocoding.py` (illustrative) | add: extract only the Adresse/Verfügbarkeit block, returning no address for invalid or ambiguous text; retain the exact listing URL. |
| `test_listing_geocoding.py` (illustrative) | add: missing text, provider pages, whitespace, postcode, multiple blocks and absent-house-number cases. |

BEFORE
```text
Coordinator.save_collection
└─ Forward raw text to store
```
AFTER
```text
Coordinator.save_collection
├─ Extract address from each successful capture       ◄── NEW
│  ├─ Valid address ──► URL-bound enrichment input     ◄── NEW
│  └─ Missing/uncertain ──► no_address, null coords     ◄── NEW
└─ Forward raw text to store
```
Behaviour change: address extraction uses no LLM and never detaches a result from its URL.

### A2: Bounded optional-coordinate geocoding

| Artifact | Change |
|---|---|
| `listing_geocoding.py` (illustrative) | add: async calls with ten shared permits, total deadline and first-candidate selection. |
| `task_coordinator.py` (T section 1) | modify: await enrichment before persistence. |
| `main.py` (T section 1) | modify: compose and close the shared wrapper and inject the concrete enrichment service. |
| `google_geocoding.py` (illustrative, existing) | check only: its frozen GeocodingResult/GeocodingCandidate contracts already expose all needed fields. |

BEFORE
```text
Coordinator.save_collection
└─ Await store save
```
AFTER
```text
Coordinator.save_collection
├─ Await bounded listing geocoding                    ◄── NEW
│  ├─ Candidates ──► first latitude/longitude           ◄── NEW
│  │  └─ Retain partial_match, including true          ◄── NEW
│  └─ No address/result/error/deadline ──► null pair   ◄── NEW
└─ Await store save
```
Behaviour change: independent API waits overlap; missing coordinates do not reject other listings.

### A3: Sample-run verification

| Artifact | Change |
|---|---|
| `feature_sample_runs/listing_geocoding_sample_run.py` (illustrative) | add: drive the authenticated save route with received listing fixtures and the real wrapper against deterministic provider responses. |
| `test_listing_geocoding.py`, `check_listing_geocoding.mjs` (illustrative) | add: service/HTTP checks and execution of actual SQL migrations, including replay conflicts. |

BEFORE
```text
Existing collection verification
└─ Validate raw queue/data saves
```
AFTER
```text
Collection verification
├─ Validate raw queue/data saves
└─ Run received-data enrichment sample                ◄── NEW
   ├─ Assert URL association and queue-only coords    ◄── NEW
   └─ Assert nulls, bounded calls and DB conflicts     ◄── NEW
```
Behaviour change: verification covers the new ingestion boundary without requiring paid API calls.

## 4. MODIFY

### M1: Preflight and atomic save

| Artifact | Change |
|---|---|
| `task_store.py` (T section 1) | modify: preflight owner/state/coverage before API calls; send URL-bound enrichment beside raw content in the existing RPC payload. |
| `task_coordinator.py` (T section 1) | modify: order preflight, enrichment, size check and commit. |
| `20261221010000_add_queue_geocoding.sql` (illustrative) | add: replace the collection RPC; merge enrichment into existing queue entries and commit with raw data in one transaction. |

BEFORE
```text
Data save
└─ RPC locks task, checks ownership/coverage, saves data_content
```
AFTER
```text
Data save
├─ Preflight ownership/state/coverage                 ◄── NEW
├─ Await external geocoding outside DB transaction    ◄── NEW
└─ RPC rechecks and locks task                        ◄── CHANGED
   ├─ Save original data_content                     ◄── CHANGED
   └─ Merge enrichment into queue_content entries     ◄── NEW
```
Behaviour change: data and queue enrichment commit together; cancellation during geocoding is rechecked.

### M2: Queue-only enrichment contract and replay

| Artifact | Change |
|---|---|
| `schemas/apartment_collection.py` (illustrative; Q section 11) | add: a backend-only URL-bound enrichment contract with nullable coordinates, address, geocoding_status and partial_match. |
| New collection migration (illustrative) | modify: validate paired/ranged coordinates and complete URL coverage; preserve ss_id and entry order. |
| `test_queue_collection.py` (illustrative) | modify: test doubles support preflight and enrichment arguments. |
| Frontend/extension request and ACK types (W section 1; Q section 11) | check only: transport remains unchanged; backend-owned fields are not client inputs. |

BEFORE
```text
Collection RPC
├─ Queue replay compares saved queue with request
└─ Data replay compares saved raw content
```
AFTER
```text
Collection RPC
├─ Queue replay compares original identity fields     ◄── CHANGED
└─ Data replay compares raw content and enrichment    ◄── CHANGED
   ├─ Identical ──► existing ACK, no write            ◄── CHANGED
   └─ Different ──► data_conflict, retain first save  ◄── CHANGED
```
Behaviour change: initial queue retries still work after server enrichment; changed coordinates conflict.

## 5. REMOVE

None. Earlier proposed data_content coordinates and raw-input fingerprinting were never built
and are superseded by explicit user decisions, not removed code.

## 6. DECISION-GATED

None. The user explicitly chooses first candidate including partial matches and first-save wins.

## 7. Unchanged

Authentication, task/URL/ss_id identity, queue-before-collection ACK, exact URL coverage,
raw text/screenshots, capture outcomes, existing ACK fields, route/controller responsibilities,
analysis after commit, frontend behavior, and metadata removal remain unchanged.

## 8. Combined resulting flow

```text
POST /api/apartment-search/tasks/{task_id}/save
├─ Authenticate and validate existing client contract
├─ queue ──► save original queue and return ACK
└─ data
   ├─ Preflight owner/state/coverage                  ◄── M1
   ├─ Extract address per listing URL                ◄── A1
   ├─ Geocode with ten shared permits and deadline   ◄── A2
   ├─ Validate nullable enrichment model             ◄── M2
   ├─ Atomic RPC recheck and commit                  ◄── M1
   │  ├─ Keep original data_content
   │  └─ Enrich queue entries by exact URL           ◄── M2
   └─ Return existing ACK; verify through runner      ◄── A3
```

## 9. Flags and resolved implementation values

F1: Queue entries exist before scraped text. Enrich them during the final data save;
do not geocode during initial discovery or add coordinates to data_content.
F2 (inferred): use a 90-second enrichment deadline, below the existing extension
180-second HTTP limit. Deadline exhaustion records timeout for unfinished addresses.
F3 (inferred): normalize CR/LF and nonbreaking spaces; require exactly one heading pair,
two to four nonempty lines, postcode/city on the last line, and at most 1,000 characters.
Uncertain layouts return no_address. This is intentionally specific to the supplied layout.
F4: Retry geocoding on later final saves. Changed enrichment, including status, conflicts
with the first commit. This is the explicitly accepted MVP behavior, not transparent recovery.
F5: Existing completed tasks are not backfilled. A legacy data replay with no enrichment
returns data_conflict instead of modifying immutable completed rows.
F6: No hosted migration is applied by writing this report or running local fixtures.
