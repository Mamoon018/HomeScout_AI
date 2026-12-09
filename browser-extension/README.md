# Apartment initiation extension

Implements initiation capabilities 1–4 and same-session Flow E recovery. Browser actions,
execution tabs, screenshots, tab-close cancellation, browser-restart recovery, and backend
task persistence are outside this increment. Backend task state remains authoritative.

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
| `VITE_APARTMENT_EXTENSION_SAMPLE=true` | DEV-only prepared Leipzig sample input |

The existing `apartment_demo=1` mode explicitly selects the older HTTP demo. Do not select
that mode when checking the real extension. Browser API mocks are disabled for the real
extension configuration. Production still requires upstream prepared input at the existing
page composition boundary; no requirements-gathering workflow is added.

Only `storage`, `alarms`, exact host permissions, and external frontend connections are
requested. No cookies-reading, tabs, scripting, screenshot, or all-sites permissions.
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

## Tests and live sample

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
