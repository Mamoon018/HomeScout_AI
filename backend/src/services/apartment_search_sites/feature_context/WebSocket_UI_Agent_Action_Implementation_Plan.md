# WebSocket connection, message exchange, and UI Agent Action

Status: implemented and verified on 2026-12-13 after the explicit implementation request. Hosted database migration and deployment configuration remain separate from local verification.

Add Flow-D/E/F alongside the existing HTTP endpoints. Reuse the token verifier, async Supabase client, task ownership, capture records, and frontend bridge.

Confirmed decisions:

- After three failed delivery attempts, stop and clear all extension-stored data for that task. Do not retain a retry copy. Persisted backend records remain the source of truth.
- Omit `action_id` for this increment. Use the existing composite identity `(task_id, ss_id)` for persistence, response correlation, replay, and local execution deduplication. This increment produces one action response per screenshot.
- Start the new table migration with `CREATE TABLE IF NOT EXISTS public.apartment_ui_actions`. Supporting indexes, functions, and permissions must also be safe to apply again without removing existing data.

## 1. File and module structure

Paths below are relative to the repository root. Each group maps to the ordered Build `todos` in Section 5.

### Backend

| File | Change | Ownership | Todo |
| --- | --- | --- | --- |
| `backend/src/app/api/routes/ui_agent_action.py` | New | Dedicated WebSocket route and transport error boundary | T5 |
| `backend/src/services/apartment_search_sites/action_channel.py` | New | Connection map, ownership cache, heartbeat, dispatch, replay, worker lifecycle | T5 |
| `backend/src/services/apartment_search_sites/action_store.py` | New | Async PostgreSQL persistence and atomic idempotency operations | T4 |
| `backend/src/services/apartment_search_sites/ui_agent_action.py` | New | `UIAgentAction` responsibility declaration and standalone dummy responder | T6 |
| `backend/src/schemas/apartment_ui_action.py` | New | Closed message contracts, binary decoder, action record contracts | T2 |
| `backend/src/exceptions/apartment_search_sites.py` | Extend | Typed protocol, persistence, and delivery failures | T2 |
| `backend/src/services/apartment_search_sites/task_coordinator.py` | Extend narrowly | Compose the UI Agent Action responsibility into the existing feature owner | T6 |
| `backend/src/services/auth/access_token.py` | Extend narrowly | Bound JWKS network waiting; expose verified expiry if needed | T3 |
| `backend/src/app/main.py` | Extend | Register router; construct and close channel resources | T5 |
| `backend/src/core/config.py` | Extend | Origin allowlist, protocol limits, authentication and heartbeat settings | T2 |
| `backend/supabase/migrations/<timestamp>_create_apartment_ui_actions.sql` | New | Reapplicable table, indexes, constraints, RLS/grants, transactional functions | T4 |
| `backend/tests/services/apartment_search_sites/test_ui_agent_action.py` | New | Protocol, ordering, concurrency, recovery, and HTTP coexistence tests | T1–T6 |
| `backend/tests_live/test_apartment_ui_action.py` | New | Actual PostgreSQL byte storage, uniqueness, transactions, replay, migration reapplication | T4, T10 |
| `backend/src/services/deep_search/feature_sample_runs/apartment_ui_action_sample_run.py` | New | Required seeded live sample runner | T9 |

The sample runner lives under `deep_search/feature_sample_runs/` as requested; production implementation remains under `apartment_search_sites/`.

### Original browser extension

| File | Change | Ownership | Todo |
| --- | --- | --- | --- |
| `browser-extension/src/actionTransport.ts` | New | WebSocket authentication, binary packing, heartbeat, ACK, reconnect, resume | T7 |
| `browser-extension/src/uiActionExecution.ts` | New | Validate and execute the single supported `type` action | T8 |
| `browser-extension/src/executionStore.ts` | Extend | Durable delivery state, retry counters, execution receipts, task-scoped deletion | T7 |
| `browser-extension/src/serviceWorker.ts` | Extend | Compose transport; connect completed captures and frontend deliveries | T7–T8 |
| `browser-extension/src/targetSiteExecution.ts` | Extend narrowly | Hand off committed captures without recapturing during network retries | T7 |
| `browser-extension/src/taskCreationClient.ts` | Extend narrowly | Reuse credentialed refresh and existing HTTP progress reporting | T3, T7 |
| `browser-extension/src/annotatedScreenshot.ts` | Extend narrowly | Preserve capture identity needed for later element execution | T8 |
| `browser-extension/manifest.json` | Extend | Add cookie permission for first-message authentication | T3 |

### Frontend and build integration

| File | Change | Ownership | Todo |
| --- | --- | --- | --- |
| `frontend/src/features/apartment-search/types/actionProtocol.ts` | New | WebSocket messages, action results, and frontend delivery schemas | T2 |
| Existing `types/extensionProtocol.ts`, `types/task.ts` | Extend | Add action-delivery subscriptions to the existing bridge | T8 |
| Existing `api/browserExtensionAdapter.ts` | Extend | Validate and correlate action status/error deliveries | T8 |
| Existing `hooks/useApartmentSearch.ts` | Extend | Track delivery/execution separately from overall search status | T8 |
| `frontend/src/features/apartment-search/components/ui-action-status.tsx` | New | Display acknowledgement, action execution, and failures | T8 |
| `frontend/src/pages/ApartmentSearchPage.tsx` | Extend | Compose the action status component | T8 |
| `frontend/scripts/screenshotTagger.ts` | Extend | Expose capture-bound execution using the existing PageController instance | T8 |
| `frontend/scripts/uiAgentActionBrowserCheck.mjs` | New | Exercise the packaged original extension in real Chrome | T9 |
| `frontend/vite.config.ts` | Extend | Enable WebSocket forwarding for the dedicated endpoint | T5 |
| `frontend/nginx.conf.template` | Extend | Forward WebSocket upgrade headers for the dedicated endpoint | T5 |
| `frontend/vite.extension.config.ts`, `frontend/tsconfig.extension.json` | Extend narrowly | Include new original-extension modules without changing probe composition | T7 |
| Existing `frontend/package.json` | Extend | Include new extension tests and browser check entry | T9 |
| `frontend/src/test/apartment-search/actionTransport.test.ts` | New | Packing, retry, ACK, heartbeat, resume, cleanup tests | T7 |
| `frontend/src/test/apartment-search/uiActionExecution.test.ts` | New | Capture identity, safe execution, duplicate action tests | T8 |
| Existing apartment-search adapter/hook/page tests | Extend | Action display, stale-delivery rejection, existing behavior | T8 |

Existing uncommitted probe work will be preserved. Production modules will not import probe or testing-extension implementations.

## 2. Contracts, blueprint, and runtime journey

### A. Feature map

```text
Feature: Apartment Site Search
└─ Feature owner: ApartmentSearchCoordinator
   ├─ Existing task lifecycle coordination
   └─ Responsibility: UIAgentAction
      ├─ Responsibility mechanisms: not yet defined
      ├─ Responsibility stage methods: none introduced
      └─ Temporary responder: standalone deterministic dummy function

Supporting technical workflows
├─ Flow-D: establish authenticated task connection
│  ├─ Check Origin and accept protocol upgrade
│  ├─ Verify first-message token
│  ├─ Verify ownership and register connection
│  └─ Start ping/pong heartbeat
├─ Flow-E: exchange one captured task message
│  ├─ Pack and validate binary envelope
│  ├─ Commit or identify duplicate
│  ├─ Acknowledge durable storage
│  └─ Retry before ACK or resume after ACK
└─ Flow-F: produce and deliver the temporary action
   ├─ Run standalone delayed dummy responder
   ├─ Persist Completed or Failure
   ├─ Resolve current mapped connection
   └─ Execute and display the correlated action
```

Flow-D/E/F helpers are transport and persistence operations. They do not become invented stage methods on `UIAgentAction`.

`UIAgentAction` will be a small declarative container holding the injected responder callable. Its temporary behavior is implemented by a module-level function. No analysis, planning, acknowledgement, persistence, or execution stages will be invented on the responsibility class.

### B. Data contracts

#### Connection and control messages

All control messages are bounded JSON text messages with a discriminating `type`. Schemas reject unexpected fields.

| Contract | Fields | Produced → consumed |
| --- | --- | --- |
| `AuthMessage` | `type=auth`, `access_token`, `task_id` | Extension → backend |
| `ReadyMessage` | `type=ready`, `task_id`, `connection_id` | Backend → extension |
| `PingMessage` | `type=ping`, `task_id`, `ping_id` | Backend → extension |
| `PongMessage` | `type=pong`, `task_id`, matching `ping_id` | Extension → backend |
| `ResumeMessage` | `type=resume`, `task_id`, `ss_id` | Acknowledged extension → backend |
| `AckMessage` | `type=ack`, `task_id`, `ss_id` | Backend → extension |
| `RejectMessage` | `type=reject`, nullable IDs, `reason` | Backend → extension |
| `ErrorMessage` | `type=error`, available IDs, `reason`, `retryable` | Backend → extension |

IDs can be absent or null only when malformed input prevents extracting them safely. The server will not invent IDs or echo arbitrary malformed values.

**Authentication source:** add `cookies` permission and read only the configured facade’s `access_token` cookie in the original extension worker. Send it in the first WebSocket message over WSS. Do not pass it through webpage messages, put it in the URL, log it, or persist it in task storage. Chrome’s cookie API supports cookie access with the corresponding cookie and host permissions. [Chrome cookies API](https://developer.chrome.com/docs/extensions/reference/api/cookies)

The HTTP cookie policy and existing HTTP authentication response contracts remain unchanged.

#### Binary action request

| Part | Contract |
| --- | --- |
| Prefix | Four-byte unsigned, big-endian JSON header length |
| Header | UTF-8 JSON with `type=action`, `task_id`, `ss_id`, sizes, requirements, target site |
| Screenshot | Raw PNG bytes, exactly `image_size` bytes |
| Element map | UTF-8 JSON bytes, exactly `element_map_size` bytes |
| Total length | Exactly prefix + header + screenshot + map; no trailing bytes |
| Screenshot identity | Existing capture’s `ss_id`; retained across every resend |
| Element map identity | Embedded task/screenshot IDs must match the header |
| Target site | Existing selected site; no arbitrary navigation target |

Proposed configurable transport limits:

| Limit | Initial value |
| --- | --- |
| JSON header | 64 KiB |
| Screenshot | 8 MiB |
| Element map | 2 MiB |
| Entire message | Sum of bounded parts and prefix |
| Requirements | Existing 20,000-character contract |

Validation also rejects invalid integer sizes, truncated prefixes, invalid UTF-8/JSON, non-object maps, and invalid PNG signatures. No expensive image decoding is required.

#### Persisted action record

Table: `public.apartment_ui_actions`.

| Field | Contract |
| --- | --- |
| `task_id`, `ss_id` | Composite primary key and sole action identity for this increment |
| `task_id` | Foreign key to the existing apartment task |
| `user_id` | Verified owner, never client-supplied identity |
| `requirements`, `target_site` | Validated request values |
| `screenshot` | PostgreSQL `bytea` |
| `element_map` | PostgreSQL `jsonb` |
| `payload_fingerprint` | Detect different content using an existing identity |
| `status` | Exactly `Pending`, `Failure`, or `Completed` |
| `result` | Persisted validated dummy action, when completed |
| `failure_reason` | Persisted safe failure reason, when failed |
| Timestamps | Creation, update, and delayed-response readiness |

There is no separate action identifier column. Response correlation, completion jobs, replay lookup, and execution receipts use `(task_id, ss_id)` consistently.

The new migration adds this table and its supporting functions only. It does not alter existing task states, triggers, or lifecycle functions.

**Migration reapplication contract:**

- Create the table with `CREATE TABLE IF NOT EXISTS public.apartment_ui_actions` and define its named constraints within that table declaration.
- Create supporting indexes with `CREATE INDEX IF NOT EXISTS`, using stable names.
- Define supporting functions with `CREATE OR REPLACE FUNCTION`, preserving their intended signatures and return contracts across reapplication.
- Reapply `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`, `REVOKE`, and `GRANT` safely. Restrict table and function access to the intended service role.
- Apply explicit function privileges after function definitions; do not rely on default public execution privileges.
- Do not drop or recreate the table, truncate rows, or use destructive replacement to make the migration rerunnable.
- Verify an existing table’s required columns and constraints. `IF NOT EXISTS` does not reconcile a differently shaped table; report an incompatible existing schema instead of silently treating it as valid.
- Test applying the same migration twice, including after inserting a representative row, and verify data and constraints remain intact.

A transactional operation checks current task eligibility, inserts once, and returns either the new record or an existing matching record. Conflicting content is rejected without changing the saved record.

#### Dummy action and extension execution

| Contract | Fields |
| --- | --- |
| `UIActionMessage` | `type=action`, `task_id`, `ss_id`, `action`, `element_id`, `text` |
| Fixed dummy action | `action=type`, `element_id=8` |
| Fixed text | `Apartment in new York city with rent under 2500 dollars` |
| Local delivery state | Attempt count, ACK state, next retry time, original payload identity |
| Local execution state | `received`, `executing`, `executed`, `failed`, or `uncertain` |
| Local receipt identity | `(task_id, ss_id)`, matching the response and persisted record |
| Frontend delivery | Initiation key, task/screenshot IDs, action summary, execution outcome |

`Completed` means the backend produced and saved the action. It does not claim that Chrome executed it or that the apartment search finished.

### C. Supporting actors and contracts

| Actor | Kind | Capability | Consumer |
| --- | --- | --- | --- |
| Existing `AccessTokenVerifier` | Concrete | Verify token independently of HTTP | WebSocket authentication |
| Existing async Supabase client | Concrete | Bounded async RPC/query calls | `ApartmentActionStore` |
| `ApartmentActionStore` | Concrete | Ownership, durable insert, result, replay | `ActionChannel` |
| `ActionChannel` | Concrete | Connection ownership, heartbeat, delivery, completion jobs | Dedicated router |
| `UIAgentAction` | Concrete container | Hold temporary responder callable | Existing feature owner and channel |
| Existing `ExecutionStore` | Concrete | Capture/input persistence and delivery recovery | Original worker |
| Existing PageController | Concrete | Execute against capture-local element indexes | Production tagger |
| Existing frontend adapter | Concrete | Deliver correlated extension events | Apartment-search hook |

No new provider interface, repository interface, transport framework, or dependency-injection framework is introduced.

### D. Class and method blueprint

Async signatures below are awaited. Mutation and failure annotations describe their externally relevant effects. `ActionIdentity` means the composite `(task_id, ss_id)` throughout.

#### Backend

| Owner | Signature | Purpose |
| --- | --- | --- |
| Router | `ui_agent_action_socket(socket: WebSocket) -> None` | Enter the dedicated transport and translate terminal failures |
| `ActionChannel` | `serve(socket: WebSocket) -> None [raises: ChannelError]` | Own one authenticated connection and its receive lifecycle |
| `ActionChannel` | `authenticate(socket: WebSocket) -> Connection [raises: AuthenticationError]` | Verify the first message and establish task ownership |
| `ActionChannel` | `register(connection: Connection) -> None [mutates: connections]` | Replace a task’s previous connection after authorization |
| `ActionChannel` | `receive(connection: Connection) -> None [raises: ProtocolError]` | Route authorized pong, action, and resume messages |
| `ActionChannel` | `heartbeat(connection: Connection) -> None` | Send immediate and periodic pings; expire missing pongs |
| `ActionChannel` | `accept_action(connection: Connection, request: ActionRequest) -> None` | Persist before ACK and attach one completion job |
| `ActionChannel` | `resume(connection: Connection, identity: ActionIdentity) -> None` | Return saved outcome without uploading acknowledged data |
| `ActionChannel` | `complete(identity: ActionIdentity) -> None` | Persist the delayed responder’s outcome |
| `ActionChannel` | `send_current(task_id: UUID, message: ServerMessage) -> bool` | Resolve and send through the current mapped connection |
| `ActionChannel` | `unregister(connection: Connection) -> None [mutates: connections]` | Remove only the disconnecting connection’s own entry |
| `ActionChannel` | `shutdown() -> None` | Close sockets and await owned background work |
| `ApartmentActionStore` | `read_owned_task(user_id: UUID, task_id: UUID) -> OwnedTask` | Read initial ownership without lifecycle side effects |
| `ApartmentActionStore` | `save_or_replay(user_id: UUID, request: ActionRequest) -> SaveOutcome` | Commit new input or identify an identical duplicate |
| `ApartmentActionStore` | `read_action(user_id: UUID, identity: ActionIdentity) -> ActionRecord` | Load an owner-scoped replay result |
| `ApartmentActionStore` | `finish(identity: ActionIdentity, outcome: ActionOutcome) -> ActionRecord` | Atomically persist one terminal action outcome |
| `ApartmentActionStore` | `list_pending() -> list[ActionIdentity]` | Recover accepted work after process restart |
| Schema module | `decode_action_frame(frame: bytes) -> ActionRequest [raises: ProtocolError]` | Validate and separate the binary envelope |
| Dummy module | `dummy_response(record: ActionRecord) -> UIActionMessage` | Wait asynchronously and return the fixed action |

`UIAgentAction` adds a responder field, **no responsibility stage methods**.

#### Original extension

| Owner | Signature | Purpose |
| --- | --- | --- |
| Transport | `connect(taskId: string) -> Promise<void>` | Open WSS and authenticate the task connection |
| Transport | `packAction(input: ExecutionInput, capture: StoredCapture) -> Promise<ArrayBuffer>` | Build one binary frame from the committed capture |
| Transport | `deliver(taskId: string) -> Promise<void>` | Perform bounded upload attempts until ACK or terminal failure |
| Transport | `handleMessage(raw: unknown) -> Promise<void>` | Route validated server control and action messages |
| Transport | `recover() -> Promise<void>` | Resume persisted delivery without resetting attempt counters |
| Execution store | `updateDelivery(identity: ActionIdentity, update: DeliveryUpdate) -> Promise<void>` | Commit ACK, retry, and execution transitions |
| Execution store | `deleteTask(taskId: string) -> Promise<void>` | Atomically remove task-owned execution data |
| Action executor | `execute(action: UIActionMessage) -> Promise<ActionExecutionResult>` | Apply the supported action against its original capture |
| Tagger | `applyCapturedAction(action: CapturedTypeAction) -> Promise<ActionResult>` | Validate captured element identity and replace its text |

Existing bridge, hook, and page entry points are extended rather than replaced.

### E. Runtime flow: data object journey

| # | Operation | Reads | Produces or changes |
| --- | --- | --- | --- |
| 1 | Existing capture finishes | Saved task input and browser state | Committed screenshot/map pair |
| 2 | Persist delivery intent | Original task/screenshot IDs | Delivery state with zero attempts |
| 3 | Open WSS | Configured facade | Upgraded connection; no task processing yet |
| 4 | Authenticate | First JSON message and verifier | Verified user, owner binding, connection registration |
| 5 | Begin heartbeat | Registered connection | Immediate ping and matching pong |
| 6 | Send initial action | Committed capture and input | One packed binary message |
| 7 | Validate and save | Frame and verified identity | Durable `Pending` record |
| 8 | Send ACK | Successful commit or matching duplicate | Extension marks upload acknowledged |
| 9 | Run temporary responder | Persisted record | Dummy action after the 30-second delay |
| 10 | Persist outcome | Dummy result or responder failure | `Completed` result or `Failure` |
| 11 | Resolve connection | Current task map entry | Action/error sent or retained for reconnect |
| 12 | Execute action | Matching task/screenshot pair and captured page identity | Local execution outcome |
| 13 | Display outcome | Correlated extension event | Frontend shows action and execution status |

```text
ExecutionInput + StoredCapture
 → persisted delivery intent
 → authenticated, owner-bound connection
 → binary ActionRequest
 → Pending ActionRecord
 → ACK
 → delayed dummy UIActionMessage
 → Completed ActionRecord
 → current connection delivery
 → local execution receipt keyed by (task_id, ss_id)
 → frontend action outcome
```

The manual sample runner and test harness are excluded from this request path.

#### Flow-D decisions

- Use `wss://<configured-facade>/api/apartment-search/ui-agent-action`.
- Check an exact configured `chrome-extension://<id>` Origin before accepting.
- Reject missing, `null`, and unapproved origins.
- Authentication must arrive within 10 seconds.
- Reject application messages before authentication.
- Reuse the existing verifier; do not extract a replacement authentication system.
- Perform the first ownership lookup against PostgreSQL.
- Cache the verified user/task association for that connection.
- Check every incoming task-bearing message against that binding.
- Keep ownership caching connection-scoped; discard it on disconnect.
- Register only after authentication and ownership both succeed.
- Send an immediate ping, then one every 20 seconds.
- Require its matching pong within 10 seconds.
- Only the first successful pong starts the initial upload.
- Later pongs maintain liveness; they do not trigger another upload.
- On disconnect, timeout, or replacement, remove an entry only if it still references that connection.

Chrome 116+, already required by the manifest, supports keeping extension workers active through WebSocket traffic within the worker’s activity window. The specified 20-second heartbeat fits that behavior. [Chrome worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle/)

#### Flow-E decisions

- **Three attempts total:** initial attempt, retry after 8 seconds, retry after 16 seconds.
- Start the 30-second ACK deadline after a binary send succeeds.
- Bound connection/authentication waiting separately.
- Charge and persist an attempt before dispatch; worker restart never resets it.
- Reconnect and reauthenticate before retrying unavailable transport.
- Resend the original screenshot, map, IDs, and input snapshot.
- `SAVE_FAILED` consumes the same bounded retry budget.
- A matching duplicate receives ACK again.
- A duplicate does not create another record or another active completion job.
- Different content using the same composite identity receives `reject`.
- A valid ACK ends upload retries immediately.
- After ACK, reconnect with `resume`; do not resend screenshot/map data.
- `TASK_FAILED` and `reject` are terminal for unchanged data.
- Exhaustion clears all extension-stored task data and reports the error.
- Cleanup is task-scoped; other tasks and browser storage are untouched.

After acknowledgement, retain only the metadata needed to resume the result and execute safely. Large upload payloads can be released.

#### Flow-F decisions

- Persist `Pending` before sending ACK.
- Run the dummy responder only after the durable acceptance path.
- Use an asynchronous 30-second delay; continue receiving pongs meanwhile.
- Persist the completed result before attempting delivery.
- Keep the result available when no connection exists.
- Recover saved `Pending` records after server restart.
- Conditional terminal updates prevent competing completions from overwriting outcomes.
- Reconnect replays persisted results rather than rerunning completed work.
- Resolve the current connection at actual send time.
- A failed send never converts a completed action into `TASK_FAILED`.
- Key completion jobs, replay results, and local deduplication by `(task_id, ss_id)`.

### F. Non-obvious method details

#### Connection replacement and sending

- Give each connection a generation identity and a send lock.
- Serialize writes so heartbeat, ACK, error, and action messages cannot interleave.
- After acquiring the send lock, verify that the connection remains current.
- A replaced socket cannot accept new actions or send later task results.
- Close the replaced socket and cancel its heartbeat.
- Completion work belongs to the application, not the disconnected socket.

The initial deployment remains one backend process, matching the current Docker command. An in-memory connection map is process-local; this increment does not claim cross-replica delivery.

#### Idempotent persistence

- Use a PostgreSQL uniqueness constraint as the final duplicate guard.
- Validate before inserting.
- Perform task eligibility and duplicate handling transactionally.
- Return an identical existing record without rewriting its payload.
- Preserve a completed response for replay.
- Reject identity reuse with different content.
- Translate screenshot bytes to the representation expected by PostgREST; verify exact byte round-tripping against PostgreSQL.

#### Captured element execution

The current PageController indexes are capture-local, rather than HTML element IDs.

- Reuse the original capture’s isolated-world controller and selector map.
- Do not refresh/reindex the page and then interpret `8` as the same element.
- Verify task, screenshot, tab, URL, document identity, and capture identity.
- Require element `8` to remain connected and editable.
- Use the existing PageController `inputText` capability.
- Support only text replacement for this increment.
- Do not accept arbitrary JavaScript from backend responses.
- If the fixed dummy target is invalid, report execution failure.
- Display success only after execution succeeds.
- Persist execution intent for `(task_id, ss_id)` before applying the action.
- After interruption during execution, report uncertainty instead of blindly applying it again.

Database idempotency prevents duplicate backend processing. It cannot provide an atomic transaction spanning IndexedDB and a browser DOM change.

## 3. Async behavior, drift handling, and diagnostics

### 3.1 Async execution map

A coroutine is a function that pauses during waiting so other requests can progress.

| Operation group | Dependency | Placement | Ordering and shared state |
| --- | --- | --- | --- |
| Upgrade and first-message receive | Authentication depends on received token | Event loop | Sequential awaited steps |
| Existing JWT/JWKS verifier | Ownership depends on verified identity | Dedicated bounded thread executor | Await before owner lookup |
| Ownership and action persistence | Later steps depend on committed data | Async Supabase client | Short independent calls; no connection-long transaction |
| Frame decoding | Save depends on validated frame | Inline bounded work | Sequential; enforce byte limits first |
| Heartbeat and receive | Independent network waiting | Concurrent owned coroutines | One receive loop; serialized sends |
| Save, ACK, responder | Strict data dependency | Event loop and async database | Save → ACK attempt → responder |
| Dummy wait and pongs | Independent waiting | Concurrent coroutines | No database operation held during delay |
| Completion and browser disconnect | Completion survives transport loss | App-owned bounded jobs | Registry keyed by task/screenshot identity |
| Chrome and IndexedDB | Action depends on committed state | Async browser APIs | Serialize each task’s state transitions |
| Shutdown | Workers depend on shared clients | Event loop | Stop workers before closing clients |

The existing verifier can fetch JWKS synchronously. Its new WebSocket call path uses a small dedicated executor, bounded admission, and an explicit JWKS network timeout. Cancelling an await does not terminate a running thread; the library timeout must bound it.

No process pool is planned: there is no measured heavy Python computation in this bounded protocol path. Revisit only if the coexistence check identifies significant decoding latency.

### 3.2 Previous-mechanism integration

The repository review identified these required integration updates:

| Existing mechanism | Required adjustment |
| --- | --- |
| Capture completion | Start delivery from the committed capture, including worker recovery |
| Capture cleanup | Preserve capture-local execution identity after removing highlights |
| Initiation recovery | Keep its existing retry budget separate from action-message retries |
| Extension storage | Delete all task-owned stores together on terminal delivery failure |
| Frontend bridge | Accept action status without treating it as a creation confirmation |
| Parent task liveness | Use existing HTTP `working` reporting during active capture/delivery |
| Task cancellation | Stop uploads/execution and reject late action deliveries |
| Vite proxy | Enable WebSocket upgrade forwarding |
| nginx proxy | Add missing upgrade headers on the dedicated location |

The existing parent task can stall after 120 seconds without progress. Capture plus delivery retries can exceed that window. The extension will report actual ongoing work through the existing HTTP lifecycle endpoint while active. WebSocket pongs alone will not be treated as business progress.

The dummy action does not send the existing `done` event, because that would start the separate analysis path.

Review and reconcile affected descriptions in:

- [Browser_Extension_Initiation_Implementation_Plan.md](Browser_Extension_Initiation_Implementation_Plan.md)
- [Browser_Extension_Initiation_Process_Flow_Spec.md](Browser_Extension_Initiation_Process_Flow_Spec.md)
- Relevant task lifecycle/frontend documents under `apartment_search_sites/feature_context/`.

The older documents also use “Flow E” for initiation recovery. Updated context must distinguish that flow from this attachment’s binary message-exchange Flow-E.

Unrelated Deep Search mechanisms require no implementation changes.

### 3.3 Per-method drift entries

Each row records core behavior, the live failure and its boundary/response, and deliberately excluded handling.

| Method | Core behavior | Drifts handled | Left out and why |
| --- | --- | --- | --- |
| `ui_agent_action_socket` | Enter isolated WebSocket router | Endpoint unavailable → edge → close safely | HTTP exception bodies: wrong transport |
| `serve` | Own connection lifetime | Disconnect/cancellation → edge → cancel siblings and clean up | Durable job cancellation on tab loss: wrong lifetime |
| `authenticate` | Verify identity and ownership | Bad Origin, timeout, token, or owner → edge → reject/close | Trusting cookie presence alone: insufficient proof |
| `register` | Replace authorized connection | Old connection still active → core → supersede and close it | Distributed registry: not current deployment |
| `receive` | Dispatch valid messages | Wrong type/task, oversize frame, stale generation → edge → reject/close | Revalidating already typed interior values: redundant |
| `heartbeat` | Maintain liveness | Missing/wrong pong or send failure → infra → close own socket | Logging every healthy ping: unnecessary noise |
| `accept_action` | Save before ACK | Save failure → core → no ACK, retryable error | Retrying rejected data server-side: wrong owner |
| `resume` | Replay acknowledged work | Missing/unowned identity → edge → explicit rejection | Uploading again after ACK: excluded by protocol |
| `complete` | Save one terminal result | Responder failure → core → persist Failure | Calling analysis/LLM: outside defined scope |
| `send_current` | Deliver through latest socket | Replacement/send failure → infra → retain saved outcome | Treating send success as execution proof: invalid |
| `unregister` | Remove own map entry | New connection already installed → core → preserve new entry | Removing by task ID alone: unsafe |
| `shutdown` | Close owned resources | Cancellation/timeout → infra → retain recoverable Pending state | Guaranteed completion after process kill: impossible |
| `read_owned_task` | Read initial owner | Missing/unowned task → store boundary → safe rejection | Lifetime ownership cache: unnecessary |
| `save_or_replay` | Commit accepted input once | Concurrent duplicate/conflict/terminal task → transaction → replay/reject | Client-side uniqueness alone: insufficient |
| `read_action` | Read replay state | DB error/invalid saved shape → store boundary → propagate typed failure | Fabricating a result: invalid |
| `finish` | Persist one final outcome | Competing finish or database outage → transaction → preserve durable state | Marking Failure without commit proof: invalid |
| `list_pending` | Recover accepted work | Startup query failure → infra → visible degraded startup/retry | Reprocessing completed records: unnecessary |
| `decode_action_frame` | Validate bounded frame | Invalid sizes/JSON/IDs → edge → reject before save | Arbitrary image transformation: not required |
| `dummy_response` | Return delayed fixed action | Cancellation → propagate → leave Pending recoverable | Prompt/provider fallbacks: no provider exists |
| `connect` | Authenticate task socket | Cookie loss, expiry, failed upgrade → edge → bounded refresh/retry | Token in URL or webpage state: unnecessary |
| `packAction` | Pack saved capture | Missing/corrupt capture → storage boundary → terminal local error | Recapturing during resend: changes message identity |
| `deliver` | Retry within fixed budget | ACK timeout/close/SAVE_FAILED → core → bounded retry and cleanup | Resetting budget on restart: violates limit |
| `handleMessage` | Route server messages | Late ACK, wrong IDs, duplicate action → edge → ignore/reject safely | Trusting socket origin as message validation: insufficient |
| `recover` | Continue saved delivery | Worker restart during send → core → retain charged attempt | Browser-wide restart recovery: separate existing scope |
| `updateDelivery` | Commit delivery transitions | Concurrent writes/quota failure → storage → serialize or fail visibly | Silent in-memory fallback: loses recovery truth |
| `deleteTask` | Clear exhausted task data | Partial cleanup → transaction → abort/report cleanup failure | Deleting entire IndexedDB: affects other work |
| `execute` | Apply correlated text action | Duplicate/stale/interrupted execution → core → skip/fail/uncertain | Exactly-once DOM guarantee: unavailable |
| `applyCapturedAction` | Target original indexed element | Navigation/detachment/noneditable element → browser edge → fail safely | Selecting a substitute element: changes action |
| Existing adapter/hook extensions | Display current action outcome | Old task/document delivery → frontend boundary → discard | Replacing HTTP task authority: not required |
| Existing progress helper extension | Report actual active work | Terminal directive/auth/network failure → HTTP boundary → stop or signal | Pongs as proof of business progress: not equivalent |
| Migration application | Add or retain required database objects | Existing incompatible schema → migration boundary → fail visibly | Dropping existing data to repair shape: unauthorized and unnecessary |

### 3.4 Diagnostic logging

Reuse `homescout.apartment_search`, the extension’s existing structured logger, and the existing correlation context.

| Boundary or state change | Recorded context |
| --- | --- |
| Authentication/ownership result | Connection ID, verified user/task IDs, safe reason |
| Connection registration/replacement/removal | Current and previous connection generations |
| Accepted frame | Task/screenshot IDs and component byte counts |
| Durable insert or duplicate | Task/screenshot pair, status, duplicate outcome |
| ACK send | Task/screenshot pair and connection generation |
| Responder completion/failure | Task/screenshot pair and persisted status transition |
| Deferred delivery/reconnect | Saved status, attempt count, safe reason |
| Heartbeat expiry | Outstanding ping identity and elapsed time |
| Extension cleanup | Task identity, cleanup reason, removed store categories |
| Browser execution | Task/screenshot and capture IDs, outcome, safe failure code |

Every recover/degrade path emits WARN. Rejected messages are logged once where handled. Expected absence of a connection retains the outcome and records deferred delivery.

Do not log tokens, cookies, screenshot bytes, raw element maps, or full requirements. Healthy heartbeat iterations do not generate routine log spam.

## 4. Sample runner and deterministic fixture set

### 4.1 Required live sample runner

File:

`backend/src/services/deep_search/feature_sample_runs/apartment_ui_action_sample_run.py`

Run from `backend/` with:

`python -m src.services.deep_search.feature_sample_runs.apartment_ui_action_sample_run`

The runner will:

1. Seed a disposable development task directly in the post-initiation shape.
2. Seed a committed capture/input handoff without invoking prior capture mechanisms.
3. Use a distinct sample brief and an editable fixture element indexed as `8`.
4. Exercise actual WebSocket transport, token verification, and PostgreSQL persistence.
5. Demonstrate ACK before the real 30-second dummy delay completes.
6. Demonstrate disconnect/reconnect and replay without duplicate storage.
7. Invoke the browser companion for execution through the packaged original extension.
8. Clean up only its own seeded development records.

It will print titled sections for:

| Section | Output |
| --- | --- |
| Seeded handoff | Safe task/capture identity and input shape |
| Authentication | Upgrade, token verification, ownership result |
| Heartbeat | First ping/pong and connection identity |
| Binary message | Header fields and byte counts |
| Persistence | Pending record and save-before-ACK evidence |
| Dummy response | Elapsed delay and validated action |
| Reconnect/replay | Stable task/screenshot identity and persisted result |
| Browser execution | Execution result and frontend display |
| Diagnostics | Correlated boundary/state-change log excerpts |

On failure, print the exception class, operation/stage, and safe message; exit nonzero.

There is **no LLM or prompt module in this increment**, so the runner will not manufacture a provider call or provider-attempt logs. It follows the existing runners’ staged output and log-collection pattern using transport/persistence events.

The live runner intentionally writes disposable development database state because durability is part of the feature being demonstrated.

### 4.2 Deterministic fixtures

Use fake clocks, sockets, Chrome APIs, and stores. Replace the dummy responder only in tests to avoid 30-second test waits.

| Check | Required evidence |
| --- | --- |
| Existing HTTP baseline | Auth, task creation, status, cancellation, extension events remain valid |
| Flow-D | Origin, auth ordering, ownership binding, heartbeat, safe replacement |
| Binary envelope | UTF-8 byte lengths, malformed prefix, invalid sizes, extra bytes |
| Durable acceptance | Commit precedes ACK; failed commit emits no ACK |
| Idempotency | Concurrent/repeated input stores once and schedules once |
| Identity conflict | Same IDs with changed data reject without mutation |
| Composite correlation | Responses, jobs, replay, and execution receipts use task/screenshot pairs |
| Flow-E retry | Three total attempts; 8/16-second waits; persisted counters |
| Exhaustion | No retained extension copy; task-scoped cleanup completes |
| After-ACK recovery | Resume fetches result without another binary upload |
| Flow-F | Delayed dummy, persisted result, current-map delivery |
| Execution | Capture-local element binding, stale DOM rejection, duplicate suppression |
| Frontend | Action status does not overwrite overall task state |
| Active HTTP coexistence | HTTP responds while heartbeat and dummy delays are active |
| Real PostgreSQL | Exact `bytea`/JSON round-trip, uniqueness, rollback, replay |
| Migration reapplication | Two applications preserve rows, constraints, indexes, functions, and privileges |
| Existing incompatible table | Migration identifies schema mismatch without deleting existing data |
| Real Chrome | Original extension, cookie access, proxy upgrade, inactive-tab execution |

## 5. Build `todos`

Execute these in order **only after the plan is accepted**.

- [x] **T1. Establish the baseline.** Add any missing existing-behavior regression coverage; run auth, apartment-task, capture, extension-bridge, and frontend tests before production changes.
- [x] **T2. Implement protocol contracts.** Add backend/frontend schemas, binary decoding, bounds, error types, configuration, and contract fixtures using the task/screenshot pair throughout.
- [x] **T3. Implement first-message authentication.** Add original-extension cookie access, bounded refresh, existing verifier reuse, bounded JWKS execution, and authentication regression tests.
- [x] **T4. Implement durable action persistence.** Add the reapplicable table migration, indexes, transactional functions, permissions, concrete async store, duplicate/conflict rules, and PostgreSQL checks including applying the migration twice.
- [x] **T5. Implement Flow-D transport.** Add the router, connection map, ownership cache, heartbeat, safe replacement/cleanup, application lifecycle wiring, and Vite/nginx upgrade support.
- [x] **T6. Implement Flow-F temporary behavior.** Declare `UIAgentAction`, inject the standalone delayed responder, persist outcomes, recover Pending records, and replay through current connections.
- [x] **T7. Implement Flow-E in the original extension.** Connect committed captures to binary delivery, durable counters, ACK deadlines, 8/16-second retries, post-ACK resume, progress reporting, and complete task cleanup.
- [x] **T8. Implement execution and frontend feedback.** Preserve capture identity, execute only the supported text action, track duplicate/interrupted execution by task/screenshot pair, extend the bridge/hook/page, and add tests.
- [x] **T9. Implement and run the live sample.** Add the required Python runner and browser companion; demonstrate seeded handoff, durable ACK, delayed response, reconnect, execution, and display.
- [x] **T10. Complete verification and prior-mechanism reconciliation.** Rerun baseline suites, build frontend/original extension, verify HTTP with active sockets, validate migration behavior, and update affected existing feature-context descriptions.

The checklist contains implementation, integration, tests, and the required runner. It does not contain tasks to write canonical plan/architecture Markdown files.

### 5.1 Implementation and verification record

| Check | Result on 2026-12-13 |
| --- | --- |
| Before-change backend baseline | 76 tests passed |
| Before-change frontend baseline | 142 tests passed |
| Final backend auth/task/WebSocket regression suite | 98 tests passed |
| Final apartment-search frontend/extension/page suite | 157 tests passed |
| Disposable PostgreSQL integration suite | 6 tests passed |
| Frontend production build | Passed, including the no-mock-output check |
| Original extension production build | Passed |
| Live original-extension sample | Passed with real Chrome, WSS, JWT verification, frontend, and PostgreSQL |
| Live reconnect evidence | One binary upload, one post-ACK resume, one executed action |
| Live persisted outcome | `Completed`, keyed only by task/screenshot pair |
| HTTP with active WebSocket work | Checked during database waits and live progress/status polling |

The final live run used the actual 30-second readiness delay, forced a connection
drop after durable ACK, entered the fixed text into the captured input, and
displayed “Action executed” on the production frontend. It exited successfully.
Fixture inputs are seeded after earlier workflows; those workflows are not
rerun. The fixture verifies that capture index `8` is an input before starting.

Implementation details resolved during verification:

- Persist the original Chrome execution-context ID with capture identity and
  reuse it on debugger reattachment. Do not construct fresh element indexes.
- Allow Chrome to omit `Tab.url` without requesting broad tab permissions;
  the captured-context helper verifies actual URL and document identity.
- Copy only the task/screenshot identity fields into IndexedDB updates and
  frontend messages. Internal counters and ACK flags do not overwrite updates
  or leak into closed wire schemas.
- Before crossing the IndexedDB/session cleanup boundary, persist terminal
  cleanup intent. Interrupted cleanup resumes deletion instead of uploading.
  Report `LOCAL_CLEANUP_FAILED` if storage prevents completing deletion.
- The pending-record recovery poll selects records whose durable readiness time
  has arrived. It does not initialize fresh work before its ACK path.
- Empty `APARTMENT_WS_ORIGINS` leaves existing HTTP-only setups unchanged and
  avoids starting the new recovery poll against an unmigrated database.

Local verification used disposable PostgreSQL 13. The live sample uses a
sample-only bounded SQL RPC adapter for the production PostgreSQL functions;
hosted Supabase/PostgREST deployment was not exercised. Production continues
using the existing async Supabase client. No hosted database migration or
secret configuration was changed. The new additive migration and exact Origin
allowlist must be applied/configured when enabling the deployed socket.

The in-memory connection map remains scoped to one backend process. The fixed
responder and capture-bound text executor do not implement Agent Analysis or a
multi-action browser loop.

## 6. Architecture and modularity decisions

### Layer 1: Glance

**Shape:** a dedicated WebSocket router uses a concrete channel and action store beside the existing HTTP task service.

**Seams:**

- Wire protocol separates browser messages from persisted application records.
- Connection lifetime is separate from durable action completion.
- UI Agent responsibility remains undeveloped behind a temporary responder.
- Browser execution remains inside the original extension.

| Component | Primary responsibility |
| --- | --- |
| Existing coordinator | Compose apartment-search responsibilities |
| `UIAgentAction` | Declare the responsibility and its temporary responder |
| Dedicated router | Own the WebSocket entry boundary |
| `ActionChannel` | Own connections, heartbeat, acceptance, and delivery |
| `ApartmentActionStore` | Own action persistence and transactional idempotency |
| Original extension transport | Own upload, ACK, retry, and resume |
| Original action executor | Apply a capture-bound text action |
| Frontend adapter/hook/component | Display correlated delivery and execution outcomes |

### Layer 2: Justification

#### Component map

| Component | Owns | Depends on | Abstracted? |
| --- | --- | --- | --- |
| Router | WebSocket entry/errors | Channel | Concrete |
| Channel | Transport lifecycle and delivery | Store, verifier, responder | Concrete |
| Action store | New table and RPC calls | Existing async Supabase client | Concrete |
| Responsibility container | Temporary responder binding | Typed callable | Concrete |
| Extension transport | Connection and upload recovery | Chrome APIs, execution store | Concrete |
| Action executor | Supported DOM effect | Capture-bound PageController | Concrete |
| Frontend bridge | Validated event delivery | Existing adapter subscriptions | Existing seam |

#### Decisions and cost disclosure

| Decision | Current requirement | What breaks without it |
| --- | --- | --- |
| Separate WebSocket router | HTTP middleware does not cover WebSockets | Authentication/error handling assumes the wrong transport |
| Concrete channel owner | Reconnect replaces live task connections | Old sockets can remove or receive new work |
| Separate durable action store | ACK promises committed payload storage | Lost connections can lose acknowledged input |
| App-owned completion jobs | Response can outlive its originating socket | Disconnect abandons accepted work |
| Persisted result replay | Reconnect must receive completed outcomes | Resending can repeat completed processing |
| Dedicated verifier executor | JWKS lookup can block network I/O | Authentication can stall HTTP’s event loop |
| Separate browser executor | Server response must act on captured elements | Transport code acquires DOM execution responsibilities |
| Capture-bound tagger extension | Element indexes belong to a screenshot | Index `8` can target another element |
| Small UI responsibility container | Responsibility structure is required without invented stages | Transport helpers masquerade as domain mechanisms |
| Reapplicable additive migration | Existing action table and data must survive reapplication | Rerunning setup fails or destroys retained state |

#### Kept concrete or rejected

| Considered | Decision | Reason |
| --- | --- | --- |
| New repository interface | Rejected | One actual persistence implementation |
| Generic WebSocket framework | Rejected | One endpoint and one defined protocol |
| Separate class for each Flow-D/E/F step | Rejected | Functions already express the technical workflow |
| UI Agent planning/stage methods | Deferred | Responsibility mechanisms are undefined |
| Agent Analysis responsibility | Deferred | Outside this increment |
| Prompt module or LLM provider | Rejected | Fixed dummy response requires neither |
| Separate action identifier | Omitted | One response per task/screenshot pair in this increment |
| Broker/distributed registry | Rejected | Current deployment uses one backend process |
| Database session per connection | Rejected | Existing async RPC calls use short transactions |
| Probe implementation reuse | Rejected | Production and testing behavior must remain separate |

### Layer 3: Wiring

**Dependency direction:** router → channel → concrete store and temporary responder. The store → existing async Supabase client. Original worker → transport/executor → Chrome APIs and execution store. Frontend page → feature hook → existing extension adapter.

**Backend composition root:** `backend/src/app/main.py` constructs the store, responsibility container, channel, bounded verifier resources, and shutdown ownership.

**Extension composition root:** `browser-extension/src/serviceWorker.ts` constructs transport and executor beside the existing ledger and capture workflow.

**End-to-end integration:**

1. Existing task initiation and capture produce the handoff.
2. Original worker authenticates its task socket.
3. Channel authorizes and registers the connection.
4. Action store commits the binary request.
5. Channel acknowledges acceptance.
6. Temporary responder returns the delayed action.
7. Store persists the outcome.
8. Channel resolves the latest socket.
9. Extension executes against the original capture.
10. Existing frontend bridge displays the outcome.

### Layer 4: Backing

| Approach | Observable consequence |
| --- | --- |
| Ownership cache per connection | Later messages check the authenticated binding without repeated owner lookups |
| Database eligibility check on writes | Cached ownership cannot authorize work on a cancelled task |
| Short async database operations | Heartbeat and dummy waiting hold no database transaction |
| Unique composite identity | Concurrent deliveries cannot insert duplicate action records |
| Shared task/screenshot correlation | Replay and execution deduplication require no additional action identifier |
| Persisted terminal result | Lost sockets do not lose completed responses |
| Identity-checked cleanup | Old disconnect handlers cannot delete replacement connections |
| Serialized, generation-checked sends | Responses use the current mapped connection |
| Durable extension attempt accounting | Worker restart cannot grant unlimited retries |
| Task-scoped cleanup | Exhaustion removes its data without damaging other work |
| Separate execution outcome | Backend completion does not falsely claim a browser effect |
| Reapplicable database setup | Existing table data survives repeated migration application |
