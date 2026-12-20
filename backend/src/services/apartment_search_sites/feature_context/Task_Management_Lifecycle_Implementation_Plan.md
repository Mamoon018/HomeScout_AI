# Task Management & Task Lifecycle: Revised Implementation Plan

2026-12-13 integration: the additive `apartment_ui_actions` table tracks
`Pending`, `Failure`, and `Completed` for one task/screenshot exchange. These
states do not replace the parent task lifecycle. The original extension reports
real ongoing work through the existing HTTP `working` event and checks its
directive before browser execution. Pongs establish transport liveness only.
The dummy UI action does not emit `done` or start Agent Analysis. Existing task
triggers and lifecycle RPCs are unchanged. See
[WebSocket UI Agent Action](WebSocket_UI_Agent_Action_Implementation_Plan.md).

Status: proposed build plan. Creating this document does not authorize or execute application implementation.

Frontend follow-on: [Task Initiation and Display implementation](Task_Initiation_Display_Implementation_Plan.md) reuses the existing lifecycle routes, schemas, authentication, and coordinator dependency. Its explicit `APARTMENT_SEARCH_FAKE_ENABLED` mode selects process-local records and does not replace the default persisted coordinator. This differs from `APARTMENT_SEARCH_SIMULATOR_ENABLED`, which supplies simulated analysis to real persistence. Result retrieval and real extension execution are not part of that frontend increment.

## Scope and ownership

Use `ApartmentSearchCoordinator` to manage each apartment-search task throughout its lifecycle, following the existing R1/R2/R3 coordinator and asynchronous store pattern.

The coordinator is feature execution infrastructure. It is not a processing responsibility class. Task Management & Task Lifecycle describes its management behavior, not an additional processing responsibility. The feature's processing responsibilities are the extension/backend loop workflow, listing analysis, and scoring/ranking. Their eventual classes own their mechanisms and mechanism-derived stage methods; they do not own task lifecycle state.

Remove the previously proposed `TaskManagement` class and the delegating `ApartmentSearchSites` wrapper. Routes call controllers, controllers call the coordinator, and the coordinator calls the store or an injected processing entry point. No second lifecycle owner is introduced.

Build real backend persistence and endpoints now, with an extension simulator and analysis simulator. Implementing navigation, ingestion, analysis algorithms, scoring/ranking algorithms, and frontend screens is outside this backend build. Section 3.4 explicitly records the frontend work needed for complete end-to-end requirement acceptance.

Sources: `apartment_sites.md`, the supplied task lifecycle specification, `skills/Implementation_architecture_skill.md`, `skills/Plan_output_format.md`, `skills/architecture-decisions-plan-format.md`, `skills/async_app_skill.md`, `skills/drift_analyzer.md`, and `skills/logs_recorder.md`. The user's revised classification overrides the context document's older description of task management as Responsibility 5. Architecture decisions remain at the end of this document, as requested.

## 1. File and Module Structure

All paths are repository-relative. These are future Build files, not files created by writing this plan.

### New files

| File | Purpose and owner |
| --- | --- |
| `backend/src/services/apartment_search_sites/task_coordinator.py` | `ApartmentSearchCoordinator`; all lifecycle decisions and analysis execution ownership. |
| `backend/src/services/apartment_search_sites/task_store.py` | `ApartmentTaskStore`; async Supabase operations, transactional calls, and storage-error translation. |
| `backend/src/services/apartment_search_sites/analysis_simulator.py` | A delayed deterministic callable standing in for analysis and scoring output. |
| `backend/src/schemas/apartment_search_sites.py` | API contracts, task record, and processing handoff/outcome contracts. |
| `backend/src/exceptions/apartment_search_sites.py` | Named lifecycle, conflict, unavailable-storage, and result-retrieval errors. |
| `backend/src/app/api/routes/apartment_search_sites.py` | Authenticated endpoint declarations and OpenAPI contracts. |
| `backend/src/app/api/controllers/apartment_search_sites.py` | HTTP response construction and typed-error mapping. |
| `backend/src/app/api/dependencies/apartment_search_sites.py` | Resolve the lifespan-owned coordinator from application state. |
| `backend/supabase/migrations/<timestamp>_create_apartment_search_tasks.sql` | Table, indexes, constraints, restricted transactional functions, and timestamp handling. |
| `backend/tests/services/apartment_search_sites/test_task_lifecycle.py` | Deterministic coordinator, API, simulator, and logging tests. |
| `backend/tests_live/test_apartment_task_lifecycle.py` | Real database atomicity, migration, access-control, and timestamp checks. |
| `backend/src/services/deep_search/feature_sample_runs/apartment_task_lifecycle_sample_run.py` | Required live HTTP/database sample runner playing the extension. |

Add package initializers only when required by the existing import convention. Keep contract types together rather than splitting them into one file per model. The simulator is separate because its temporary behavior will be replaced independently of lifecycle code.

### Rerun-safe database migration (required Build work)

Make the migration safe to rerun. Use `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`, replace functions safely, and recreate triggers without duplicates. Any separately added constraints or permissions must also tolerate reruns. Rerunning must preserve existing task data. API requests and sample runs must never create database tables or apply migrations; schema setup is a separate migration step.

Verify this requirement against the real development database: apply the migration, insert a representative task, apply the same migration again, and confirm the task is unchanged and schema objects are not duplicated. Rerun safety does not replace future migrations for changes to an existing table's schema.

### Existing files to modify

| File | Planned change |
| --- | --- |
| `backend/src/app/main.py` | Compose/register the coordinator and router; drain its work before closing the database. |
| `backend/src/core/config.py` | Add an explicit development analysis-simulator setting, disabled by default. |
| `backend/src/core/logging.py` | Register the apartment-search logger with the existing handler and correlation context. |
| `backend/src/app/request_logging.py` | Include safe task identifiers and apartment-request correlation without body logging. |

Reuse the existing authenticated-user dependency and process-wide async Supabase client. Do not modify Deep Search coordinators to make them own apartment-search tasks. No prompt module, LLM provider, generic coordinator framework, responsibility placeholder classes, or separate lifecycle service is needed.

## 2. Contracts, Class Blueprint, and Runtime Journey

### A. Feature Map

```text
Feature: Apartment Search Sites
├─ Execution infrastructure: ApartmentSearchCoordinator
│  ├─ Task creation/control workflow
│  │  ├─ start_task: create or replay atomically
│  │  └─ cancel_task: end active work and release the seeker slot
│  ├─ Progress/handoff workflow
│  │  ├─ handle_extension_event: heartbeat, transition, and claim analysis
│  │  ├─ _run_analysis: invoke the injected processing entry point
│  │  └─ finish_analysis: accept only the current execution's outcome
│  ├─ Status/results workflow
│  │  ├─ get_task_status: poll-time expiry and lightweight projection
│  │  ├─ get_latest_task: recover the latest task after reconnect
│  │  └─ get_task_results: retrieve persisted completed output
│  └─ shutdown: cancel and drain owned execution handles
├─ Persistence infrastructure: ApartmentTaskStore
└─ Processing responsibilities: subsequent implementations
   ├─ Extension/backend loop workflow: navigation and listing ingestion
   ├─ Listing analysis: assess collected listings
   └─ Scoring/ranking: compare listings and assemble ranked output
```

Coordinator methods derive from the specified task-management workflows. They are not stages of navigation, analysis, or ranking. Future processing methods must derive from those responsibilities' own mechanisms. This plan defines only their required execution handoff, not their internal methods or class decomposition.

### B. Data Contracts

#### Database row and state enumeration

`TaskState` defines the allowed values of one column. `TaskRecord` represents one row in `public.apartment_search_tasks`. Identity, lifecycle, and outcome groups below are columns in that same row, not separate state objects or tables.

| Contract/group | Fields | Mutability and readers |
| --- | --- | --- |
| `TaskState` | `created`, `collecting`, `waiting_for_user`, `analyzing`, `completed`, `failed`, `stalled`, `cancelled` | Closed Python enumeration mirrored by database constraints. |
| `TaskRecord` identity | `task_id: UUID`, `user_id: UUID`, `idempotency_key: UUID` | Immutable; coordinator and store identify the task. |
| `TaskRecord` input | `request_fingerprint: str`, `input_snapshot: TaskInputSnapshot` | Immutable accepted input; analysis reads its snapshot. |
| `TaskRecord` lifecycle | `state: TaskState`, `stage: str\|None`, `updated_at: datetime`, `state_entered_at: datetime`, `last_seen: datetime` | Coordinator-authorized database mutations only. |
| `TaskRecord` creation | `created_at: datetime` | Set once by the database and never changed. |
| `TaskRecord` outcome | `analysis_token: UUID\|None`, `results: TaskResults\|None`, `result_version: int\|None`, `failure_code: str\|None` | Guarded writes initiated by the coordinator. |

The persisted row is authoritative. Loaded Python models are snapshots; the task registry is not a status cache. Use UUID task identity as the lifecycle correlation ID. Reuse typed UUID conversion at the HTTP edge and database adapter boundaries.

#### API and processing objects

| Contract | Fields | Created by → Read by |
| --- | --- | --- |
| `TaskInputSnapshot` | `version: int`, `requirements: str`, `target_sites: list[str]` | Validated frontend/simulator handoff → coordinator and analysis. |
| `StartTaskRequest` | `idempotency_key: UUID`, `input: TaskInputSnapshot` | HTTP validation → coordinator start. |
| `TaskReference` | `task_id: UUID`, `state: TaskState`, `stage: str\|None`, `updated_at: datetime` | Coordinator → start/cancel/latest responses. |
| `TaskStatus` | `state: TaskState`, `stage: str\|None`, `updated_at: datetime` | Status projection → polling client. |
| `ExtensionEvent` | `status: working\|needs_login\|done`, `stage: str\|None` | Extension/simulator → coordinator. |
| `ExtensionDirective` | `directive: continue\|wait\|stop`, `state: TaskState`, `updated_at: datetime` | Coordinator → extension. |
| `ExtensionUpdate` | `directive: ExtensionDirective`, `handoff: AnalysisHandoff\|None` | Atomic store operation → coordinator only. |
| `AnalysisHandoff` | `task_id: UUID`, `user_id: UUID`, `analysis_token: UUID`, `input_snapshot: TaskInputSnapshot` | First accepted done → processing callable. |
| `AnalysisOutcome` | `kind: complete\|fail`, `results: TaskResults\|None`, `failure_code: str\|None` | Processing callable → coordinator finalization. |
| `TaskResults` | `version: int`, `listings: list[SimulatedListing]`, `market_summary: str` | Simulator → guarded persistence → results client. |
| `SimulatedListing` | `listing_id: str`, `source: str`, `title: str`, `rank: int` | Simulator fixture → result envelope. |
| `TaskError` | `code: str`, `error: str`, `task_id: UUID\|None` | Controller → caller. |

All boundary models are closed schemas. Input requirements, target-site count/text, and stage length have explicit finite validation limits selected and documented during contract implementation. Empty requirements and an empty target-site list are rejected. An omitted/null stage preserves the previous stage. Accept an empty results list. Outcome validation requires results only for completion and a failure code only for failure. Match the result envelope version with its persisted version column.

`TaskInputSnapshot` is a minimal versioned simulator handoff, not a claim that the final collection input is already specified. No implemented predecessor contract currently establishes that Deep Search R3 is the apartment-search predecessor. Seeds do not invoke it. `SimulatedListing` is explicitly temporary and does not define real listing evidence or scoring semantics.

#### Endpoint contracts

Base path: `/api/apartment-search/tasks`. Register `/latest` before dynamic task paths.

| Endpoint | Success | Conflict/not-ready behavior |
| --- | --- | --- |
| `POST /` | `202 TaskReference`, including same-key replay | `409` active task or key/input mismatch. |
| `GET /latest` | `200 TaskReference` or `null` | No history returns `null`. |
| `GET /{task_id}/status` | `200 TaskStatus` | Exactly state, stage, updated_at; never results. |
| `POST /{task_id}/cancel` | `200 TaskReference` | Already cancelled replays; another terminal state returns `409`. |
| `GET /{task_id}/results` | `200 TaskResults` | `409` unless completed; retrieval failure leaves state unchanged. |
| `POST /{task_id}/extension` | `200 ExtensionDirective` | `409` invalid nonterminal event; terminal task returns stop. |

Every endpoint uses the existing cookie-based authenticated-user dependency. The extension simulator uses that same authenticated API session; task IDs and idempotency keys are not credentials. The eventual extension's cross-origin session transport is a separate integration concern, not a reason to bypass authentication now.

All task reads/writes filter by verified owner. Missing and unowned tasks both return `404`. Invalid bodies return `422`, missing/expired authentication returns `401`, and unavailable storage returns `503`. No login or completion endpoint is added. Analysis returns through an internal function call.

### C. Supporting Actors and Interfaces

| Actor | Kind | Contract | Consumer |
| --- | --- | --- | --- |
| `ApartmentTaskStore` | Concrete adapter | Atomic start/event/cancel/finish, status/latest expiry, and results reads. | Coordinator. |
| Async Supabase client | Existing infrastructure | Bounded asynchronous database calls. | Store. |
| Analysis callable | Injected asynchronous callable | `analyze(handoff: AnalysisHandoff) -> AnalysisOutcome` | Coordinator. |
| `simulate_analysis` | Temporary callable implementation | Delay, then deterministic complete/fail outcome. | Coordinator's analysis entry point. |
| Auth dependency | Existing component | Verified seeker identity from existing session. | Routes. |
| Owned task registry | Private coordinator data | Execution handles keyed by task ID and owner. | Coordinator cancel, cleanup, and shutdown. |

Use a typed callable alias rather than a new interface class for the one processing entry point. This seam exists because replacing the simulator with real processing is expressly required.

### D. Class and Method Blueprint

All I/O methods are async. Constructors, dependency lookup, validation, and small projections are synchronous. API methods may raise `TaskStoreError`; owned-task methods observe/report that failure as described in Section 3.2.

#### `ApartmentSearchCoordinator`

| Signature | Purpose |
| --- | --- |
| `start_task(user_id: UUID, request: StartTaskRequest) -> TaskReference [mutates: TaskRecord] [raises: TaskConflictError, TaskStoreError]` | Create or replay one accepted search. |
| `handle_extension_event(user_id: UUID, task_id: UUID, event: ExtensionEvent) -> ExtensionDirective [mutates: TaskRecord, coordinator.tasks] [raises: TaskNotFoundError, TaskConflictError, TaskStoreError]` | Apply progress and launch newly claimed analysis. |
| `cancel_task(user_id: UUID, task_id: UUID) -> TaskReference [mutates: TaskRecord, coordinator.tasks] [raises: TaskNotFoundError, TaskConflictError, TaskStoreError]` | Cancel persistently, then interrupt matching local work. |
| `finish_analysis(handoff: AnalysisHandoff, outcome: AnalysisOutcome) -> bool [mutates: TaskRecord] [raises: TaskStoreError]` | Publish an outcome only for its current execution. |
| `get_task_status(user_id: UUID, task_id: UUID) -> TaskStatus [mutates: TaskRecord on expiry] [raises: TaskNotFoundError, TaskStoreError]` | Evaluate expiry and return lightweight persisted status. |
| `get_latest_task(user_id: UUID) -> TaskReference\|None [mutates: TaskRecord on expiry] [raises: TaskStoreError]` | Restore the latest task and evaluate expiry. |
| `get_task_results(user_id: UUID, task_id: UUID) -> TaskResults [raises: TaskNotFoundError, ResultsNotReadyError, TaskResultError, TaskStoreError]` | Return completed persisted output without lifecycle changes. |
| `_run_analysis(handoff: AnalysisHandoff) -> None [mutates: TaskRecord, coordinator.tasks]` | Run processing and submit its guarded outcome. |
| `shutdown() -> None [mutates: coordinator.tasks, TaskRecord]` | Cancel and drain owned work before closing dependencies. |

`_run_analysis` handles ordinary analysis failures, observes finalization failures, propagates cancellation after bounded cleanup, and always removes its matching registry handle. Any nontrivial helper added during Build must retain the corresponding ownership, drift, and log rules rather than introduce another lifecycle layer.

#### `ApartmentTaskStore`

| Signature | Purpose |
| --- | --- |
| `create_or_replay(user_id: UUID, request: StartTaskRequest, fingerprint: str) -> TaskReference [mutates: TaskRecord] [raises: TaskConflictError, TaskStoreError]` | Execute transactional creation or replay. |
| `apply_extension_event(user_id: UUID, task_id: UUID, event: ExtensionEvent) -> ExtensionUpdate [mutates: TaskRecord] [raises: TaskNotFoundError, TaskConflictError, TaskStoreError]` | Commit heartbeat, transition, and claim together. |
| `cancel(user_id: UUID, task_id: UUID) -> TaskReference [mutates: TaskRecord] [raises: TaskNotFoundError, TaskConflictError, TaskStoreError]` | Commit cancellation under a task-row lock. |
| `read_status(user_id: UUID, task_id: UUID) -> TaskStatus [mutates: TaskRecord on expiry] [raises: TaskNotFoundError, TaskStoreError]` | Atomically expire and project one task. |
| `read_latest(user_id: UUID) -> TaskReference\|None [mutates: TaskRecord on expiry] [raises: TaskStoreError]` | Select latest task and atomically evaluate expiry. |
| `finish(handoff: AnalysisHandoff, outcome: AnalysisOutcome) -> bool [mutates: TaskRecord] [raises: TaskStoreError]` | Conditionally commit outcome and terminal state together. |
| `read_results(user_id: UUID, task_id: UUID) -> TaskResults [raises: TaskNotFoundError, ResultsNotReadyError, TaskResultError, TaskStoreError]` | Read and validate completed output. |

#### Simulator and transport

| Signature | Purpose |
| --- | --- |
| `simulate_analysis(handoff: AnalysisHandoff) -> AnalysisOutcome` | Return delayed seeded output without lifecycle writes. |
| `get_apartment_search_coordinator(request: Request) -> ApartmentSearchCoordinator [raises: HTTPException]` | Resolve the lifespan-owned coordinator or return unavailable. |

Route and controller handlers mirror the six public coordinator endpoint signatures with `AuthenticatedUser` replacing caller-supplied identity. They map typed views/errors to the endpoint responses in Section B; they never accept a body-supplied user ID or mutate lifecycle fields.

### E. Runtime Flow: Data Object Journey

| Step | Operation | Reads | Produces or mutates |
| --- | --- | --- | --- |
| 1 | Authentication and validation | Session and start request. | Verified identity and immutable accepted input. |
| 2 | `start_task` | User, idempotency key, input fingerprint. | Atomic new task or original task reference. |
| 3 | `handle_extension_event` | Working event. | Progress timestamp and optional stage. |
| 4 | `handle_extension_event` | Login-needed event. | Waiting state, login stage, waiting-entry timestamp. |
| 5 | `handle_extension_event` | Resumed working event. | Collecting state and fresh progress timestamp. |
| 6 | `handle_extension_event` | First valid done event. | Analyzing state, execution token, internal handoff. |
| 7 | `_run_analysis` | Immutable handoff. | Processing outcome; no direct processing-side database write. |
| 8 | `finish_analysis` | Outcome and execution token. | Atomic completed/results or failed/error publication. |
| 9 | `get_task_status` | Current row and database time. | Three-field status, including any stall transition. |
| 10 | `get_task_results` | Owned completed row. | Persisted versioned results. |

```text
StartTaskRequest + verified owner
 → persisted TaskRecord{collecting, input_snapshot, last_seen}
 → TaskRecord{waiting_for_user, login stage}
 → TaskRecord{collecting, refreshed last_seen}
 → TaskRecord{analyzing, analysis_token}
 → immutable AnalysisHandoff
 → AnalysisOutcome
 → TaskRecord{completed, results}
   | TaskRecord{failed, failure_code}
   | unchanged terminal TaskRecord when an outcome arrives late
```

Task creation and the initial created-to-collecting transition commit together. There is no externally visible durable created task waiting for an unimplemented dispatcher. The database remains the single status source throughout this journey. Test harnesses and sample-runner steps are excluded from the request path.

### F. Method Details

#### Atomic start and idempotency

- Serialize starts for a seeker using a transaction-scoped database lock keyed to that seeker.
- Check the existing user/key pair before the active-task conflict check.
- Same key and same canonical input return the original task, including terminal tasks.
- Same key and different input reject with `idempotency_key_reused`.
- Different key while a task is active rejects with `task_already_active` and the active task ID.
- Add uniqueness on `(user_id, idempotency_key)` and a partial unique index on active `user_id`.
- Active states are created, collecting, waiting_for_user, and analyzing. All terminal states release the slot.
- The transaction rolls back every creation-side write on failure. A client timeout is retried using the same key.
- The frontend must reuse one key for the same start intent; different independently generated keys cannot identify a double-click as a replay.

#### One extension endpoint and shared progress hook

The accepted-event heartbeat, optional stage update, state transition, and analysis claim are one database transaction. Invalid events change nothing. Terminal callbacks return stop without altering their terminal timestamps or stages. This qualifies the supplied every-call heartbeat hook to preserve the stronger terminal-immutability requirement.

| Current state | Event | Result |
| --- | --- | --- |
| collecting | working | Refresh progress; remain collecting; continue. |
| collecting | needs_login | Enter waiting_for_user; wait. |
| waiting_for_user | needs_login | Refresh heartbeat; preserve waiting-entry time; wait. |
| waiting_for_user | working | Resume collecting; continue. |
| collecting | done | Enter analyzing; issue one execution token and handoff; stop collection. |
| waiting_for_user | done | Reject; collection must resume before completion. |
| analyzing | done | Acknowledge stop; no new token or execution; preserve analysis-entry time. |
| analyzing | working or needs_login | Reject; do not revert to collecting. |
| Any terminal state | Any extension event | Return stop; no mutation. |

Only the transaction winning collecting-to-analyzing returns a handoff. The coordinator schedules analysis only for that returned handoff, after commit. A duplicate request handled by another API worker also cannot launch another execution.

#### Stall evaluation

| State | Clock | Stall condition |
| --- | --- | --- |
| collecting | Last accepted extension progress (`last_seen`). | More than 120 seconds old. |
| waiting_for_user | Entry into waiting (`state_entered_at`). | More than 600 seconds old. |
| analyzing | Entry into analysis (`state_entered_at`). | More than 300 seconds old. |

Evaluate at status/latest poll time using database time and current state under a row lock. Repeated login heartbeats cannot prolong the login deadline. Duplicate done cannot prolong the analysis deadline. Terminal states never change. Status projection excludes input/results JSON.

A start request does not sweep stale tasks. After a conflict the caller restores/polls the active task, which may mark it stalled, then retries a fresh start intent. This retains poll-time stall evaluation without leaving an expired task permanently blocking the seeker. No scheduled sweeper is introduced.

#### Cancellation and outcome publication

- Commit cancellation before interrupting local execution. The database active slot is released immediately.
- Cancelled replay returns the same task. Other terminal tasks reject cancellation.
- Cancel a local handle only when task ID and owner match; lack of a local handle is expected across workers.
- The next old extension request returns stop. Old collection callbacks cannot update the new task because task IDs differ.
- Complete/fail through `finish_analysis`, matching task ID, owner, analyzing state, and execution token in the atomic write.
- Publish completion and result JSON together. Publish failure and its safe code together.
- An unmatched completion returns false and logs a late-outcome warning; it never converts a terminal task.
- Cancel-versus-complete is serialized by the row lock. Cancellation winning discards results; completion winning preserves completed results and makes the cancel request conflict.
- On graceful shutdown, interrupt live analysis and attempt a guarded failed outcome with a shutdown code; never overwrite a user cancellation.
- A crash or failed finalization write leaves persisted analyzing state for poll-time timeout detection. Do not report a task as failed only in memory.

#### Database enforcement and timestamps

- Enable RLS with no browser-role table policies, matching the existing backend-only store pattern.
- Restrict RPC execution and table mutation to backend privileges. Revoke default public RPC execution.
- Use fixed search paths and parameterized inputs for transactional functions. Owner checks are mandatory even with a service-role client.
- Validate allowed transitions inside atomic database operations; the coordinator initiates and owns the policy contract, while the database prevents racing writers from violating it.
- Store results in the same row for atomic publication. Require results and a matching version only for completed tasks.
- Generate timestamps in the database; updated_at strictly increases on accepted mutations, including transactions close together.
- Set created_at once. Advance state_entered_at only on a state change. Ordinary polls and terminal no-ops do not change timestamps.
- Serialize UTC timestamps with fixed microsecond precision. Consumers preserve full precision when ordering responses rather than truncating to milliseconds.

#### Analysis execution limits

Use one injected asynchronous processing entry point. The simulator returns a complete/fail outcome after a short asynchronous delay. Real loop, analysis, and scoring entry points replace temporary behavior when their specifications are implemented; the coordinator continues to own the lifecycle.

Keep strong references to analysis coroutines, observe exceptions, and remove handles on completion. Analysis does not access the store. A hard crash between the committed analysis claim and scheduling can lose execution; the five-minute poll-time timeout handles this MVP limitation. The design guarantees one accepted analysis launch claim, not durable exactly-once execution. It adds no queue, worker service, or restart replay mechanism.

## 3. Async Execution, Drift Handling, Logging, and Requirement Coverage

### 3.1 Async map

A coroutine pauses during awaited I/O so the event loop can service other requests. Placement and ordering are separate decisions.

| Operation group | Data dependency | Placement and ordering | Shared-state/blocking handling |
| --- | --- | --- | --- |
| Route → controller → coordinator | Each needs its caller's validated inputs. | Event-loop coroutines; sequential awaits. | Existing synchronous JWT validation remains small inline work. |
| Coordinator → store → Supabase | Requires current persisted row/transaction result. | Async client; sequential awaited transaction. | Existing library-level database timeout; no synchronous DB calls. |
| Analysis dispatch | Requires committed first-done claim. | Create owned coroutine only after commit. | Registry holds handles; database is authoritative. |
| Simulator processing | Requires immutable handoff. | Async sleep then small inline computation. | No shared mutable processing object. |
| Poll, cancel, completion | Requests may overlap independently. | Concurrent coroutines across requests. | Database row locks and conditions serialize conflicting mutations. |
| Shutdown | Individual execution handles are independent. | Cancel and gather owned work with a finite deadline. | Observe all outcomes before closing shared clients. |
| Live sample calls | Later events require prior event outcome. | Async HTTP; sequential workflow calls. | Poll independently only where observing analysis; bounded HTTP calls. |

No threads or processes are required for these operations. No blocking sleeps, unawaited database calls, or check-then-write correctness based on process memory. Use the existing database client timeout, database lock/statement limits, and bounded shutdown cleanup rather than unlimited retries.

### 3.2 Per-method drift entries

Each entry records the core behavior, live drifts with boundary/response, and deliberately excluded handling. All seven drift categories were considered. Domain guards follow the supplied requirements; unknown future provider behavior belongs to later responsibility implementations.

| Method | Core behavior | Drifts handled: problem → boundary → response | Left out and reason |
| --- | --- | --- | --- |
| Coordinator `start_task` | Create or replay a task. | Concurrent starts/key mismatch → core transaction → replay or named conflict; timeout → infra → storage error allowing same-key retry. | Memory-only active check: cannot enforce across workers. |
| Coordinator `handle_extension_event` | Apply progress and launch claimed work. | Duplicate done/late callback → core transaction → stop without relaunch; invalid transition → reject; scheduling failure → core → guarded failure. | Durable dispatch retries: outside queue-free MVP. |
| Coordinator `cancel_task` | Commit cancellation then interrupt work. | Cancel/finish race → core transaction → first terminal transition wins; no local handle → core → return persisted cancellation. | Cross-worker interruption bus: database late-write guards already ensure correctness. |
| Coordinator `finish_analysis` | Publish the current execution's outcome. | Wrong token or terminal task → core conditional write → false and warning; write outage → infra → propagate storage failure. | Result recomputation: not part of lifecycle management. |
| Coordinator `get_task_status` | Expire and project the task. | Progress/expiry race → core row lock → recheck current clock/state; read outage → infra → 503 without fabricated failure. | Client reconnect UI: frontend boundary. |
| Coordinator `get_latest_task` | Recover latest task. | No history → core → null; tied creation times → core → stable task-ID tie-break; expiry → core → persisted stall. | Search history pagination: not requested. |
| Coordinator `get_task_results` | Return completed output. | Not complete → core → ResultsNotReadyError; invalid stored output → infra → retrieval error without state change. | Rejecting empty shortlist: empty results are valid. |
| Coordinator `_run_analysis` | Execute and finalize processing. | Analysis exception → core → guarded failed outcome; cancellation → core → bounded cleanup and propagate; finalization outage → infra/core → log observed failure, leave DB for expiry. | Provider-specific recovery: simulator has no provider. |
| Coordinator `shutdown` | Drain owned execution. | Slow cleanup → core → finite wait and observed cancellation; failure-write outage → infra → log and retain persisted state for expiry. | Infinite waiting: would prevent application shutdown. |
| Store `create_or_replay` | Execute start transaction. | Unique conflict/lock timeout → infra → typed conflict/storage error; malformed RPC result → infra → storage error. | Blind write retry: uncertain commits require idempotent caller replay. |
| Store `apply_extension_event` | Commit event atomically. | Missing/unowned task → infra transaction → not found; losing done claim → core transaction → no handoff. | Python locking: does not cover multiple processes. |
| Store `cancel` | Execute cancellation transaction. | Already cancelled → core transaction → replay; other terminal state → conflict; outage → infra → storage error. | Updating a replacement task: operation is scoped to the original task ID. |
| Store `read_status` | Expire and project one row. | Missing owner/row → infra → not found; transaction error → infra → storage error. | Loading result/input JSON: unnecessary for status. |
| Store `read_latest` | Select and expire latest row. | No row → infra → None; query/expiry failure → infra → storage error, not empty history. | User-wide terminal rewrites: only selected active row can expire. |
| Store `finish` | Publish outcome atomically. | Unmatched claim → core transaction → false; partial publication → infra transaction → rollback. | Terminal overwrites: prohibited by supplied invariants. |
| Store `read_results` | Decode completed output. | Version/body mismatch → infra → TaskResultError; outage → infra → storage error. | Fabricated fallback output: conceals retrieval failure. |
| `simulate_analysis` | Return seeded outcome. | Cancellation → core → propagate; selected failure fixture → explicit failed outcome. | Navigation and real scoring guards: no such processing occurs. |
| Six route/controller handlers | Validate, delegate, serialize. | Invalid auth/body → edge → 401/422; typed task errors → edge → defined error response. | Repeating domain checks: coordinator/transaction boundary. |
| Dependency lookup | Resolve composed coordinator. | Missing service configuration → edge → 503. | Per-request construction: lifespan owns dependencies. |
| Sample runner | Drive and print live stages. | HTTP/auth error → runner edge → titled safe error and nonzero exit; missing terminal outcome → bounded wait → explicit failure. | In-memory fallback: would invalidate the live demonstration. |

Scheduling happens synchronously after the accepted claim returns, before the next await in the request coroutine. This narrows the disconnect window without claiming crash-proof dispatch. Do not automatically replay analysis on duplicate done. Invalid API schemas are validated once at the edge, not repeatedly inside every method.

### 3.3 Diagnostic logs

Reuse the existing handler and correlation context; register `homescout.apartment_search`. Every lifecycle event carries task ID, user ID, and execution correlation where relevant. Before task creation, correlate the request with its safe idempotency key; after creation, use the task ID.

| Event node | Level | Required driving state |
| --- | --- | --- |
| HTTP boundary | Existing middleware level | Method, path, status, duration, safe task/error identity. |
| Creation/replay | INFO | Task ID, owner, creation/replay outcome, current state. |
| State mutation | INFO | Previous state, new state, cause, committed timestamp. |
| Analysis boundary | INFO | Task ID, execution correlation, simulator/real processor identity. |
| Poll-time stall | WARN | Prior state, elapsed duration, threshold, chosen timeout clock. |
| Discarded late outcome | WARN | Task ID, expected execution, current state, mismatch reason. |
| Analysis/storage failure | ERROR | Task ID, operation, error class or safe failure code. |
| Shutdown interruption | WARN | Task ID, cleanup outcome, failure-to-persist if applicable. |

Only log committed changes as successful state changes. Handled rejects are logged once at the HTTP handling boundary, not at every catch. Every recover/degrade has a warning. Do not dump requirements, credentials, cookies, result bodies, or free-text stages. Do not log method-entry narration or duplicate unchanged-status lines; existing HTTP boundary logging already records polls and heartbeats.

### 3.4 Functional and non-functional coverage

Backend guarantees below are implementation acceptance criteria. Frontend requirements are explicit integration acceptance criteria and cannot be marked complete merely because endpoints exist.

| Requirement | Planned guarantee | Verification/owner |
| --- | --- | --- |
| FR1: one active task | Partial unique active-task index and atomic start. | Concurrent real database starts. |
| FR2: idempotent start | User/key uniqueness and canonical input fingerprint. | Same-key double-submit and timeout replay; client reuses key. |
| FR3: cancel/restart/stop | Immediate terminal commit, released slot, stop directive, guarded late writes. | Cancel during collecting/waiting/analyzing and immediate new start. |
| FR4: lifecycle states | Closed state set, explicit transition rules, immutable terminal states. | Transition matrix and concurrent terminal-write tests. |
| FR5: separate waiting state | needs_login enters waiting_for_user; working resumes collection. | Login/resume sequence and repeated login heartbeat tests. |
| FR6: progress/stall | Accepted event heartbeat; collecting stalls after more than two minutes at poll. | Threshold and heartbeat-versus-poll tests; live timeout scenario. |
| FR7: small status | Exactly state, stage, updated_at. | Exact API response keys; no input/results fetch. |
| FR8: separate results | Completed output available through its own endpoint. | Backend retrieval tests; frontend fetches once on completion with explicit retry. |
| FR9: completion notification | Stable completed state and ordered timestamps support detection. | Frontend must notify on observed transition; banner when permission denied. |
| FR10: latest task | Owner-scoped latest reference, including terminal tasks. | Refresh/reconnect/latest retrieval tests. |
| NFR1: one state owner | Coordinator alone initiates lifecycle writes through restricted atomic operations. | No processor/store consumer bypasses lifecycle entry points. |
| NFR2: durability | Input, state, timestamps, and outcome persist in PostgreSQL. | Fresh coordinator/client reads same task after reconnect. |
| NFR3: ordering | Strictly increasing DB timestamps and terminal write guards. | Database ordering tests; frontend ignores older full-precision timestamps. |
| NFR4: lightweight polling | Narrow status projection with bounded stage text. | API shape and store projection tests. |
| NFR5: failure separation | Poll/storage failure returns an HTTP error, not failed task state. | Backend outage tests; frontend reconnecting/backoff behavior. |
| NFR6: adaptive polling | No backend polling worker; client reads status. | Frontend uses about 3s running, 10s waiting, stops at terminal. |
| NFR7: authentication | Existing verified seeker identity and owner filters on every task operation. | 401 and cross-user 404/read/write tests. |
| NFR8: no background job | No queue or stall sweeper; expiry runs at status/latest reads. | Analysis uses an owned request-independent coroutine only. |
| NFR9: atomic one-active rule | Database index excludes completed, failed, stalled, cancelled. | Constraint and cancellation/stall slot-release tests. |

Additional specified edge cases: ten-minute waiting timeout; five-minute analysis timeout; results retry without changing completed state; latest-task restoration when completion occurs with a closed tab; sign-in-again presentation on 401. The supplied strategy also calls its late-write check NFR9; implement that guard in addition to the explicit one-active database requirement.

Frontend implementation is outside this backend checklist. End-to-end acceptance remains pending until stable start keys, notification permission on click, notifications/banner, adaptive polling/backoff, full-precision ordering, latest-task recovery, and separate result retry are wired in the client. The backend build must not claim those behaviors are already delivered.

## 4. Live Sample Runner and Deterministic Fixture Set

### 4.1 Live sample runner (required)

File: `backend/src/services/deep_search/feature_sample_runs/apartment_task_lifecycle_sample_run.py`.

Run from `backend/`: `python -m src.services.deep_search.feature_sample_runs.apartment_task_lifecycle_sample_run`.

Use real authenticated HTTP endpoints against a development API and real migrated development database, with analysis simulator explicitly enabled. Credentials/session values come from the environment, are not command-line literals, and are never printed. The runner must not apply migrations or point silently to an in-memory store. It creates development task rows but writes no report files to disk.

Seed a fresh frontend-handoff-shaped `TaskInputSnapshot`, for example a synthetic Leipzig search with two clearly labeled mock target sites. This is the state immediately before creation. Do not call Deep Search, navigation, extraction, analysis prompts, or earlier mechanisms. Do not reuse prompt worked-pair inputs. No predecessor mechanism exists for this task creation boundary, so no fictitious R3 handoff is introduced.

| Titled section | Live action and printed result |
| --- | --- |
| Seeded input | Print the synthetic handoff and schema names. |
| Start | Create one task; print the returned reference. |
| Same-key replay | Repeat start; show unchanged task identity. |
| Working | Send working; print directive and current status. |
| Login required | Send needs_login with site name in stage; print waiting status. |
| Resumed collection | Send working; print collecting status. |
| Done | Send done; print analysis acknowledgement. |
| Duplicate done | Repeat done; show no additional analysis-launch event. |
| Analysis outcome | Poll until terminal; print persisted state. |
| Results | Retrieve the separate result envelope. |
| Diagnostic trail | Print safe HTTP results; correlate server lifecycle logs using task ID. |

The normal runner drives stage-equivalent coordinator methods through real endpoints, rather than calling a duplicate in-script workflow. Server log capture requires a local test-server fixture or supplied server log stream; a remote HTTP client must not pretend it can observe internal dispatch counts. Use the automated integration fixture to verify launch counts if no server log stream is supplied.

Provide selectable scenarios for cancel/restart, late extension callback, cancel during analysis with a forced late outcome, simulator failure, collecting stall, login timeout, analysis timeout, and latest-task recovery. For cancellation during analysis, inject a longer development simulator delay rather than racing the normal few-second completion. Timeout scenarios retain the real 120/600/300-second thresholds; they are manual and may take minutes. Deterministic tests cover exact boundaries without those waits.

The following two scenarios are mandatory runner behavior, not optional demonstrations:

| Scenario | Runner actions | Required observation |
| --- | --- | --- |
| Late extension callback | Start A, cancel A, then send working for A through the real extension endpoint. | Directive is stop; A remains cancelled and its persisted lifecycle timestamps and stage are unchanged. |
| Cancel during analysis with late outcome | Start A, send done, wait until analysis is running, cancel A, then deliberately deliver A's original analysis outcome. | Guarded finalization discards the outcome; A stays cancelled, no results are published, and a correlated late-discard warning is observed. |

For the forced late-outcome scenario, use a bounded development-only simulator fixture that deliberately finishes after cancellation and delivers its original handoff/token through the real internal `finish_analysis` path. A local sample-server fixture may inject this simulator and capture the correlated server logs. Do not add a public completion endpoint, write results directly through the store, or weaken production cancellation handling. Cancelling an analysis coroutine before it returns does not demonstrate late-write protection. If the required late delivery or server evidence cannot be observed, report the scenario as unconfirmed rather than claiming success from the cancelled status alone.

The runner's HTTP client and terminal wait have explicit finite timeouts appropriate to the selected scenario. Print one titled section per stage and a safe exception class/error code, stage, and message on failure; exit nonzero. Real LLM/provider-attempt/raw-body sections are inapplicable because lifecycle management makes no model call. Use HTTP bodies and lifecycle logs in their place.

#### Scenario logs and outcome proof (required)

For every selected scenario, print two clearly titled parts: **Scenario under testing** and **Outcome proof**. These are sample-runner diagnostics, not additional production polling logs. Emit structured console records that are also readable by a person, with `sample_run_id`, `scenario`, relevant `task_id` values, and timestamps so the scenario can be connected to the existing server lifecycle trail.

- **Scenario under testing:** emit `sample.scenario_started` with the scenario name, intended action sequence, and expected outcome before sending requests. Log only synthetic/safe context, never login credentials or session cookies.
- **Outcome proof:** emit `sample.scenario_outcome` with the expected and observed values, evidence source (HTTP response, persisted read, or correlated server event), and `confirmed`, `failed`, or `unconfirmed` verdict. Include relevant HTTP status/directive, before/after state and timestamp, result availability, and server-event identity as appropriate. Do not mark an expected value as observed without capturing its evidence.
- A scenario is `confirmed` only when all its required observations are evidenced. A contradictory observation is `failed`; missing internal/server evidence is `unconfirmed`. Print a final per-scenario verdict table and exit nonzero for any selected failed or unconfirmed scenario. Do not emit repetitive unchanged-poll logs while waiting.

| Scenario under testing | Required outcome proof |
| --- | --- |
| Happy path | Observed collecting/waiting/resumed/analyzing progression, completed status, and a successful separate results response. |
| Same-key replay | Original and repeated start responses identify the same task. |
| Duplicate done | Both responses plus correlated claim/dispatch evidence show exactly one analysis launch; HTTP acknowledgement alone is insufficient. |
| Cancel and restart | A's cancellation response and subsequent status show cancelled; B's accepted start identifies a distinct task. |
| Late extension callback | Working for cancelled A returns stop; before/after reads show unchanged state, stage, and lifecycle timestamps. |
| Cancel during analysis with late outcome | Evidence shows analysis started, cancellation committed, and the original outcome arrived afterward; finalization reports discard, the correlated warning exists, and A stays cancelled with no published results. |
| Analysis failure | Failing-simulator event, persisted failed status, and results endpoint rejecting retrieval. |
| Collection stall | Recorded last heartbeat and elapsed time over 120 seconds, followed by poll-triggered collecting-to-stalled transition evidence. |
| Login timeout | Waiting-entry time and elapsed time over 600 seconds, followed by poll-triggered waiting-to-stalled transition evidence. |
| Analysis timeout | Held-analysis evidence, analysis-entry time and elapsed time over 300 seconds, followed by poll-triggered analyzing-to-stalled transition evidence. |
| Reconnect | A newly authenticated client for the same seeker retrieves the original persisted task ID and its current status through latest. |

Where required evidence is not exposed by the lightweight API (for example `state_entered_at`, `last_seen`, or unchanged internal timestamps), obtain it from correlated server events or an owner-scoped read-only development fixture. Do not expand the production status payload, add debug/completion endpoints, or write database state to manufacture proof. An unavailable results response alone does not prove that no results were stored; use the fixture's persisted result-presence check for that claim.

### 4.2 Deterministic fixtures

Use pytest and an injected asynchronous fake analysis callable. Use controlled clock/database fixtures for expiry; no real waits in deterministic tests. Keep live database tests separate from the existing unit conftest that replaces Supabase settings.

| Area | Required cases |
| --- | --- |
| Creation | Same-key replay, mismatch, active conflict, response-loss retry. |
| Atomicity | Concurrent start, simultaneous done across coordinator instances, rollback on partial write failure. |
| Migration rerun safety | Apply the migration twice with a task inserted between applications; preserve its data and avoid duplicate schema objects. |
| Extension lifecycle | Every transition-table row, accepted heartbeat, missing stage, terminal no-op. |
| Expiry | Exact boundary remains active; just beyond stalls; repeated login/done cannot extend fixed clocks. |
| Cancellation | Collecting/waiting/analyzing cancel, idempotent cancel, terminal conflict, immediate restart. |
| Late extension callback | Working after cancellation returns stop and leaves state, stage, and lifecycle timestamps unchanged. |
| Forced late analysis outcome | Deliver the original outcome/token after cancellation; verify discarded finalization, no published results, unchanged cancelled state, and correlated warning. |
| Races | Cancel versus finish; heartbeat versus expiry; duplicate done; old outcome after new task. |
| Results | Atomic publication, empty shortlist, noncompleted conflict, version/body retrieval error isolation. |
| Authentication | Unauthenticated calls and cross-user reads/writes/latest-task isolation. |
| Delivery | Exact three-field status, fixed-precision timestamps, latest ordering, fresh-instance recovery. |
| Execution lifetime | Strong references, observed exception, scheduling failure, shutdown cleanup, registry removal. |
| Diagnostics | Correlation, required late-discard/stall warnings, no sensitive payloads or duplicate reject logs, and runner scenario/outcome records with evidence-based verdicts. |

Real database checks must prove unique-index enforcement, row serialization, database timestamp monotonicity, RPC permissions, RLS restrictions, and completed/results constraints. In-memory tests cannot establish these guarantees.

## 5. Build todos

These are future implementation tasks. None is executed by generating this document. The checklist contains code and validation work only, including the mandatory live runner; it does not include writing canonical Markdown files.

- [ ] 1. Implement schemas and exceptions in `backend/src/schemas/apartment_search_sites.py` and `backend/src/exceptions/apartment_search_sites.py`.
- [ ] 2. Add the task migration and `ApartmentTaskStore` in the migration path and `backend/src/services/apartment_search_sites/task_store.py`, including atomic transitions, restricted access, and the required rerun-safe migration behavior in Section 1. Keep schema creation out of API requests and sample runs.
- [ ] 3. Implement creation, replay, and cancellation directly on `ApartmentSearchCoordinator` in `backend/src/services/apartment_search_sites/task_coordinator.py`.
- [ ] 4. Implement the single extension event workflow on that coordinator, including heartbeat, transition checks, and first-done claim.
- [ ] 5. Implement status/latest poll-time expiry and separate results retrieval on that coordinator.
- [ ] 6. Implement internal `finish_analysis`, conditional outcome publication, and late-write rejection on that coordinator.
- [ ] 7. Implement `backend/src/services/apartment_search_sites/analysis_simulator.py`, injected processing execution, owned coroutine cleanup, and coordinator shutdown.
- [ ] 8. Implement the apartment routes/controllers/dependency modules and wire `backend/src/app/main.py` and `backend/src/core/config.py` without a second management or feature-wrapper layer.
- [ ] 9. Implement lifecycle diagnostics and the scoped changes to `backend/src/core/logging.py` and `backend/src/app/request_logging.py`.
- [ ] 10. Add deterministic tests in `backend/tests/services/apartment_search_sites/test_task_lifecycle.py` covering the specified drifts and API contracts.
- [ ] 11. Add database integration tests in `backend/tests_live/test_apartment_task_lifecycle.py` proving concurrency, permissions, constraints, timestamps, and migration rerun safety with existing task data preserved and no duplicate schema objects.
- [ ] 12. Implement `backend/src/services/deep_search/feature_sample_runs/apartment_task_lifecycle_sample_run.py` with the happy path and selectable failure/timeout/cancellation scenarios, explicitly including the late extension callback and forced late analysis outcome required by Section 4.1. Provide the bounded simulator/server fixture and diagnostic evidence needed to demonstrate discarded late completion without a public completion endpoint. For every selected scenario, print Scenario under testing and Outcome proof records, capture the required evidence, and report confirmed/failed/unconfirmed verdicts with a final summary and nonzero exit for any failed or unconfirmed scenario.
- [ ] 13. Run focused unit/API tests, live database checks, relevant existing regressions, and the live sample with available development credentials; report unrun checks explicitly.

## 6. Architecture & Modularity Decisions

### Layer 1: Glance

Shape: one apartment-search coordinator manages feature execution and lifecycle through one concrete async task store, invoking an injected processing callable.

Seams:

- HTTP contracts isolate transport from coordinator lifecycle behavior.
- Store operations isolate Supabase transaction execution from coroutine orchestration.
- Processing handoff/outcome isolates temporary simulation from real analysis/scoring implementation.

| Component | Owns |
| --- | --- |
| `ApartmentSearchCoordinator` | Task management, lifecycle, status delivery, and execution handles. |
| `ApartmentTaskStore` | Owner-scoped database access and transactional persistence. |
| Routes/controllers | Authentication, boundary validation, and HTTP projection. |
| Analysis callable/simulator | Processing handoff into output without lifecycle writes. |
| Future processing classes | Loop workflow, analysis, and scoring/ranking mechanisms. |

### Layer 2: Justification

#### B. Component map

| Component | Depends on | Abstracted? |
| --- | --- | --- |
| Coordinator | Concrete store and injected processing callable. | Concrete; no coordinator interface. |
| Store | Existing async Supabase client. | Concrete; no repository interface. |
| Processing entry point | Handoff and outcome models. | Typed async callable; simulator replacement is required. |
| API transport | Existing auth and lifespan coordinator lookup. | Existing route/controller pattern. |

#### C. Decisions and cost disclosure

| Decision | Current requirement | What breaks today without it |
| --- | --- | --- |
| One coordinator lifecycle owner | Align task management with existing coordinator architecture. | Lifecycle changes spread across handlers and processors. |
| Concrete store module | Async durable owner-scoped persistence. | Supabase operations spread through execution orchestration. |
| Database transactions and guards | Atomic start, transition, cancellation, and publication. | Concurrent requests partially apply or overwrite outcomes. |
| Partial unique active-task index | NFR9 requires database-enforced one-active behavior. | Separate workers can create multiple active tasks. |
| Idempotency key and fingerprint | FR2 requires safe retry and double-submit behavior. | Uncertain starts duplicate or replay changed input. |
| Analysis execution token | Only current analysis may publish an outcome. | Stale completion can be mistaken for accepted work. |
| Typed processing callable | Replace analysis simulator without lifecycle changes. | Temporary processing logic becomes embedded in coordinator. |
| Owned coroutine registry | Analysis must outlive the extension HTTP response. | Work, exceptions, and shutdown cleanup become unobserved. |

#### D. Kept concrete / rejected

| Considered | Decision | Reason |
| --- | --- | --- |
| Separate `TaskManagement` responsibility class | Removed. | Coordinator already owns management and lifecycle. |
| Delegating `ApartmentSearchSites` wrapper | Removed. | No current coordination remains beyond the coordinator. |
| Coordinator classified as processing responsibility | Rejected. | It manages executions; it does not process listings. |
| Interfaces for coordinator and store | Rejected. | No stated interchangeable implementations. |
| One class per management mechanism | Rejected. | Workflow-derived methods fit on the existing coordinator pattern. |
| Generic task framework/event bus | Rejected. | Current scope is one apartment-search lifecycle. |
| Queue or scheduled stall sweeper | Rejected. | NFR8 specifies poll-time expiry without background jobs. |
| Separate result table | Not introduced. | One-row publication satisfies current atomicity needs. |
| LLM/prompt files | Not introduced. | Lifecycle management performs no inference. |
| Empty future responsibility classes | Not introduced. | Their mechanism specifications are outside this build. |

### Layer 3: Wiring

#### E. Dependency direction

Routes → controllers → `ApartmentSearchCoordinator` → concrete `ApartmentTaskStore` → existing async Supabase client.

Coordinator → injected analysis callable → `AnalysisOutcome` → coordinator `finish_analysis` → guarded store transaction. Processing code has no lifecycle-store dependency.

#### F. Composition root

`backend/src/app/main.py` lifespan constructs the store and coordinator once using the existing shared async database client. The explicit development setting selects the simulator. The apartment coordinator does not need an LLM client to construct or serve task status.

With no database configuration, dependency lookup returns 503. With no configured processing implementation, reject new starts with 503 before creation; existing status/results/cancel remain available when storage is configured. An existing task's done event must not claim analysis when no processing callable is available. Register the router and shut down coordinator-owned work before closing the shared database client. Do not restructure unrelated R1/R2/R3 startup code for this build.

#### G. End-to-end flow

1. Authenticate and validate the frontend or extension request.
2. Controller delegates directly to the apartment-search coordinator.
3. Coordinator invokes the relevant atomic store operation.
4. First valid done returns an analysis handoff after committing its claim.
5. Coordinator runs the injected processing entry point in owned async work.
6. Coordinator submits complete/fail through guarded finalization.
7. Polling reads persisted status; completed results are fetched separately.

### Layer 4: Backing and practical limits

| Choice | Reasoning and consequence |
| --- | --- |
| Database-authoritative task row | Refresh, reconnect, and multiple API workers share the same state. |
| Coordinator-owned policy | Preserves current task architecture without a duplicate management layer. |
| Database-enforced mutation guards | State read before an await cannot authorize a later unsafe write. |
| Memory-only execution handles | Local cancellation reduces work; database guards enforce correctness elsewhere. |
| Poll-time expiry | Crashed work releases its slot when the seeker polls or returns. |
| Fixed waiting/analysis clocks | Repeated callbacks cannot prolong blocked work indefinitely. |
| Queue-free dispatch | Process crash can lose execution; timeout permits a fresh task. |
| Explicit simulator mode | Temporary seeded results require deliberate development configuration. |
| Backend-specific build acceptance | Notification, adaptive polling, and reconnect UI require frontend integration. |

The revised design keeps the lifecycle requirements intact while assigning management to the coordinator. Processing responsibilities retain ownership of their own mechanism workflows and stage methods when implemented.
