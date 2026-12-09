> Browser extension integration update (2026-12-08): initiation now waits 60 seconds; subsequent apartment status/cancel operations have one 30-second total deadline including refresh/retries. The real adapter supports same-tab reload, alarm-driven current-session recovery, late controller adoption, and matching receipts. Cookie credentials are never transferred. Earlier demo-only or manual-only recovery descriptions below are historical. See [browser extension implementation](Browser_Extension_Initiation_Implementation_Plan.md).

# Implementation plan: Apartment Search Task Initiation and Display

Approved scope: the finalized C1–C7 specification, covering initiation, progress monitoring, cancellation, observed stages, and message rotation. Completion displays **Search completed**. Real extension execution, analysis, persistence certification, result retrieval, and listing presentation are subsequent work.

Sources: Task_Initiation_Progress_Cancellation_Frontend_Spec.md, apartment_sites.md (broader context only), skills/Implementation_architecture_skill.md, skills/Plan_output_format.md, skills/architecture-decisions-plan-format.md, skills/async_app_skill.md, skills/drift_analyzer.md, skills/logs_recorder.md, and skills/react_code_rules.md. Architecture decisions belong at the end of this file. No class per mechanism is introduced.

## 1. File and Module Structure

Paths are repository-relative. Frontend feature files belong under `frontend/src/features/apartment-search/`.

| File | Ownership |
| --- | --- |
| `types/task.ts` | Closed runtime schemas, inferred wire/UI types, adapter contract. |
| `api/apartmentSearchApi.ts` | Existing authenticated API client, validation, normalized outcomes. |
| `utils/taskState.ts` | Pure acceptance decisions and lifecycle/timeline reducer. |
| `utils/stageMessages.ts` | Approved immutable copy and nonrepeating selector. |
| `hooks/useApartmentSearch.ts` | Start, Retry, Cancel, synchronous guards, generations. |
| `hooks/useTaskPolling.ts` | All single-flight status reads, interval, resume, cleanup. |
| `hooks/useStageMessage.ts` | Cosmetic message timer/index only. |
| `components/search-controls.tsx` | Derived controls and pending feedback. |
| `components/search-progress.tsx` | Observed occurrences and accessible meaningful status. |
| `frontend/src/pages/ApartmentSearchPage.tsx` | Existing Frosted Sage theme and screen composition. |
| `frontend/src/mocks/apartmentSearchAdapter.ts` | DEV-only HTTP extension simulation and prepared input. |
| `frontend/src/mocks/fixtures/apartmentTaskBodies.ts` | Wire fixtures shared by frontend tests. |
| `frontend/src/main.tsx` | DEV-only adapter loading/injection. |
| `frontend/src/routes/AppRoutes.tsx` | `/apartment_search` route and dependency passing. |
| `frontend/src/lib/mockMode.ts` | Apartment HTTP demo excludes browser-backend interceptor. |
| `frontend/src/test/apartment-search/` | Contract, state, controller, polling, rotation tests. |
| `frontend/src/test/pages/ApartmentSearchPage.test.tsx` | Composition, controls, announcements. |
| `backend/src/services/apartment_search_sites/fake_task_service.py` | One process-local scenario service. |
| `backend/src/app/api/dependencies/apartment_search_sites.py` | Structural service contract and existing resolution. |
| `backend/src/app/api/controllers/apartment_search_sites.py` | Existing response projection, service typing. |
| `backend/src/app/api/routes/apartment_search_sites.py` | Service typing; preserve wire routes/models/auth. |
| `backend/src/core/config.py`, `backend/.env.example` | Explicit fake flag, validated scenario, documented defaults. |
| `backend/src/app/main.py` | Bind one fake instance when configured. |
| `backend/tests/services/apartment_search_sites/test_fake_task_service.py` | Controlled-clock lifecycle, replay, ownership, race tests. |
| `backend/tests/services/apartment_search_sites/test_frontend_task_contracts.py` | Real routes and authentication contracts. |
| `backend/src/services/deep_search/feature_sample_runs/apartment_task_initiation_display_sample_run.py` | Required stage-by-stage authenticated HTTP sample. |
| `frontend/scripts/apartmentSearchBrowserCheck.mjs` | Actual Playwright MCP acceptance runner and screenshots/report. |
| `frontend/src/test/setup.ts`, `frontend/tsconfig.app.json` | Matcher/Node typings needed for the build's included tests. |

Reuse existing schemas, exceptions, logger, coordinator, store, migration, authentication, header, theme, and UI controls. The fixed-step Deep Search timeline is preserved; apartment stages are observed occurrences. Prepared input is supplied at the page boundary; no requirements-gathering workflow is added.

### Ordered Build todos

- [x] T1 C1: Frontend wire schemas, types, API wrapper, normalized errors, contract fixtures/tests.
- [x] T2 C2: Shared fake service, dependency seam, explicit configuration, endpoint tests.
- [x] T3 C3: Injected extension contract and DEV-only HTTP adapter, isolated composition.
- [x] T4 C4: Pure reducer and controller initiation/retry lifecycle with immediate guards.
- [x] T5 C5: Single-flight polling, reconciliation, ordering, and cleanup.
- [x] T6 C6: Direct cancellation, uncertainty, retry, terminal-conflict reconciliation.
- [x] T7 C7: Timeline, rotation, controls, themed page, routing, accessibility.
- [x] T8: Implement and run the independent manual sample.
- [x] T9: Feature/regression checks, production isolation, and browser acceptance.

Writing plan documents is not a Build todo.

## 2. Contracts, Blueprint, and Runtime Journey

### A. Feature Map

```text
Apartment Search Sites
└─ Responsibility: Task Initiation and Display
   ├─ M1 Consistent interaction: C1 contracts/API, C2 scenario-backed endpoints
   ├─ M2 Initiation: C3 injected adapter, C4 controller and controls
   ├─ M3 Synchronization: C5 status coordination and scheduling
   ├─ M4 Cancellation: C6 authoritative cancellation and reconciliation
   └─ M5 Presentation: C7 observed occurrences and approved rotating copy
```

### B. Data Contracts

| Contract | Fields and rules | Owner |
| --- | --- | --- |
| TaskInputSnapshot | Version 1; nonblank requirements ≤20,000; 1–20 trimmed sites ≤200. | Existing Python model; matching frontend schema. |
| StartTaskRequest | UUID idempotency_key and captured input. | Immutable initiation intent. |
| TaskStatus | Eight-state enum, stage nullable ≤500, updated_at UTC microseconds. | Existing status response. |
| TaskReference | Status fields plus UUID task_id. | Creation/cancellation response. |
| TaskError | code, error, optional task_id; interpreted with HTTP status. | Existing task error model. |
| TaskUiState | Intent, tracked task, operation, uncertainty, availability, occurrences. | Pure reducer. |
| StageOccurrence | Task-local counter key, exact stage, presentation status. | Reducer-owned array. |
| TaskOutcome | Valid value or discriminated feature error. | API/adapter boundary. |
| ExtensionInitiationAdapter | Asynchronous initiation capability. | Injected boundary. |

Wire objects are closed. Status has no task ID; attach the captured request identity locally. Validate canonical calendar-valid `YYYY-MM-DDTHH:mm:ss.ffffffZ` timestamps and compare strings without losing microseconds. Authentication and FastAPI 422 errors have their own shapes. No wire revision, stage-ID object, completed history, credentials, or cancellation envelope is introduced.

### C. Supporting Actors and Interfaces

| Actor | Contract | Implementation |
| --- | --- | --- |
| apiFetch | Existing session-aware asynchronous JSON request. | Cookies, deadlines, refresh deduplication/retry. |
| ExtensionInitiationAdapter | initiate(intent: InitiationIntent) -> Promise<TaskOutcome<TaskReference>> | DEV HTTP adapter; unavailable production binding. |
| ApartmentTaskService | Existing lifecycle route capabilities. | Existing coordinator or fake service. |
| Clock | now() -> datetime | UTC clock or controlled test clock. |
| Message selector | selectNextMessage(messages: readonly string[], current: number) -> number | Random exclusion or deterministic selector. |
| Existing auth redirect | onUnauthenticated() -> void | Clear auth state and request sign-in. |

### D. Function, Hook, and Class Blueprint

| Signature | Purpose |
| --- | --- |
| createTask(request: StartTaskRequest) -> Promise<TaskOutcome<TaskReference>> | Submit captured intent and validate confirmation. |
| getTaskStatus(taskId: string) -> Promise<TaskOutcome<TaskReference>> | Associate validated status with requested identity. |
| cancelTask(taskId: string) -> Promise<TaskOutcome<TaskReference>> | Request authoritative cancellation. |
| normalizeTaskError(response: ApiResponse<unknown>) -> TaskFailure | Interpret transport and HTTP failures. |
| initiate(intent: InitiationIntent) -> Promise<TaskOutcome<TaskReference>> | Relay creation within finite adapter deadline. |
| useApartmentSearch(options: ControllerOptions) -> ApartmentSearchController | Own actions and asynchronous lifecycle coordination. |
| start(input: TaskInputSnapshot) -> Promise<void> | Guard and capture one accepted intent. |
| retryInitiation() -> Promise<void> | Replay exact uncertain key and input. |
| cancel() -> Promise<void> | Cancel confirmed active task. |
| acceptSnapshot(snapshot: TaskReference, generation: number) -> Acceptance | Enforce identity, ordering, and terminal protection. |
| taskReducer(state: TaskUiState, action: TaskAction) -> TaskUiState | Apply lifecycle and occurrence transitions. |
| useTaskPolling(options: PollingOptions) -> PollingHandle | Own status scheduling and cleanup. |
| requestStatus(reason: StatusReadReason) -> Promise<StatusReadOutcome> | Coalesce polling and reconciliation reads. |
| useStageMessage(options: StageMessageOptions) -> string | Rotate only eligible cosmetic copy. |
| selectNextMessage(messages: readonly string[], current: number) -> number | Exclude immediate repeats when possible. |
| SearchControls(props: SearchControlsProps) -> ReactElement | Render controls and forward actions. |
| SearchProgress(props: SearchProgressProps) -> ReactElement | Render accepted occurrences and status. |
| ApartmentSearchPage(props: ApartmentSearchPageProps) -> ReactElement | Compose prepared input and dependencies. |

FakeApartmentTaskService is one infrastructure class, not a mechanism class.

| Signature | Purpose |
| --- | --- |
| start_task(user_id: UUID, request: StartTaskRequest) -> TaskReference [raises: ApartmentTaskError] | Create or replay owned task. |
| get_task_status(user_id: UUID, task_id: UUID) -> TaskStatus [raises: ApartmentTaskError] | Observe elapsed scripted progression. |
| cancel_task(user_id: UUID, task_id: UUID) -> TaskReference [raises: ApartmentTaskError] | Evaluate completion before cancellation. |
| get_latest_task(user_id: UUID) -> TaskReference or None | Preserve latest-task capability. |
| get_task_results(user_id: UUID, task_id: UUID) -> TaskResults [raises: ApartmentTaskError] | Explicitly reject unsupported fake results. |
| handle_extension_event(user_id: UUID, task_id: UUID, event: ExtensionEvent) -> ExtensionDirective [raises: ApartmentTaskError] | Explicitly reject unsupported fake execution. |
| _advance(record: FakeTaskRecord, now: datetime) -> None [mutates: record.snapshot] | Apply elapsed changes; freeze terminals. |
| _change(record: FakeTaskRecord, state: TaskState, stage: str or None, now: datetime) -> None [mutates: record.snapshot] | Validate replacement snapshot and record actual mutation. |
| _owned(user_id: UUID, task_id: UUID) -> FakeTaskRecord [raises: TaskNotFoundError] | Resolve without disclosing ownership. |

### E. Runtime Flow: Data Object Journey

| Step | Reads | Produces or mutates |
| --- | --- | --- |
| Start | Prepared input and synchronous guard. | Captured input, UUID, immediate pending state. |
| Adapter | Intent. | Validated reference or categorized failure. |
| Existing route | Authenticated identity and validated request. | Fake record stored before confirmation. |
| Acceptance | Identity, generation, timestamp, terminal status. | Current task and observed occurrences. |
| Immediate polling | Confirmed task ID. | Status associated with captured identity. |
| Subsequent polling | Visibility, connectivity, pending promise. | Eligible nonoverlapping read every ten seconds. |
| Cancellation | Confirmed active task. | Cancelling feedback and direct mutation request. |
| Reconciliation | Conflict or returned reference. | Shared acceptance or coordinated status read. |
| Terminal | Accepted terminal snapshot. | Stop timers, show outcome, restore Start. |

```text
Prepared input → captured intent → StartTaskRequest → TaskReference
→ single reducer state → TaskStatus plus captured identity
→ accepted lifecycle/occurrence changes → terminal display
```

An active-task conflict supplies only identity; status confirms/adopts it without another creation. Tests and the sample are outside this request path.

### F. Method Detail

- Start sets the synchronous guard before awaiting; UUID is generated only for a new accepted intent. Feedback targets 200 ms. Retry uses exact original key/input. Adapter deadline defaults to 30 seconds; each HTTP request keeps 15 seconds.
- Snapshot acceptance checks task/generation before timestamp or stage. Older responses cannot mutate state. Equal identical responses are no-ops; equal conflicting responses retain state and trigger a bounded coordinated refresh. A terminal task cannot revive.
- Every status read uses one pending operation through refresh/retry. Ticks skip pending operations. Resume triggers coalesce. Cancellation joins a pending status read and may request one fresh follow-up. Unresolved inconsistency waits for a later eligible tick, avoiding loops.
- Reducer receives external values in actions. It generates no UUIDs, clocks, randomness, requests, or timers. New non-null stage completes previous occurrence; repeated/null stages do not. A→B→A appends three occurrences. Completed finishes final occurrence; unchanged-stage failed/stalled/cancelled interrupts it.
- Fake progression uses elapsed time, not poll count. Cancellation evaluates elapsed completion first. Changed values advance updated_at at least one microsecond; unchanged reads/replays preserve timestamps. Terminal records freeze. One shared async lock protects mutation; delays are outside the lock.

## 3. Async Execution, Drift Handling, and Diagnostic Logs

### Async map

| Group | Placement and ordering | Shared-state handling |
| --- | --- | --- |
| Start → creation → confirmation | Browser asynchronous sequential awaits. | Immediate guard and attempt generation. |
| Session refresh/retry | Existing asynchronous client sequence. | Existing refresh deduplication. |
| Status monitoring | Single asynchronous pending operation. | Shared promise across read reasons. |
| Poll and cancellation | Independent HTTP waits may overlap. | One snapshot acceptance path. |
| Backend routes/controllers | Existing async handlers await service. | Fake lock protects state decisions. |
| Existing synchronous authentication dependency | FastAPI runs verification in its existing thread pool. | Existing identity/session ownership retained. |
| Fake calculations | Small synchronous work within async service. | No await during record mutation. |
| Rotation | Browser timer. | Message index only. |
| Sample | Sequential async HTTP stages. | Isolated fake session. |

No new worker pool, blocking sleep, or background progression worker is needed. The event loop remains available during I/O waits. Existing synchronous authentication verification keeps its framework-managed thread placement.

### Per-method drift breakdown

| Method | Core behavior | Drifts handled, boundary and response | Left out and reason |
| --- | --- | --- | --- |
| createTask | Submit captured request. | Edge rejects invalid bodies; transport loss returns uncertainty. | Service idempotency is wrong boundary. |
| getTaskStatus | Read identified status. | Edge rejects malformed bodies; auth loss propagates sign-in outcome. | Ordering belongs to acceptance. |
| cancelTask | Request terminal mutation. | Edge timeout is unconfirmed; 409 reconciles; 404 explicit. | Optimistic cancellation prohibited. |
| normalizeTaskError | Classify response. | Edge invalid envelope becomes controlled unavailable. | Untrusted raw server text excluded. |
| initiate | Relay creation. | Edge deadline/unavailable capability becomes explicit outcome. | Real messaging outside scope. |
| useApartmentSearch | Coordinate lifecycle. | Core cleanup/replacement invalidates callbacks. | Global state unnecessary. |
| start | Capture intent. | Core synchronous guard rejects repeated activation. | Cross-tab enforcement belongs to backend. |
| retryInitiation | Replay intent. | Core missing intent disables retry; edits cannot change capture. | Fresh automatic key violates replay. |
| cancel | Cancel tracked task. | Core guard handles duplicates; completion reconciles; lost response keeps polling. | Real browser shutdown outside scope. |
| acceptSnapshot | Admit current state. | Core rejects stale identity/time/generation; equal conflict refreshes once. | New wire revisions excluded. |
| taskReducer | Apply transitions. | Core handles null/repeated stages and terminal interruptions. | Trust validated input. |
| useTaskPolling | Own monitoring. | Core hidden/offline/auth pauses; cleanup clears timers/listeners. | Distributed scheduling not live. |
| requestStatus | Share read. | Core coalesces triggers/refresh latency; failures retain progress. | Generic retry framework unnecessary. |
| useStageMessage | Rotate copy. | Core stage/pause/unmount resets or clears timer. | Task lifecycle is wrong boundary. |
| selectNextMessage | Select alternate. | Core handles zero/one messages with factual fallback. | I/O/concurrency not live. |
| SearchControls | Render actions. | UI edge disables pending actions and shows text. | Transport belongs to controller. |
| SearchProgress | Render history. | UI edge unknown stage uses factual copy; cosmetic copy is not live-announced. | Reconstruction forbidden. |
| ApartmentSearchPage | Compose screen. | Edge missing input/capability explains disabled Start. | New input/auth workflows excluded. |
| start_task | Create/replay. | Core lock protects active slot/key; changed input/active conflict 409. | Distributed durability outside fake. |
| get_task_status | Observe time. | Core missing/unowned 404; terminals frozen. | Poll count not progression. |
| cancel_task | Settle mutation. | Core elapsed terminal conflicts; cancelled replay unchanged. | Real execution outside scope. |
| get_latest_task | Latest owned record. | Core empty session returns null; progress evaluated consistently. | UI reload recovery excluded. |
| get_task_results | Reject unsupported. | Core owned lookup then existing typed unavailable. | Dummy listings expand scope. |
| handle_extension_event | Reject unsupported. | Core owned lookup then existing typed unavailable. | Real navigation excluded. |
| _advance | Apply script. | Core prevents backward progress/time and freezes terminals. | Workers unnecessary. |
| _change | Commit fake snapshot. | Core serializes mutations and advances time at least one microsecond. | Schema and scripted transition inputs already trusted. |
| _owned | Resolve ownership. | Core missing/unowned share 404. | Revalidating auth is wrong boundary. |
| sample entry point | Demonstrate HTTP stages. | Edge auth/HTTP errors print safe failure and exit nonzero. | DB/LLM outside increment. |

### Logs

Reuse homescout.apartment_search, run_id_var, and request middleware. INFO records fake selection, creation, and actual state mutations. Creation links intent key/task/user; subsequent events retain task correlation. WARN records silent recovery/degradation (adapter timeout, update-unavailable period, conflicting timestamp); ERROR records unrecovered failures. Exceptions are recorded once at their handling boundary. Frontend diagnostics are structured local events, not a new telemetry service. No requirement text, credentials, cookies, full bodies, reducer branch narration, message/timer spam. Repeated unavailable ticks do not repeat identical warnings.

## 4. Sample Runner and Deterministic Fixture Set

### 4.1 Required live sample runner

From backend/: `python -m src.services.deep_search.feature_sample_runs.apartment_task_initiation_display_sample_run`

The generic format's LLM sample is adapted to this HTTP-only scope. Mount existing authenticated routes with an isolated fake and real authentication verification, following the existing apartment lifecycle sample. Do not initialize production storage or call earlier mechanisms. Seed independent prepared requirements/site input as after upstream capture, not reused worked examples. Print Prepared handoff, Creation, Replay, Observed status, Cancellation, Terminal reconciliation, and Diagnostic trail. Never print credentials. Print safe typed/HTTP failures and exit nonzero. Capture logger events in memory; no report files, migrations, or database writes. Browser verification covers the JavaScript adapter/hooks/UI separately.

### 4.2 Deterministic fixture set

Pytest and Vitest/Testing Library use controlled clocks, deferred replies, and injected randomness. Cover bounds/closed schemas/calendar-valid microsecond timestamps; 401/404/409/422/503 envelopes; replay/changed key/active conflict/ownership/restart; elapsed progression/frozen cancellation; initiation guard/lost confirmation/exact retry; immediate/10-second polling/refresh latency/coalesced resume; stale identity/generation/time/equal conflict/terminal protection; cancellation completion race/lost response/retry; repeated/null/returning/missed stages; five-second rotation/unknown copy/pause/cleanup; focus/status announcements/no results calls; and production mock isolation.

## 5. Verification and Earlier-Mechanism Alignment

Run feature/backend lifecycle tests, frontend feature/page/auth/mock-mode regressions, typecheck/lint/production build and checkNoMock, the manual sample, and browser scenarios against FastAPI fake in one process. Verify rapid Start, offline/hidden resume, cancellation race, terminal cleanup, focus and status behavior. Existing database certification is not repeated or claimed.

During Build reconcile earlier context where needed: annotate Task_Management_Lifecycle_Implementation_Plan.md with this frontend follow-on and distinct fake selection; preserve apartment_sites.md future results scope while identifying completion-only increment; keep finalized C1–C7 constraints. Do not overwrite unrelated user context edits or mark future behavior completed.

### Build verification and local use

Implemented on 2026-12-07. The UI uses existing Frosted Sage tokens and shared shadcn primitives. Runtime schema bounds count Unicode code points to match Python; timestamp validation rejects invalid dates/year zero. Existing test-only TypeScript errors blocking production build were corrected using the Vitest matcher augmentation, Node typings, typed API responses, and supported environment/global stubs. Authentication behavior was not changed.

Verified: 46 apartment backend tests; 20 frontend feature tests across seven files; a full frontend regression run with 346 passing tests across 35 files; feature lint; production typecheck/build; production mock-isolation gate; required manual HTTP sample. The final adapter-specific test was also run in the final feature selection. Playwright MCP was installed separately under ignored `.tmp/apartment-search-tools/` because the session supplied no connected Playwright MCP tool. The actual MCP server was driven through its SDK client using headless Edge.

The five browser groups cover repeated Start/cancellation, real HTTP progression/rotation/completion/stopped polling/no results, lost creation confirmation with exact replay, malformed polling/reconnect/single-flight/mobile layout, and page-exit cleanup/unavailable adapter. Screenshots and the report are under ignored `.playwright-mcp/apartment-search/`. The manual sample uses an ephemeral locally signed JWT with the real authentication dependency, not a production account or auth override.

Normal backend development: explicitly set `APARTMENT_SEARCH_FAKE_ENABLED=true` and optionally `APARTMENT_SEARCH_FAKE_SCENARIO=waiting` (or happy/failed/stalled); use one worker. This is separate from the persisted analysis simulator. An existing authenticated session is required.

Self-contained browser demo: from backend run `python -m src.services.deep_search.feature_sample_runs.apartment_task_initiation_display_sample_run --serve --port 8001`. From frontend set `AUTH_API_PROXY_TARGET=http://127.0.0.1:8001` and run `node node_modules/vite/bin/vite.js --host=127.0.0.1 --port=5175`. Use the repository's existing localhost HTTPS certificate setup. Visit `https://127.0.0.1:5175/api/__sample/session` once, then `https://127.0.0.1:5175/apartment_search?apartment_demo=1`. The session endpoint exists only in the isolated sample fixture. Run `node frontend/scripts/apartmentSearchBrowserCheck.mjs` from the repository root for MCP verification.

The broader frontend suite initially suffered signup/older-page timeouts at default concurrency inside the sandbox. The final full run passed outside the sandbox with two workers. Production build retains the existing shared-bundle size and auth dynamic-import warnings. Existing user edits in apartment_sites.md and the finalized spec were preserved.

## 6. Architecture and Modularity Decisions

### Layer 1: Glance

Shape: feature-local React controller/reducer consume existing authenticated endpoints; extension initiation and backend fake selection are injected.

Seams: development initiation versus unavailable production capability; persisted coordinator versus in-memory service; accepted task history versus cosmetic rotation.

Components: API wrapper validates transport; controller/reducer own task; polling owns status scheduling; rotation owns copy; components render; fake owns dummy records.

### Layer 2: Justification

| Component | Owns | Depends on | Abstracted? |
| --- | --- | --- | --- |
| API wrapper | Validation/outcomes | apiFetch and schemas | Concrete. |
| Controller/reducer | Actions and accepted lifecycle/history | Adapter, API, polling | Concrete. |
| Polling hook | All status scheduling | API and acceptance | Concrete. |
| Rotation hook | Cosmetic timer/index | Occurrence and copy | Concrete. |
| Extension contract | Initiation capability | Feature contracts | Yes, explicit replaceable boundary. |
| Backend service contract | Existing route capabilities | Existing models | Yes, two selected implementations. |
| Fake | Process-local scenarios | Clock and existing contracts | Implements service contract. |

| Decision | Current requirement | What breaks without it |
| --- | --- | --- |
| Inject extension | Replaceable initiation specified | Controller couples to mock imports. |
| Structural backend contract | Same routes accept coordinator or fake | Parallel routes or misleading typing. |
| Feature API wrapper | One contract/error interpretation | Hooks disagree on malformed responses. |
| Shared reducer | One lifecycle/timeline owner | Poll/cancel histories conflict. |
| Polling hook | Reconciliation shares status single-flight | Overlapping reads. |
| Rotation hook | Cosmetic state separate | Polls reset rotation/task ownership duplicates. |
| Fake async lock | Shared replay/active decisions | Concurrent creates violate fake invariants. |
| DEV-only composition | Mock code excluded from production | Fake initiation ships. |

Rejected: mechanism classes, new responsibility class, global store, state-machine dependency, generic retry framework, new repository/migration, wire revision/history, LLM layer, generalized timeline framework. Each lacks a current requirement beyond the concrete solution.

### Layer 3: Wiring

Dependency direction: page → controller → adapter contract/API/polling; API → session client/schemas; controller → reducer → presenter; routes/controllers → service contract ← coordinator/fake; rotation cannot mutate task state.

Composition roots: frontend main.tsx dynamically loads DEV adapter and prepared input; AppRoutes passes dependencies; backend main.py chooses one shared fake only with an explicit flag; tests/sample override dependencies and clocks. Fake selection is separate from APARTMENT_SEARCH_SIMULATOR_ENABLED. Apartment HTTP demo leaves browser-backend interception disabled, preserving real HTTP/auth refresh.

Request journey: click → captured intent → adapter → existing authenticated route → selected service → validated reference → shared acceptance → reducer → UI; subsequent status/cancel/reconciliation follow the same acceptance path; terminal state stops timers.

### Layer 4: Backing

| Approach | Reasoning |
| --- | --- |
| Separate fake flag | Existing analysis simulator still uses persistence. |
| Fake independent of database prerequisite | Frontend demo does not need task storage. |
| Existing routes/auth | Exercises actual ownership and session boundary. |
| Canonical strings | Preserve microsecond ordering. |
| Shared status coordination | Conflicts and polls use same endpoint. |
| Separate operation/task states | Communication loss cannot establish terminal outcome. |
| Occurrence counter | Returning stage strings need distinct keys. |
| Callback invalidation | Existing client owns abort signal. |
| One-process fake | No distributed dummy datastore required. |
| HTTP sample | No LLM mechanism exists here. |
