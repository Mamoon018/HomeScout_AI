# Browser extension initiation implementation plan

2026-12-13 integration: committed capture records now feed the original
extension’s Flow-D/E/F WebSocket UI-action transport. Initiation HTTP contracts
and retry accounting remain separate. The action transport owns durable ACK,
binary resends, post-ACK resume, and task-scoped terminal cleanup. Capture
metadata retains the original execution context and indexed element identity.
See [WebSocket UI Agent Action implementation](WebSocket_UI_Agent_Action_Implementation_Plan.md).
The older “Flow E” below names initiation recovery, not binary message exchange.

2026-12-12 increment: the existing frontend now captures requirements and one selected site,
reserves a task with the idempotency key alone, and delivers inputs with its task-ID receipt.
The worker persists receipt inputs and a separate annotated screenshot/map record in IndexedDB.
The receipt triggers the `target_site_received` execution callback. See the
[extension README](../../../../../browser-extension/README.md#receipt-driven-target-site-capture)
for the implemented wire format, recovery behavior, build separation, and browser checks.
Earlier sections below describe the original full-input initiation increment.

Approved scope: capabilities 1–4 plus Flow E initiation recovery. Implemented 2026-12-08.
Source of truth: [finalized specification](Browser_Extension_Initiation_Process_Flow_Spec.md).
Operational setup: [extension README](../../../../../browser-extension/README.md).

## 1. File and module structure

| Module | Ownership |
| --- | --- |
| `browser-extension/manifest.json` | MV3 permissions, worker entry, stable public development identity |
| `browser-extension/src/serviceWorker.ts` | Trusted sender, dispatch, recovery, confirmation, receipts |
| `browser-extension/src/initiationLedger.ts` | Validated session records and one serialized writer |
| `browser-extension/src/taskCreationClient.ts` | Credentialed fixed-facade HTTP, refresh, timeouts |
| `frontend/vite.extension.config.ts`, `tsconfig.extension.json` | Packaged worker build and Chrome typing |
| `frontend/src/features/apartment-search/types/extensionProtocol.ts` | Closed browser envelopes and saved-record contract |
| Existing `types/task.ts` | Existing wire contracts plus optional adapter lifecycle hooks |
| `api/taskOutcomes.ts` | Existing status/body error semantics, extracted without frontend runtime |
| `api/browserExtensionAdapter.ts` | External port, correlated waiters, late outcomes, recovery, receipts |
| Existing controller/API/composition/controls | Session handoff, guarded adoption, deadlines, real/demo selection |
| Existing Vite/nginx proxy configuration | 180-second upstream allowance including refresh |
| Extension tests and existing controller/client tests | Deterministic failure and regression checks |
| `frontend/scripts/apartmentExtensionBrowserCheck.mjs` | Real packaged-browser sample and acceptance driver |
| `deep_search/feature_sample_runs/apartment_extension_initiation_sample_run.py` | Required seeded manual sample entry and isolated HTTP fixture |

### Build todos

- [x] T1: Contracts, manifest, build, normalization extraction, contract fixtures.
- [x] T2: Trusted external bridge and real adapter.
- [x] T3: Serialized session ledger and immutable accepted requests.
- [x] T4: Authenticated worker HTTP, refresh, attempt arbitration and accounting.
- [x] T5: Exact reference commit, guarded adoption, matching persisted receipts.
- [x] T6: Alarm recovery, bounded replay/redelivery, reconnect, suspension/exhaustion.
- [x] T7: Frontend composition, prepared sample, final deadlines, retry controls.
- [x] T8: Manual real-browser sample runner and diagnostic stage output.
- [x] T9: Final regression/build/mobile evidence recorded below.

No backend task implementation, route, database schema, prompt module, or LLM stage is added.

## 2. Contracts, blueprint, and runtime journey

### A. Feature map

```text
Apartment Search Sites
└─ Browser Task Execution: initiation capabilities 1–4
   ├─ C1 Existing authenticated endpoint harness
   ├─ C2 Trusted browser intake and current connection binding
   ├─ C3 Session ledger and single-flight reservation
   ├─ C4 Worker creation, bounded refresh, exact response validation
   ├─ C5 Save-before-relay confirmation and persisted receipt
   └─ C6 Alarm replay/redelivery and same-tab late adoption
```

These are function-owned workflows. No mechanism classes are introduced.

### B. Data contracts

| Contract | Fields / invariant | Mutability | Produced → consumed |
| --- | --- | --- | --- |
| `StartTaskRequest` | Existing UUID key, version-1 bounded input | Immutable accepted snapshot | Frontend → worker/backend |
| `TaskReference` | Existing UUID/state/nullable stage/exact six-digit UTC timestamp | Exact values retained | Backend → ledger/frontend |
| Browser envelope | Version 1, initiate/recover/received; closed fields, maximum 256 KiB | Immutable | Frontend → worker |
| Confirmation | Key and unchanged existing task outcome | Immutable | Worker → adapter/controller |
| Requester | Browser origin/tab/document/current port; no message identity claims | Runtime association | Runtime → worker |
| Initiation record | Intent, origin/tab, phase, reference, receipt, outcome, counters, due/status | Serialized replacement | Ledger → worker |

Phases are accepted/submitting/uncertain/confirmed/rejected. Backend task state is separate.
Storage is trusted-context `chrome.storage.session`, matching current-session recovery.

### C. Supporting actors

| Actor | Contract / implementation | Consumer |
| --- | --- | --- |
| Existing initiation adapter | Real external-port adapter or explicitly selected DEV demo | Frontend controller |
| Chrome storage/alarms/runtime | Concrete browser APIs | Ledger/worker/adapter |
| Creation client | Fixed HTTPS facade and browser-managed cookies | Dispatcher |
| Existing backend service boundary | Existing development fake behind real routes and auth | Worker/frontend HTTP |

### D. Blueprint

| Owner | Signature | Purpose |
| --- | --- | --- |
| Protocol | `validateEnvelope(raw: unknown) -> BrowserEnvelope [raises: ExtensionBoundaryError]` | Reject unsupported or oversized messages |
| Worker | `validateSender(sender: MessageSender, origins: string[], port: Port) -> Requester [raises: ExtensionBoundaryError]` | Establish actual trusted top-level requester |
| Ledger | `accept(intent: StartTaskRequest, sender: Requester) -> InitiationRecord [mutates: storage]` | Save new requests or reuse matching requests |
| Ledger | `update(key: UUID, change: RecordChange) -> InitiationRecord [mutates: storage]` | Commit changes against the latest record |
| Worker | `dispatchInitiation(key: UUID, foreground: boolean) -> void [mutates: ledger]` | Own one eligible submission or delivery |
| Client | `submitCreation(intent: StartTaskRequest, reservePost: AttemptReservation) -> TaskOutcome<TaskReference>` | Submit unchanged input with bounded refresh/replay |
| Worker | `commitOutcome(key: UUID, outcome: TaskOutcome) -> InitiationRecord [mutates: ledger]` | Save exact identity or truthful failure |
| Worker | `offerConfirmation(key: UUID, foreground: boolean) -> void [mutates: ledger.deliveries]` | Deliver saved outcome to current requester |
| Worker | `recordReceipt(key: UUID, taskId: UUID, binding: Requester) -> void [mutates: ledger.received]` | Verify adoption before alarm cleanup |
| Worker | `reconcileRecovery() -> void [mutates: ledger]` | Repair interrupted phases and missing alarms |
| Adapter | `initiate(intent: InitiationIntent) -> TaskOutcome<TaskReference>` | Preserve the existing frontend seam |
| Adapter | `recover(intent: InitiationIntent, resume: boolean) -> TaskOutcome<TaskReference>` | Retrieve or explicitly resume original work |
| Adapter | `subscribe(listener: ConfirmationListener) -> Unsubscribe` | Retain late identity after waiter expiry |
| Adapter | `acknowledge(key: UUID, taskId: UUID) -> void` | Send receipt after controller adoption |
| Controller | `acceptConfirmation(key: UUID, snapshot: TaskReference, token: number) -> void [mutates: UI]` | Guard identity adoption and direct polling |

### E. Runtime data journey

| Step | Reads | Produces / changes |
| --- | --- | --- |
| Capture | Prepared frontend input | One validated key/input snapshot |
| Save handoff | Original intent | Same-tab sessionStorage entry |
| Validate | Envelope and browser sender | Trusted tab/document binding |
| Accept | Key/input and latest ledger | Complete persisted initiation |
| Arm/reserve | Saved record | Verified alarm, consumed attempt, submitting phase |
| Submit | Saved request | Existing authenticated HTTP outcome |
| Commit | Valid 202/full reference | Saved exact confirmed identity |
| Offer/adopt | Saved outcome and current connection | Mounted frontend identity and immediate status polling |
| Receipt | Key/task/current sender | Saved receipt, then cleared alarm |

```text
StartTaskRequest
 → saved page intent
 → saved accepted initiation + recovery alarm
 → submitting with persisted attempt count
 → authenticated HTTP 202 + exact TaskReference
 → saved confirmed record
 → correlated frontend adoption and direct polling
 → saved matching receipt
 → cleared recovery alarm
```

### F. Non-obvious behavior

- Register listeners before asynchronous initialization; each handler awaits validated state.
- Failed/ambiguous storage writes require exact validated readback before progress.
- Network waits run outside the serialized ledger queue; same-key dispatch shares one promise.
- Unknown identity replays unchanged input; saved identity only redelivers confirmation.
- Four creation POSTs maximum per cycle, counting auth replay; four delivery checks maximum.
- Recovery delays are 60/120/240 seconds. Reconnect never resets counters.
- Authentication suspends automatic work; explicit Retry may start another finite cycle.
- Initial and late outcomes enter guarded controller adoption. Already-adopted identity can acknowledge an older creation reference without regressing polled status.
- Page timeout/disconnect never aborts worker HTTP. No latest-task lookup resolves unknown keys.
- Explicit Retry after a verified missing extension record may initiate the same saved key/input.

## 3. Async, drift, and diagnostic implementation

| Operation | Ordering / placement | Live drift response | Deliberately omitted |
| --- | --- | --- | --- |
| Intake | Validate → serialized persistence on JS event loop | Bad sender/body rejects before side effects | Script compromise on approved origin |
| Ledger | One queue, complete-record awaited writes | Quota/ambiguity withholds HTTP or success | CAS, leases, revisions, eviction framework |
| Submission | Arm → reserve → HTTP → commit | Lost/malformed response remains uncertain | Alternate direct frontend creation |
| Concurrent keys | Independent network waits, serialized commits | Key/current-promise association prevents overwrite | Generic job queue |
| Refresh | One shared worker promise, one replay | Missing cookies/failure suspends submission | Cookie reading or new extension login |
| Delivery | Commit → offer → matching receipt → clear | Absent/stale requester retains saved outcome | Multiple recipients or transfer secrets |
| Recovery | Browser alarms and same-session initialization | Bounded retries; exhaustion remains unresolved | Browser-startup or tab-close recovery |
| Frontend | Save intent → await/subscription → guarded adoption | Timeout/reload keeps original key | New requirements-gathering workflow |
| Direct HTTP | One monotonic total deadline across refresh/retries | Expiry aborts owned fetch and prevents retries | Changes to unrelated callers' defaults |

All I/O uses promises/await. Short bounded schema checks remain synchronous. No thread/process pool is needed.
The Python runner awaits its browser subprocess and owns cleanup.

Structured logs record boundary crossings, persisted state changes, and signaled recovery.
Each initiation event carries its key, task ID when known, and minimal relevant state.
INFO is the boundary/state trail, WARN is uncertainty/degradation, ERROR is handled failure.
No requirements, site text, cookies, tokens, raw errors, or whole messages are logged.

## 4. Live sample and deterministic fixtures

From `backend/` run `python -m src.services.deep_search.feature_sample_runs.apartment_extension_initiation_sample_run`.
The Python entry seeds the captured request, then runs the actual adapter from an approved
page in the real packaged Chromium extension. It does not call preceding mechanisms.

The isolated sample backend reuses the actual routes, signature verification, and fake service.
Its sample-only session endpoint supplies Secure/HttpOnly/SameSite=Strict ephemeral cookies.
No production login, tokens, or auth dependencies are changed.

Output sections show seeded input, packaged browser, validated confirmation, exact saved
reference, receipt/alarm cleanup, and real diagnostic records. Failure names stage/code
and exits nonzero. No screenshots/reports are written unless explicitly requested.

`--checks` additionally verifies mounted frontend adoption, reload, cancellation, and an
actual terminated worker waking through a real alarm. `--screenshots` captures desktop/mobile
evidence. The accepted test profile is disposable and browser-managed storage is persisted.

Vitest uses fake Chrome ports/storage/alarms/fetch and controlled time. Fixtures cover protocol
limits, changed input, cross-tab attempts, duplicates, failed gates, reference commit failure,
receipts, suspension/exhaustion, precise timeout settings, late adoption, and reload.

There is no prompt or real LLM stage; the generic plan template's provider examples do not apply.

## Validation evidence (2026-12-08)

| Check | Result |
| --- | --- |
| Focused frontend/extension/controller/API-client tests | 50 passed across 11 files |
| Existing backend real-route/fake-service tests | 8 passed |
| Frontend production build and no-mock check | Passed; existing bundle-size/dynamic-import notices remain |
| Extension strict type-check and package build | Passed |
| Focused ESLint on changed application/test/extension files | Passed |
| Required Python live sample with --checks --screenshots | Passed in Chromium 159.0.8154.6 |
| Actual HttpOnly/Secure/SameSite=Strict cookie attachment | Authenticated 202 through existing real routes/verifier |
| Saved reference and matching receipt | Exact values retained; receipt persisted; alarm removed |
| Mounted frontend, rapid Start, reload, direct cancel | Passed; reload retained one creation submission |
| Actual worker termination and browser alarm | Recovered seeded interrupted initiation; saved reference after replay |
| Desktop 1440px and mobile 390px preview | Visually inspected; no horizontal mobile overflow |
| Browser page runtime errors | None |

Evidence screenshots are local under `.playwright-mcp/apartment-extension/` (ignored).
Cookie delivery was tested using an isolated ephemeral sample session, not a production
account login. Refresh failure/success and deadlines are covered by deterministic fixtures.
An additional regression verifies that a saved authentication suspension permits explicit Retry after sign-in without a redirect loop.
The real alarm test seeds the unfinished submission marker, terminates the actual worker,
and observes automatic creation replay; it does not claim every possible network-crash
micro-timing was reproduced. Browser execution and backend production durability remain
outside the accepted increment.

## 5. Architecture and modularity decisions

### Layer 1: Glance

One concrete MV3 worker owns initiation/recovery behind the existing frontend adapter seam.
The frontend owns UI and direct task operations; the existing backend owns task authority.
Browser-only delivery metadata never enters backend task JSON.

### Layer 2: Justification

| Retained boundary | Current trigger | Breaks without it |
| --- | --- | --- |
| Existing adapter seam | Real extension plus retained DEV demo | Controller couples to one transport |
| Optional lifecycle hooks | Late confirmation and adoption receipts | Timeout loses identity or receipt precedes adoption |
| Concrete ledger module | Multiple workflows update persistent state | Updates can overwrite receipts or original input |
| Concrete HTTP client | Worker URL/auth/timeouts differ from page client | Relative URLs and frontend defaults leak |
| Shared neutral contracts | Fixed existing wire meanings | Frontend and worker can disagree |
| Persisted alarms | Worker termination recovery | Saved work cannot independently resume |

Kept concrete: ledger, client, scheduler, and worker. Rejected: mechanism classes, repository
interfaces, generic event bus, multi-writer leases, backend receipt/key lookup routes,
coordinator tabs, account-switch infrastructure, prompt modules, and production queues.

### Layer 3: Wiring

| Composition root | Selects / wires |
| --- | --- |
| Frontend `main.tsx` | Configured real adapter or explicit DEV demo; prepared input |
| Extension build config | Exact frontend origins, HTTPS facade, manifest public identity |
| Worker entry | Concrete ledger/client, runtime listeners, alarm recovery |
| Existing backend startup | Existing development fake flag and service dependency |

Dependencies: controller → adapter contract; real adapter → browser protocol/runtime;
worker → ledger/client/alarms; client → existing task contracts and HTTPS backend.

### Layer 4: Backing

Session storage matches the accepted same-session scope. One writer avoids unnecessary
transaction/lease machinery. Backend idempotency resolves uncertain identity. At-least-once
confirmation plus idempotent adoption/receipts survives lost messages. Real Chrome checks
are required because mocked APIs cannot establish cookie delivery or worker/alarm lifetime.

