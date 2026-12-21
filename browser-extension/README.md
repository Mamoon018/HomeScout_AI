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

The original extension supports `type`, `click`, `select`, `press`, `scroll`,
`navigate`, and `back` agent actions. The executor verifies the original
capture, execution context, document, tab, and any required element using the
original PageController index. It does not reindex the page or choose another
element when the requested index is unavailable. Execution receipts use
the task/screenshot pair. An interrupted browser effect is reported as uncertain
and is not blindly repeated. Backend action completion is separate from browser
execution and overall apartment-search completion.

### Agent action parameters

Messages retain `type: "action"`, `task_id`, and `ss_id`. The latter must identify
the latest saved screenshot. All seven parameter fields (`element_id`, `text`,
`value`, `key`, `direction`, `pixels`, `url`) may be present; unused fields must be
JSON `null` or omitted. Required parameters cannot be null. Existing compact
typing responses remain accepted, and the default dummy responder is unchanged.

| Action | Required parameters | Behavior |
| --- | --- | --- |
| `type` | `element_id`, `text` | Replace editable text; an empty string clears it. |
| `click` | `element_id` | Send native mouse events to the captured target. |
| `select` | `element_id`, `value` | Choose an enabled native select option by exact value; dispatch input/change. |
| `press` | `element_id`, `key` | Focus the captured element and send native key events. |
| `scroll` | `direction`, `pixels`; optional `element_id` | Scroll the page when ID is null/omitted, otherwise the captured container. |
| `navigate` | `url` | Open an absolute HTTP(S) URL without credentials in the existing execution tab. |
| `back` | None | Navigate to the previous history entry; fail with `NO_HISTORY` when unavailable. |

Supported named keys: Enter, Tab, Escape, Backspace, Delete, ArrowDown, ArrowUp,
ArrowLeft, ArrowRight, Home, End, PageUp, PageDown, and Space. A single printable
character is also supported. Key combinations and function keys are not supported.
Scroll direction is `up` or `down`; pixels must be an integer from 1 to 5000.
Custom dropdowns use click/press actions; `select` targets native HTML selects.

Each screenshot identity permits one action execution. These capabilities do not
add a continuous agent loop or automatically create the next screenshot. Navigation
completion means the browser accepted the command, not that the destination has
finished loading. Reloaded documents, replaced targets, disabled options, and covered
targets are rejected. Effects interrupted after dispatch remain `uncertain` and are
not automatically repeated. The existing target-site capture remains Apartments.com.

Run `npm run test:extension` and `npm run build:extension` from `frontend/`.

Screenshot capture checks that indexed controls have the same positions and states across
three observations, then refreshes their descriptions and draws badges from those exact
DOM references. It monitors the layout during annotation and checks target connectivity,
geometry, and overlay alignment immediately before and after the Chrome screenshot call.
Only the accepted screenshot and its matching element map leave the capture helper.
Movement, replacement, or insertion during capture discards the entire pair and triggers
a fresh attempt. Settling is bounded to 1.5 seconds per attempt; after three unstable
attempts, capture fails with `CAPTURE_LAYOUT_UNSTABLE` instead of uploading misleading IDs.
Only changes affecting the captured controls or newly visible actionable controls cause
a retry. Decorative DOM/image updates, analytics attributes, cosmetic class/color changes,
and unrelated text inside scroll regions are ignored when geometry and control state stay
stable. Geometry uses the same 0.5 CSS-pixel tolerance as annotation alignment. Leaf-control
labels, values, link targets, visibility and meaningful accessibility state remain checked.
Every rejected attempt emits `apartment.extension.capture_layout_rejected` with task/capture
identity when available, attempt number, stage, reason, element ID when known and a field
or cause detail. The exhausted-retry error retains the final reason/element instead of
replacing it with a generic message. These diagnostics do not log page text or URLs.
Only the extension needs rebuilding for these capture changes; reload the unpacked
extension after building. Previously injected capture helpers are upgraded on the next
capture, without reusing their old index map.

Capture now also watches the active control inventory while settling and rebases
changed indexes within the bounded settling budget. `capture_index_difference`
records added/removed/remapped counts. Text actions use CDP native editing and
verify value retention; action spans trace preparation, dispatch and cleanup.
An executed receipt does not prove a filter was applied. See
[Filter_Capture_Investigation.md](Filter_Capture_Investigation.md) for reproduction,
test-only effect checks, trace collection and remaining real-site validation.

The [date/size follow-up](Date_Size_Filter_Followup.md) records the live datepicker
reproduction, keyboard commit fix, current-value control metadata, and the
agent's filter ledger. This iteration changes both extension and backend code.

`node scripts/captureStabilityBrowserCheck.mjs` runs local CDP regression cases for ad
expansion, DOM replacement, transient movement, new controls, misaligned overlays and
never-settled layouts. It uses the same isolated Playwright tools as the other browser
checks, writes its report to `.playwright-mcp/capture-stability/result.json`, and makes
no real-site or LLM requests.

`npm run check:agent-actions` exercises all seven actions, real indexed captures,
IndexedDB receipts, duplicate protection, and stale-target rejection in inactive
Chromium tabs against a local HTTPS fixture. It uses the existing Playwright tools
under `.tmp/apartment-search-tools` and development certificates under `backend/certs`;
set `PLAYWRIGHT_BROWSERS_PATH` to the installed browsers when needed. It copies the
original build into an isolated test package and adds a test-only entry to invoke
the production executor; it does not change the original worker or contact a backend.
Its report is `.playwright-mcp/agent-actions/result.json`.

Listing-reference diagnostics retain the raw observed URL and distinguish nested links,
disallowed sources/protocols, missing hrefs, changed/replaced elements, hidden elements and
out-of-viewport targets. The queue rejection remains `STALE_LISTING_REFERENCE` for
protocol compatibility; the `listing_reference_rejected` event includes the specific
diagnosis code and element ID without logging URLs. Capture maps retain rejected-link
evidence in `listing_link_diagnostics`, and the isolated helper exposes
`diagnoseListingLinks` for a selected capture. URLs require only HTTPS, the selected
canonical website, and no embedded credentials; path shape is not checked. Query-based
links such as `asset_id` are preserved exactly. The agent prefers linked listing photos
and titles and chooses which candidates represent listings; navigation candidates are
not automatically queued. Movement remains blocked until the last selected queue batch
has its matching saved receipt. Collection accepts unfamiliar same-site URL forms and
uses known listing IDs only as optional redirect-integrity hints, not an eligibility gate.

From `frontend/`, run `node scripts/listingLinkDiagnosisBrowserCheck.mjs` for local
Playwright reproductions. With the saved historical-capture metadata present in
`.playwright-mcp/listing-link-diagnostics/historical-capture.json`, `--live` also reads
the corresponding public results page and probes matching cards in an isolated browser.
Fresh DOM observations are reported separately from the historical evidence. Results
are saved to `.playwright-mcp/listing-link-diagnostics/result.json`.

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
composer and exactly one selected target website: Apartments.com or WG-Gesucht.
The original capture/execution/queue pipeline supports both sites; a task cannot
navigate or enqueue links on the other site. Apply
`20261216020000_allow_wg_gesucht_ui_actions.sql` to extend the existing screenshot
table's target-site constraint before running a WG-Gesucht task.

### Docker frontend configuration

Compose normally reads the project-root `.env`; Vite extension builds read
`frontend/.env`. The local `docker-compose.override.yml` defaults the frontend
build to the public development extension ID above, so ordinary local rebuilds
keep the bridge enabled. Production builds using only `docker-compose.yml`
still require an explicit ID. To use a custom extension ID in `frontend/.env`, explicitly load
both files when building/recreating the Docker frontend (run at the repository root):

```powershell
docker compose --env-file .env --env-file frontend/.env up -d --build --no-deps frontend
npm.cmd --prefix frontend run build:extension
```

For `https://localhost:8443`, set `VITE_APARTMENT_EXTENSION_ID` to the loaded
extension ID and set both `EXTENSION_FRONTEND_ORIGINS` and `EXTENSION_API_FACADE`
to `https://localhost:8443` in `frontend/.env`. Reload `browser-extension/dist`
in `chrome://extensions`, then refresh the page. A changed Vite variable requires
a frontend rebuild; restarting the existing frontend image does not change it.

The original extension requests `storage`, `alarms`, and `debugger`, exact API host
permissions, and external frontend connections. Chrome may require accepting the debugger
permission after reloading the extension. It does not read authentication cookies itself.
Manifest patterns cannot constrain ports; runtime validation enforces exact origins and
top-level browser-provided tab/document identity. Unknown message fields are rejected.

## Runtime guarantees

- After applying `20261221000000_extend_collecting_stall_window.sql`, collecting stalls
  on status/latest reads when `last_seen` is older than 300 seconds. Waiting (600 seconds)
  and analyzing (300 seconds) retain their existing entry-time limits.
- A backend stop directive retains its state and causes local workflow cleanup without
  a second `/stuck` request. A terminal conflict during a local stuck report is not retried;
  transient reporting failures retain the existing bounded retries.
- Annotated capture emits `apartment.extension.capture_activity` records with task ID,
  screenshot ID, tab, attempt, source, activity, status and elapsed milliseconds. Starts
  are emitted before awaited work; failures exclude raw error messages and payloads.
  Page indexing/layout/annotation logs appear in the execution context, and outer CDP
  activity logs appear in the extension worker. This iteration adds no capture heartbeat.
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
`executionStore.ts`. The testing extension has its own `probeServiceWorker.ts` entry point
and still builds to `dist-background-probe` with a separate identity and page. Only capture
utilities are shared; test handlers are absent from the original build.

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

## Minimal background execution test (opt-in)

This separate test build reuses the extension worker to open
`https://www.apartments.com/` in an inactive tab, optionally type
`Apartments in New York City with rent under $2,500 per month` and click Ai. It scrolls
the results, captures that viewport, and opens up to five matching listing links in
inactive tabs to capture their initial viewports, DOM snapshots, accessibility and readable page text
trees one listing at a time through `chrome.debugger`.
It makes no HomeScout task-creation request, screenshot upload, or HomeScout backend call.
The website's own search requests are allowed. Screenshot data stays in the test page
unless you choose Save screenshot. There is no capture/upload recovery in this prototype.

From PowerShell in `frontend/`:

```powershell
$env:EXTENSION_BACKGROUND_PROBE = 'true'
npm run build:extension
Remove-Item Env:EXTENSION_BACKGROUND_PROBE
```

In `chrome://extensions`, enable Developer mode, choose Load unpacked, and select
`C:\Users\Hp\Documents\HomeScout_AI\browser-extension\dist-background-probe`.
It appears as **HomeScout Background Test**, with a separate development identity;
the existing HomeScout Apartment Search extension and its frontend ID are unchanged.
The normal build still requests only storage/alarms and does not include this test UI.

Click the new extension's toolbar icon (or select it from Chrome's Extensions menu).
Its test page opens with the NYC/rent search and five-listing capture option checked.
Uncheck it to repeat the original scroll-only test.
Press **Run test**, then type in its typing area or continue work
in a different tab/window. Return to inspect the screenshot and scroll measurements.
The results tab and listing tabs remain open. Chrome's debugging banner appears during the test and
the worker detaches the debugger afterward, including on failure.

Typing uses tab-targeted CDP keyboard events; Ai uses mouse move/press/release
commands directed at the execution tab, without desktop input. The test verifies
the retained input value, then recognizes a New York results heading and listing
cards regardless of the AI results URL. `search.cityScope` distinguishes a city
heading/URL from a statewide or unclear scope. It does not navigate
directly to a results URL as a substitute for typing and clicking Ai.
If the field does not retain keyboard entry, it selects its contents again and retries
once with tab-scoped `Input.insertText`. A nonbreaking space is treated as an ordinary
space for comparison. The query is checked again immediately before clicking Ai.
No Enter key is sent in this test variant.
Button coordinates are refreshed after the final text check, and a hit test rejects
an obscured button. If no click was recorded after 750ms, no scoped request started,
and the URL/query are unchanged, exactly one fresh native pointer retry is allowed.
`clickAttempts` labels it `native-retry`. Synthetic DOM clicks are no longer used:
their receipt did not establish that the website had accepted the query. A received
click or started request is not repeated by this retry.
Failure messages distinguish observed click receipt from command dispatch alone.
Search results can have a nested listing scroller; in that case, the test scrolls that
container rather than the whole document.
The search detector supports the AI hub layout, including visible text inputs,
textareas, editable search fields (including `contenteditable="plaintext-only"`
with class `smart-search-input`); hidden legacy fields
are ignored. After rebuilding, reload **HomeScout Background Test** at
`chrome://extensions` and reopen its test page before rerunning.
Reports include `build: "page-checkpoints-v17"` and a diagnostic report of
field attributes, rejection reasons, focus state, iframe presence, and open shadow
hosts. The control inventory excludes field values and page HTML; `searchFieldText`
captures only the dedicated test search field at failure. After typing,
`typingAttempts` additionally records the test search field's observed text (up to
120 characters) and Unicode character codes. Copy the full result JSON
when reporting a failure; the diagnostics distinguish missing controls from focus
failures instead of assuming the site blocked access.
Use **Save diagnostic report** to download the summary with `inputTracking` on both
success and failure. This includes bounded input/focus/replacement events, stage
checkpoints, main-frame navigation, scoped HTTP failures and uncaught page errors.
Request headers, bodies, response bodies and URL query strings are not collected.
Only the known test query is included in field checkpoints; keyboard characters
are classified rather than logged from unrelated fields.

Before typing, the worker enables [page focus emulation](https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setFocusEmulationEnabled)
without selecting the Chrome tab, then requires a stable input/button for one second
(12-second maximum wait). Field identity is tracked across DOM replacements. Text
appearance alone no longer passes: a trusted input event must reach the current
field, and the query must still be present immediately before submission. Focus
emulation, input observers and browser-event listeners are removed on completion.
These checks do not prove the website's internal state accepted a query; actual
listing results remain required. This AI test sends no Enter command, although the
event trace can distinguish Enter events if they occur.
`clickCommandSent` distinguishes command dispatch from `aiClickEvents`, which records
clicks received by the chosen button. A sent command alone is not proof of receipt.
The temporary click listener is removed on completion. Search failures attempt a
screenshot too, displayed below the JSON without embedding image data in the logs.
If Ai opens a different response screen, the listing check remains unverified;
inspect the screenshot instead of treating that as proof that no action occurred.

Matching requires a displayed NYC address and either readable advertised starting
rent strictly below $2,500/month or a verified site filter: both the exact NYC
`under-2500` URL and a NYC/under-$2,500 heading. Missing/unreadable card prices then
use `priceEvidence: site-filter`, with `advertisedRent: null`; no price is invented.
A readable rent at or above $2,500 is still rejected. Price ranges use their starting
rent; this does not establish availability of a particular unit. Unknown locations,
prices without a verified site filter, outside-city properties,
duplicate links, and unsupported/external detail URLs are skipped. The first five
verified unique links are selected before scrolling. There is no pagination or
automatic fallback to less relevant properties. `listingSelection` explains skips.
Skipped entries include the extracted address and pricing text. The rent parser
reads the rent line separately from deposit/day disclaimers instead of rejecting an
entire pricing block because it contains those words. `activationEvents` records
execution-tab activation times/stages; selection alone does not establish why a tab
was selected or whether the user was interrupted.

The test page displays each listing screenshot below the results image, with Save
links and expandable views for the DOM and accessibility JSON. `listings` reports
per-property metadata and artifact counts; large raw snapshots are kept out of the
summary JSON/logs and remain available in the separate files.

Each listing set includes:

- `apartment-N.png`: its viewport screenshot with colored outlines and numbered labels on visible interactive elements.
- `apartment-N.elements.json`: the matching PageController browser state. `data.content` contains the same numeric indexes as the image; `viewport` records dimensions and device pixel ratio.
- `apartment-N.dom.json`: raw [DOMSnapshot.captureSnapshot](https://chromedevtools.github.io/devtools-protocol/tot/DOMSnapshot/#method-captureSnapshot) output, including document/node tables, indexed strings, layout rectangles and browser node IDs.
- `apartment-N.accessibility.json`: the main-frame [Accessibility.getFullAXTree](https://chromedevtools.github.io/devtools-protocol/tot/Accessibility/#method-getFullAXTree) output, including roles, names, properties, relationships and available backend DOM IDs.
- `apartment-N.txt`: readable rendered page text, preserving line breaks. `apartment-N.text.json` includes the same text with listing URL and capture metadata. View page text expands the readable text directly.

All four JSON files include listing/source URLs, capture start/completion times, the
screenshot filename and any capture errors. Chrome's DOM format uses indexed tables,
not an HTML string. The captures run consecutively; `documentStable` checks the URL
and document time origin before/after, detecting navigation/reload rather than
guaranteeing that dynamic in-page content stayed unchanged. A listing is marked
captured only when the annotated screenshot, element map, DOM, accessibility and text artifacts exist and that document check passes.
Annotations use bundled `@page-agent/page-controller` 1.12.4 in a debugger-created
isolated world, with `viewportExpansion: 0`. IDs are capture-local interactive-element
indexes, not HTML `id` attributes or CDP backend node IDs. The main viewport is
annotated; cross-origin iframe contents are outside this scope. DOM, accessibility
and text are collected before annotation, keeping the overlay out of those artifacts.
The wrapper always attempts cleanup, including on tag/capture failure; a bounded
render wait supports inactive tabs. Diagnostic failure screenshots remain plain.
The results screenshot also has an element map in the diagnostic report.

If an artifact fails, successful artifacts remain available and `artifactErrors`
identifies what failed. Downloads stay local; no new backend calls are introduced.
Text is read through the listing's debugger connection using `document.body.innerText`.
It includes rendered text throughout the loaded main document (including offscreen
sections), but not hidden/collapsed content, iframe documents, or content that has
not loaded. It is not replaced with HTML or truncated silently. Blank text fails
the text artifact while preserving the other available artifacts.

Fewer than five verified matches produces an inconclusive verdict; failed captures
or activated execution tabs produce a failed verdict. Each detail page has a bounded
20-second load wait, and its debugger is detached even on failure. No tabs are closed.

Expected result: the complete NYC/rent query, `search.submitted: true`,
`search.resultsLoaded: true`, `search.listingCount > 0`, `verdict: passed`,
five `listings` entries with `status: captured`, `after.y > before.y`, `after.atBottom: true`,
and `executionTabSelected: false`. Human testing must additionally confirm no desktop
focus/input interruption. If you manually select the target during capture, the
inactive-tab check will fail. A short, blank, blocked, or non-scrollable page is
reported as inconclusive rather than proof of successful scrolling.

The automated browser driver is optional:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = 'C:/Users/Hp/AppData/Local/ms-playwright'
node frontend/scripts/backgroundProbeCheck.mjs --headed
```

Run the driver from the repository root, using the existing isolated Playwright tools.
It loads the actual test build in a fresh dedicated profile and types into a second
page while the extension does the capture. `--preview` leaves that test browser open.
Evidence is written under `.playwright-mcp/background-probe/` and profiles under
`.tmp/background-probe-profile/`, both ignored. It does not use Playwright to perform
the target typing, Ai click, scrolling or screenshot capture.

`--fixture` starts a loopback-only local page to validate actual keyboard input,
navigation, nested scrolling, and screenshot commands in Chrome without relying on
the public website. Reports explicitly label this as a local fixture, not live
Apartments.com, and use `fixture-` evidence filenames. Normal/manual runs do not
start or use this fixture. In Chromium 159, the local action fixture passed while
the other tab stayed selected and retained all its typed input.
Use `--fixture-ai` instead to test the reported plaintext-editable div and Ai click
locally. Its button checks the complete NYC/rent query. Results deliberately use
`/apartments/ny/` and contain five matching cards, a non-NYC card, and an over-budget
card. Five separate detail pages are captured and saved as `listing-1.png` through
`listing-5.png` with the fixture prefix.
The driver also saves each listing's `.dom.json`, `.accessibility.json`, `.text.json`
and `.txt`, checks
their content/metadata against that listing, and verifies shared browser node IDs.
`--fixture-ai-retry` makes that field intercept keystrokes to exercise the native
insertion retry. The Ai-click fixture passed in headed Chromium while the other tab
retained focus and typed text. The earlier Enter fixture is no longer used.
`--fixture-ai-filter` reproduces missing card-price markup on the confirmed NYC/
under-$2,500 results URL. It exercises site-filter evidence, still excluding an
outside-city property and a readable over-budget property.
`--fixture-ai-missed-click` suppresses both native clicks; it is now an intentional
negative test, reporting missing native delivery rather than using a synthetic click.
`--fixture-ai-focus` requires trusted focused input and runs work in another Chrome
profile/window. `--fixture-ai-hydration` replaces the field during typing and checks
that the replacement is recorded and recovery fills the current field. Fixture
listing pages include hidden/script sentinels; the driver checks that text excludes
them, matches the TXT download and identifies the correct property. CLI diagnostic
JSON and failure screenshots are saved even when the run fails.

Observed on 2026-12-11 in Chromium 159.0.8154.6: the target tab was never selected,
the work tab stayed selected, and its typed text was preserved. Apartments.com returned
an **Access Denied** page in the fresh test profile. The extension captured that page,
but real-site scrolling remains **inconclusive**. Try the test build in your normal
Chrome profile if the site is accessible there; the test does not bypass access restrictions.


Annotated capture validation (2026-12-12): extension TypeScript/build and 46 targeted
unit tests passed. `node frontend/scripts/backgroundProbeCheck.mjs --fixture-ai-focus`
passed with five annotated images and five matching element-map downloads, all
original artifacts, no leftover annotation containers, no tab activation and preserved
typing. Images were visually inspected. A fresh-profile live check again returned
**Access Denied** before search; live-site listing capture could not be verified.
Reload **HomeScout Background Test** at `chrome://extensions`, reopen its test page,
and press **Run test**. For each listing, use **Save annotated listing screenshot**
and **Save screenshot element map JSON**.


Diagnostic-report fix (2026-12-12, `annotated-screenshots-v14`): the live H1
"Apartments for Rent under $2,500 in New York NY" omitted "City", so the site-filter
fallback rejected every card with unmatched rent markup. The verifier now accepts
"in New York NY" and "in New York, NY" alongside the original NYC headings,
while still requiring the exact city/under-2500 URL, price heading and a verified
NYC address on each card. Unknown rents remain null with `priceEvidence: site-filter`;
readable over-budget rents and outside-city addresses remain excluded. Build IDs are
now included in successful reports too. Tab activation during loading remains an
independent background-check failure; leave execution tabs unselected until completion.


## Interactive feedback test (`interactive-feedback-v16`)

After **Run test** completes, **Guide the next action** opens on the same test page.
Choose **Captured page** (results or one of the captured listings). Its latest
annotated screenshot appears inside the feedback panel. Raw element maps and page
output are not rendered on the page; use the screenshot labels. Enter one
JSON command and press **Send feedback**, for example:

```json
{ "action": "type", "element_id": 17, "value": "laptop" }
```

Use the numeric ID shown in the selected page's latest screenshot. The example ID
17 is only illustrative. `type` replaces the field's current text (an empty value
clears it). Supported commands are:

```json
{ "action": "click", "element_id": 3 }
{ "action": "press", "element_id": 17, "key": "Enter" }
{ "action": "select", "element_id": 8, "value": "Studio" }
{ "action": "scroll", "direction": "down", "pixels": 500 }
{ "action": "scroll", "element_id": 4, "direction": "up", "pixels": 300 }
```

`type` supports editable text inputs, textareas and contenteditable elements;
`select` supports native select controls by option value or text. `press` supports
Enter, Tab, Escape, Backspace and the four arrow keys. Page scroll omits element_id;
container scroll includes the ID of the scrollable container. Unknown actions,
extra fields, missing/invalid IDs, malformed JSON, disabled/covered/replaced elements
and stale screenshot tokens are rejected. No feedback is executed as arbitrary code.
Typing/clicking/key presses use the selected tab's native CDP input. Selection and
scrolling use the indexed page element. Newly opened tabs are not automatically
added to the captured-page selector.

Each completed operation returns a new annotated screenshot, element map, readable
text, DOM snapshot and accessibility tree. **Save current feedback output** downloads
the latest observation, including its PNG data URL. This file is prepared only when
you click Download, avoiding automatic serialization/rendering of large page output.
The diagnostic report is also download-only. Use the refreshed screenshot IDs for the
next command; internal capture IDs keep identical numeric labels on different pages
separate. **Refresh observation** reacquires IDs after external changes/navigation.
Errors retain successful artifacts, and an action is never automatically repeated
when subsequent screenshot capture fails.

The feedback session waits **60 seconds** after initial output and after every
feedback operation (including invalid feedback), exceeding the 30-second minimum.
The countdown is displayed. Merely typing or changing the selected page does not
extend the deadline: send feedback or refresh before it ends. There is no fixed
limit on the number of rounds. After inactivity expiry, press **Run test** to start
again. **Stop feedback** ends it immediately; tabs and downloaded output remain.
Session deadlines are stored in extension session storage and checked on every
request, with an alarm for expiry. Worker suspension does not reset or extend them.
The debugger detaches between commands and on failure; no browser action runs while
waiting. Closing the control page requests stop, with the deadline as a fallback.

Validation on 2026-12-12: 80 targeted unit tests plus 22 extension regression tests
passed, alongside the TypeScript/test-extension build. The real Chromium test
`node frontend/scripts/feedbackProbeCheck.mjs` accepted feedback after 31 seconds,
executed 11 rounds including malformed JSON, stale-element recovery and navigation,
verified trusted typing/click/key events and preserved the work tab, then rejected
late feedback after a real 60-second inactivity wait. Local fixture coverage proves
extension mechanics; it does not establish that every live site's widget accepts
these inputs.

```powershell
node frontend/scripts/backgroundProbeCheck.mjs --fixture-ai-focus --feedback
```

This also checks the original five listing capture sets, then routes feedback to
two different listing pages without crossing their element maps and tests Stop.
Reload the unpacked test extension and reopen its test page after rebuilding.


## Page captures before actions (`page-checkpoints-v17`)

The automatic test now saves an annotated PNG and matching compact element map at
these checkpoints, awaiting each capture before sending the next action:

1. `homepage-ready`: after the search widget is ready, before focusing/typing.
2. `query-entered`: after typing the query, before submitting the Ai search.
3. `results-ready`: after results are verified, before selecting cards or scrolling.
4. `results-bottom`: after scrolling, before opening listing tabs.

The original listing capture sets remain. Scroll-only mode records the ready page
and the page after scrolling. A screenshot/map failure or navigation during a
checkpoint stops the next automatic action; earlier successful captures remain
available even if a later step fails. URL and document time origin are checked around
the capture. This detects navigation/reload, not every dynamic in-page change.

On the test page, use **Page captures before actions** and choose a **Saved step**.
**Save screenshot** and **Save compact element map** download a matching pair such
as `step-01-homepage-ready.png` and `step-01-homepage-ready.elements.json`. The JSON
uses the same `data.content` ID format as listing element files, with no full DOM or
accessibility tree. It is generated only when downloaded; the UI renders one saved
screenshot at a time and no raw JSON. The diagnostic report includes checkpoint
metadata/maps but omits their PNG data URLs.

These are historical records. For feedback, use the latest image in **Guide the
next action**. That panel also has separate **Save screenshot** and **Save compact
element map** links, refreshed together after each action. Feedback pairs use the
capture ID in their filenames so repeated downloads can be matched. The existing
full-output download remains optional; the 60-second feedback window is unchanged.

Validation: 82 targeted unit tests, 22 extension regression tests and the extension TypeScript/build passed. The
Chromium fixture verified all four checkpoint pairs, their metadata and query/page
states, the original five listing capture sets, two separate feedback targets,
compact feedback downloads, cleanup, and preserved work-tab selection and typing.


## Production queue discovery and collection

The production worker now repeats execute/capture/decision turns in its original filtered tab.
The UI agent sees the previous/current image pair, its last three issued actions and persisted
workflow state. It assesses progress; the extension records each correlated assessment once.
Two no-progress assessments or three unresolved observations end with stop_stuck and an
explained task failure. Temporary pause and network redelivery are separate from that decision.

Maintainable boundaries:
- queueDiscovery.ts contains pure queue/progress transitions and resource bounds.
- workflowRunner.ts owns task continuation, phase handoffs, persistence delivery and stop.
- uiActionExecution.ts owns browser effects and capture-bound href resolution.
- executionStore.ts owns IndexedDB transactions and task-scoped cleanup.
- listingCollection.ts owns the ACK-gated, refillable ten-tab collection pool.

The screenshot tagger exposes visible apartments.com detail links from its existing element
index. queue_listings resolves the same live nodes and rejects stale hrefs or replaced nodes.
It deduplicates exact observed URLs, preserves identifying query components and saves locally
before page movement. Queue completion needs explicit end/zero/total evidence. URL filter
identity is checked across discovery captures while excluding known pagination components;
the agent also checks visual filters and coverage. Unknown coverage is incomplete.

Queue and final data use the same authenticated /tasks/{task_id}/save HTTP endpoint. Only an
exact task/queue-save ACK backed by direct saved-content comparison starts collection. Each listing saves readable text, a
viewport PNG and provenance locally before its tab closes. Listing failures retry once, are
recorded, and do not stop remaining listings. Owned tab IDs, source URLs and attempt budgets
are retained for service-worker recovery. Nothing is uploaded while another listing remains
pending. Final acknowledged artifact payloads are then released locally.

Bounds: 1,000 queued listings, 3,000 UI turns, ten simultaneous listing tabs, two attempts
per listing with a 45-second readiness deadline, 200,000 text characters and 8 MiB PNG per
listing, and 64 MiB final JSON. Bounds fail explicitly rather than truncating coverage. HTTP
save/report delivery uses three attempts with 8/16-second backoff. The existing clear-all
policy remains; task-owned queue/data also clear on terminal failure, without a retry copy.
Raw data acceptance is separate from ranked analysis. The probe remains diagnostic.

Offline checks:
- npm run test:extension
- npm run build:extension
- npm run check:agent-actions (isolated Chromium and local fixture pages; no live LLM)
- node scripts/annotationBrowserCheck.mjs (run from frontend; checks screenshot pixels, selected/unselected borders, ID clicks and cleanup)

Capture annotations use transparent fills, neutral dashed outlines outside element borders,
and dark ID badges. Their appearance identifies targets and does not indicate selection.
The focused Playwright check uses the approved local filter reproduction and saves its
screenshots and result under `.playwright-mcp/annotation-check/`.

The Chromium check exercises real click/type/select/press/scroll/navigation, captured href
resolution, stale links, queue replay, partial collection and the complete production task
loop with deterministic offline decisions. It checks final-only saves and ACK-gated payload
release while preserving the user's active work tab. See backend/README.md for migrations
and embedded PostgreSQL persistence checks.

## Compact UI-agent trace

The frontend displays one screenshot/action turn at a time with previous/next, step selection
and follow-latest controls. Server-owned input_ss_ids identifies the actual before/current
images; after backend context loss only the current image is shown. Full screenshots are
cached in the frontend origin's IndexedDB; only recent/selected images stay in memory.
The viewer retains turn metadata and handles out-of-order results without mixing identities.
There is no collected-listings column. Each saved listing remains inspectable in the task's
data_content database column.

Extension logs include timestamp, task trace_id and screenshot/tab/attempt identity at socket
upload/resume, received actions, document validation, replay reuse, queue commits, workflow
phase transitions, HTTP retries/ACK validation, listing readiness, artifact commits and owned
tab closure. New logs avoid tokens, full images and large text payloads.

Run `node frontend/scripts/uiAgentStepsBrowserCheck.mjs` from the repository root after the frontend build to verify the compact viewer, its IndexedDB cache, exact image/action matching, manual navigation and mobile layout using local fixtures.
