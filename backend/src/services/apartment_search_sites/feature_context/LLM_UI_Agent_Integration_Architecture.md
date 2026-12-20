# Image input and apartment UI-agent integration

## Abstractions retained or extended

- `LLMImage` is a data contract carrying bytes and a MIME type. Without it, the UI service
  would need to construct provider-specific Base64 message dictionaries.
- The existing `StructuredLLMProvider` contract gains optional images and an explicit
  `supports_images` capability. Without this boundary, an image request could reach a
  text-only fallback or couple the UI service to the OpenAI SDK.
- The existing `StructuredLLMCaller` remains the shared fallback and error funnel. A second
  instance binds the UI model without changing the model chain used by deep search.
- No new strategy, provider registry, generic service interface, or adapter layer is added.
  The single UI-agent implementation remains concrete and receives the existing caller.

## Components and contracts

| Component / module | Responsibility and boundary | Contract / implementation | Dependencies and approach |
|---|---|---|---|
| `clients/llm_provider.py`: `LLMImage` | Represent an image, validate bytes, MIME/signature agreement and the 8 MiB per-image limit; no domain decisions | `data: bytes`, `mime_type: str`; PNG/JPEG/WebP/GIF signatures | Concrete immutable data contract |
| Existing provider adapters | Own SDK requests, image serialization, credentials, response decoding; no browser action logic | `generate_structured(..., images=()) -> dict`; OpenAI explicitly configured for images, existing Groq extraction adapter remains text-only | Implement existing provider contract; Base64 encoding stays inside adapter message construction |
| Existing `StructuredLLMCaller` | Validate request shape, select compatible providers and preserve fallback/error semantics; no UI rules | `call_structured(..., images=()) -> (body, provider_name)`; text invocation retains original shape | Depends on provider contract; skips incompatible providers, never strips images |
| `ui_agent_action.py`: `UIAgentAction` | Render requirements, element map, ordered screenshot context and issued action history; validate model decision and matching identities | `responder(record, request) -> UIActionMessage`; strict closed schema with all fields required and unused parameters nullable | Injected shared caller; no SDK, Base64, or database access |
| Existing `ActionChannel` | Own authenticated save/ACK, jobs, validation boundary, durable outcomes and replay | Passes decoded `ActionRequest` to the responder; loads it only when recovering without an in-memory request | Composes the store and UI responsibility; socket lifetime does not own acknowledged work |
| Existing `ApartmentActionStore` | Own persistence and recovery input reads; no model calls | New `read_request(user_id, identity) -> ActionRequest` via service-role-only `apartment_ui_action_input` RPC | Existing RPC adapter pattern; ownership and active-task checks inside the recovery RPC |
| `app/main.py` | Composition root: select model/provider, inject caller into UI service and service into coordinator/channel, close clients after jobs | Image caller uses `OPENAI_IMAGE_MODEL` and existing `OPENAI_API_KEY`; deep-search caller is unchanged | Dependency injection and composition; one OpenAI image provider, no unconfigured fallback |
| Existing extension protocol/executor and UI status | Validate actions, preceding-effect assessments and phase controls; report progress or explained stuck failure | `filters_ready`, `queue_listings`, `queue_complete`, temporary `pause` and terminal `stop_stuck`; collection requires backend queue ACK | Reuses existing persistence, replay protection and frontend delivery |

## Project structure and dependency flow

Existing modules keep their current boundaries. Image input lives in the existing client module;
UI prompt/schema/context live with the apartment UI responsibility. The image-integration SQL
adds a recovery read RPC; the subsequent queue iteration adds owner-scoped queue/data storage
and atomic save/stop gates. Tests inspect mocked SDK requests, in-process ASGI WebSockets,
embedded PostgreSQL, mocked browser execution and isolated Chromium fixture pages.

```text
app/main.py (composition and configuration)
  -> UIAgentAction -> StructuredLLMCaller -> StructuredLLMProvider -> OpenAI SDK
  -> ActionChannel -> ApartmentActionStore -> service-role RPC
                   -> UIAgentAction
extension -> authenticated action socket -> durable ACK -> action result -> existing executor/UI
```

## End-to-end flow

1. Decode and validate the PNG frame already received from the extension.
2. Save it durably and ACK, preserving duplicate/replay and cancellation behavior.
3. Pass that same in-memory request into the acknowledged completion job.
4. The UI service supplies text plus current image bytes (and previous image/history when present).
5. The shared caller selects a provider configured for images; its adapter builds image blocks
   using `data:<mime>;base64,<encoded bytes>` and requests the strict UI-action schema.
6. Validate action parameters and task/screenshot identities, persist the result, then deliver it.
7. The extension validates and executes the action, records its outcome and returns a fresh
   capture with workflow/queue/attempt state for the next turn. `filters_ready` enters discovery;
   `queue_complete` hands off to HTTP persistence, ACK-gated collection and a final-only data save.
8. On restart/resume with no live request, use the owned-input RPC to reconstruct the saved
   capture. A transient recovery read failure leaves the action pending for the recovery loop.

## Task-bound collection contract (2026-12-20)

Each task has fixed requirements and one immutable completed queue. Requirements cannot be
edited during a running search; a changed search needs a new task. `filter_revision` and
`queue_version` have been removed from the workflow context, queue/data requests, save ACKs,
extension state, shared frontend types, prompt and logs. `listings` remains the final data
request's array of collected outcomes.

During discovery, `queue_receipt` contains `ss_id` and `saved`. The backend UI-action
validator and extension compare that receipt with the preceding `queue_listings` action's
capture before permitting movement or completion. The prompt describes task phase, queued
URLs, action results and capture-linked receipts; it no longer requests either removed field.

The shared authenticated `/api/apartment-search/tasks/{task_id}/save` route accepts the
completed queue (`kind: "queue"`, entries and coverage evidence), then the final collected
outcomes (`kind: "data"`, `listings`). Its ACK contains `task_id`, `kind`, `saved`,
`successful` and `failed`. Local discovery receipts and durable backend save ACKs serve
different stages. Collection starts only after the backend queue-save ACK; data is uploaded
only after each queued URL has a success/failure outcome. Direct JSON comparison preserves
safe retries and conflicting-save rejection, and the database still checks exact saved-queue
URL coverage before accepting final data.

The [metadata-removal migration](../../../../supabase/migrations/20261220000000_remove_collection_queue_metadata.sql)
updates the RPC and existing stored JSON without removing listing artifacts or changing
task state/timestamps. IndexedDB version 4 upgrades legacy local workflow/receipt metadata
while preserving captures and artifacts. The hosted migration was applied and verified on
2026-12-20, preserving task records and listing outcomes; reload the rebuilt extension
before testing. See [the iteration report](Queue_Discovery_End_to_End_Iteration_Report.md#11-collection-metadata-removal-2026-12-20)
for the exact contracts and rollout checks.

## Scope and limitations

- Existing text callers retain their argument shape and provider/model configuration.
- Image capability is explicitly configured, not inferred from a model-name prefix. Actual API
  compatibility of the selected model is checked by the user's live test, not a startup probe.
- Context is isolated by authenticated user and task, bounded to 16 contexts and 3 issued
  actions per context. A restart/eviction drops progress context; the current frame remains usable.
- The image signature check does not fully decode or prove the validity of an image file.
- The extension owns the concrete task loop, queue state, attempt counts and listing-tab pool;
  the UI agent judges visible progress. The backend remains the parent lifecycle authority.
- See backend/README.md for queue-iteration bounds and the separate raw-evidence/analysis gate.
  No live LLM calls or hosted database migrations are used for implementation verification.
