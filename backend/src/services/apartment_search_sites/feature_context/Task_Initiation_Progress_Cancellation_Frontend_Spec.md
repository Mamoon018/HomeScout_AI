> Browser extension integration update (2026-12-08): initiation now waits 60 seconds; subsequent apartment status/cancel operations have one 30-second total deadline including refresh/retries. The real adapter supports same-tab reload, alarm-driven current-session recovery, late controller adoption, and matching receipts. Cookie credentials are never transferred. Earlier demo-only or manual-only recovery descriptions below are historical. See [browser extension implementation](Browser_Extension_Initiation_Implementation_Plan.md).

# Task initiation, cancellation, and progress: mechanisms and components

2026-12-13 integration: the existing extension adapter and apartment-search hook
also deliver and display UI-action acknowledgement/execution. Those events use
the initiation key plus `(task_id, ss_id)` and do not overwrite HTTP task status.
Late events for obsolete or terminal tasks are ignored. Terminal action cleanup
also removes the frontend’s saved initiation intent to prevent automatic replay
of cleared work. See [Flow-D/E/F implementation](WebSocket_UI_Agent_Action_Implementation_Plan.md).

Status: finalized mechanism/component approach choices for the MVP frontend increment. Critical choices remain explicit implementation constraints.

## 1. Purpose and scope

Provide a webpage through which an authenticated apartment seeker can start a search, cancel an active search, and follow its current stage. When the task completes, show **Search completed**.

This specification combines Flow-A (initiation), Flow-B (cancellation), and Flow-C (progress monitoring) into one technical process flow. It follows [the process-flow guide](../../../../../skills/process_flow_of_feature.md) and the [apartment-search feature context](apartment_sites.md).

Frontend responsibility placement and the finalized C4/C7 decisions follow [react_code_rules.md](../../../../../skills/react_code_rules.md). All 14 nuance approaches are now finalized: C1 retains its earlier approvals; C2, C3, C5, and C6 reflect the current approvals; C4 and C7 are selected under the delegated decision scope. The critical decision sections remain in place as constraints for implementation.

### Build in this increment

- Frontend controls, task state management, polling, cancellation, progress timeline, and message rotation.
- A replaceable mock extension adapter that accepts initiation input and relays the creation response.
- Reuse the existing apartment-search endpoint contracts, validation, and authentication integration; add matching frontend schemas and a feature-specific client wrapper.
- A shared in-memory fake task service providing consistent dummy creation, status, and cancellation responses.
- Deterministic scenarios for testing likely success and failure cases.

### Future implementations behind the same boundaries

- Real browser-extension messaging, navigation, and task execution.
- Backend agent workflows, collection, analysis, and execution shutdown.
- Integration and verification of real task storage and atomic one-active-task enforcement, whose backend implementations already exist and are preserved.
- Result retrieval, listing presentation, notifications, and saved listings.

No new production database component is needed for this frontend increment. The repository already contains apartment-search lifecycle routes, schemas, a coordinator, a Supabase store, and a database migration. Preserve those implementations; the development/test fake substitutes behind the existing boundary instead of creating parallel routes or changing the normal backend to use dummy data. In-memory dummy data is intentionally cleared when the fake service restarts. Save-before-confirmation remains a requirement for the real backend and is already represented by its store-backed creation path; this increment does not rebuild or certify that path.

## 2. Confirmed product decisions

| Decision | Specification |
| --- | --- |
| Cancellation before task identity is known | Cancel may be visible during initiation but remains disabled until a valid task ID is received. |
| Authentication | The extension returns task identity and confirmation. Polling and cancellation reuse the webpage's existing authenticated session. Do not introduce extension-supplied authentication credentials. |
| Stage completion | The frontend receives one current stage. When an accepted response contains a different stage value, the previously displayed stage is marked successfully completed and the new stage is shown as current. No completed-stage list or event-history API is required. |
| Concurrent searches | Allow one active task per user. Frontend controls prevent ordinary repeated activation; the existing backend migration/store boundary implements authoritative enforcement. Reuse its conflict contract, and simulate it in the fake. |
| Creation and persistence | Simulate creation using in-memory dummy records now. Save-before-confirmation remains a requirement for the future real backend. |
| Completed task | Show **Search completed**, stop polling and message rotation, and make Start Search available. Result retrieval and presentation are outside this increment. |

### Consequences of the stage-completion rule

Stage and task state have distinct meanings. A stage is the current unit of work; state describes the task lifecycle. Every changed stage value is a successful handoff from the previous stage under this product contract. Both the fake and the future backend must honor that meaning.

- Compare stage identity only after accepting the response as current for the tracked task.
- Repeating the same stage does not complete it, add an entry, or restart message rotation.
- A changed stage completes the previously displayed entry and appends the new current entry.
- A failed, stalled, or cancelled state without a stage change does not complete the current entry. Show it as interrupted or stopped.
- A completed task completes the final displayed stage even when its stage value is unchanged, then shows **Search completed**.
- A null stage means no stage has been supplied; it is not a new stage and does not complete an entry.
- Stages that occur entirely between polls are not reconstructed. The MVP timeline shows observed stages, not guaranteed exhaustive execution history.
- The existing API represents `stage` as one nullable string, not an ID/label object. Compare the exact non-null string value for stage identity. Keep frontend rotating messages separate from that value. Returning to a previously used stage value, if necessary, creates a new timeline occurrence rather than modifying its old completed entry.

## 3. Requirements and references

References such as A-FR-4 and C-NFR-7 refer to the supplied Flow-A/B/C requirements. Apply the confirmed decisions above wherever they refine the original wording.

| Area | Effective requirement |
| --- | --- |
| Initiation | One-click Start; immediate disabled control and pending feedback; extension-mediated creation; success only after valid task confirmation; understandable errors and finite waiting. |
| Identity | Preserve the submitted search requirements and correlate the confirmation with its initiation attempt. |
| Cancellation | Direct webpage-to-backend request; immediate pending feedback; authoritative confirmation; safe retry; actual terminal outcome if the task already ended. |
| Polling | First request immediately after confirmation; subsequent requests on a 10-second schedule while visible and online; no overlapping status requests. |
| Progress | Backend state and stage drive the UI; a new stage completes the previous displayed stage; approved frontend messages rotate every five seconds. |
| Reliability | Keep last confirmed progress on communication failure; reject obsolete responses; stop timers on terminal state or page exit. |
| Accessibility | Preserve focus; express status through text; do not repeatedly announce cosmetic message changes. |

The 200 ms initiation-feedback target comes from A-NFR-3. Browser timers are scheduling targets under normal conditions, not hard real-time guarantees.

## 4. Combined runtime flow

```mermaid
flowchart TD
    A[User clicks Start Search] --> B[Disable Start and show Starting search]
    B --> C[Extension adapter receives initiation input]
    C --> D[Mock extension submits creation request]
    D --> E[Endpoint invokes shared in-memory fake task service]
    E --> F[Adapter relays confirmed task ID and snapshot]
    F --> G[Frontend accepts snapshot and enables Cancel if active]
    G --> H[Immediately request status]
    H --> I[Apply current state and stage to timeline]
    I --> J{Terminal state?}
    J -- No --> K[Poll on 10-second schedule]
    K --> H
    J -- Yes --> L[Stop polling and message rotation]
    L --> M[Show terminal message and enable Start]

    G --> N[User clicks Cancel while task is active]
    N --> O[Disable Cancel and show Cancelling]
    O --> P[Webpage calls cancel endpoint directly]
    P --> Q[Apply authoritative returned snapshot]
    Q --> J
```

Polling continues while cancellation is uncertain. A confirmed terminal snapshot from either request path settles the UI. A failed request alone never establishes that the task failed or was cancelled.

## 5. Mechanisms and component map

| Mechanism | Component | System-design placement |
| --- | --- | --- |
| M1. Consistent task interaction | C1. Task contracts and authenticated API client | API request/response; edge abstraction |
| M1. Consistent task interaction | C2. Scenario-backed task endpoints | API request/response; simulated backend business logic; temporary in-memory data |
| M2. Search initiation | C3. Extension initiation adapter | Edge abstraction |
| M2. Search initiation | C4. Frontend task controller and controls | Frontend UI/UX and orchestration |
| M3. Progress synchronization | C5. Polling coordinator | Frontend behavior and API interaction |
| M4. Cancellation | C6. Cancellation coordinator | Frontend behavior and API interaction |
| M5. Progress presentation | C7. Timeline and message presenter | Frontend UI/UX |

An edge abstraction is a small interface around an external dependency, allowing its mock implementation to be replaced later. A component is a coherent, testable capability; it need not correspond to a separate service or package.

## M1. Consistent task interaction

### C1. Task contracts and authenticated API client

**Placement:** API request/response and frontend edge abstraction.

**Goal:** Give initiation, polling, and cancellation a common task representation and authenticated request behavior.

**Problem solved:** Prevent incompatible dummy responses, malformed data, and communication errors from producing contradictory UI states.

**Requirements:** A-FR-3/4/6, A-NFR-5, B-NFR-6, C-FR-1, C-NFR-2/4/7/8, and the confirmed session-reuse decision.

#### Mandatory work independent of approach

- Reuse the existing creation, status, cancellation, and error contracts listed below; define matching frontend runtime schemas rather than new backend models.
- Validate task responses before updating the controller.
- Reuse the existing session-aware API client for direct frontend requests.
- Separate communication failure, expired authentication, malformed responses, and actual task failure.
- Treat task IDs as identifiers, not proof of permission.

#### Nuance 1: Consistent contracts across Python and TypeScript

**Finalized approach: explicit FastAPI models and matching frontend schemas.** Reuse the models in [the existing schema module](../../../schemas/apartment_search_sites.py), and implement matching frontend runtime schemas for the responses this flow consumes. Runtime validation protects the UI; focused contract checks detect drift. Do not generate a second backend contract or introduce a code-generation pipeline for this increment.

FastAPI response models support output validation, filtering, and API documentation. [Official documentation](https://fastapi.tiangolo.com/tutorial/response-model/) The current controllers return `JSONResponse` directly, so do not assume the route's `response_model` revalidates that outgoing response. The existing store parses lifecycle results into Pydantic models; the fake must likewise construct/validate the existing models before serializing them, and the frontend must still validate received data.

#### Nuance 2: Consistent error interpretation

**Finalized approach: a feature-specific client wrapper over the existing API client.** Normalize network, authentication, response-validation, and task errors once without changing unrelated features. Reuse `apiFetch` for HTTP/session behavior; the apartment-search wrapper translates its results and validates successful response bodies before returning feature-level outcomes to the controller. This follows the existing R1/R2/R3 feature-wrapper pattern.

#### Critical decision choices

Generally mandatory decisions: response validation, error categories, timeout ownership, authenticated ownership checks.

Context-specific decisions: reuse cookie-based sessions, preserve initiation correlation, expose only one current stage, and adapt the existing `TaskReference` and lightweight `TaskStatus` responses into one frontend view without changing their wire shapes.

#### Existing backend contracts to reuse

Source of truth: [schemas](../../../schemas/apartment_search_sites.py), [routes](../../../app/api/routes/apartment_search_sites.py), [controllers](../../../app/api/controllers/apartment_search_sites.py), and [task errors](../../../exceptions/apartment_search_sites.py).

```text
TaskInputSnapshot
  version: 1
  requirements: string
  target_sites: string[]

StartTaskRequest
  idempotency_key: UUID
  input: TaskInputSnapshot

TaskStatus
  state: TaskState
  stage: string | null
  updated_at: UTC timestamp

TaskReference extends TaskStatus
  task_id: UUID

TaskError
  code
  error
  task_id?: UUID
```

- `idempotency_key` identifies one logical initiation intent, including retries. Reuse this UUID and its exact `input`; do not add `request_id` or `search_requirements` fields.
- Match existing input bounds: nonblank requirements of at most 20,000 characters, 1–20 nonblank target sites of at most 200 characters each, and version 1. Models forbid extra fields.
- `stage` is a string of at most 500 characters or null. Use it directly for the agreed stage-change completion rule; no stage ID/label object is sent.
- `updated_at` is the existing ordering field. Do not add a wire `revision` field. Preserve microsecond precision when comparing it; see the contract-alignment note in C5.
- A status response intentionally has no task ID. The wrapper associates it with the task ID captured for that request and rejects callbacks from obsolete frontend generations.
- The document's term **snapshot** means the current task information, not a new backend model: creation/cancellation return `TaskReference`; polling returns `TaskStatus`. A combined frontend view may add the already-known task ID locally.
- No `completed_stage_ids`, full stage-history payload, separate polling credentials, cancellation outcome envelope, or replacement error model is needed.
- Authentication data must not appear in URLs, progress messages, or logs. Creation derives user identity from authentication, not an arbitrary supplied user ID.

| Existing route | Existing response and use in this frontend increment |
| --- | --- |
| `POST /api/apartment-search/tasks` | `202 TaskReference`, for creation or replay. The mock extension adapter submits `StartTaskRequest` and relays the result. Do not assume the initial state is `created`; the current store starts a new task in `collecting`. |
| `GET /api/apartment-search/tasks/{task_id}/status` | `200 TaskStatus`, containing only `state`, `stage`, and `updated_at`. Use for polling and conflict reconciliation. |
| `POST /api/apartment-search/tasks/{task_id}/cancel` | `200 TaskReference` for cancellation or cancelled replay. No `outcome`/`task` envelope. |
| `GET /api/apartment-search/tasks/latest` | `200 TaskReference` or null. Already exists; do not create a replacement. Recovery on reload is not added to this increment by listing it here. |
| `GET /api/apartment-search/tasks/{task_id}/results` | `200 TaskResults`. Already exists; do not call it in this increment, which shows only **Search completed**. |
| `POST /api/apartment-search/tasks/{task_id}/extension` | Accepts `ExtensionEvent`, returns `ExtensionDirective`. Preserve it; real extension execution remains outside this increment. |

#### Existing error contracts and frontend normalization

- `409 task_already_active` includes the existing `task_id`. The wrapper/adapter exposes that conflict; the controller reads that task's status and adopts it without issuing another creation request. The conflict body itself is not a full task confirmation.
- `409 idempotency_key_reused` means the same key was used with different input. Explain the rejection; do not silently replace the key and create a fresh task.
- `409 terminal_task` on cancellation means the task is already completed, failed, or stalled. Fetch its existing status to display the actual terminal outcome. Do not invent an `already_ended` wire response or assume cancellation succeeded.
- `404 task_not_found` covers missing and unowned tasks. Do not infer success or disclose ownership.
- Known `503` task/storage/processing errors map to unavailable behavior while preserving confirmed task state.
- FastAPI request-validation failures use `422 { detail: ... }`, not `TaskError`. Validate/normalize that separate shape and show an understandable rejection.
- Authentication errors use the existing authentication response contract and shared refresh behavior. They need not contain `task_id` or every `TaskError` field.

Review status codes and error codes together. A local discriminated result such as `network`, `timeout`, `unauthenticated`, `rejected`, `active_task`, `already_ended`, or `unavailable` is a frontend interpretation, not a new backend response contract.

The existing [API client](../../../../../frontend/src/lib/apiClient.ts) already includes session cookies, finite request timeouts, and refresh handling. Reuse it rather than storing credentials received from the extension.

**Verification milestone:** Valid snapshots are accepted; malformed responses and authentication failures yield controlled outcomes without changing confirmed task state.

### C2. Scenario-backed task endpoints

**Placement:** API request/response and simulated backend business logic, backed by in-memory dummy records.

**Goal:** Provide coherent creation, status, and cancellation behavior through the actual endpoint boundary.

**Problem solved:** Independent canned responses cannot reliably simulate cancellation races, duplicate initiation, or consistent task progression.

**Requirements:** A-FR-4, A-NFR-4, B-FR-3, B-NFR-2/5/6, C-NFR-6/7; confirmed in-memory creation decision.

#### Mandatory work independent of approach

- Reuse the existing routes, schemas, controller projection, and authentication dependency; do not define parallel task endpoints.
- Inject the fake task service behind a replaceable service boundary.
- Share state across creation, status, and cancellation.
- Simulate one active task per user and idempotent retries.
- Keep fake scenarios explicitly configured for development/tests.

#### Nuance 1: Placement of simulated task behavior

**Finalized approach: Existing FastAPI routes with an injected fake service.** Exercises the existing contracts and authentication integration while substituting dummy behavior behind the coordinator dependency. No new task router is built.

FastAPI dependency overrides support substituting implementations during tests. [Official documentation](https://fastapi.tiangolo.com/advanced/testing-dependencies/)

#### Nuance 2: Deterministic stage progression using in-memory dummy data

**Finalized approach: A predefined time-based scenario evaluated on status requests.** Gives a realistic manual demo without background workers. Tests can control the clock. Cancellation freezes the outcome.

The finalized fake uses in-memory records, as agreed. Persistence is not part of this increment.

#### Critical decision choices

Generally mandatory decisions: fake-service lifecycle, ownership, error responses, and deterministic scenario selection.

Context-specific decisions:

- Run the in-memory fake in one process. It is not a shared multi-worker datastore.
- Use one shared fake instance for the scenario session, not a new instance per HTTP request. Substitute it through the existing coordinator dependency in test/development composition, leaving the normal application binding unchanged.
- Compute scenario progression from elapsed time since task creation, using a controllable clock. Status requests observe the current scripted stage; they do not advance a counter merely because a poll occurred. No background progression worker is created.
- Store the dummy record before returning simulated creation confirmation.
- Reusing an `idempotency_key` with the same `input` returns the same task; changed input returns the existing `409 idempotency_key_reused` contract.
- Another initiation while a task is active returns `409 task_already_active` with its task ID. The frontend follows with the existing status call to show that task rather than creating a second one.
- `completed`, `failed`, `stalled`, and `cancelled` are terminal for this increment.
- Repeated cancellation leaves a cancelled record unchanged and returns `TaskReference`. Cancellation after completion, failure, or stall returns `409 terminal_task`; a subsequent status call supplies the actual outcome.
- Before cancellation, evaluate any elapsed scripted terminal transition so a task already completed at that time returns the existing terminal conflict. After cancellation, freeze the scenario: later elapsed time must never advance it to completion.
- A changed stage always represents successful completion of the previous stage, including in fake scenarios.
- Scenario definitions live in development/test configuration, not arbitrary production user input.
- Restart clears fake records. Preserve the existing production coordinator/store/migration; durability and atomic one-active enforcement are not rebuilt or verified by this frontend increment.

**Verification milestone:** Create, poll, cancel, and poll again produce a coherent history; retries and repeated cancellations do not produce extra fake tasks or transitions.

## M2. Search initiation

### C3. Extension initiation adapter

**Placement:** Frontend edge abstraction representing the extension boundary.

**Goal:** Start through a replaceable extension interface while the real extension does not exist.

**Problem solved:** Avoid coupling frontend orchestration to either temporary dummy responses or a prematurely chosen extension transport.

**Requirements:** A-FR-3/4/5/6, A-NFR-3/5.

#### Mandatory work independent of approach

- Accept a captured requirements payload and initiation ID.
- Submit creation through the mock extension implementation and relay confirmation.
- Simulate extension unavailable, delayed response, and backend rejection.
- Match responses to the initiating request.
- Return task identity, not authentication credentials.

#### Nuance 1: Representation of the missing extension

**Finalized approach: An injected asynchronous adapter.** The mock implements the future input/output interface and can call the development creation endpoint without implementing extension messaging.

The mock adapter owns the simulated extension-side creation request. The page controller calls the adapter rather than calling creation directly.

#### Nuance 2: Initiation timeout with an uncertain creation outcome

**Finalized approach: Retry the same logical request with the same `idempotency_key`.** Handles a lost confirmation without duplicating creation. The fake mirrors the existing backend's replay behavior.

#### Critical decision choices

Generally mandatory decisions: input validation, response deadline, correlation, and handling late callbacks.

Context-specific decisions:

- Snapshot requirements on Start so later edits do not mutate a pending attempt.
- On the first accepted Start click, C4 generates one UUID `idempotency_key` before calling this adapter. The adapter sends that key and the captured `input` in the existing `StartTaskRequest`. This is separate from the backend-generated `task_id` returned on confirmation.
- Preserve the original ID and requirements when retrying an uncertain attempt.
- A timeout means initiation is unconfirmed, not that no task was created.
- Keep a finite configurable adapter deadline; a proposed initial value is 30 seconds to accommodate the existing request timeout and session refresh path. This is a design default, not an existing product commitment.
- Ignore callbacks from superseded attempts. Do not silently interpret a late response as confirmation for a different Start action.
- Reuse the existing session in the mock's same-origin HTTP request. The real extension's authentication transport is future integration work.
- Keep the adapter interface free of mock implementation imports. The browser-side simulated adapter is loaded only through development composition and injected into the feature; feature code and pages must not import `mocks/`.

**Verification milestone:** Unavailability, rejection, and timeout do not produce false success; retrying a lost confirmation returns the existing fake task.

### C4. Frontend task controller and controls

**Placement:** Frontend UI/UX and state orchestration.

**Goal:** Coordinate initiation, current task identity, pending operations, and controls.

**Problem solved:** Prevent contradictory states such as an enabled Start during an active search or cancellation before a task ID exists.

**Requirements:** A-FR-1/2/4, A-NFR-1/3, B-FR-2/4, B-NFR-3; confirmed Cancel availability decision.

#### Mandatory work independent of approach

- Own current task identity and the latest accepted snapshot.
- Own local initiation/cancellation request state separately from task state.
- Derive control visibility, availability, and pending messages.
- Discard callbacks from previous frontend attempts or tasks.
- Hand accepted snapshots to polling and presentation.

#### Nuance 1: Organization of frontend lifecycle state

**Finalized approach: A feature-local reducer and controller hook.** Uses existing React capabilities and centralizes transitions without a new dependency.

**Reasoning under the React rules:** A hook owns event-driven behavior, a pure reducer centralizes transitions, components render and forward interactions, and API modules own transport. A state-machine dependency or global store adds ownership and setup beyond this single-page flow. The reducer is shared with C7's observed timeline; C7 must not create another copy of task lifecycle state.

React reducers consolidate state transitions into an explicit update function. [Official documentation](https://react.dev/reference/react/useReducer)

#### Nuance 2: Immediate repeated Start activation

**Finalized approach: A synchronous in-flight guard plus derived disabled controls.** Stops a second handler execution immediately and visibly communicates the pending operation.

The guard belongs to the controller hook, using a ref that is set before any asynchronous work. Rendered disabled/pending states come from reducer state, rather than from independent component flags. A command queue or separate single-flight command framework is unnecessary for one Start entry point.

The frontend guard does not replace authoritative backend enforcement across tabs and clients. Reuse the existing backend conflict behavior rather than adding a second enforcement implementation.

#### Critical decision choices

Generally mandatory decisions: state ownership, allowed transitions, pending-state feedback, and cleanup ownership.

Context-specific decisions:

```text
Local operation state: idle | starting | cancelling | uncertain
Backend task state: created | collecting | waiting_for_user |
                    analyzing | completed | failed | stalled | cancelled
```

- `cancelling` is a frontend request condition, not proof of backend cancellation.
- The controller hook owns Start/Cancel actions and a pure feature reducer owns state transitions. Polling, cancellation, and adapter callbacks feed that single acceptance path; no UI component calls an endpoint directly.
- Generate the initiation UUID only after the synchronous Start guard accepts a new intent. Retain it and the exact `input` while the outcome is uncertain; a Retry action reuses both. A new search after a settled terminal task receives a new key.
- Separate local request status from its uncertainty reason so creation uncertainty does not accidentally expose cancellation without a task ID, and cancellation uncertainty does not enable a second active search.
- Make the current task generation explicit in hook-owned lifecycle state/refs. Increment it on task replacement and invalidate pending callbacks on cleanup; keep module-level mutable state out of the controller.
- Keep the reducer pure: it never generates UUIDs, makes requests, reads the clock, selects random messages, or starts timers. Action handlers/effects supply those values.
- Show pending initiation feedback within 200 ms under normal supported-browser conditions.
- Start is unavailable during initiation and while the tracked task is active.
- Cancel can appear during initiation but remains disabled until an active task ID is confirmed.
- After confirmed cancellation, restore Start and retain a short cancellation message.
- After completion, show **Search completed** and restore Start.
- During uncertain initiation, offer retry of the same attempt rather than a fresh uncorrelated creation.

**Verification milestone:** Repeated activation produces one pending initiation, and controls remain consistent through creation, uncertainty, active tracking, and terminal outcomes.

## M3. Progress synchronization

### C5. Polling coordinator

**Placement:** Frontend behavior and authenticated API interaction.

**Goal:** Keep the displayed task current with bounded, non-overlapping requests.

**Problem solved:** Avoid accumulating requests, stale state restoration, abandoned timers, and false task failures after network errors.

**Requirements:** C-FR-1/4, C-NFR-1/2/5/7/8/9, B-NFR-3.

#### Mandatory work independent of approach

- Request status immediately after task confirmation and authenticated-session availability.
- Poll on the specified 10-second schedule while visible and online.
- Permit at most one pending status operation, including session refresh and retry.
- Refresh when visibility/connectivity returns; coalesce simultaneous resume triggers.
- Preserve last confirmed progress on transient failure.
- Stop scheduling on a terminal state, task replacement, or page exit.

#### Nuance 1: Poll scheduling

**Finalized approach: A 10-second interval with an in-flight guard.** Matches the written cadence; skips ticks while the previous operation remains pending. Clear the interval on cleanup.

Browser timing is approximate. MDN discusses recursive timeouts when work may outlast an interval. [Timer guidance](https://developer.mozilla.org/en-US/docs/Web/API/Window/setInterval)

#### Nuance 2: Obsolete-response protection

**Finalized approach: Backend timestamps with task identity, frontend generation, and terminal-state protections.** Reuses the existing `updated_at` contract without adding a wire field. Preserve timestamp precision and define equal-timestamp behavior.

#### Critical decision choices

Generally mandatory decisions: request deadlines, retry behavior, response ordering, and cleanup.

Context-specific decisions:

- Accept only snapshots for the active task and frontend generation.
- Use `updated_at` to reject older snapshots. Validate the existing fixed `YYYY-MM-DDTHH:mm:ss.ffffffZ` UTC representation and compare canonical strings. JavaScript `Date` milliseconds alone would discard ordering precision; no date library or precision-losing conversion is needed for the fixed backend format.
- Equal timestamps with identical fields are a no-op. Equal timestamps with conflicting fields are an invalid/inconsistent response: retain confirmed state and request a fresh status rather than inventing an order.
- Once a terminal snapshot is accepted, an active snapshot must not revive the task.
- Apply these checks before comparing stage values, so an old stage cannot falsely complete the current one.
- Keep the existing 15-second per-request timeout initially. Session refresh may extend a complete operation; keep the in-flight guard active through it.
- A failed poll shows **Updates temporarily unavailable** and preserves confirmed progress. Subsequent eligible ticks retry; no elaborate retry framework is needed.
- Reuse existing authentication refresh. If it cannot recover, suspend unauthorized polling and ask the user to sign in again.
- Pause message rotation while updates are unavailable to avoid suggesting fresh progress; resume on recovery.
- Clear scheduling on page exit and invalidate callbacks. Actual transport abort is optional if results are safely ignored; the current API client's internal abort signal must not be assumed to support caller cancellation without a change.

React recommends effect cleanup to prevent stale asynchronous results from affecting current UI. [Official guidance](https://react.dev/learn/synchronizing-with-effects)

**Verification milestone:** Slow requests never overlap; an old poll cannot revive a cancelled task or falsely advance its stage; leaving the page stops scheduling and makes pending callbacks harmless.

**Contract-alignment constraint:** The finalized timestamp approach reuses the existing API. The SQL migration advances `updated_at` by at least one microsecond on an actual update, and the schema serializes UTC timestamps with six fractional digits. The fake must preserve that ordering property.

## M4. Cancellation

### C6. Cancellation coordinator

**Placement:** Frontend behavior and direct API interaction; authoritative state mutation is behind the backend service boundary.

**Goal:** Turn a cancellation click into a confirmed and accurately presented outcome.

**Problem solved:** Avoid false cancellation confirmation, permanently disabled retry, and incorrect feedback when completion wins the race.

**Requirements:** B-FR-1/3/4, B-NFR-1–6, A-NFR-2.

#### Mandatory work independent of approach

- Call the existing cancellation route directly from the webpage using the confirmed task ID.
- Disable Cancel and show **Cancelling...** immediately.
- Keep status monitoring available while the outcome is uncertain.
- Apply returned snapshots through the same controller rules as polling.
- Restore appropriate controls after confirmation or recoverable failure.

#### Nuance 1: Source of cancellation confirmation

**Finalized approach: Return the authoritative task snapshot from cancellation.** Already represented by the existing `200 TaskReference`; polling can recover if the response is lost. An already-ended conflict requires a status read. Both successful paths use the same acceptance rules.

#### Nuance 2: Safe repeated cancellation

**Finalized approach: An idempotent terminal-state operation.** Repeating cancellation returns the cancelled task unchanged. Existing `409 terminal_task` for other terminal states is reconciled through status; no wire change is required.

#### Critical decision choices

Generally mandatory decisions: ownership validation, uncertain outcomes, repeat requests, and concurrent updates.

Context-specific decisions:

- On `409 terminal_task`, fetch `/{task_id}/status` to determine the terminal outcome. An already-completed task produces **Search completed** or **Search already completed**, not **Task cancelled**. If reconciliation fails, preserve confirmed state and show that the final outcome could not yet be retrieved.
- Route reconciliation status reads through C5's single-flight status coordinator so they do not overlap an already-pending poll. A fresh read can follow that operation if its response does not resolve the conflict.
- A timeout means cancellation is unconfirmed. Keep checking status and allow retry after the call settles if the task remains active.
- A forbidden or rejected request must not change the frontend to cancelled.
- Stop old-task timers before allowing another search after confirmed cancellation.
- Future extension shutdown is outside this increment. The fake simulates terminal state; it does not stop real browser work.

**Verification milestone:** Successful cancellation, repeat cancellation, already-ended tasks, and a lost cancellation response all converge to the actual terminal snapshot.

## M5. Progress presentation

### C7. Timeline and message presenter

**Placement:** Frontend UI/UX.

**Goal:** Show observed stages vertically and rotate clear stage messages without inventing backend activity.

**Problem solved:** Avoid duplicate timeline entries, misleading completion indicators, and cosmetic messages that suggest unsupported actions.

**Requirements:** C-FR-2/3/4, C-NFR-3/6/7/9/10; confirmed stage-change completion rule and completed-task message.

#### Mandatory work independent of approach

- Render observed stages in vertical order with connecting lines.
- On an accepted new stage value, complete the previous displayed entry and append the new current entry.
- Leave repeated same-stage responses unchanged.
- Rotate approved current-stage messages every five seconds.
- Stop rotation at a terminal state and show its appropriate message.
- Preserve keyboard focus and communicate status through text.

#### Nuance 1: Frontend representation of observed stage transitions

The finalized frontend representation uses the agreed rule that a changed stage means the previous stage completed.

**Finalized approach: A reducer-owned array of observed stage occurrences.** On a new stage, complete the last entry and append the next. Minimal state, explicit behavior, easy verification.

**Reasoning under the React rules:** Keep this array in C4's existing pure feature reducer, driven only by accepted snapshots. The timeline component receives entries as props; it does not reconstruct history in an effect or maintain another task-state store. An event log or normalized entity store adds structures this short append-only timeline does not require.

#### Nuance 2: Message selection for five-second rotation

**Finalized approach: Random selection excluding the current message.** Meets random rotation and avoids immediate repetition. Inject the selector in tests for deterministic behavior.

**Reasoning under the React rules:** A small pure utility selects the next message index; a feature hook owns the five-second timer and current index. The presentation component renders the selected text. This keeps timer behavior outside UI and randomness outside the reducer, with no shuffle queue or time-bucket selection framework.

Approved message lists are frontend-owned. The stage still comes only from the backend.

#### Critical decision choices

Generally mandatory decisions: entry identity, message cadence, labels, and accessible status announcements.

Context-specific decisions:

- Give each displayed occurrence its own local key. A repeated stage string after a different stage is a new occurrence.
- Use a task-local occurrence counter assigned by the pure reducer to key entries. On task replacement, clear entries and reset the counter. Rendering does not generate keys or mutate timeline state.
- Do not add a completed-stage list or full history API.
- Do not fabricate stages missed between polls. The previous observed stage completes when the next observed stage arrives.
- Compare the existing stage string directly. Frontend display/rotating-copy changes must not modify that value; no separate backend stage ID or label field is introduced.
- Null stage values do not create or complete entries.
- On `completed`, mark the last displayed stage completed, stop rotation, and show **Search completed**. No results request is made.
- On cancellation, failure, or stall without a stage change, show the current entry as stopped or interrupted rather than completed.
- Approved waiting messages may include **Waiting for you to sign in**. Do not claim **Checking login page activity** unless that action is actually reported.
- Keep immutable approved message lists in a feature utility/config module. Select only from the current stage's list; exclude the current index when more than one message is available. If there is one safe message, keep it unchanged; if the stage is unknown, show a factual fallback and do not invent rotating claims.
- Repeated polls must not reset the rotation timer. Reset it only on a stage transition or intentional pause/resume.
- Reset rotation on a new stage occurrence, including returning to the same stage after another stage. Tie cleanup to occurrence, eligibility, task identity, and unmount. Pause while hidden/offline or while updates are unavailable, and stop on terminal state.
- Announce meaningful stage/state changes through a suitable status region. Keep cosmetic five-second text out of repeated live announcements.
- Stage status must be clear without relying on color, animation, or line styling alone.

W3C guidance explains how status updates can be available to assistive technology without moving focus. [Status-message guidance](https://www.w3.org/WAI/WCAG21/Understanding/status-messages)

**Verification milestone:** A stage change completes the prior observed entry; repeats do not duplicate it; completion shows the final message; failure/cancellation does not invent a successful stage transition; focus remains stable.

## 6. Frontend responsibility placement and data flow

These are responsibility targets for implementation, not instructions to create empty files or a new framework. Use `features/apartment-search/` as the feature folder unless an equivalent existing folder is found during implementation; check for reusable components and helpers first.

| Responsibility | Placement and ownership |
| --- | --- |
| Wire types and normalized frontend task/timeline types | Feature `types/`; name the existing backend schema module as source of truth. |
| Task requests, runtime response validation, and feature error normalization | Feature `api/apartmentSearchApi.ts`; calls the shared `lib/apiClient.ts`. No UI updates, polling timers, or business decisions here. |
| Start/Cancel behavior and reducer lifecycle | Feature `hooks/useApartmentSearch.ts`; owns refs, event handlers, and shared snapshot dispatch. A pure transition helper can live in feature `utils/taskState.ts`; it does not own React state or effects. |
| Poll scheduling, visibility/connectivity, and cleanup | Feature `hooks/useTaskPolling.ts`; requests through the feature API and sends accepted results to the controller. No reusable UI. |
| Pure ordering/normalization and message selection helpers | Feature `utils/`; one responsibility per helper module. Use them from hooks/API boundaries instead of duplicating them in components. |
| Five-second cosmetic message rotation | Feature `hooks/useStageMessage.ts`; owns its timer/index only, without owning task state or stage completion. |
| Controls and timeline display | Feature `components/`, for example `search-controls.tsx` and `search-progress.tsx`. Receive state and callbacks; compose existing shared UI primitives rather than recreate them. |
| Final screen composition | Existing or appropriate `pages/` screen; compose hooks and feature components, without implementing task API calls, reducers, or timer internals. |
| Browser-side extension simulation and stored backend-response fixtures | Development-only `mocks/`; features, pages, and `lib/` never import from it. Existing DEV-only composition loads and injects the adapter through its interface. Shared HTTP fixtures stay in `mocks/fixtures/` and are reused by frontend tests where needed. |
| In-memory fake behind the actual FastAPI routes | Backend development/test composition at the existing coordinator dependency; this is not a second browser mock-backend implementation. |
| Frontend tests | `test/apartment-search/` for the feature and `test/pages/` for page composition. Use `@/` imports and the existing shared test setup. |

Data paths:

```text
Start:
User click -> controls -> controller hook (guard, UUID, captured input)
  -> injected extension adapter -> feature API wrapper -> existing create endpoint
  -> adapter relays validated TaskReference -> controller reducer -> controls/timeline

Polling:
Polling hook -> feature API wrapper -> existing status endpoint
  -> validated TaskStatus + locally captured task identity
  -> shared snapshot acceptance -> controller reducer -> timeline props

Cancellation:
User click -> controls -> controller action -> feature API wrapper
  -> existing cancel endpoint -> TaskReference or normalized conflict
  -> shared acceptance or coordinated status reconciliation -> reducer -> UI

Cosmetic rotation:
Accepted current stage occurrence -> rotation hook -> pure message selector
  -> display text -> progress component
```

The reducer owns observed stage history; the rotation hook owns only cosmetic message timing. No API payload, timer, or random selector can update the timeline outside the shared task acceptance path. Production code has no static mock imports. Backend fake-service state and frontend presentation state have separate ownership.

## 7. Implementation dependencies and sequence

1. **C1:** Reuse existing task contracts; add matching frontend schemas and the feature wrapper using existing session handling. All component approaches are finalized; preserve their critical constraints while implementing.
2. **C2:** Connect an injectable in-memory fake task service behind the existing routes/dependency for development/tests; do not rebuild routes or production task storage.
3. **C3:** Implement the mock extension adapter against creation.
4. **C4:** Connect Start, confirmation, and frontend lifecycle state.
5. **C5:** Add polling, cleanup, and obsolete-response protection.
6. **C6:** Connect direct cancellation using the shared snapshot acceptance path.
7. **C7:** Connect the timeline, stage-change completion, rotation, and terminal messages.

C1 and C2 establish the testable integration boundary. C3 and C4 enable initiation. C5 and C6 share the controller's snapshot rules. C7 renders those accepted changes without its own competing task state.

Prerequisites are the existing authenticated webpage/session, a captured search-requirements payload, and development configuration selecting the fake service and extension adapter. Creating a new authentication system, requirement-gathering workflow, or production datastore is not part of this increment.

## 8. MVP acceptance scenarios

| Scenario | Expected result |
| --- | --- |
| Repeated Start activation | One pending initiation; no duplicate fake task. |
| Starting before task confirmation | Pending feedback; Cancel visible only if desired and disabled until a valid active task ID arrives. |
| Extension unavailable or creation rejected | Clear explanation and appropriate retry; no false confirmation. |
| Creation response lost | Retry preserves `idempotency_key` and original `input`; the same fake task is returned. |
| Another task already active | `409 task_already_active` provides its task ID; a status read supplies its state and stage, and the frontend tracks it rather than creating another. |
| Cancellation with an old status request pending | Confirmed cancellation remains terminal; old response cannot restore activity. |
| Cancellation response lost | Polling can establish cancellation; retry remains safe. |
| Completion just before cancellation | `409 terminal_task` triggers a status read; the actual completed outcome is shown. |
| Slow poll or temporary network error | No overlapping status operations; last confirmed progress remains visible. |
| Authentication expires | Existing refresh runs; unrecoverable authentication suspends requests and asks for sign-in. |
| Same stage returned repeatedly | No new entry, false completion, or rotation reset. |
| Stage changes from A to B | A is marked completed; B is appended as current. |
| Intermediate stages missed between polls | Only observed stages appear; previous observed stage is completed on the new value. |
| Same-stage task fails or is cancelled | Current entry is interrupted/stopped, not completed. |
| Task completes without changing stage | Last stage completes, timers stop, **Search completed** appears, Start becomes available, and no results are fetched. |
| Page hidden/offline then resumed | Poll scheduling pauses and resumes with a fresh request, without duplicate pending requests. |
| Page exits or task changes | Timers are cleaned up and old callbacks cannot alter the new display. |
| Fake service restarts | Dummy state is cleared; missing task is handled explicitly without claiming durable recovery. |

Use the existing test stack with controlled clocks, deferred responses, and an injectable random selector. These scenarios verify frontend behavior and endpoint contracts; they do not establish production durability, distributed concurrency guarantees, real extension execution, or complete stage-history recovery after reload.
