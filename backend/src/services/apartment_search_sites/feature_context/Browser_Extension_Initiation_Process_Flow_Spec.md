# Browser Task Execution: initiation and confirmation specification

Integration update (2026-12-13): the original extension now implements the
subsequent capture-to-WebSocket UI-action exchange described in
[Flow-D/E/F implementation](WebSocket_UI_Agent_Action_Implementation_Plan.md).
The deferred action/screenshot-loop statements below describe the earlier
initiation scope. This increment adds one delayed dummy text action, not an
agent analysis workflow. Initiation and action retries retain separate budgets.
The access token is read by the trusted worker and sent only in the first WSS
authentication message; it remains absent from the webpage bridge.

Status: implemented initiation MVP; real-browser validation recorded in Browser_Extension_Initiation_Implementation_Plan.md. Repository inspected 2026-12-08. Method: [process-flow skill](../../../../../skills/process_flow_of_feature.md). Context: [Apartment Search](apartment_sites.md), [lifecycle plan](Task_Management_Lifecycle_Implementation_Plan.md), [frontend specification](Task_Initiation_Progress_Cancellation_Frontend_Spec.md), and [implemented frontend plan](Task_Initiation_Display_Implementation_Plan.md). Source code takes precedence over older planning statements about current behavior.

## Purpose and current scope

Connect the authenticated Apartment Search webpage to a real browser extension for capabilities 1–4: receive the frontend-generated idempotency key and complete input, submit creation to the existing backend endpoint, validate and retain its task reference, and return it through the frontend initiation adapter so polling can begin.

This increment includes trusted messaging, durable extension records, authenticated service-worker HTTP, confirmation receipts, and the Flow E recovery core needed for interrupted initiation. The finalized worker-lifetime decision brings persistence across worker termination and frontend reload, recovery alarms, and bounded replay/redelivery into this increment; it does not bring browser execution capabilities 5–8 into scope. Backend task internals and database work are excluded. Use the existing backend development fake behind real routes and real authentication. Website launch, browser action execution, screenshots, agent-loop communication, and listing extraction remain capabilities 5–8 and are excluded.

### Requirement conflicts and explicit assumptions

| Issue | Resolution and consequence |
| --- | --- |
| Final timeout requirement (A-NFR-A5 and B-NFR-B6). | Frontend waits up to **60,000 ms before receiving the confirmed task ID**. After receiving it, frontend-to-backend operations have a **30,000 ms deadline**, including refresh/retries. The extension configures a **180,000 ms application timeout per backend request** as a safety allowance, not a guarantee of worker or network lifetime. Chrome may interrupt an attempt earlier; Flow E recovers the uncertain outcome. Frontend timeout never aborts the extension request. These are final requirements, not assumptions or proposed timeout values; implementing them requires changing the current frontend defaults. Polling interval remains ten seconds. |
| A-FR-A6/A-FR-A7 concern execution-tab continuity and cancellation on its closure. | **Excluded from the current capabilities 1–4 specification.** Do not build an execution-tab binder, tab-removal cancellation handler, injected execution-tab mock, or extension-side cancellation coordinator now. Revisit these requirements with capability 5 and browser execution. The service worker submits creation directly; no coordinator page or extra browser tab is required. |
| Recovery scope — finalized adjustment to A-NFR-A3, B-NFR-B2, and Flow E. | Cover **service-worker termination, extension–backend connection failure, and frontend-tab reload only, within the current browser session**. Retain the accepted request, saved reference, and receipt state for those events. Browser closure/restart and frontend-tab closure recovery are excluded; no browser-startup restoration is required. This supersedes B-NFR-B2’s original browser-restart clause and Flow E’s browser-startup clause for this increment. A-FR-A3/B-FR-B2 storage and association responsibilities remain in scope. |
| Three-minute HTTP requests versus Chrome MV3 worker lifetime — finalized. | Creation and idempotent replay normally return task identity immediately; three minutes is a safety allowance. **Use direct service-worker requests plus Flow E recovery, without an extra coordinator tab.** Configure the extension timeout at 180,000 ms, but accept earlier browser interruption as uncertain. Persist the original request and recover through the same key/input or saved reference. Do not promise uninterrupted three-minute HTTP or replace backend task identity on replay. |
| Extension authentication using the existing frontend login — finalized. | Reuse the browser-managed HttpOnly session cookies in the same normal browser profile. The extension service worker calls the cookie-owning HTTPS API facade with `credentials: 'include'` and the required host permission; the browser attaches eligible cookies and the existing backend dependency validates them. Frontend triggering alone is not authentication. Exchange task identity only; do not copy tokens into messages, extension records, or page storage, read cookie values, or add a separate extension login. Missing/blocked cookies and expired sessions follow the existing auth/refresh failure contract. |
| Browser and deployment targets are unspecified. | Propose Chrome MV3 in a normal profile, minimum Chrome 116 as the retained MVP baseline (runtime context discovery is no longer needed); exclude incognito and cross-browser support for this increment. Pin/test a concrete supported Chrome build at implementation. Configure exact frontend HTTPS origins, extension ID, and the HTTPS API facade that owns the existing cookies; never accept an API base URL from a message. |
| MVP authentication assumption. | The user stays in the same logged-in account while initiation/recovery is pending. Account-switch detection, account partitioning, cross-account recovery, and new session-binding infrastructure are outside scope. Keep existing cookie authentication and ordinary expired-session/401 handling. |

Current recovery acceptance covers only these events:

| Event | Required behavior |
| --- | --- |
| Service-worker termination | Reload the saved request/reference when an alarm or later event recreates the worker during the current browser session; replay unknown identity or redeliver saved confirmation. |
| Extension–backend connection failure | Treat possible creation as uncertain; reuse the original key/input for a bounded retry. |
| Frontend-tab reload | Rebind the reloaded document to the same saved initiation and deliver its confirmed reference; retain correlation and receipt validation. |

Browser closure/restart and frontend-tab closure are outside the recovery contract; no new tab-close handling, cancellation, or browser-startup restoration is added. A transport disconnect alone must not be treated as cancellation, since reload also disconnects the bridge.

References below use **A-FR-A1 … A-FR-A5, A-NFR-A1 … A-NFR-A10, B-FR-B1 … B-FR-B4, B-NFR-B1 … B-NFR-B7** for current requirements: the flow prefix is added to the supplied ID without renumbering. A-FR-A6/A-FR-A7 are excluded, not partially implemented. Browser limitations and local protocol decisions are design constraints, not additional supplied requirement IDs.

### Supplied later flows and the current implementation boundary

Flows C–H were supplied as later context. The finalized worker-lifetime stance explicitly brings **Flow E’s initiation recovery core into the current increment** so service-worker interruption is recoverable without a separate request page. Other complete journeys remain later work; existing A/B requirements still require basic validation, truthful failures, persistence, correlation, controlled concurrency, and frontend receipts now.

| Supplied flow | Behavior and current boundary |
| --- | --- |
| Flow C — Extension unavailable | Missing/unreachable extension handling is a later complete journey. Retain the current adapter's safe unavailable outcome; no separate discovery/remediation workflow is added now. |
| Flow D — Initiation rejected by extension | Invalid inputs or expired authentication are later rejection journeys. Current A/B validation and authentication must still reject safely and never report success. |
| Flow E — Extension interrupted; recovery core now required | Persist key/input and successfully schedule a browser-managed recovery alarm **before submitting creation**. On interruption, the alarm wakes the worker: unknown task ID → replay creation with the unchanged key/input; stored task ID → resend saved confirmation without repeating creation. Never overlap attempts for one initiation. Persist retry/backoff state and keep retries bounded; clear the recovery alarm after a matching receipt is persisted. When the worker is recreated during the current browser session, inspect unfinished eligible records and repair missing alarms. Browser-startup restoration and recovery after frontend-tab closure are excluded. Exhaustion/authentication suspension retains unresolved records for later resume and never counts as receipt. See C6 for the current recovery contract. |
| Flow F — Relay rejection or failure | Later, complete the initial backend/communication failure-relay journey using the frontend's existing outcome format. Basic contract-preserving translation remains necessary now under A-NFR-A10/B-NFR-B5. Once frontend has the confirmed task ID, status/progress requests go directly to backend; the extension is not a progress relay. |
| Flow G — Repeated initiation | Later, complete the retry journey with the original key/input and existing idempotent creation endpoint. Current duplicate handling must already preserve the saved request and avoid parallel creation attempts; backend remains responsible for task-level duplicate protection. |
| Flow H — Concurrent initiations | Later, complete the two-frontend-tab journey. Current records and messages must already retain each requester association and preserve the backend's existing “A search is already running” outcome; do not add a competing extension task authority. |

The current one-minute timeout still requires late confirmation to remain saved and available for delivery or explicit recovery (B-NFR-B6). C6 now includes Flow E’s automatic initiation recovery as well as late handoff. Recovery uses the existing cookie session and handles ordinary authentication failures. The same-account assumption above applies; no account-switch workflow is required.

## Existing implementation and fixed integration contracts

All repository links are relative to this document.

| Boundary | Observed implementation | Consequence for this increment |
| --- | --- | --- |
| Backend HTTP | [Routes](../../../app/api/routes/apartment_search_sites.py) and [controllers](../../../app/api/controllers/apartment_search_sites.py) expose authenticated creation, latest, status, cancel, results, and extension-event routes. | Reuse them; no new creation, receipt, cancellation, or key-lookup backend endpoint. Extension-event/action routes are unused here. |
| Wire models | [Pydantic contracts](../../../schemas/apartment_search_sites.py) and [frontend Zod contracts](../../../../../frontend/src/features/apartment-search/types/task.ts). | Keep request/response bodies fixed. Browser-only envelope metadata never goes into backend JSON. |
| Authentication | [Dependency](../../../app/api/dependencies/auth.py) reads and verifies the `access_token` cookie. [Cookie policy](../../../services/auth/session_cookies.py) sets HttpOnly, Secure, SameSite=Strict; refresh cookie is scoped to `/auth/refresh`. | Finalized: service-worker fetch to the cookie-owning HTTPS facade with `credentials: 'include'` and precise host permission reuses eligible login cookies. Backend cookie verification remains the authentication authority. No bearer-token handoff, cookie-reading permission, or separate extension login is added. Verify cookie delivery in the supported real-browser configuration. |
| Backend substitute | [Service dependency](../../../app/api/dependencies/apartment_search_sites.py), [startup](../../../app/main.py), [fake](../fake_task_service.py), [settings](../../../core/config.py). | Select `APARTMENT_SEARCH_FAKE_ENABLED=true` only in development/test. Existing fake keeps per-user keys, input matching, active-task conflicts, cancellation, and time-driven status in memory. |
| Frontend seam | `ExtensionInitiationAdapter.initiate(intent): Promise<TaskOutcome<TaskReference>>` in [types](../../../../../frontend/src/features/apartment-search/types/task.ts). [Hook](../../../../../frontend/src/features/apartment-search/hooks/useApartmentSearch.ts) creates the UUID and captures validated input; retries reuse the intent. | Implement a real adapter at this seam; frontend must not perform an alternate direct creation when extension delivery is uncertain. |
| Current composition | [main.tsx](../../../../../frontend/src/main.tsx) injects only the DEV [simulated adapter](../../../../../frontend/src/mocks/apartmentSearchAdapter.ts) and prepared input; [page](../../../../../frontend/src/pages/ApartmentSearchPage.tsx) disables unavailable initiation. No extension manifest/runtime was found in the repository. | Real extension package, real adapter injection, and a prepared-input provider must be built/configured. Keep the existing DEV sample input for this increment if upstream input production is unavailable; label it as sample input. Do not invent a requirements-gathering workflow. |
| Existing HTTP/UI behavior | [API wrapper](../../../../../frontend/src/features/apartment-search/api/apartmentSearchApi.ts), [HTTP client](../../../../../frontend/src/lib/apiClient.ts), [poller](../../../../../frontend/src/features/apartment-search/hooks/useTaskPolling.ts), [state reducer](../../../../../frontend/src/features/apartment-search/utils/taskState.ts). | Reuse schemas, error interpretation, same-task guards, and direct frontend polling/cancel. Current defaults are 30 seconds for initiation and 15 seconds per HTTP fetch; changing them to the final timeout policy above is required implementation work. Current Promise.race drops late adapter resolution, so late delivery needs the recovery integration in C6. |
| Development proxy | [Vite configuration](../../../../../frontend/vite.config.ts) proxies `/api` and `/auth/refresh` to `AUTH_API_PROXY_TARGET`, default `https://localhost:8000`; HTTPS depends on local certificates. | Extension absolute URLs must address the same facade used for login cookies, not assume a relative extension URL or an unrelated backend hostname. Confirm proxy/server upstream timeouts allow the 180-second attempt. |

### Fixed HTTP bodies and outcomes

| Call | Request | Successful response |
| --- | --- | --- |
| `POST /api/apartment-search/tasks` | `{idempotency_key: UUID, input: {version: 1, requirements: string, target_sites: string[]}}` | **202**, exactly `{task_id, state, stage, updated_at}`. Replay can return a current/terminal state; do not require `created` or `collecting`. |
| `GET /api/apartment-search/tasks/{task_id}/status` | No body | **200**, `{state, stage, updated_at}`; frontend adds the requested ID locally. |
| `POST /api/apartment-search/tasks/{task_id}/cancel` | No body | **200**, full task reference for the requested ID. Already-cancelled replay succeeds. |
| `GET /api/apartment-search/tasks/latest` | No body | **200**, full reference or null. It identifies the user's latest task, not the task for a particular idempotency key. Never use it to resolve an unknown key association. |
| `POST /auth/refresh` | No body; path-scoped cookie | Existing session refresh and rotated cookies. No tokens relayed in the extension protocol. |

Input limits: nonblank requirements, at most 20,000 Unicode code points; 1–20 target sites, each nonblank after trimming and at most 200 code points; only version 1 and declared fields. Validate/normalize once before acceptance, then freeze the accepted normalized snapshot; do not repeatedly trim or regenerate it during replay. Preserve array ordering. UUID key is frontend-generated. Reference validation uses the existing enum (`created`, `collecting`, `waiting_for_user`, `analyzing`, `completed`, `failed`, `stalled`, `cancelled`), nullable stage bounded at 500 code points, UUID task ID, and the existing frontend UTC timestamp format with six fractional digits. Preserve reference strings/values exactly; do not round-trip timestamps through `Date.toISOString()`.

Task errors use `{code, error, task_id?}`; missing service can use FastAPI's `{detail: {code, error}}`; 422 uses `detail[]`; authentication handling also has existing app normalization. Interpret status and body together as [normalizeTaskError](../../../../../frontend/src/features/apartment-search/api/apartmentSearchApi.ts) does: 401 unauthenticated, 403 rejected, valid 422 rejected, 404/`task_not_found` not found, 409/`task_already_active` plus ID active task, 409/`terminal_task` already ended, other 409 rejected, service errors unavailable. A malformed body is `invalid_response`. Keep backend code/identity in the outcome when supported; never display raw backend error text. A 409 active-task ID is a conflict/reconciliation target, not confirmation that this initiation was created.

## One combined process flow

1. The logged-in webpage receives a prepared input snapshot. Its existing Start guard disables repeated activation and produces one UUID key and validated input. The real adapter establishes a versioned connection to the configured extension ID.
2. The extension verifies the actual sender origin, URL, top-level frame, tab/document identity, and protocol schema. It rejects unsupported or untrusted messages before storage or HTTP.
3. The extension looks up the initiation by its idempotency key and validates its stored requester origin/tab against browser sender metadata. Same key and accepted input reuse the record; changed input rejects locally; a new record never overwrites unresolved work. Persist the complete accepted record before dispatching HTTP. No intermediate storage acknowledgement is sent.
4. The service worker ensures a browser-managed recovery alarm exists, sets the saved phase to `submitting`, and submits the saved creation body to the configured cookie-owning HTTPS facade using `credentials: 'include'` and the required host permission. In the same browser profile, Chrome attaches eligible existing login cookies; the backend validates them and identifies the user. No credentials travel through the frontend-to-extension message. Creation/replay normally returns promptly; the configured extension timeout is 180 seconds, while browser interruption may happen earlier. Alarm setup failure prevents submission and returns a recoverable failure.
5. The frontend waits for backend-confirmed task identity; there is no separate “stored” acknowledgement. Repeated initiation/recovery messages reuse the stored request and attach to the current connection without starting a second concurrent fetch.
6. If the frontend's 60 seconds expires first, it shows initiation unconfirmed and retains the original intent. The frontend deadline does not cancel the attempt. The extension applies its 180-second application timeout; earlier worker interruption leaves an uncertain outcome recovered by Flow E. A reload-related port disconnect removes the delivery channel without cancelling creation; the reloaded frontend can rebind to the saved initiation. Recovery after tab closure is outside scope.
7. Interpret HTTP status and body together. Validate all four reference fields. Transport timeout/disconnection and malformed success are uncertain outcomes. Explicit rejection is not success. Retry/recovery uses the same accepted key/input; it never silently creates a fresh initiation.
8. Persist the validated reference and its association as one complete record update before any successful relay. If storage fails, withhold success and retain/recover the unresolved attempt. Backend creation may already have occurred.
9. Return `{ok:true,value:reference}` through the requesting adapter. The page accepts it only for its current initiation/generation, records the task identity in its existing controller, and starts the first direct authenticated status poll. A matching frontend receipt is then sent and persisted. The frontend receipt confirms delivery only, not task execution or completion.
10. On interruption or lost delivery/receipt, Flow E’s alarm reloads the record: replay the same key/input only if identity is unknown and no attempt is live; otherwise redeliver saved confirmation. Receipt persistence precedes alarm clearing. Worker reinitialization during the same browser session repairs missing eligible alarms. Bounded retries, authentication suspension, or requester absence never erase unresolved work; explicit reconnect/retry remains available. Duplicate delivery cannot overwrite another initiation.

## Mechanism/component map

| Mechanism | Component | System-design placement |
| --- | --- | --- |
| M1. Contract-backed development boundary | C1. Authenticated endpoint harness | API request/response; edge integration; existing backend business-logic substitute |
| M2. Trusted initiation intake | C2. Frontend adapter and extension bridge | Frontend UI/UX; edge integration |
| M3. Durable initiation ownership | C3. Initiation ledger and attempt arbitration | Extension edge integration; extension database/storage |
| M4. Authenticated creation submission | C4. Service-worker creation client | API request/response; extension edge integration |
| M5. Confirmed identity handoff | C5. Reference validation, durable handoff, and receipts | API request/response; edge integration; extension storage; frontend UI/UX |
| M6. Interruption recovery and late confirmation | C6. Flow E alarm recovery and late confirmation | Frontend UI/UX; API request/response; extension edge integration; extension storage |

Dependency order: C1 fixes the integration target; C2 establishes identity/transport; C3 makes acceptance durable and arms initial recovery; C4 submits only saved, alarm-protected requests; C5 confirms only saved responses; C6 restores alarms and invokes C4/C5 to recover interrupted submission or delivery. C6 documents the shared recovery policy; C3 owns initial arming so acceptance does not depend on a later recovery component being invoked. C2/C4 must not be exposed as functional initiation before these gates exist.

## M1. Contract-backed development boundary

### C1. Authenticated endpoint harness

**Placement:** API request/response retains current FastAPI routes and schemas. Edge integration selects the HTTPS facade and test conditions. Existing backend business logic is substituted by `FakeApartmentTaskService`; database/storage internals are excluded.

**Goal:** A real extension can exercise creation and replay against consistent authenticated dummy tasks that the frontend can subsequently poll through existing routes.

**Problem solved:** Random standalone task IDs or a frontend-only fetch mock would not be known to subsequent real HTTP status/cancel calls and would bypass the integration being specified.

**Requirements:** A-FR-A4, A-NFR-A2, A-NFR-A10; B-FR-B1, B-NFR-B3, B-NFR-B5.

#### Mandatory work independent of approach

- Reuse existing fake selection and authentication. Run one backend process for deterministic demo records. Production fake flag remains off.
- Feed real `StartTaskRequest` bodies; return existing status codes/bodies. Same user/key/input reuses identity, different input returns `idempotency_key_reused`, another active task returns `task_already_active`, and cancel/status refer to the same dummy task.
- Use existing happy/waiting/failed/stalled scenarios. Additional slow/malformed/disconnect conditions belong in a test harness around HTTP, not new production task behavior.
- Keep long-latency tests internally consistent: a task may already be terminal when a delayed reference arrives. Return valid wire values without pretending collection actually occurred.

#### Nuance 1: Where dummy state is substituted

Decide where creation and later frontend task requests share one simulated authority. A-FR-A4 and B-FR-B1 require consistent authenticated integration; otherwise the returned ID cannot be polled. Existing frontend cancellation remains available but does not require extension-side cancellation work.

| Alternative | MVP reasoning |
| --- | --- |
| **Existing FastAPI service fake — recommended** | Already implements the service protocol and coherent task map, preserving real routes/auth. No new backend internals or datastore. |
| Stateful HTTP test server implementing the same routes/auth | Can exercise extension HTTP coherently, but duplicates existing route/auth behavior and belongs only to isolated automated tests. |
| Extension-side stateful transport fixture covering create/status/cancel | Useful for offline bridge tests if frontend requests use the same test server/fixture. It cannot alone certify real endpoint authentication; requires a separate integration run and more test wiring. |

#### Critical decision choices

**Generally necessary decisions:** Keep fixtures test-only, share identity across requests, and make reset boundaries observable. Authentication failures stay HTTP failures.

**Feature-specific decisions:** Reuse `APARTMENT_SEARCH_FAKE_ENABLED` and `APARTMENT_SEARCH_FAKE_SCENARIO`; no database migration. Do not infer completion of browser actions from the fake's time-driven transitions.

**Verification milestone:** Through the authenticated real routes, repeat a key/input and observe one ID; change input and receive 409; poll/cancel that ID consistently; reject an unauthenticated call.

## M2. Trusted initiation intake

### C2. Frontend adapter and extension bridge

**Placement:** Frontend UI/UX retains Start/input/controller responsibilities. Edge integration owns extension discovery, versioned envelopes, sender checks, and correlated channels. No backend route or user model changes.

**Goal:** Only an approved frontend document can deliver a valid initiation and receive its own outcomes through the existing adapter interface.

**Problem solved:** The current injected adapter simulates an extension; an unvalidated runtime bridge could accept arbitrary callers, destinations, or malformed input.

**Requirements:** A-FR-A1, A-FR-A2, A-FR-A5, A-NFR-A4, A-NFR-A7, A-NFR-A10; B-FR-B3, B-FR-B4, B-NFR-B4, B-NFR-B7.

#### Mandatory work independent of approach

- Package an MV3 extension with a service worker, `storage` and `alarms` permissions, and precise API-facade host permissions. Do not request screenshots, scripting, all-sites access, or cookie-reading permissions for steps 1–4.
- Inject the real `ExtensionInitiationAdapter` through existing app composition. Keep prepared input and extension availability explicit; no direct-create fallback on missing extension.
- Agree protocol version 1, message kinds, message-size bounds, and documented validation. Reuse existing Zod-compatible input semantics without pulling React UI or DEV mocks into the extension.
- Derive requester origin/tab/frame/document from browser sender metadata; never trust envelope claims for those fields. Require top-level approved HTTPS pages, reject opaque origins, and check exact origins at runtime including development ports. Manifest match patterns alone do not provide the complete application trust policy.
- Save the original idempotency key and input in frontend `sessionStorage` for same-tab reload. On reconnect, validate the actual approved origin and browser tab against the stored requester before returning that initiation’s outcome; bind its current document/connection after reload. Do not add a separate recovery secret, cross-tab transfer, or origin-wide record enumeration.
- Omit the optional intermediate storage acknowledgement. A-FR-A5 is conditional: if such an acknowledgement is introduced later, it must remain distinct from creation confirmation. The current adapter waits for a valid task reference or a failure under the finalized 60-second frontend initiation deadline; sending a message alone is never success.

#### Nuance 1: Frontend-to-extension transport

Choose a trusted bidirectional transport for A-FR-A1/A-NFR-A7 and B-FR-B4. A mismatched sender or broadcast response could expose another initiation or falsely acknowledge delivery.

| Alternative | MVP reasoning |
| --- | --- |
| **Page-initiated external runtime port — recommended** | `externally_connectable` plus `runtime.onConnectExternal` supplies browser sender metadata and supports confirmation/receipt on the same connection. No content script required. Reconnect recovers saved outcomes; a port is not a durability guarantee. |
| External one-shot runtime messages with bounded result queries and separate receipt message | Solves the same exchange without an open port. More query/correlation traffic; viable if keeping a port is undesirable. |
| Allowlisted content script relaying `window.postMessage` and runtime messages | Solves the exchange across browsers with explicit source/origin/channel checks, but adds a page/content boundary and more deployment/security work than Chrome MVP needs. |

Chrome documents [webpage messaging](https://developer.chrome.com/docs/extensions/develop/concepts/messaging) and [external connection restrictions](https://developer.chrome.com/docs/extensions/reference/manifest/externally-connectable). Browser-provided [sender fields](https://developer.chrome.com/docs/extensions/reference/api/runtime#type-MessageSender) support document-level association; do not assume port messages carry fresh sender metadata independently of their original connection.

#### Nuance 2: Preserve the frontend outcome seam

Choose how protocol metadata reaches the adapter while B-FR-B3 and A-NFR-A10 keep successful frontend outcomes compatible. Returning a storage receipt as `ok:true` would start polling without identity.

| Alternative | MVP reasoning |
| --- | --- |
| **Minimal correlated envelopes, unchanged public `TaskOutcome` — recommended** | Use the initiation key and browser sender binding for correlation. Adapter returns only a valid reference or an existing failure shape; matching frontend receipt follows controller acceptance. No storage acknowledgement or extra recovery secret. |
| Extend the adapter interface to expose explicit initiation events | More expressive for late outcomes, but changes every consumer/test. A future option if initiation evolves beyond the present seam. |
| Adapter-owned bounded status queries returning the same public outcome | Preserves current interface by querying until confirmed or the page deadline. Viable but still needs a reconnect path for recovery after that promise settles. |

#### Critical decision choices

**Generally necessary decisions:** Validate schemas and actual sender before accepting; pin extension ID per environment; fail unsupported versions explicitly; a reload-related disconnect removes the current connection only. Treat approved-origin script compromise as outside sender validation's protection.

**Feature-specific decisions:** Initiation envelope contains `protocol_version`, `kind:initiate`, and `intent` (the unchanged backend request). Its idempotency key is also the correlation key; requester origin/tab/document come from browser metadata, not client claims. Backend receives only `intent`. Track one current document/connection for its requesting tab and replace it on a validated same-tab reload.

**Verification milestone:** A permitted top-level page can submit input and receive a correlated backend confirmation after persistence, without an intermediate storage receipt. Wrong origins/ports/frames, forged tab IDs, unsupported versions, oversized messages, and bad snapshots produce no backend call. Missing extension has an actionable unavailable outcome without direct creation.

## M3. Durable initiation ownership

### C3. Initiation ledger and attempt arbitration

**Placement:** Extension database/storage holds local initiation/delivery metadata. Extension edge integration owns serialization, recovery, and attempt arbitration. Backend task state remains authoritative behind existing routes.

**Goal:** An accepted request survives service-worker termination and frontend reload within the current browser session, remains immutable, and can own at most one extension creation fetch at a time.

**Problem solved:** Worker globals and a single “current task” slot lose accepted requests or let delayed responses overwrite a different initiation.

**Requirements:** A-FR-A3, A-NFR-A1, A-NFR-A2, A-NFR-A3, A-NFR-A4, A-NFR-A6, A-NFR-A8, A-NFR-A9; B-FR-B2, B-NFR-B1, B-NFR-B2, B-NFR-B4.

#### Mandatory work independent of approach

- Persist one complete record per initiation: immutable key/input; requesting origin and tab ID; local phase; nullable confirmed reference; frontend-receipt flag; bounded retry counts and next recovery time. Derive the alarm name from the key. Track the current document/connection and live promise in memory, rebinding after reload. Do not add account partitions, recovery secrets, owner identifiers, record/reference/delivery versions, or a revision system. Execution-tab and cancellation fields remain excluded.
- Keep local phases separate from backend `state`: `accepted`, `submitting`, `uncertain`, `confirmed`, `rejected`. Delivery metadata is independent; `confirmed` does not mean running or completed.
- Gate HTTP on successful initiation storage and initial alarm setup, using C6’s bounded policy. Alarm setup failure retains the saved record but prevents submission. Gate confirmation relay on successful full-reference storage. Actual storage/API failure returns a recoverable failure; no intermediate storage acknowledgement is provided.
- Serialize record read/modify/write through one worker-owned ledger queue, including duplicate intake, response commits, and receipts. Register listeners before asynchronous initialization; each handler awaits ledger initialization.
- The single service worker owns a per-initiation live-promise map and serialized dispatch reservation. Intake, alarms, and explicit retries all use that guard. On a new worker lifetime, an unfinished `submitting` phase is uncertain, not proof of a still-live client fetch; reconcile them before replay. Backend processing may continue after client loss, so backend idempotency remains essential.
- New key uses a separate record. Same key with changed accepted input returns `rejected`/`idempotency_key_reused`; identical duplicate attaches to pending work or saved confirmation. Each initiation has one requesting tab and one current document/connection. A validated reload replaces that connection; multiple-recipient delivery and cross-tab transfer are excluded.
- Never store cookies or tokens. Restrict extension storage to trusted contexts and keep search input out of logs. Handle actual storage failures, including quota errors, as recoverable failures without HTTP dispatch. Do not add capacity forecasts, custom record limits, eviction policies, or quota-management infrastructure; unresolved records must not be overwritten.

#### Nuance 1: Persistent record technology

Choose durable complete-record storage for A-NFR-A1/A-NFR-A3/A-NFR-A8 and B-NFR-B1/B-NFR-B2. Partial identity or lost writes could produce false confirmation after worker recreation or frontend reload.

| Alternative | MVP reasoning |
| --- | --- |
| **`chrome.storage.local`, one envelope per key and a single writer — recommended** | Small bounded records and no new library; retains records independently of the worker and frontend document. Browser-restart retention/recovery is not an acceptance requirement. Await every `set`; validate the whole envelope on read and after ambiguous writes. No cross-record transaction or compare-and-swap is claimed; singleton ownership is mandatory. |
| IndexedDB transactions | Durable records and transactional updates support multiple writers more naturally. Viable if the single-writer restriction becomes untenable; requires schema/transaction handling now. |

The narrowed scope also permits `chrome.storage.session`: it survives worker termination and frontend reload within the browser session. It is a viable alternative to the existing local-storage proposal, without requiring browser-restart recovery. Worker globals alone cannot preserve records after worker termination. No storage redesign or cross-device synchronization is required by this scope update.

Chrome's [storage API](https://developer.chrome.com/docs/extensions/reference/api/storage) documents persistence, quotas, and trusted-context access controls. Use completed writes, not `storage.onChanged` as a commit acknowledgement. Verify worker-termination and frontend-reload retention only; browser closure/restart recovery is outside the current acceptance criteria.

#### Nuance 2: Duplicate and crash ownership

Choose how A-NFR-A6 is upheld while A-NFR-A4/A-NFR-A9 prevent stale writes. A durable “in flight” boolean alone cannot prove a network request still exists.

| Alternative | MVP reasoning |
| --- | --- |
| **Single service-worker dispatcher and one live promise per initiation — recommended** | Intake, alarm, and retry events share one request guard. A recreated worker reloads the record and recovers an interrupted submission using the same key. Read/update the latest record in the serialized queue so a late callback cannot overwrite a saved receipt. No owner/revision system. |
| IndexedDB transactional leases with owner heartbeat/fencing | Supports multiple runners, provided takeover terminates or waits out the old client request; lease expiry alone is insufficient. More coordination than this MVP needs. |

#### Critical decision choices

**Generally necessary decisions:** Failed/ambiguous writes require reread before dispatch. Invalid saved data produces a safe recovery failure and no successful confirmation or new submission; do not build a quarantine subsystem. Retain and compare the immutable request without changing accepted values.

**Feature-specific decisions:** Within the current browser session, retain records until their submission/delivery work is resolved; unresolved records must not be overwritten. No cross-session retention or restoration workflow is required. Actual write failure must not cause another record to be overwritten. Deleting extension data/uninstall is outside retention guarantees. Runtime requester channels must not be confused with durable initiation identity. The saved request/reference, retry counters, and alarm intent support Flow E recovery now. Storage commit and alarm creation are separate operations: initial arming belongs to C3; C6 repairs gaps on the next worker initialization/foreground event within the same browser session. No HTTP dispatch occurs until alarm setup succeeds.

**Verification milestone:** Kill the worker after acceptance and recover the same request; reload the frontend tab and recover its saved initiation/reference in the same browser session. Flood identical messages and observe one live creation fetch. Interleave different keys and delayed responses without overwrites. Force a storage write failure and observe neither HTTP submission nor successful confirmation at the failed gate. Reload replaces the requesting connection without creating a second recipient or requiring a recovery secret.

## M4. Authenticated creation submission

### C4. Service-worker creation client

**Placement:** API request/response sends the existing creation/refresh bodies. Extension edge integration owns direct service-worker fetch, browser-managed cookies, application timeouts, and error normalization. No separate request page or new backend authentication model.

**Goal:** Submit a durably accepted initiation through the service worker and preserve a recoverable outcome if Chrome interrupts it before the configured three-minute application timeout.

**Problem solved:** Creation and replay normally return identity immediately; requiring a visible request tab for the exceptional slow case adds unnecessary scope. Worker termination must be handled through persisted state and Flow E rather than mistaken for proof of backend rejection.

**Requirements:** A-FR-A4, A-NFR-A2, A-NFR-A3, A-NFR-A5, A-NFR-A6, A-NFR-A10; B-FR-B1, B-NFR-B6.

#### Mandatory work independent of approach

- Load the accepted body from C3. Require C3's initial recovery alarm setup (following C6 policy) to succeed before dispatch. Set the saved phase to `submitting` and consume the appropriate retry budget before sending; a crash must not reset attempt counts.
- Own fetch and AbortController in the service worker. Set a 180,000 ms application timeout per HTTP attempt, including body read. This is the extension-to-backend setting; the frontend's separate deadlines remain 60 seconds before identity and 30 seconds for direct operations afterward.
- A frontend timeout or reload-related port disconnect must not call that AbortController. Chrome may still terminate the worker earlier. Do not rely on an in-memory timeout or Promise to survive termination; the saved record and alarm provide recovery.
- Use absolute configured HTTPS-facade URLs, `credentials:include`, JSON content type, and exact host permissions. Do not accept URL/method/headers from messages. Reject redirects outside the configured boundary; never forward a task request to an arbitrary host.
- Reuse the existing login session in the same normal browser profile. Cookie domain/host, path, Secure transport, and browser cookie settings must permit attachment to the destination. A frontend login cookie for the facade must not be assumed to authenticate a call to an unrelated backend hostname. Host permission permits the request; backend validation of the attached cookie authenticates it.
- Use the single C3 dispatcher for ordinary intake, frontend retries, and alarm recovery. A live creation promise blocks a second creation attempt for that initiation. Release its dispatch reservation only after settlement/abort in the current lifetime; a new worker lifetime reconciles abandoned markers as uncertain.
- Preserve the original body across refresh/replay. Reuse existing expired-token semantics: `401 token_expired` → one `/auth/refresh` attempt → one authenticated create replay. Count every dispatched creation POST, including this replay, in C6's submission budget. Deduplicate refresh within the worker and keep the initiation guard through refresh.
- Do not silently inherit the frontend helper's relative URL or 15-second fetch default. Reuse contract/error semantics through an extension-compatible client. Each extension HTTP attempt, including refresh, uses the 180-second application allowance.
- Missing/blocked cookies and failed refresh produce an auth/integration failure and preserve records. Never weaken HttpOnly/SameSite, read cookie values, or replace authentication with a user ID.

#### Nuance 1: Request ownership under the clarified latency expectation

Decide how A-NFR-A3/A-NFR-A5 and B-NFR-B6 are met when identity normally returns immediately but a rare attempt is interrupted. The final timeout is an application safety setting; it does not require Chrome to preserve a worker fetch for three uninterrupted minutes.

| Alternative | MVP reasoning |
| --- | --- |
| **Direct service-worker fetch plus Flow E recovery — finalized** | Uses the existing idempotent creation boundary, saves request/reference first, and recovers interrupted work through alarms. Fits expected prompt creation/replay and requires no extra browser tab. A lost attempt remains uncertain. |
| Packaged extension request page plus durable recovery | Can host long waits outside the worker, but adds a visible tab and another lifetime to manage. It is not selected under the clarified expectation; tab closure/crash would still require recovery. |

The finalized choice does not need a third runtime abstraction. A worker fetch without durable recovery cannot satisfy interruption tolerance; keeping a port open is not a recovery strategy. Chrome documents termination when a fetch response takes over 30 seconds to arrive in its [worker lifecycle guidance](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle). Consequently, 180,000 ms is not a browser-lifetime guarantee. If backend latency changes so that every replay is also slow, revisit that integration assumption rather than claim alarms keep a fetch alive.

#### Nuance 2: Reuse the existing cookie session — finalized

The chosen approach for A-FR-A4/A-NFR-A7 is service-worker credentialed fetch using the existing cookie session. Changing hostnames or copying token assumptions silently can cause unauthenticated requests or leaked credentials. The alternatives below record the comparison; they are not open authentication choices for this increment.

| Alternative | MVP reasoning |
| --- | --- |
| **Service-worker credentialed fetch with exact host permissions — finalized** | Uses `credentials: 'include'` to reuse eligible existing HttpOnly login cookies at the configured HTTPS facade in the same profile. The existing backend dependency verifies the cookie. No token exchange or separate extension sign-in. |
| Same-origin helper document in a separately owned browser tab | Can preserve page-origin cookie semantics, but adds a helper route/tab and document lifetime. Not selected for this worker-owned design. |
| Explicit extension sign-in/session binding using existing login/refresh routes | Retains backend contracts but asks the already logged-in user to authenticate from extension UI and coordinate the cookie session. More scope than the current one-click flow. |

Chrome documents [cross-origin host permissions](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests) and [cookie behavior](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies#partitioning-and-samesite-behavior). Host-permitted extension network requests can send SameSite=Strict cookies under the documented conditions; browser cookie restrictions can still prevent attachment. HttpOnly blocks script access to cookie values, not browser attachment to eligible requests. Host permission alone does not authenticate a user.

Concrete scenario for this decision:

1. The user logs into the frontend in the normal profile. The login response through the HTTPS API facade sets the existing browser-managed HttpOnly session cookies.
2. The frontend triggers the extension with the initiation key and input snapshot, without tokens or cookie values.
3. The extension service worker sends creation to that configured facade with `credentials: 'include'`; its manifest grants the required host permission.
4. Chrome attaches eligible cookies. The backend verifies `access_token` using its existing dependency and runs creation for that authenticated user. A valid session satisfies the auth gate; normal validation, active-task conflicts, and other endpoint errors still apply.
5. On `401 token_expired`, follow the existing bounded refresh/replay path at `/auth/refresh` using browser-managed cookies. Missing/blocked cookies or unsuccessful refresh produce the existing unauthenticated/integration outcome; do not claim initiation success or bypass the gate.

#### Critical decision choices

**Generally necessary decisions:** Interpret HTTP status and body together. Timeout, lost response, and malformed success remain uncertain; do not generate a fresh key. A locally aborted request may already have committed remotely. A terminated worker has no saved live result unless its reference commit completed.

**Feature-specific decisions:** Creation/replay is expected to return promptly; three minutes is a safety allowance. No coordinator tab, offscreen document, or artificial worker keepalive is required. Flow E recovers saved work, not the interrupted HTTP request. Assume the same logged-in account during initiation/recovery; handle expired-session/401 outcomes through the existing bounded refresh path. Do not add account-switch detection or session-binding infrastructure.

**Verification milestone:** Log into the real frontend, trigger the extension in the same normal profile, and observe authenticated creation for that user through real cookie attachment without transferring credentials or opening an extra tab. Verify successful expired-token refresh/replay and safe failure for signed-out/missing-cookie, blocked-cookie, or wrong-host configurations. Do not log cookie/token values. Force interruption before send, during fetch, and after response before reference commit: alarm recovery reuses the saved key/input. Delay the first response long enough to lose its worker, then return the existing identity promptly on replay; do not require the original response to survive. In a controlled client test verify the configured 180-second timeout independently of Chrome worker termination. Frontend expiry at 60 seconds does not abort HTTP; all uncertain paths remain recoverable.

## M5. Confirmed identity handoff

### C5. Reference validation, durable handoff, and receipts

**Placement:** API request/response validates backend identity/error contracts. Extension storage owns the saved association and receipt state. Edge integration delivers correlated confirmation. Frontend UI/UX accepts identity and initiates existing polling; backend retains authoritative task state.

**Goal:** Only a validated and durably associated backend reference becomes successful initiation, and confirmed frontend receipt is distinguishable from attempted delivery.

**Problem solved:** Network success alone, a malformed 202, or a sent message can otherwise be mistaken for created identity or verified receipt.

**Requirements:** A-FR-A5, A-NFR-A4, A-NFR-A10; B-FR-B1, B-FR-B2, B-FR-B3, B-FR-B4, B-NFR-B1, B-NFR-B2, B-NFR-B3, B-NFR-B4, B-NFR-B5, B-NFR-B7.

#### Mandatory work independent of approach

- Require HTTP 202 plus a complete valid reference on creation/replay, even if another 2xx is returned. Validate all fields against the existing frontend contract. Keep exact values and strings.
- Save the complete reference against its initiation key and set its phase to `confirmed` in one record update. If write fails, withhold success and retry/recover using the same record; do not replace the identity or generate a new key.
- Associate callbacks with their initiation and active promise; use the serialized queue to read/update the latest record without overwriting its receipt flag. If a response conflicts with an already confirmed task ID, return a safe invalid-response outcome and preserve the original association. No revision/fencing framework or quarantine subsystem is required.
- Send confirmation with its initiation key and saved reference on the requesting tab’s current validated connection. The adapter unwraps it to the existing `{ok:true,value}` shape. Do not generate separate delivery IDs, delivery versions, or reference versions.
- Page sends receipt after its current controller accepts the reference. Match the initiation key and task ID, and verify the actual requesting tab/current connection before setting the saved receipt flag. Old-document or mismatched receipts cannot acknowledge delivery; duplicate matching receipts are harmless.
- Retry confirmation delivery through Flow E alarms and reconnect/query without repeating creation when identity is saved. Persist a matching receipt before clearing its recovery alarm. Receipt-write failure leaves delivery unacknowledged; clearing failure is repaired by a later alarm/worker initialization in the same browser session that sees the saved receipt.

#### Nuance 1: Confirmation delivery semantics

Choose how B-FR-B3/B-FR-B4 and B-NFR-B1/B-NFR-B7 survive a lost message. Sending once can lose the handoff; pretending “exactly once” can suppress legitimate recovery.

| Alternative | MVP reasoning |
| --- | --- |
| **Persisted confirmation offer with at-least-once delivery and idempotent receipt — recommended** | Store identity first, redeliver it to the requesting tab’s current connection, and record only a matching key/task/sender receipt. Small extension ledger acts as the delivery record; no backend queue. |
| Frontend pull of saved confirmation followed by explicit receipt | Same guarantees without push; adds query latency but is especially suitable for reconnect. Used as a fallback to the recommended port delivery. |
| Frontend-controlled durable inbox with extension retry until inbox receipt | Can establish delivery independently of UI mount, but adds a new page-side storage protocol and account-isolation surface. Excessive for this seam. |

#### Nuance 2: Connect verified receipt to the existing controller

Decide where receipt is emitted for B-FR-B4/B-NFR-B7. An adapter resolving a Promise does not prove a mounted controller accepted it; the current generation guard can discard it.

| Alternative | MVP reasoning |
| --- | --- |
| **Optional adapter delivery-acknowledgement hook invoked after controller acceptance — recommended** | Keep `initiate` success format unchanged; add an optional frontend integration hook carrying internal delivery metadata. Existing fake adapters remain compatible. Controller guards task/generation before invoking it. |
| Controller subscription to a typed confirmation event with an acknowledgement callback | Integrates late delivery naturally but requires a broader event API and careful subscription cleanup. |
| Treat receipt as adapter-layer receipt only | Meets “frontend bridge received” if that is the agreed meaning, even if UI ignores the result. Viable narrower semantics, but less useful for this flow's polling handoff; document that it does not prove UI adoption. |

#### Critical decision choices

**Generally necessary decisions:** Delivery metadata is separate from unchanged `TaskReference`. An acknowledgement for one document cannot acknowledge another. Use existing error kinds with stable protocol codes; do not render raw errors or lose backend task IDs in conflicts.

**Feature-specific decisions:** `confirmation` carries the initiation key and full `TaskOutcome<TaskReference>`. A receipt carries that key and task ID; browser sender/connection metadata verifies its recipient. Only successful confirmed outcomes allow a receipt. No intermediate storage acknowledgement is sent. A terminal reference is still valid creation/replay confirmation and goes through existing terminal UI logic without being rewritten into an initial state.

**Verification milestone:** Save-before-send is observable; malformed/missing fields, wrong status, invalid UUID/timestamp, failed writes, and stale attempt responses never yield success. A valid reference survives worker termination and frontend reload byte-for-byte in its field values. Drop confirmation/receipt and redeliver without another create. A forged/wrong-document receipt remains unacknowledged.

## M6. Interruption recovery and late confirmation

### C6. Flow E alarm recovery and late confirmation

**Placement:** Frontend UI/UX owns unconfirmed/retry states and guarded adoption of late identity. Extension edge integration owns browser-managed alarms, same-session worker reinitialization, and replay/redelivery. Extension storage owns durable retry/alarm intent and receipts. API request/response reuses creation only when identity is unknown; backend task authority remains unchanged.

**Goal:** Recover accepted initiation after worker interruption without an extra browser tab, and keep late confirmation available until its intended frontend acknowledges receipt or recovery is explicitly suspended/exhausted.

**Problem solved:** The worker can stop before sending, while waiting, or after receiving identity but before handoff. Frontend timeout also discards a late Promise result in the current hook. Durable records alone do not schedule another attempt; alarms and guarded delivery close that gap.

**Requirements:** A-FR-A3, A-NFR-A3, A-NFR-A4, A-NFR-A5, A-NFR-A6, A-NFR-A8, A-NFR-A9, A-NFR-A10; B-FR-B2, B-FR-B3, B-FR-B4, B-NFR-B2, B-NFR-B4, B-NFR-B5, B-NFR-B6, B-NFR-B7. Flow E supplies the finalized recovery journey, without introducing new FR/NFR IDs.

#### Mandatory work independent of approach

- Register `alarms.onAlarm` and messaging listeners synchronously; initialize same-session recovery when a worker instance starts. Do not add browser-startup recovery listeners. All handlers await ledger initialization/reconciliation before dispatch. Declare the `alarms` permission alongside `storage`.
- Persist accepted key/input and recovery intent, then create/verify the initiation's browser-managed alarm **before submitting creation**. Alarm setup failure returns a recoverable failure and prevents HTTP; the stored record remains available for repair/retry. Storage and alarm creation are not one atomic transaction: worker reinitialization and later foreground events in the same browser session repair a record saved before an interrupted alarm setup.
- Wake into the same serialized dispatcher used by intake/retry. If a creation attempt is still live in this worker, do not overlap it; reschedule the recovery check. If a prior worker lifetime left an abandoned marker, classify it as uncertain. Backend processing may still exist even though that client request is gone.
- Unknown task ID: replay existing creation with the exact saved key/input. Known validated/saved reference: resend confirmation only, never creation. Persist a matching frontend receipt before clearing the alarm. On wakeup, an already acknowledged record clears any leftover alarm without another request.
- Persist retry budgets, next due time, and suspension/exhaustion state before work. Use finite backoff and separate submission versus delivery counts. Proposed MVP defaults: initial submission plus at most three automatic creation retries; at most three automatic confirmation-redelivery attempts; recovery delays of 60, 120, then 240 seconds. Authentication replay consumes the same creation budget. A skipped alarm check while a request is live does not consume another submission attempt.
- A missing frontend does not receive messages and cannot acknowledge them. Keep confirmation saved, consume only bounded delivery checks, and support explicit reconnect/resume. On exhausted budgets stop scheduling further automatic attempts, retain unresolved data, and expose explicit Retry. Exhaustion is not confirmed delivery or task failure; do not mark it acknowledged or delete it.
- Do not retry definitive backend rejection as uncertain creation. Preserve its normalized outcome for the initial failure handoff. Suspend automatic submission after unsuccessful authentication/refresh; explicit authenticated resume may restart a bounded budget. Same-account use during pending initiation/recovery is the MVP assumption; account-switch handling is excluded.
- On worker reinitialization during the current browser session, inspect unfinished eligible records and repair missing alarms from saved due times. Keep paused/exhausted records paused; worker reinitialization must not reset budgets. Alarm delivery can be delayed by scheduling. Browser closure/restart recovery, browser-startup alarm restoration, and frontend-tab closure recovery are excluded.
- At the frontend's 60-second timeout show initiation unconfirmed, retain intent, and do not cancel extension HTTP or recovery. Saved/live late confirmation enters the current controller's validated acceptance path even after the initial Promise settles, with task/generation guards, receipt, and immediate direct polling. Reconnect/explicit Retry can retrieve the same saved outcome.
- Save the original key/input in page `sessionStorage` for same-tab reload recovery. On reconnect, validate browser sender origin/tab against the saved requester, then replace the current document/connection and recover that initiation only. No separate recovery secret, capability reissue, cross-tab transfer, or recipient list is needed. A page-storage failure returns a clear recovery limitation while leaving the extension record intact.
- After confirmed identity handoff, the existing frontend client owns direct polling/progress/user cancellation, with 30-second operation deadlines. The extension records confirmation receipt only; it is not a task-progress relay. Execution-tab continuity/cancellation remains excluded.

#### Nuance 1: Schedule recovery across worker lifetimes

A-NFR-A3/A-NFR-A9 and B-NFR-B2/B-NFR-B6 require accepted work to remain recoverable after termination. A normal JavaScript timer disappears with the worker and cannot implement Flow E.

| Alternative | MVP reasoning |
| --- | --- |
| **Named browser alarm per initiation, backed by durable due/retry state — recommended** | Simple request-level correlation and receipt-triggered cleanup. On an alarm or same-session worker reinitialization, reload the record before deciding replay versus redelivery. Handle an actual alarm-creation failure by retaining the record and preventing submission; no capacity-management subsystem is required. |
| One browser recovery alarm scanning due ledger records | Also survives worker termination and uses fewer alarms, but requires fair selection and scheduling the earliest eligible record. Viable if initiation volume grows; more scheduling logic than the current MVP needs. |

Only two browser-alarm arrangements need comparison under finalized Flow E. In-memory timers and frontend-driven retries alone do not independently provide the required wakeup behavior. Chrome's [alarms documentation](https://developer.chrome.com/docs/extensions/reference/api/alarms) describes alarm scheduling and delayed delivery; verify/recreate required alarms after worker recreation within the current browser session. Browser-restart alarm restoration is not required. Use a 60-second initial recovery delay, compatible with the retained minimum browser baseline; no exact-time wakeup guarantee is claimed.

#### Nuance 2: Recover identity without confusing tasks

A-NFR-A4/A-NFR-A6 and B-NFR-B4/B-NFR-B6 require recovery to preserve initiation identity and avoid overlapping attempts. A user's latest task may belong to another initiation.

| Alternative | MVP reasoning |
| --- | --- |
| **Replay unknown identity through the existing idempotent POST; redeliver saved identity — finalized** | Follows Flow E and current backend duplicate protection. Uses the stored request/reference and one dispatcher; no new API contract. |
| Dedicated backend lookup by initiation key | Could resolve identity without replay, but requires a new route/server capability. Not available under fixed current contracts and therefore excluded from this increment. |

There is only one supported identity-recovery approach with the existing routes. `latest` does not prove key association, and generating a new key would risk duplicate creation. These are not alternatives.

#### Critical decision choices

**Generally necessary decisions:** Await storage/alarm setup before dispatch, associate results with the initiation/current promise and serialize record updates, persist receipt before cleanup, and preserve unresolved records on all failure paths. A retry budget is not an unlimited retry loop. Explicit recovery starts another finite budget; worker reinitialization alone never does.

**Feature-specific decisions:** The finalized worker choice brings this Flow E initiation recovery core into scope now, superseding the earlier manual-only/deferred-alarm boundary. It does not bring other later journeys or browser actions into scope. A three-minute extension AbortController timeout is a safety allowance; browser interruption earlier than that triggers uncertain-outcome recovery. Flow E resumes saved work rather than keeping one fetch alive. Assume the same logged-in account during pending recovery; retain ordinary authentication-failure handling without account-switch orchestration.

**Verification milestone:** Terminate the worker (1) after durable acceptance and alarm setup before dispatch, (2) during fetch after backend creation, (3) after response before reference commit, and (4) after reference commit before frontend receipt. Observe alarm-driven recovery with the original request in cases 1–3, and confirmation-only redelivery in case 4. Lost/forged receipts never clear recovery as delivered. A worker interruption between ledger commit and initial alarm setup is repaired on the next worker initialization/foreground event within the same browser session; no autonomous wakeup is promised if no alarm was ever created. Frontend reload rebinds the saved initiation/reference without resetting budgets; receipt-write/clear failures reconcile safely. Force quota/alarm setup failure, auth loss, absent frontend, and retry exhaustion and observe retained truthful states. Frontend timeout at 60 seconds never cancels recovery; recovered identity starts direct frontend polling, with no extra coordinator tab.

## Proposed local protocol and record boundary

These are extension/frontend contracts to build, not new backend bodies. All messages are bounded JSON; reject unexpected fields per supported kind. Backend errors pass through existing outcome semantics with safe codes.

| Message | Required content / observable behavior |
| --- | --- |
| `initiate` | Protocol version 1, message kind, and exact `StartTaskRequest`. Its idempotency key is the correlation key. Validate actual browser sender origin/tab/document; same key/input reuses the saved request. |
| `recover` | Protocol version, message kind, and original initiation key from frontend `sessionStorage`. Validate actual approved origin and the stored requesting tab before replacing its current document/connection. Return saved confirmation, pending status, or a safe failure; no recovery secret or cross-tab transfer. |
| `confirmation` | Protocol version, message kind, initiation key, and existing `TaskOutcome<TaskReference>`. Success is sent only after full-reference persistence on the current validated requesting connection. |
| `received` | Protocol version, message kind, initiation key, and task ID. Match those values and the actual requesting tab/current connection before setting the saved receipt flag. Duplicate matching receipts are harmless. |
| Internal request result | Initiation key and HTTP status/body or typed transport failure associated with the active promise. Not a webpage message; read/update the latest record through the worker queue without overwriting its receipt flag. |

Use the existing public failure kinds (`timeout`, `network`, `unauthenticated`, `rejected`, `active_task`, `already_ended`, `not_found`, `unavailable`, `invalid_response`, `extension_unavailable`). Local codes such as `storage_failed`, `unsupported_protocol`, or `request_pending` are proposed browser protocol details, not backend errors. Explicit pre-dispatch failures may use `rejected` with a safe code so the UI can offer retry; errors after possible dispatch remain uncertain. No `stored` message is part of this MVP. A missing confirmation does not prove that the initiation was never accepted.

The saved record contains the original key/input, requesting origin/tab, local phase, optional complete confirmed reference, receipt flag, retry counts, and next recovery time. The key also identifies its alarm. The current connection and active promise are runtime state, not extra persisted owner/version records. Frontend reload rebinds one requesting connection after sender validation. Frontend stores later authoritative task status through its existing controller. Invalid saved data produces a safe recovery failure; a task ID without the other required reference fields is never confirmed success.

## What exists, what is built, and what remains deferred

| Status | Capability and owner |
| --- | --- |
| Exists; reuse | FastAPI routes/models/auth dependency; development fake service and settings; frontend typed adapter seam, captured key/input, outcome normalization, task controller, polling, cancel, terminal/stale guards. |
| Build now | MV3 package; trusted bridge and real adapter composition; extension ledger; direct service-worker HTTP with a 180-second application timeout; Flow E alarm scheduling, bounded replay/redelivery, and same-session worker alarm repair; validated durable confirmation and matching receipts; final 60-second initiation/30-second post-identity frontend deadlines; saved late confirmation, automatic recovery, and explicit resume. |
| Mock now | Backend processing/persistence through the existing service fake, sample input if needed, latency/transport failures in integration tests. C1 owns endpoint harness selection. No execution-tab mock is required. |
| Deferred | Browser closure/restart recovery, browser-startup restoration, frontend-tab closure recovery; execution-tab assignment, continuity, closure cancellation (A-FR-A6/A-FR-A7), actions/screenshots/agent loop; backend persistence internals and production durability certification; complete later journeys C/D/F/G/H beyond the A/B safeguards; browser execution recovery beyond Flow E’s current initiation handoff; account-switch recovery and detection; other browsers/incognito. |

No new framework, coordinator tab, offscreen document, production queue, backend receipt route, database schema, or backend task lifecycle implementation is needed. The finalized approach is service-worker HTTP plus Flow E recovery. The three-minute extension timeout is an application safety allowance, not a promise that Chrome preserves an individual attempt for three minutes. Normal creation/replay is expected to return promptly.

## Requirement coverage and release evidence

| Supplied requirement IDs | Components / observable evidence |
| --- | --- |
| A-FR-A1, A-FR-A2 | C2: actual approved sender, complete validated input, rejected bad envelopes. |
| A-FR-A3; A-NFR-A1, A-NFR-A3, A-NFR-A8, A-NFR-A9 | C3/C6: durable acceptance before dispatch, worker-termination/frontend-reload readback, storage-failure gates, no unresolved eviction. |
| A-FR-A4; A-NFR-A2, A-NFR-A6 | C1/C3/C4: real authenticated POST with unchanged stored input; duplicate messages share one live fetch. |
| A-FR-A5; A-NFR-A10 | C2/C5: no intermediate storage acknowledgement; creation confirmation and frontend receipt remain distinct from task completion; backend error meanings preserved. |
| A-FR-A6 | Excluded from this capabilities 1–4 increment; no execution-tab continuity or stopping implementation/mocking is required now. |
| A-FR-A7 | Excluded from this capabilities 1–4 increment; no tab-close-triggered extension cancellation implementation/mocking is required now. |
| A-NFR-A4, A-NFR-A7 | C2/C3/C5/C6: actual sender/document correlation, exact origins, stale/forged reply and receipt rejection. |
| A-NFR-A5; B-NFR-B6 | C4/C6: 60-second frontend wait versus a 180-second extension application timeout subject to earlier browser interruption; late reference is recoverable; final post-identity frontend operation deadline of 30 seconds. |
| B-FR-B1; B-NFR-B3, B-NFR-B5 | C1/C5: valid HTTP status plus all reference fields, exact preserved values, malformed success remains unconfirmed. |
| B-FR-B2; B-NFR-B1, B-NFR-B2, B-NFR-B4 | C3/C5/C6: full associated reference commit before relay, worker-termination/frontend-reload readback, no cross-initiation writes. |
| B-FR-B3 | C2/C5/C6: unchanged public success shape and guarded immediate existing polling, including recovered success. |
| B-FR-B4; B-NFR-B7 | C2/C5/C6: actual matching frontend receipt committed separately from send/delivery attempts. |

Review implementation using existing frontend Vitest and backend contract tests plus focused real-Chrome extension integration checks. Unit tests alone cannot establish cookie delivery, service-worker termination recovery, same-session alarm repair, or frontend reload recovery. Use disposable profiles/tabs and the single-process fake. Required evidence is an end-to-end trace of accepted key → stored initiation → one authenticated create attempt → saved exact reference → frontend adoption/poll → matching saved receipt, plus the likely failures named in each component milestone. This specification adds no application code or production guarantees for the deferred boundaries.


## Implementation choices (2026-12-08)

The implementation selects the explicitly permitted `chrome.storage.session` alternative, with trusted-context access, rather than cross-session local storage. Browser messages remain version 1; `recover.resume` distinguishes explicit finite-budget Retry from reconnect (which never resets budgets). Three bounded port reconnection attempts repair interrupted delivery; they do not replace browser alarms. The existing creation/status/cancel bodies and backend authority are unchanged. The manual runner uses real Chrome and HTTP/authentication against the existing development fake; there is no LLM stage.
