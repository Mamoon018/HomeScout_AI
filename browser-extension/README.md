# Apartment search extension

Implements initiation capabilities 1–4, same-session initiation recovery, and receipt-driven
target-site capture. Backend task state remains authoritative. This increment captures the
homepage; capture status and backend search status are displayed separately.

## WebSocket UI action (Flow-D/E/F)

The original worker sends its committed screenshot/map pair to
`wss://<EXTENSION_API_FACADE>/api/apartment-search/ui-agent-action`. HTTP task
creation, progress, cancellation, and polling keep their existing contracts.

Before enabling it, apply
`backend/supabase/migrations/20261213000000_create_apartment_ui_actions.sql`,
then set `APARTMENT_WS_ORIGINS` to the exact allowed extension origin, for example
`chrome-extension://knnihcjinceagnfebfklokndgkceajfl`. An empty allowlist leaves
the backend HTTP-only. The existing real task service and service-role database
client are required. The older fake task service has no durable action storage.
The existing task-creation processing-availability setting is unchanged.

The worker reads only the facade’s HttpOnly access-token cookie using its
`cookies` permission and authenticates in the first WSS message. Credentials
never pass through the frontend bridge, capture storage, or diagnostic logs.
Ownership is verified before registration. The server sends an immediate ping
and then one every 20 seconds, requiring a matching pong within 10 seconds.

An upload contains a four-byte big-endian header length, UTF-8 JSON header, PNG
bytes, and JSON map bytes. `(task_id, ss_id)` is the sole action identity.
PostgreSQL commits `Pending` before ACK. Matching retries receive ACK again;
changed data using the same identity is rejected. The dummy response becomes
ready after 30 seconds and is saved as `Completed` before delivery through the
task’s current connection.

Before ACK, the worker makes at most three attempts, with 8 and 16 seconds
between attempts and a 30-second ACK deadline. Counters survive worker restart.
After ACK, large upload files are released and reconnection uses `resume`.
Acknowledged files are not uploaded again. Result recovery also has a finite
three-attempt budget. Exhaustion, rejection, or a terminal task error stops the
work, clears that task’s IndexedDB and initiation-session records, and reports
the error. Other tasks are not deleted.

Only the fixed `type` action is supported. The executor verifies the original
capture, execution context, document, tab, and editable element, then replaces
its text using the original PageController index. It does not reindex the page
or choose another element when index `8` is unavailable. Execution receipts use
the task/screenshot pair. An interrupted browser effect is reported as uncertain
and is not blindly repeated. Backend action completion is separate from browser
execution and overall apartment-search completion.

### Live sample

Install the extra driver using `python -m pip install -r tests_live/requirements.txt`
from `backend/` with its virtual environment active. The existing isolated
Playwright installation under `.tmp/apartment-search-tools/` and local HTTPS
certificates under `backend/certs/` are also required.

Set `APARTMENT_ACTION_TEST_DSN` to a disposable loopback PostgreSQL database
named `homescout_*`, then run from `backend/`:

`python -m src.services.deep_search.feature_sample_runs.apartment_ui_action_sample_run`

The runner seeds post-initiation/capture fixture state, builds isolated sample
outputs, and runs the packaged original extension against the real frontend,
WebSocket channel, JWT verifier, and PostgreSQL functions. It disconnects after
ACK and verifies one upload, resumed delivery, actual typing, and frontend
display. It does not invoke earlier initiation/capture workflows or contact the
hosted Supabase project. A sample-only bounded SQL adapter replaces hosted
PostgREST; production continues using async Supabase. Seeded rows are removed
afterward. The Windows sample uses a Selector loop for local TLS; subprocess
waiting and sample SQL I/O run on workers.

Run the database checks separately with
`python -m pytest tests_live/test_apartment_ui_action.py -q` from `backend/`.
The same disposable DSN is required. Reapplication checks retain existing rows
and verify constraints and privileges.

## Build and configure

From `frontend/`, run `npm ci`, then `npm run build:extension`.
Load `browser-extension/dist` as an unpacked extension in a normal Chrome 116+ profile.
The checked-in manifest key is public development identity only; no private key is stored.
Its development extension ID is `knnihcjinceagnfebfklokndgkceajfl`.

Build variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `EXTENSION_FRONTEND_ORIGINS` | `https://localhost:5173` | Comma-separated exact allowed HTTPS origins, including ports |
| `EXTENSION_API_FACADE` | First frontend origin | HTTPS origin owning the existing login cookies |
| `EXTENSION_PUBLIC_KEY` | Manifest development public key | Public identity supplied for a different deployment |

Frontend variables:

| Variable | Meaning |
| --- | --- |
| `VITE_APARTMENT_EXTENSION_ID` | ID of the installed extension |
| `VITE_APARTMENT_EXTENSION_SAMPLE=true` | DEV-only editable sample requirements |

The existing `apartment_demo=1` mode explicitly selects the older HTTP demo. Do not select
that mode when checking the real extension. Browser API mocks are disabled for the real
extension configuration. The existing `/apartment_search` page provides a requirements
composer and a single selected target website, currently Apartments.com.

The original extension requests `storage`, `alarms`, and `debugger`, exact API host
permissions, and external frontend connections. Chrome may require accepting the debugger
permission after reloading the extension. It does not read authentication cookies itself.
Manifest patterns cannot constrain ports; runtime validation enforces exact origins and
top-level browser-provided tab/document identity. Unknown message fields are rejected.

## Runtime guarantees

- Frontend initiation: 60 seconds. Timeout never cancels extension creation.
- Direct frontend status/cancel: 30 seconds total across refresh and retries.
- Extension HTTP attempts: 180 seconds including body read. Chrome may terminate earlier.
- Session ledger survives worker termination and same-tab reload, not browser restart.
- One worker writer serializes record updates; one live promise owns each initiation.
- Request commit and verified recovery alarm precede HTTP; full-reference commit precedes relay.
- Maximum four creation POSTs per cycle, including authentication replay; initial delivery
  plus three automatic redelivery checks. Delays are 60, 120, then 240 seconds.
- Exhaustion/authentication suspension retain records. Explicit Retry starts a finite cycle;
  reconnect and worker reinitialization never reset counters.
- A matching current-document receipt is committed before the alarm is cleared.
- Cookies stay browser-managed. Same-account use while initiation is pending is assumed.

## Receipt-driven target-site capture

The frontend stores the selected site and requirements locally at Start Search. Its initial
message contains only the idempotency key. The backend now accepts key-only reservations
alongside the previous full-input creation contract. Reservation input is JSON null; the
existing task-table/RPC migrations already accept that value, so no migration is needed.

After adopting the task ID, the page sends `received` with `confirmation: true`, the same key
and task ID, and `input: {version: 1, requirements, target_sites: [url]}`. The receipt accepts
exactly `https://www.apartments.com/` as the single target. Changed duplicate briefs are rejected.

The real frontend bridge declares `confirmationDelivery: 'subscription'`: its subscription
is the sole controller path that adopts each confirmation and sends its receipt. The request
promise still returns its outcome, but does not send a second receipt. Promise-only demo/test
adapters retain their original adoption path. A later delivery (including reconnect/reload)
is acknowledged again; receipts are not permanently suppressed for a task ID.

The worker serializes receipt validation/persistence per initiation. Matching repeated inputs
reuse the existing IndexedDB record, and already-saved acknowledgements skip session writes.
Unchanged ledger updates also skip writes. A repeated receipt still runs through the execution
guard to resume interrupted work or return the stored capture; it does not bypass sender,
task-ID, or input validation. The log `frontend_task_id_receipt_already_saved` identifies reuse.

The worker verifies requester/task identity and commits the brief into IndexedDB
`homescout-apartment-execution.task_inputs`, keyed by task ID. Only then does it dispatch
`target_site_received` to the open-site callback in `targetSiteExecution.ts`.
The callback opens an inactive tab in the frontend's window, persists the execution tab ID,
attaches `chrome.debugger`, and enables page-focus emulation. Readiness is bounded to 45 seconds
and requires usable controls stable for one second, including DOM identity. Each poll finds
controls again. This increment does not type or submit a search.

`annotatedScreenshot.ts` and the existing PageController tagger produce the numbered PNG and
compact map together. A document-identity check rejects navigation during capture. Highlights
are cleaned, focus emulation is restored, and the debugger is detached. A closed execution tab
produces a persisted failure rather than opening a replacement silently.

The separate `captures` IndexedDB store holds task ID, SS-ID, status, target site, execution tab
ID, PNG data, map filename, and the JSON map Blob. The page receives committed data with the
map Blob omitted and displays only its filename. Duplicate receipts and same-tab reloads
redeliver the same saved pair. A browser alarm and worker initialization recover pending work.

Receipt/capture state survives worker termination. Backend initiation ownership remains
session-scoped. Requirements and captures are local to the extension in this increment;
uploading them for backend navigation/analysis is future work. The sample backend's simulated
lifecycle remains independent of screenshot progress.

Production execution code is in `serviceWorker.ts`, `targetSiteExecution.ts`, and
`executionStore.ts`. Annotation uses `annotatedScreenshot.ts` with the original extension
helper in `frontend/scripts/screenshotTagger.ts`.

With the sample backend and HTTPS frontend below running, run from `frontend/`:
`node scripts/targetSiteExecutionCheck.mjs` for a deterministic target-page fixture, or
`node scripts/targetSiteExecutionCheck.mjs --live` for Apartments.com. The check uses the
packaged original extension, cookie authentication, real IndexedDB/PNG/map data, then stops
the worker and verifies that the existing page retrieves the same capture after reload.
Set `PLAYWRIGHT_BROWSERS_PATH` to the installed browsers if required. Previews are saved
under `.playwright-mcp/apartment-extension`; browser profiles are isolated under `.tmp`.
The deterministic fixture uses test-browser DNS routing to a local HTTPS server and leaves
the production extension's target URL unchanged. It does not prove live-site availability.
`--receipt-only` seeds a confirmed reference in the isolated extension profile and stubs only
frontend status polling. It checks one receipt per delivery, real IndexedDB capture storage,
and worker-restart/reload redelivery without changing the active frontend proxy or requiring
the sample backend. It does not exercise backend task creation/authentication.

## Tests and live sample

For execution diagnostics, reload the original extension, reopen its Service worker Console,
enable Info/Warnings/Errors, and filter by `apartment.extension`. Open the console before
starting a new search; events are emitted live, rather than replayed from IndexedDB.
`target_site_received` is an internal callback message, not an automatically logged Chrome event.
Communication events name the sender/action or the data stored, and include a plain-English
`message` field. For a new task, the communication trace includes:

| Event (after `apartment.extension.`) | Meaning |
| --- | --- |
| `frontend_task_start_received` | Extension received the frontend's request to start a task. |
| `initiation_record_saved_in_session_storage` | Initiation/recovery state was saved locally; it does not prove backend creation. |
| `frontend_connection_registered_for_task` | The requesting frontend tab was associated with this initiation. |
| `backend_task_creation_request_sending` | Extension is sending the creation POST; `endpoint` and `api_origin` identify its destination. |
| `backend_task_creation_http_response_received` | The backend replied; inspect `http_status`. This precedes task-reference validation. |
| `backend_task_creation_response_validated` | HTTP 202 and its task reference passed validation. |
| `backend_task_reference_saved_in_session_storage` | The validated task reference was saved before sending it to the frontend. |
| `frontend_task_confirmation_sent` | The task reference was sent through the frontend port; receipt is not yet acknowledged. |
| `frontend_task_id_receipt_received` | Extension received and matched the frontend's task-ID acknowledgement. |
| `frontend_task_inputs_saved_in_indexeddb` | Requirements and target site were saved against the task ID. |
| `frontend_task_id_receipt_saved` | The frontend's acknowledgement was recorded locally. |
| `frontend_capture_record_sent` | Stored capture status/image and map filename were sent to the frontend. |

Session refresh uses `backend_session_refresh_request_sending` and
`backend_session_refresh_http_response_received`. Error names distinguish backend rejection,
sign-in requirements, invalid responses, network errors, timeouts, and frontend send failures.
`frontend_task_recovery_requested` is a frontend reconnect/recovery request;
`frontend_task_retry_accepted` means an explicit retry reset the bounded recovery cycle.
`backend_task_creation_unconfirmed_after_worker_restart` means a previous worker stopped
before it could confirm creation. Local storage logs show `backend_creation_attempts`,
`confirmation_delivery_attempts`, and `frontend_task_id_receipt_saved` alongside the current phase.

The browser action trace includes `target_site_received`, `execution_tab_opened`, `debugger_attached`,
`focus_emulation_enabled`, `page_readiness_waiting`, `page_controls_ready`,
`annotated_capture_started`, `annotated_screenshot_captured`, `compact_element_map_created`,
`focus_emulation_restored`, `debugger_detached`, and `capture_record_stored`.
Events carry task/idempotency IDs and, once assigned, screenshot/tab IDs. They omit requirements,
image data, and map contents. `capture_failed` identifies the stage and reason; storage,
cleanup, and delivery failures have separate events. `capture_redelivered` on frontend reload
means the saved capture was reused, so another tab/capture sequence is not expected.

From `frontend/`: `npm run test:extension`, `npm run build`, `npm run build:extension`.

The manual runner uses real packaged extension/browser/HTTP/auth verification with the
existing fake backend task service. There is no LLM stage or provider mock.

1. From `backend/`, start the isolated loopback fixture:
   `python -m src.services.deep_search.feature_sample_runs.apartment_extension_initiation_sample_run --serve`.
2. Start the frontend HTTPS server with certificates already under `backend/certs`,
   `AUTH_API_PROXY_TARGET=http://127.0.0.1:8001`, and the frontend variables above.
3. Ensure the existing isolated Playwright tools are installed under `.tmp/apartment-search-tools`
   and their Chromium browser is installed. Set `PLAYWRIGHT_BROWSERS_PATH` if required.
4. From `backend/`, run:
   `python -m src.services.deep_search.feature_sample_runs.apartment_extension_initiation_sample_run --checks`.

The fixture's `/api/__sample/session` endpoint exists only in this sample app. It creates
an ephemeral local user cookie with Secure, HttpOnly, SameSite=Strict, using actual signature
verification. It does not expose token values or change production auth dependencies.
This verifies cookie attachment; testing an existing production account's login is separate.

The driver uses a disposable dedicated profile under `.tmp/extension-browser-profile`.
It prints real stage events, verifies UI adoption/reload/cancel, stops the actual worker,
and waits for the real recovery alarm. `--preview` keeps the browser open; optional
`--screenshots` on the Node driver saves evidence under `.playwright-mcp/apartment-extension`.
Normal manual sampling writes no reports or screenshots; Chrome still persists its profile.

The sample does not call preceding mechanisms. The Python entry seeds the captured request
and launches the browser driver asynchronously. The driver invokes the real adapter from
the approved webpage. Its separate acceptance checks also exercise the mounted controller.
