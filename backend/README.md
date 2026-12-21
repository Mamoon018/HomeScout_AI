# HomeScout Auth Backend

FastAPI login API with HTTPOnly cookie auth.

The browser talks only to the frontend origin. Vite's `/api` proxy forwards those
requests to this server, so `Set-Cookie` is stored on the frontend origin and
`SameSite=Strict` works.

## Environment variables

Copy `.env.example` to `.env` in this directory and set server-only values:

```bash
cp .env.example .env
```

| Variable | Purpose |
|----------|---------|
| `SUPABASE_URL` | Supabase project URL (server-side only) |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable API key for the Supabase SDK client |
| `CAPTCHA_ENABLED` | When `false`, login skips Turnstile verification (local dev). Defaults to `true`. |
| `LOG_LEVEL` | Application log level for `homescout.auth` (`INFO` or `DEBUG`). Set `DEBUG` locally to see verified token claims. |

`.env` is gitignored. Do **not** use `VITE_` prefixes — those would be exposed to the frontend bundle. Do not put the service-role / secret key in this app or in the frontend.

## Apartment UI agent

The production action socket uses `OPENAI_IMAGE_MODEL` with `OPENAI_API_KEY`.
Choose a model supporting image input and strict JSON-schema output on Chat Completions.
`OPENAI_EXTRACTION_MODEL`, `GROQ_EXTRACTION_MODEL`, and `LLM_PROVIDER_ORDER` continue to
control deep search; they are not fallbacks for image requests. No image fallback is
configured until another compatible provider/model is explicitly selected.

Enable the socket with the existing service-role key and exact `APARTMENT_WS_ORIGINS`.
An enabled socket requires a nonempty `OPENAI_IMAGE_MODEL`; restart the backend after
changing model settings. Apply the existing action migration and the additive
`20261216000000_add_apartment_ui_action_input.sql` migration before using restart recovery.
The new migration is supplied locally; it is not applied automatically.

Normal processing reads the received PNG bytes directly from memory in `UIAgentAction`.
Pillow adds a banner to a model-only copy of each image: “Previous — comparison only” or
“Current — choose the next action here”, plus its full capture ID. The page is not cropped
or rescaled, and stored captures remain unchanged. The provider adapter encodes those
copies as `data:image/png;base64,...` image blocks. The action store is read only during recovery or
resume without an in-flight request. Existing save/ACK and result persistence remain.

Each received screenshot produces one validated action. In-memory context supplies the
previous screenshot and up to 3 issued actions for subsequent captures, bounded to 16
user/task contexts. A restart or eviction uses the current screenshot alone. Context does
not assert that an issued action executed; the model checks visual progress. The extension
coordinates subsequent captures in the same results tab and supplies persisted workflow,
execution, queue-receipt and recovery state in the compact element map. That metadata is
saved with the screenshot and restored through the existing input-recovery RPC.

Every model-generated element target must include `target_ss_id` identifying the current
capture, and its element number must exist in the current map. Previous capture references
are rejected even when the same number exists in both captures. New maps include an
explicit `data.element_ids` inventory; saved older maps use their PageController target
declarations. The model-only `target_ss_id` is validated before converting to the existing
capture-bound action transport, so extension message and persistence formats are unchanged.

`filters_ready` enters discovery; `queue_listings` saves observed link references locally;
`queue_complete` requests the final queue save. The extension starts a refillable pool of
at most ten listing tabs only after a matching queue ACK. Each listing saves readable text
and a viewport PNG before its owned tab closes. Failed captures retry once and then remain
explicit failures. Only the complete final manifest is uploaded, after every listing finishes.

The shared authenticated `POST /api/apartment-search/tasks/{task_id}/save` endpoint accepts
`kind: queue` and `kind: data`. ACKs bind the owner-scoped task, save kind
and a committed-save indicator. Retries use direct JSON content comparison. Raw evidence lives
in `apartment_search_tasks.queue_content` and `.data_content`, separately from ranked TaskResults. Apply `20261216010000_add_apartment_task_collection_columns.sql` before using
these endpoints. No hosted migrations are applied by the test scripts.

Apply `20261220000000_remove_collection_queue_metadata.sql` after the earlier migrations.
It removes the redundant filter/queue metadata from stored JSON and save acknowledgements,
preserving listing artifacts, URLs, task states and timestamps. Each task still has one
immutable saved queue; data must account for exactly that queue's URLs. Backend and extension
must be upgraded together; reload the rebuilt extension before starting another search.

Then apply `20261221000000_extend_collecting_stall_window.sql` to increase collecting
inactivity from 120 to 300 seconds. Status/latest reads still evaluate the timeout;
waiting and analysis limits are unchanged. This forward migration preserves task data
and function permissions. It is not applied automatically by the app or test suite.
The standalone offline check
`python tests/services/apartment_search_sites/check_stall_migration.py` uses an existing
`postgres:13` Docker image in a disposable container with networking disabled. It verifies
actual SQL boundaries, terminal immutability, permissions and safe reapplication.

Each decision assesses its preceding action as progress/no_progress/uncertain. The extension
persists that assessment and counts it once. Two consecutive no-progress assessments or three
unresolved observations require `stop_stuck`; temporary `pause` remains nonterminal. Stuck
reports use `POST /api/apartment-search/tasks/{task_id}/stuck`, stop effects, and record a
failed task with an explanation. Delivery retries remain three attempts with 8/16-second
backoff and the confirmed clear-all policy. Limits are 1,000 queued listings, 3,000 UI turns,
45 seconds per listing attempt, 200,000 text characters and 8 MiB PNG per listing, and 64 MiB
for the final JSON payload. Exceeding a limit reports incomplete work, never truncated success.

Production site scope remains apartments.com. A data ACK means evidence was committed; it
does not mean all listings succeeded or ranked analysis finished. Configured existing analysis
can start only after that commit. Without an analysis processor, the task remains at collected
data saved/awaiting analysis; this change does not invent a ranking implementation.

Offline coverage is in `tests/services/apartment_search_sites/test_llm_images.py` and
`test_ui_agent_llm.py`. SDK calls are faked; no live LLM requests are required.
Queue/data, progress and HTTP cases are in `test_queue_collection.py`. For the real SQL
contract without a server or credentials, install the isolated test dependency from the repo
root with `npm install --prefix .tmp/queue-sql-tools --no-audit --no-fund @electric-sql/pglite@0.6.3`,
then run `node backend/tests/queue_persistence_check.mjs`. It tests the migrations in embedded
PostgreSQL, including reapplication, cancellation, ownership, replay and coverage checks.

## Local HTTPS setup (mkcert)

```bash
# Install mkcert, then from backend/
mkdir -p certs
mkcert -install
mkcert -cert-file certs/localhost+1.pem -key-file certs/localhost+1-key.pem localhost 127.0.0.1
```

## Run

```bash
cd backend
pip install -r requirements.txt
uvicorn src.app.main:app --host localhost --port 8000 \
  --ssl-keyfile=certs/localhost+1-key.pem \
  --ssl-certfile=certs/localhost+1.pem
```

Pair with the frontend HTTPS dev server (this is the origin the browser uses):

```bash
cd frontend
npm run dev:https
```

Login from the app uses `POST /api/auth/login` on the frontend origin. Do not
point the browser at `https://localhost:8000` for login.

## Endpoints

- `POST /api/auth/login` — Supabase `sign_in_with_password`; sets `access_token` (`Path=/`) and `refresh_token` (`Path=/auth/refresh`) cookies on success. JSON body is `{ "message", "user_id", "user_name" }`. Token values are never in the body.
- `POST /auth/refresh` — Exchanges the path-scoped refresh cookie for rotated session cookies. On failure, clears both cookies and returns `401`.

Use a real registered Supabase user when testing login.

## Refresh validation (production-like)

Access token **JWT expiry** comes from **Supabase JWT settings**, not backend env vars. The backend keeps the `access_token` **cookie** in the browser for the full session window (`access_cookie_max_age`, currently 30 days) even when the JWT inside expires sooner. That way, after the JWT expires the cookie is still sent, the API returns `code=token_expired`, and the frontend can refresh.

### 1. Shorten JWT expiry (dev/staging project only)

1. Supabase Dashboard → **Authentication → JWT Settings** (or **Settings → Auth → JWT expiry**).
2. Set **JWT expiry** to **300** seconds (5 minutes). Save.
3. Clear cookies or log in again so new sessions pick up the TTL.
4. Confirm in the **backend uvicorn terminal** after login (not the Vite frontend terminal):
   - `login succeeded user_id=... jwt_expires_in=300 access_cookie_max_age=2592000`
   - `session cookies sent ... jwt_expires_in=300 access_cookie_max_age=2592000 ...`

`LOG_LEVEL=INFO` logs refresh outcomes (`refresh succeeded`, `refresh rejected reason=...`). `LOG_LEVEL=DEBUG` additionally logs verified token claims on protected routes.

### 2. Manual checklist

Run backend + `npm run dev:https` in frontend. Watch the **backend terminal** (`homescout.auth` logs).

| Test | Steps | Expected terminal sequence |
|------|-------|----------------------------|
| **A — Happy path** | Login → open `/home` → wait 6+ min → reload `/home` | `identity rejected reason=token_expired` → `refresh succeeded user_id=... expires_in=300` → `session cookies sent ...` → welcome loads without login redirect |
| **B — Dedup** | After expiry, reload `/home` in two tabs at once | Exactly one `refresh succeeded` per expiry cycle |
| **C — Missing refresh** | Login → delete `refresh_token` cookie in DevTools → wait for access expiry → reload | `token_expired` → `refresh rejected reason=missing_token` → `session cookies cleared` → redirect to login |
| **D — Invalid refresh** | Login → tamper `refresh_token` cookie → wait for access expiry → reload | `token_expired` → `refresh rejected reason=invalid_token` → `session cookies cleared` → redirect to login |

The Vite dev server also logs `[auth-proxy]` lines for `/auth/refresh` (cookies redacted). Backend `homescout.auth` logs are the authoritative audit trail.

### 3. Revert after validation

1. Restore Supabase JWT expiry to the production value (typically **3600** seconds).
2. Keep `LOG_LEVEL=INFO` (or higher) in production — refresh logs are low-noise and useful for diagnosing auth issues.
3. Have users re-login once so cookies align with the restored TTL.

## Workflow trace and storage revision

The table-creation migration was replaced with the additive task-column migration named
above. It adds queue_content/data_content to apartment_search_tasks, preserving existing
rows and ranked results. Queue/data saves use direct JSON comparison for idempotent replay;
there are no collection fingerprints in the payload, ACK or schema. Existing task-start and
screenshot fingerprints retain their original responsibilities.

Backend traces include task/user/screenshot identity at HTTP responses, model request
preparation, exact input screenshot IDs, validated decisions, recovery reads, RPC attempts,
rejections and commits/replays. Image bytes, access tokens and requirement bodies are not
dumped to these new logs. Server-owned input_ss_ids travels with a decision but is excluded
from the model generation schema, so the frontend can display its actual input image pair.
