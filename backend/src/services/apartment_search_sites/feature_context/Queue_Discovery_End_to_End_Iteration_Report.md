# Queue discovery end to end — iteration report

Date: 2026-12-16. Status: change report; application implementation is not authorized by this document.

Updated 2026-12-20: the original review and decision history below are retained. The
implemented save contract and metadata-removal rollout are recorded in Section 11;
`filter_revision` and `queue_version` are no longer part of the current contract.

## 1. Confirmation and inputs

This report follows `skills/iteration_report.md`: what changes, where it changes, and the before/after flow. It contains no implementation sequence, application code, or invented completed functionality. The subsequent implementation plan is a separate deliverable.

Inputs reviewed:

- **Old specification S:** `apartment_sites.md`, especially Flow-D/E/F and task lifecycle requirements; `Browser_Extension_Initiation_Process_Flow_Spec.md` for fixed initiation/authentication boundaries.
- **Old plan W:** `WebSocket_UI_Agent_Action_Implementation_Plan.md`, Section 1 file map, Sections 2–3 contracts/decisions, and verification/support artifacts.
- **Old plan T:** `Task_Management_Lifecycle_Implementation_Plan.md`, file structure, task contracts, endpoint contracts, and analysis handoff.
- **Old plan I:** `Browser_Extension_Initiation_Implementation_Plan.md`, file map and same-session initiation recovery.
- **Later integration baseline L:** `LLM_UI_Agent_Integration_Architecture.md`; it supersedes W's temporary dummy response for the current LLM path.
- **New specification N:** the user's queue-discovery guidelines in this chat, together with the agreed existing filtered tab, complete listing queue, UI-agent-controlled traversal, maximum ten listing tabs, and close-after-saving behavior.
- **Repository evidence:** the current prompt, action schemas, UI service, action transport/executor, execution store, HTTP routes/store/coordinator, task migration, and standalone listing probe.

Here, implemented means the old specification and plans reconciled with observed source, not a claim that hosted migrations or live execution have been verified. W still describes a delayed dummy and one type action; current source and L already support real image LLM calls and multiple browser actions. Those older descriptions are not treated as new queue work. The queue prompt is staged; its new commands are not active.

Artifact references use W §1, T §1, I §1, or L's component table. A named artifact absent from those plans is labelled **(illustrative)** even if that file already exists in the repository. New behavior implied rather than explicitly stated is labelled **(inferred)**. No new generic workflow framework, provider layer, repository interface, or second task-lifecycle owner is required.

Result: **5 ADD, 4 MODIFY, 1 REMOVE, 0 unresolved DECISION-GATED points**, and 9 unchanged requirement groups. The user has resolved collected fields, failed-listing handling, upload timing and cleanup. F2–F4 retain their stable IDs as confirmed decisions; D1 is retained as a resolved decision record confirming unchanged cleanup behavior.

### Confirmed collection decisions

- Save **readable text and a screenshot** for each listing, with source URL, capture time and success/failure status. DOM snapshots and accessibility trees are not required collection deliverables.
- After limited retries, **record the failed listing and continue with the remaining queue**. Report incomplete coverage and distinguish successful captures from failed attempts.
- **Upload collected data only after every queued listing has finished its attempts**, successfully or with a recorded failure. Do not upload completed listing data while other listings are still being processed. Durably retain collected data locally before closing its listing tab; that local save is not a backend ACK.
- These decisions do not change the earlier queue-save ACK gate: the complete queue must first be saved by the backend before automatic listing collection starts.
- **Keep the old clear-all rule**, accepting loss of unsaved queue entries and collected text/screenshots after retry exhaustion. Stop task effects and clear task-owned local data; already committed backend records remain. Continuing after individual listing failures does not override this terminal delivery-failure policy or promise recovery of deleted data.

### Confirmed progress and stuck-handling decisions

- After a browser action, the extension captures the resulting page. The **UI agent judges visible progress** by comparing BEFORE/AFTER screenshots, the intended effect, recent issued actions and the actual execution outcome. A successfully dispatched click does not prove that a filter became selected.
- The agent returns a structured assessment of the preceding operation: **progress, no_progress or uncertain**, with an explanation, alongside its next action or control decision. For queue operations, the matching save receipt is required evidence; screenshots cannot establish that storage succeeded.
- The **extension's task loop stores the assessment and tracks consecutive unsuccessful attempts for the current intended step**, then supplies that state to the next decision. The counter is separate from the backend's three-action in-memory history and is not reconstructed from that truncated history. Only a fresh, correlated assessment updates it; redelivery must not count twice.
- Confirmed progress resets the current step's no-progress count. A no_progress assessment increments it; an uncertain assessment or pending operation does not automatically count as a failed attempt or clear earlier failures. Changing element IDs or action types without achieving the same intended step must not silently reset the count.
- When bounded recovery has been exhausted and the step remains blocked, the agent emits a **terminal stuck signal with a reason**. The extension stops further task effects and reports it through the existing backend task lifecycle; the frontend shows the unsuccessful/incomplete outcome and explanation. This signal is distinct from a temporary pause for pending work, missing input or unresolved evidence, and never means successful completion.
- Duplicate-delivery protection remains required independently of progress judgment. An old screenshot command is not re-executed merely because the agent is permitted to make a fresh retry decision. Exact assessment fields, the terminal signal name, attempt limits and unresolved-observation bounds belong to the implementation plan; no new numerical retry budget is assumed here.

### Requirement-to-point coverage

| New requirement | Owner point |
|---|---|
| Prompt explains expanded capabilities and phase-specific structured samples | M1 |
| Agent assesses visible progress and decides bounded recovery or terminal stuck | M1 |
| Discovery phase entry/exit, traversal, coverage, current filtered tab | A2 |
| Queue action handlers, captured link resolution and local queue saves | A1 |
| Matching phase-bound output schemas and validation (inferred) | M2 |
| Structured preceding-operation assessment and distinct terminal stuck signal | M2 |
| Repeated execute/capture/decision turns instead of one-shot delivery (inferred) | M3 |
| Extension stores correlated assessments/attempt counts and stops on terminal stuck | M3 |
| `queue_complete` triggers direct HTTP queue save and post-commit ACK | A3 |
| Automatic collection after matching queue ACK; up to ten listing tabs | A4 |
| Collected data saved through the same HTTP save endpoint | A5 |
| Honest progress, cancellation and final lifecycle handoff (inferred) | M4 |
| Existing task lifecycle records stuck failure and frontend displays the reason | M4 |
| Remove filtering-only `collection_ready` as the production endpoint (inferred) | R1 |
| Cleanup of unsaved queue/results after delivery exhaustion: old clear-all rule confirmed | D1 (resolved) |

## 2. Current traceflow and change locations

```text
Original extension / existing task
├─ Accept task receipt; open the target tab — I §1
├─ Capture once — targetSiteExecution.ts                           ◄── M3
├─ Save screenshot/map, then receive WebSocket ACK — W §2
├─ UIAgentAction.responder — L component table                     ◄── M1, M2
│  ├─ Use active filtering prompt and one general action schema    ◄── M1, M2
│  └─ Produce one action bound to task_id and ss_id
├─ Execute once and report to frontend — uiActionExecution.ts      ◄── M3
│  ├─ Queue handlers/storage are absent                            ◄── A1, A2
│  └─ collection_ready records filtering readiness only            ◄── R1
├─ Queue HTTP save and post-commit ACK are absent                  ◄── A3
├─ Automatic listing workers and final data save are absent        ◄── A4, A5
└─ Existing lifecycle/progress and terminal cleanup — T §2, W §3   ◄── M4, D1
```

| ID | Class | One-line summary |
|---|---|---|
| A1 | ADD | Durable queue entries and capture-bound queue handlers |
| A2 | ADD | Discovery phase state, traversal progress and coverage criteria |
| A3 | ADD | HTTP queue persistence and exact-version save acknowledgement |
| A4 | ADD | Queue-ACK-gated automatic collection with at most ten listing tabs |
| A5 | ADD | Collected-data persistence and its distinct acknowledgement |
| M1 | MODIFY | Prompt phases, progress assessment, bounded recovery and stuck decisions |
| M2 | MODIFY | Phase-specific action, progress-assessment and terminal contracts |
| M3 | MODIFY | Multi-turn loop with stored attempt state, replay protection and stuck exit |
| M4 | MODIFY | Task progress, explained stuck failure, cancellation and final handoff |
| R1 | REMOVE | Filtering-only terminal readiness in the production workflow |
| D1 | UNCHANGED (resolved) | Old clear-all cleanup applies to unsaved queue/data too |

## 3. ADD points

### A1: Durable listing queue and queue action handlers

| Artifact | Change |
|---|---|
| `browser-extension/src/executionStore.ts` (W §1) | add: task-bound queue entries and capture-linked queue-operation receipts so a successful local save is distinguishable from a merely issued command; include the new queue data in existing task-scoped clear-all cleanup. |
| `browser-extension/src/uiActionExecution.ts` (W §1) | add: queue-action handling for current captured listing-link references; resolve actual page URLs, reject stale references, and report successful durable queue updates without opening detail pages. |
| `frontend/scripts/screenshotTagger.ts` (W §1) | modify: expose the capture-bound listing-link information required by queue handlers; queue references remain tied to the exact annotated document and element index. |
| `frontend/src/test/apartment-search/uiActionExecution.test.ts` (W §1) | add: duplicate queue commands, stale IDs, failed local saves, actual URL resolution and no listing-navigation effects. |
| `backend/tests/services/apartment_search_sites/test_ui_agent_action.py` (W §1) | add: queue action envelopes and replay identity cases alongside unchanged screenshot ACK behavior. |

BEFORE

```text
Extension receives a validated action
├─ Execute supported browser interaction
└─ Persist execution receipt
```

AFTER

```text
Extension receives a validated action
├─ Execute supported browser interaction
├─ Handle queue_listings for this capture                               ◄── NEW
│  ├─ Resolve observed listing-link IDs; deduplicate task URLs          ◄── NEW
│  ├─ Local commit succeeds  ──► report matching queue-update receipt   ◄── NEW
│  └─ Save/reference fails   ──► do not advance the results view        ◄── NEW
└─ Persist correlated execution receipt                                 ◄── CHANGED
```

Behaviour change: A queue command creates confirmed, deduplicated listing entries; it does not pretend that listing data has already been collected.

The queue stores resolved source URLs and provenance, not capture-local IDs alone. Each task has fixed requirements and one completed queue, frozen before collection. Preserve URL components that identify distinct listings. Resolved D1 requires deletion of unsaved queue data during terminal task cleanup, with no retained retry copy. Section 11 records the implemented receipt and save contracts.

### A2: Discovery phase and reliable coverage state

| Artifact | Change |
|---|---|
| `browser-extension/src/executionStore.ts` (W §1) | add: current discovery position, task-bound queue entries, queued/current capture references, pending operations and completion evidence; short LLM history cannot be the authoritative coverage record. |
| `browser-extension/src/serviceWorker.ts` (W §1) | add: entry after verified filtering and a separate discovery completion boundary; UI-agent actions determine Next, Load more and scrolling on the existing filtered tab. |
| `backend/src/services/apartment_search_sites/ui_agent_action.py` (W §1; L) | modify: supply current workflow/queue/discovery state and observed action outcomes to each decision, including missing/stale state behavior. |
| `backend/src/schemas/apartment_ui_action.py` (W §1) | add: validated discovery-input metadata sufficient for phase selection and matching queue-save receipts; input identities and persisted/replayed state must agree. |
| `backend/src/services/apartment_search_sites/action_store.py` (W §1) | modify: preserve/recover any new decision inputs accepted with a screenshot; a screenshot ACK must not promise persistence of metadata that is silently dropped. |
| `frontend/src/test/apartment-search/actionTransport.test.ts` (W §1) | add: pagination/loading progress, virtualized-card checkpointing, repeated pages, verified empty results and incomplete discovery cases. |

BEFORE

```text
Filtering reaches apparent readiness
└─ No authoritative queue-discovery state or traversal continuation
```

AFTER

```text
Filtering is confirmed
└─ Enter queue discovery in the same results tab                        ◄── NEW
   ├─ Identify and commit visible listing references before movement    ◄── NEW
   ├─ Ask UI agent for one navigation/scroll decision                   ◄── NEW
   │  ├─ New view is ready  ──► checkpoint newly revealed listings      ◄── NEW
   │  └─ Pending/blocked   ──► remain incomplete; do not infer an end   ◄── NEW
   └─ End and queue saves verified  ──► discovery complete              ◄── NEW
```

Behaviour change: Discovery traverses all reachable filtered results instead of equating one page, one stalled scroll or a fixed listing count with complete coverage.

Queue entry persistence belongs to A1; this point owns traversal progress and completion evidence. Capture entries before scrolling virtualized cards away. An explicit verified zero-results view may produce an empty queue. A blank/error/loading page, repeated page or a site-imposed result limit is not proof of full coverage. Filter drift invalidates the association with the current queue. Exact unknown-end and result-total reconciliation policies are flagged in F6.

### A3: Direct HTTP queue save and post-commit acknowledgement

| Artifact | Change |
|---|---|
| `browser-extension/src/taskCreationClient.ts` (W §1; I §1) | add: an authenticated queue-save HTTP operation triggered by queue_complete; a successful browser action is not a database acknowledgement. |
| `backend/src/app/api/routes/apartment_search_sites.py` (T §1) | add: the queue-save contract at the chosen shared collection-persistence HTTP boundary, with authentication and owner-scoped task identity. |
| `backend/src/app/api/controllers/apartment_search_sites.py` (T §1) | add: validated queue-save response/error projection; successful acknowledgement follows database commit confirmation. |
| `backend/src/services/apartment_search_sites/task_coordinator.py` and `task_store.py` (T §1) | add: atomic, owner-scoped queue persistence tied to the task, with matching-content replay and conflicting-content rejection. |
| `backend/src/schemas/apartment_collection.py` (concrete collection contract) | queue-save requests carry the completed entries and coverage evidence; save ACKs carry task ID, operation kind, saved status and outcome counts. Direct database content comparison protects replay/conflict handling. |
| `backend/supabase/migrations/<timestamp>_queue_collection_persistence.sql` (illustrative) | add: an additive task-associated queue storage change and restricted atomic write contract; existing task identities and data must survive reapplication. |
| `backend/tests/services/apartment_search_sites/test_task_lifecycle.py`, `backend/tests_live/test_apartment_task_lifecycle.py` (T §1) | add: no ACK on database failure, lost-ACK replay, wrong-owner/conflicting-content rejection and cancelled-task behavior. |

BEFORE

```text
UI action result reaches extension
└─ No completed queue save operation or queue-specific backend ACK
```

AFTER

```text
Extension receives queue_complete                                                    ◄── NEW
├─ Freeze the completed task-bound queue                                             ◄── NEW
└─ Send direct authenticated HTTP queue-save request                                 ◄── NEW
   ├─ DB commit confirmed  ──► matching queue-saved ACK                              ◄── NEW
   ├─ Commit fails        ──► no queue-saved ACK; collection stays stopped           ◄── NEW
   └─ Response uncertain  ──► reconcile/replay same content; do not assume success   ◄── NEW
```

Behaviour change: Only an acknowledgement for the exact saved queue authorizes automatic collection; neither the LLM nor a screenshot ACK can authorize it.

The LLM emits queue_complete and then leaves this step. The queue is saved with the task as requested; raw collected data and analyzed TaskResults are different records/contracts. Repeated identical saves must not create another queue or restart collection. The same HTTP save endpoint must also serve A5; its final path and operation labels remain illustrative, not two separately mandated endpoints.

### A4: Automatic collection after the queue ACK

| Artifact | Change |
|---|---|
| `browser-extension/src/serviceWorker.ts` (W §1) | add: automatic collection dispatch only after a validated queue-saved ACK for the current task and queue save operation; queue_complete alone is insufficient. |
| `browser-extension/src/executionStore.ts` (W §1) | add: per-listing readable text, screenshot, provenance and outcomes, task-owned worker-tab associations and saved progress; retain data locally until the final-only upload is acknowledged, unless the confirmed terminal clear-all policy deletes it. |
| `browser-extension/src/listingProbe.ts` (illustrative; existing in repo, absent from old plans) | check only: existing single-listing capture behavior is evidence for candidate reuse; its five-listing cap, NYC/rent assumptions and diagnostic ownership are not production requirements. |
| `browser-extension/src/listingCollection.ts` (illustrative) | add: concrete automatic text-and-screenshot collection for the saved queue, bounded to ten task-owned listing tabs; save locally before closing, record exhausted listing failures and continue, without a fresh search or LLM navigation loop. |
| `frontend/src/test/apartment-search/listingCollection.test.ts` (illustrative) | add: no pre-ACK tab creation, bounded concurrency, local save-before-close, text/screenshot outcomes, failure-and-continue behavior, no upload before all attempts finish, tab ownership and duplicate-dispatch cases. |
| `backend/src/services/deep_search/feature_sample_runs/apartment_ui_action_sample_run.py` (W §1) | modify: future sample evidence must include queue-ACK-to-collection ordering rather than implying one action proves completed collection. |

BEFORE

```text
Filtering-ready result is displayed
└─ Production listing collection is not connected
```

AFTER

```text
Matching queue-saved ACK reaches extension                                     ◄── NEW
└─ Start automatic collection for that saved queue                             ◄── NEW
   ├─ Open up to ten listing tabs; retain the filtered results tab             ◄── NEW
   ├─ Capture succeeds  ──► durably save data, close owned tab, free slot      ◄── NEW
   ├─ Capture fails     ──► record failure after limited retries; continue     ◄── NEW
   └─ Queue is exhausted  ──► final collection outcome, not yet final DB ACK   ◄── NEW
```

Behaviour change: All queued listings are processed under the collection concurrency bound without another UI-agent decision per listing.

The agreed pool refills freed slots rather than waiting for the slowest member of a fixed batch. Ten limits simultaneous listing tabs, not the queue size. Existing diagnostic tabs/probes are not a production dependency; respect W's production/probe separation. F2–F4 confirm text plus screenshot, continued collection after individual failures, and final-only data upload. Every queued listing must reach a successful or failed attempt outcome before that upload begins. Durable local storage is the pre-close save; it is not backend persistence. Numerical resource and retry limits remain open in F5. Resolved D1 applies the old clear-all policy on terminal delivery exhaustion, so locally saved artifacts can still be lost before remote persistence.

### A5: Collected-data persistence through the same HTTP boundary

| Artifact | Change |
|---|---|
| `browser-extension/src/taskCreationClient.ts` (W §1; I §1) | add: a collected-data save operation through A3's same HTTP endpoint only after every queued listing's attempts finish, with a different validated payload/ACK meaning and no incremental data upload during collection. |
| `backend/src/app/api/routes/apartment_search_sites.py`, `controllers/apartment_search_sites.py` (T §1) | modify: accept and project the collected-data save contract in addition to the queue-save contract; preserve existing auth and typed errors. |
| `backend/src/services/apartment_search_sites/task_coordinator.py`, `task_store.py` (T §1) | add: owner-scoped persistence of listing data and final coverage outcomes against the task's immutable saved queue, returning success only after durable confirmation. |
| `backend/src/schemas/apartment_search_sites.py` (T §1) | add: collected-listing text/screenshot payload, provenance, explicit per-listing failure outcomes and a data-saved ACK distinct from queue-saved ACK and analyzed/scored TaskResults. |
| `backend/supabase/migrations/<timestamp>_queue_collection_persistence.sql` (illustrative) | modify: include raw collected-data persistence and completion checks without using the existing completed-results column as a raw-data scratch area. |
| `backend/tests/services/apartment_search_sites/test_task_lifecycle.py`, `backend/tests_live/test_apartment_task_lifecycle.py` (T §1) | add: accepted manifests accounting for every queued success/failure, explicit incomplete coverage, rejected missing outcomes, duplicate final saves, uncertain response reconciliation and no data-saved ACK on failed commit. |

BEFORE

```text
Production collection-data persistence
└─ No payload contract, durable write, or data-saved acknowledgement
```

AFTER

```text
Listing collection reaches its final outcome                                       ◄── NEW
└─ Save collected data through the same HTTP endpoint                              ◄── NEW
   ├─ Matching queue and valid coverage  ──► commit data and outcomes              ◄── NEW
   │  ├─ Commit confirmed  ──► distinct data-saved ACK                             ◄── NEW
   │  └─ Commit fails      ──► no final ACK; preserve recovery truth               ◄── NEW
   └─ Unknown/duplicate/conflicting listing data  ──► explicit validation result   ◄── NEW
```

Behaviour change: Finishing browser collection is separated from successfully saving collected data; only the latter produces the final data acknowledgement.

The confirmed target is a data save only after all listings have finished their attempts. No collected listing data is uploaded while another listing remains pending or in progress. Successful and failed listing IDs must account for the frozen queue without duplicate, missing or unknown entries. The final payload contains captured readable text/screenshots and recorded listing failures, so incomplete coverage remains explicit even when the data save succeeds. Final transport-size handling remains open in F5; an intermediate transport receipt must never substitute for the final data-saved ACK. F4 is resolved, not a pending permission to add streaming uploads.

## 4. MODIFY points

### M1: Prompt phases, capabilities and per-phase examples

| Artifact | Change |
|---|---|
| `backend/src/services/apartment_search_sites/feature_prompts/ui_agent_actions.py` (illustrative; existing in repo) | modify: consolidate the active and staged prompt into the agreed workflow; require evidence-based progress assessment, bounded recovery using supplied counts, and a terminal stuck decision distinct from temporary pause. |
| `backend/src/services/apartment_search_sites/ui_agent_action.py` (W §1; L) | modify: select the phase's prompt/output contract and supply BEFORE/AFTER images, up to three recent issued actions, execution results, queue receipts and extension-owned assessment/attempt state. |
| `backend/tests/services/apartment_search_sites/test_ui_agent_llm.py` (illustrative; existing in repo) | modify: verify phase samples, progress/no_progress/uncertain decisions, pending-work handling and stuck-versus-pause examples; filtering completion cannot masquerade as queue completion. |
| `backend/README.md` and `LLM_UI_Agent_Integration_Architecture.md` (illustrative; existing in repo) | modify: remove the obsolete queue-discovery-deferred description when the whole contract is supported; document the remaining separate HTTP/collection responsibilities. |

BEFORE

```text
UIAgentAction prepares an image LLM request
├─ Active prompt describes search and filters
├─ collection_ready is the terminal filtering signal
└─ New queue prompt remains a non-executable specification
```

AFTER

```text
UIAgentAction prepares a phase-bound image LLM request                 ◄── CHANGED
├─ Search example: supported entry action and exact fields             ◄── CHANGED
├─ Filtering example: filter action and filters_ready boundary         ◄── CHANGED
├─ Discovery examples: queue_listings, navigation and queue_complete   ◄── NEW
├─ Assess prior effect from images, history and execution evidence     ◄── NEW
├─ Use supplied attempt state to recover, pause or report stuck        ◄── NEW
└─ HTTP save/automatic collection: documented outside LLM output       ◄── NEW
```

Behaviour change: The agent understands each phase, assesses whether its preceding action achieved the intended effect, and chooses bounded recovery or an explicit stuck outcome using supplied state.

The prompt must retain the existing hygiene rules, capture-local IDs and one-action-per-turn behavior. Include fully populated strict JSON samples with unused fields null, plus handoff examples. Save/ACK and automatic collection require HTTP/control examples in documentation, not fabricated UI-agent actions for database writes or worker management.

Progress assessment is metadata about the preceding operation, not a second browser action. Current context contains up to three issued actions and only the previous/current screenshot pair, not a screenshot for every historical action. A missing prior capture or inconclusive/loading view must not become an invented success or failure. The prompt must distinguish a technical execution receipt from the intended visible effect and a queue-save receipt from visible page changes. Examples must include a corrected retry on a new capture, an uncertain result that does not consume a failed-attempt count, a temporary pause, and terminal stuck after the supplied recovery limit is exhausted. An isolated stalled scroll does not prove end-of-results coverage.

### M2: Phase-bound action contracts and validation

| Artifact | Change |
|---|---|
| `backend/src/schemas/apartment_ui_action.py` (W §1) | modify: represent queue/control actions, structured progress/no_progress/uncertain assessment with prior-operation correlation and explanation, and a distinct terminal stuck signal with a reason; retain phase and listing-ID validation. |
| `frontend/src/features/apartment-search/types/actionProtocol.ts` (W §1) | modify: mirror those variants and assessment/input metadata so the extension validates correlation, temporary pause and terminal stuck consistently with the backend. |
| `backend/src/services/apartment_search_sites/ui_agent_action.py` (W §1; L) | modify: pass one phase-appropriate strict schema per call and validate output identity, assessment correlation and phase conditions; model text is neither a queue ACK nor authority to bypass supplied retry state. |
| `backend/src/services/apartment_search_sites/action_channel.py` and `action_store.py` (W §1) | modify: validate and persist the extended action/result contract and associated accepted inputs while preserving save-before-ACK and replay semantics. |
| `backend/tests/services/apartment_search_sites/test_action_messages.py` (illustrative; existing in repo), `frontend/src/test/apartment-search/actionProtocol.test.ts` (illustrative; existing in repo) | modify: cover allowed variants, assessment categories/correlation, terminal reason requirements, null/required fields and cross-phase rejection; reject a terminal decision combined with a browser effect. |

BEFORE

```text
LLM action output
├─ One general strict schema allows existing browser actions
└─ Unknown queue actions/fields are rejected
```

AFTER

```text
LLM action output
├─ One selected phase-specific schema constrains this call         ◄── CHANGED
│  ├─ Filtering allows browser actions and its phase handoff       ◄── CHANGED
│  └─ Discovery allows queue operations and permitted navigation   ◄── NEW
├─ Backend and extension accept the same declared variants         ◄── CHANGED
├─ Correlate prior assessment and validate pause/stuck controls    ◄── NEW
└─ Invalid IDs, parameters or phase  ──► reject before effects     ◄── CHANGED
```

Behaviour change: Prompt instructions, model-constrained generation, backend acceptance and extension acceptance agree on which messages are valid.

UI-agent generation and backend validation remain distinct. Structural schema checks do not prove an ID belongs to a still-current browser document; A1's handler performs that execution check. Queue/control commands must not be encoded as fake typing or navigation actions. The generic LLM provider abstraction and existing text callers do not require another redesign.

The contract separates the current decision's (task_id, ss_id) from the preceding operation being assessed. It carries the extension's prior assessment, current-step attempt count and applicable bound into the decision, and correlates the returned assessment to the actual preceding operation. There is no preceding action to assess on an initial turn; missing evidence remains explicitly unknown. The terminal stuck variant has a reason and no browser or queue-mutation parameters; temporary pause must not be treated as terminal stuck. Exact field/envelope names are deferred to the implementation plan.

### M3: Controlled execute/capture/decision continuation

| Artifact | Change |
|---|---|
| `browser-extension/src/serviceWorker.ts` (W §1) | modify: coordinate execute/capture/assess/decide turns, record agent-assessed progress and update current-step counts, supply that state on the next turn, and distinguish continuation, handoff, temporary pause and terminal stuck. |
| `browser-extension/src/targetSiteExecution.ts` (W §1) | modify: distinguish initial target opening from later capture of the same execution tab; a subsequent turn must not reopen the initial search. |
| `browser-extension/src/actionTransport.ts` (W §1) | modify: return validated assessment/control outcomes to orchestration without treating dispatched effects as proof of visible progress; preserve per-capture upload/resume identity. |
| `browser-extension/src/executionStore.ts` (W §1) | modify: preserve current capture, receipts, pending context, last applied assessment and current-step attempt state; replay must neither repeat effects nor increment an assessment counter twice. Include new state in existing task cleanup. |
| `browser-extension/src/uiActionExecution.ts` (W §1) | modify: route pause and terminal stuck as control outcomes with no browser effect, retaining execution receipts for duplicate protection; M4 owns the final task failure report. |
| `frontend/src/test/apartment-search/actionTransport.test.ts`, `uiActionExecution.test.ts` (W §1) | modify: cover fresh-capture retries, assessment counter increment/reset, uncertain/pending observations, repeated assessments, pause versus terminal stop, replay protection and no effects after stuck. |

BEFORE

```text
Committed initial capture
├─ Upload or resume one screenshot identity
├─ Receive and execute one action
└─ Report outcome and end delivery
```

AFTER

```text
Committed current capture
├─ Upload or resume that same screenshot identity
├─ Receive prior-effect assessment and one next decision                  ◄── NEW
│  ├─ Store fresh assessment; update current-step count once              ◄── NEW
│  ├─ Browser/queue action  ──► execute and capture the same tab          ◄── CHANGED
│  ├─ Replay/uncertain      ──► keep receipts; no blind re-execution      ◄── CHANGED
│  ├─ Handoff/pause         ──► transfer control or wait for resolution   ◄── NEW
│  └─ Terminal stuck        ──► stop effects; report failure through M4   ◄── NEW
└─ Supply result and stored attempt state to the next eligible turn       ◄── NEW
```

Behaviour change: The loop continues with evidence-based progress checks and bounded recovery, or exits explicitly as stuck instead of repeating ineffective actions indefinitely.

Keep the composite (task_id, ss_id) identity; no separate action_id is inferred. A resend keeps its screenshot identity and bytes, while a genuine new decision receives its own current capture identity. Pings are not work-completion events. This continuation is needed before the staged prompt can become executable.

The extension does not infer that a filter changed merely because a click was dispatched. The UI agent supplies the visual assessment; the extension records it and applies the declared counting rules. A fresh no_progress assessment increments the count for the same intended step, confirmed progress resets it, and uncertain/pending observations preserve it without automatically becoming failures. A different target or action used to retry the same step does not erase its unsuccessful-attempt history. Counts are task/phase/step-bound and independent of the three-action backend history; missing or inconsistent state is not silently reset to zero.

The next decision receives the updated state, and a terminal stuck decision is accepted only against the matching current task/phase and recorded bounded-recovery state. Once accepted, no new browser effect, capture/LLM continuation or queue mutation is started for that task; the existing lifecycle receives the failure reason. Pending operations must be reconciled before a retry; fresh observations for that reconciliation are not permission to repeat the old effect. Queue-save confirmation remains A1's receipt requirement. These step-recovery counts are separate from transport delivery attempts and per-listing collection retries; F5/F13 retain the unspecified bounds.

### M4: Task progress, cancellation and final handoff

| Artifact | Change |
|---|---|
| `backend/src/services/apartment_search_sites/task_coordinator.py`, `task_store.py` (T §1) | modify: distinguish workflow progress and record an owner-scoped terminal stuck failure with phase/reason through the existing lifecycle; reject late writes and withhold successful completion/analysis on stuck. Normal handoff still requires accepted collected data. |
| `backend/src/schemas/apartment_search_sites.py` (T §1) | modify: maintain distinct task state, workflow phase, raw evidence and analyzed results; carry the stuck failure phase/reason in the lifecycle contract and extend eligible collection handoff references (inferred). |
| `browser-extension/src/taskCreationClient.ts` and `serviceWorker.ts` (W §1) | modify: report real progress and terminal stuck phase/reason through the task API, obey stop/wait/authentication outcomes and prevent further effects after termination. A paused or terminally stuck task does not emit done. |
| `frontend/src/features/apartment-search/components/ui-action-status.tsx`, `hooks/useApartmentSearch.ts` (W §1) | modify: distinguish workflow phases, temporary pause and task-ended-stuck; display the blocker explanation and incomplete coverage, plus successful/failed listing counts where applicable. |
| `backend/tests/services/apartment_search_sites/test_task_lifecycle.py` (T §1), existing adapter/hook/page tests (W §1) | modify: verify stuck failure/reason reporting, pause remaining nonterminal, repeated terminal reports, no post-stop effects or analysis, cancellation ordering and unchanged final ACK gates. |

BEFORE

```text
Existing task lifecycle
├─ working updates ongoing activity
├─ one UI action does not emit done
└─ extension done can claim analysis independently of listing persistence
```

AFTER

```text
Existing task lifecycle
├─ working reflects actual discovery/collection/save progress                  ◄── CHANGED
├─ Cancellation/terminal state  ──► stop new effects and refuse late writes    ◄── CHANGED
├─ Stuck after bounded recovery ──► task failure with frontend explanation     ◄── NEW
├─ Temporary pause              ──► no successful or terminal claim            ◄── NEW
├─ Missing collection-data ACK ──► no successful completion/analysis claim     ◄── NEW
└─ Accepted final data outcome ──► existing downstream handoff if applicable   ◄── CHANGED
```

Behaviour change: Parent task state remains authoritative and does not advance merely because filters, queue discovery or browser collection finished.

No second lifecycle owner or new scoring/analysis algorithm is introduced. Existing parent state names can remain; separate workflow phase/progress must not be confused with Pending/Completed on one screenshot action. Analysis is existing downstream behavior, not a new requirement to implement analysis in this iteration. Resolved D1 preserves destructive local cleanup on delivery exhaustion. A terminal cleanup/loss outcome stops task effects and must not be presented as complete coverage; it is distinct from an individual listing failure that allows the rest of the queue to continue.

A terminal stuck signal requests the existing backend-owned task failure transition; the model does not directly set task state. Record the phase and human-readable cause so the frontend can explain, for example, that a requested filter could not be applied after bounded recovery. Report delivery uncertainty must not restart browser effects or be presented as a confirmed backend transition. A stuck exit is not queue_complete, a verified zero-results view, successful collection or permission to analyze an incomplete discovery queue. Temporary pause remains nonterminal. This addition does not change D1's confirmed delivery-exhaustion cleanup rule or authorize a new retention exception; cleanup for the additional terminal cause must be mapped explicitly to existing task lifecycle behavior in the implementation plan.

## 5. REMOVE points

### R1: Filtering-only terminal readiness in the production workflow

| Artifact | Change |
|---|---|
| `backend/src/services/apartment_search_sites/feature_prompts/ui_agent_actions.py` (illustrative; existing in repo) | remove: the rule that returns terminal collection_ready immediately after filtering; the replacement boundaries are filters_ready and queue_complete. |
| `backend/src/schemas/apartment_ui_action.py`, `frontend/src/features/apartment-search/types/actionProtocol.ts` (W §1) | remove: the obsolete production readiness variant at the coordinated cutover; accepting it must not bypass discovery or queue persistence. |
| `browser-extension/src/uiActionExecution.ts`, `frontend/src/features/apartment-search/components/ui-action-status.tsx` (W §1) | remove: the old filtering-ready terminal branch and misleading end-of-workflow handling; replacement status meanings belong to the new handoffs. |
| Existing protocol/execution tests (W §1), existing prompt integration tests (illustrative) | modify: replace the old readiness expectation with the two explicit boundaries and preservation of the final DB ACK gate. |

BEFORE

```text
All applicable filters are applied
└─ collection_ready  ──► display readiness and stop
```

AFTER

```text
All applicable filters are applied
├─ collection_ready terminal shortcut is removed                          ◄── GONE
└─ filters_ready  ──► queue discovery, followed by its separate handoff   ◄── CHANGED
```

Behaviour change: An old filtering-ready action cannot authorize collection or falsely terminate the new workflow.

Code fate: **deleted** from the active production workflow at cutover. Historical reports and the independent standalone probe remain retained as documentation/diagnostics; they are not active compatibility paths. Removal is inferred from the user's new explicit phase order, not a request to erase unrelated probe work.

## 6. DECISION-GATED review — resolved

### D1: Clear-all cleanup versus unsaved queue/results retention

W's confirmed decision states: **“After three failed delivery attempts, stop and clear all extension-stored data for that task. Do not retain a retry copy.”** W §3 also assigns backend records as the retained source of truth. **The user explicitly confirmed this old policy, accepting loss of unsaved queue/results. D1 is therefore UNCHANGED, not an unresolved decision gate.**

The new workflow holds resolved queue URLs before the final queue HTTP save and, under the confirmed final-only upload policy, holds collected text/screenshots locally until all listings finish. Existing screenshot/action records do not necessarily contain those resolved URLs or collected artifacts. The user accepts that terminal cleanup can destroy their only copy. Do not add a queue/results retention exception, an automatic restart from deleted local data, or a recovery promise unsupported by committed backend records. The rejected retention alternative below is preserved only as decision history.

| Artifact | Confirmed outcome |
|---|---|
| `browser-extension/src/actionTransport.ts` (W §1) | check only: preserve the old stop-and-clear policy and bounded attempt accounting; no unsaved queue/results exception is introduced. |
| `browser-extension/src/executionStore.ts` (W §1) | modify under A1/A4: include new queue/results stores in task-scoped deletion so the unchanged policy covers every task-owned local artifact. |
| `browser-extension/src/serviceWorker.ts` and `taskCreationClient.ts` (W §1) | modify under M4: respect terminal cleanup, withhold collection/completion on missing ACK, and do not claim deleted local data remains recoverable. |
| Existing transport/execution tests and WebSocket plan (W §1, §3) | modify: verify exhaustion deletes new unsaved queue/results while leaving unrelated tasks and committed backend records intact. |

AS BUILT

```text
Terminal action delivery failure
├─ Stop the task's action delivery
├─ Clear all task-specific extension data
└─ Backend records remain the retained source of truth
```

IF INTENDED

```text
Terminal action delivery failure
├─ Stop new browser effects
├─ Retain unacknowledged queue/results for scoped recovery              ◄── CHANGED
│  ├─ Matching backend ACK  ──► allow agreed cleanup                    ◄── NEW
│  └─ Missing backend copy ──► do not describe work as durably remote   ◄── NEW
└─ Clear only data allowed by the revised policy                        ◄── CHANGED
```

Behaviour change: no change to the existing clear-all policy; the new local queue/results are included in its scope, and loss of unsaved data is explicitly accepted.

Confirmed outcome: keep clear-all unchanged, clearly report loss/incomplete work, and do not promise recovery of data never saved by the backend. The IF INTENDED retention tree above is **rejected and is not part of the target flow**. Browser-wide restart and frontend-tab-close recovery were excluded by I; adding either remains a separate explicit scope decision. Other unresolved work under F5 does not authorize resetting the already confirmed retry budgets.

## 7. Unchanged requirements

1. Existing task reservation/start idempotency, accepted requirements and one-active-task ownership remain.
2. Existing cookie authentication, exact WebSocket origins, task binding and owner checks remain.
3. Binary screenshot framing, bounds, save-before-screenshot-ACK and matching-content replay remain.
4. Capture-local identities, stale-document checks and uncertainty-safe browser execution remain.
5. StructuredLLMCaller/provider separation, PNG byte/Base64 input and OPENAI_IMAGE_MODEL remain; deep-search model configuration is unaffected.
6. Existing task state authority, lightweight frontend status polling and direct cancellation remain, subject to M4's new phase/data gates.
7. Existing async resource ownership, shutdown ordering, safe logs and additive non-destructive migration practices remain.
8. Standalone probe/testing-extension behavior remains separate; its fixed search, five-listing cap and diagnostic artifacts are not production collection rules.
9. After three failed deliveries, stop and clear all task-owned local data, including unsaved queue/results; retain no retry copy. Committed backend records are unaffected. D1 records the user's explicit confirmation.

## 8. Combined component traceflow after all points

```text
Existing authenticated apartment-search task
├─ Capture the existing execution tab and request one action                    ◄── M3
├─ UI agent: phase-specific prompt, input context and strict output             ◄── M1, M2
│  ├─ Search entry, then apply/verify requested filters
│  └─ filters_ready  ──► enter queue discovery                                  ◄── R1, A2
├─ Each decision assesses the preceding effect from images/results              ◄── M1, M2
│  ├─ Extension stores assessment and current-step attempt state                ◄── M3
│  ├─ Uncertain/pending  ──► reconcile or pause; no blind retry                 ◄── M3
│  └─ Recovery exhausted ──► terminal stuck; stop and show task failure         ◄── M3, M4
├─ Repeat discovery in that same filtered results tab                           ◄── A2, M3
│  ├─ queue_listings  ──► resolve links; commit deduplicated local entries      ◄── A1
│  ├─ Successful local receipt  ──► next UI-agent traversal decision            ◄── A1, A2
│  ├─ Pending, failed or unclear end  ──► remain incomplete                     ◄── A2
│  └─ All reachable results covered  ──► queue_complete                         ◄── A2
├─ Direct HTTP save for completed queue; UI agent leaves this step              ◄── A3
│  ├─ Exact queue committed  ──► queue-saved ACK                                ◄── A3
│  └─ No matching ACK      ──► no listing collection                            ◄── A3
├─ Automatically process saved queue with up to ten listing tabs                ◄── A4
│  ├─ Save each capture durably before closing its owned tab                    ◄── A4
│  └─ Record exhausted listing failures; continue and report partial coverage   ◄── A4
├─ Same HTTP endpoint accepts collected data and final outcomes                 ◄── A5
│  ├─ Commit confirmed  ──► data-saved ACK                                      ◄── A5
│  └─ Missing/failing ACK  ──► no successful completion claim                   ◄── A5, M4
├─ Existing downstream analysis/lifecycle handoff, only when eligible           ◄── M4
└─ Terminal exhaustion: stop and clear all local queue/results                  ◄── D1
```

## 9. Flags, conflicts and open questions

| ID | Flag / question | Consequence |
|---|---|
| F1 | Old docs describe a delayed dummy/type-only action, but L and current code already use image LLM calls and multiple actions. | Use the reconciled baseline, not a fictional reimplementation of already-built LLM support. |
| F2 | **Resolved:** readable text and a screenshot, plus source URL, capture time and success/failure status. | A4/A5 include those artifacts and provenance. DOM snapshots/accessibility trees are not required deliverables. Exact field names and artifact encoding belong to the implementation plan. |
| F3 | **Resolved:** after limited retries, record a listing failure and continue the remaining queue; report incomplete coverage. | The final manifest distinguishes successes/failures and accounts for every queued listing. A successful data-save ACK is not a claim that every listing was captured. Partial-data eligibility for existing downstream analysis remains an explicit downstream concern. |
| F4 | **Resolved:** upload collected data only after all queued listings finish their attempts. | No per-listing/incremental upload while collection is ongoing. Keep data durably local before closing listing tabs and await the final backend data-saved ACK before claiming remote persistence. |
| F5 | Numerical bounds for queue size, artifact size, HTTP payload size, retries and per-listing timeouts are unspecified. | Ten is the simultaneous-listing-tab ceiling only. Final-only upload accumulates readable text/screenshots locally, so quota and final-transfer limits require explicit handling. Bounds must not silently truncate the queue; an over-limit task is incomplete, not successful. |
| F6 | Some sites may expose no trustworthy end marker, hide pagination or limit available results. | Define honest coverage/end evidence; never infer all results from one stalled scroll or an advertised count alone. |
| F7 | The prompt names apartments.com and wg-gesucht.de, but the current action request/execution path restricts the target to apartments.com. | First release scope should be explicit; naming a second site in the prompt does not implement its browser/validation support. |
| F8 | Existing HTTP /extension handles working/needs_login/done only; it is not already a queue/data persistence endpoint. | A3/A5 add the real contract. One shared save endpoint is required; extending /extension versus adding a task-scoped save route is an implementation-plan choice. |
| F9 | TaskResults currently contains simulated ranked results and is valid only for completed tasks. | Raw queue/data persistence must not write that field and accidentally mark the task completed or bypass analysis. |
| F10 | Current capture storage/transport was built for one capture/action. New metadata cannot be discarded on ACK or omitted during restart recovery. | M2/M3 cover complete accepted-input persistence and replay; new SS identity must not be generated for a network resend. |
| D1 | **Resolved:** apply the old clear-all rule, accepting loss of unsaved queue/results. | On terminal exhaustion, stop and delete task-owned local data, retain no retry copy, leave committed backend records intact, and report incomplete/lost work honestly. |
| F11 | No existing old plan specifies production collection workers or the full real collected-data contract. | New collector artifacts are explicitly illustrative; the diagnostic probe is not silently promoted to production. |
| F12 | Broad old specs include later ranking, notifications, other sites and market analysis. | They remain deferred and unchanged in scope; this iteration ends at durable collected-data acceptance and the existing downstream handoff. |
| F13 | **Confirmed:** the UI agent assesses progress; the extension stores correlated assessments and current-step attempt counts; exhausted recovery can end the task as stuck. Exact step identity, terminal signal name, progress/retry limits and uncertain-observation bounds remain unspecified. | M1–M4 define judgment, contracts, counting/stop routing and explained task failure. The implementation plan must define those bounds, exclude pending/redelivered observations from false failures, preserve counts across shortened history, and map stuck cleanup to the existing lifecycle without changing D1. No new numeric budget is assumed; unknown evidence must not produce either infinite retries or false completion. |

### Verification scope for this report

Repository and document review only. No application source changes, live LLM calls, browser collection, test execution or database migration application were performed for this report. Test rows above describe acceptance coverage that changes with each point; they are not claims of passing new functionality.

### Next stage

The data, failure, upload and cleanup choices are now confirmed in F2–F4 and D1, and progress-assessment ownership plus terminal stuck handling are confirmed in F13. No decision gate remains open for those policies. The next deliverable is the implementation plan: exact request/response fields, physical storage shape, handlers and rollout order, with explicit resource/coverage/recovery bounds and the remaining technical flags addressed. It must not reopen these confirmed decisions. That plan is not included here.


## 10. Implementation decisions recorded after authorization

The later implementation request authorized application changes. The report above remains
the requirements baseline; these choices resolve its remaining implementation details.

| Flag | Implemented choice |
|---|---|
| F5/F13 | Two no-progress assessments or three unresolved observations end with stop_stuck. A demonstrated success resets both counters. Pending/uncertain evidence is not counted as a failed action. Store correlated counts per task/phase/current step in the extension; retain only three issued actions in backend memory. |
| F5 | Queue bound 1,000; UI-turn bound 3,000; ten simultaneous listing tabs; two attempts per listing; 45-second readiness deadline per attempt; 200,000 text characters and 8 MiB PNG per listing; 64 MiB final JSON. Bounds reject incomplete work without silently truncating it. Existing delivery budgets stay unchanged. |
| F6 | Require an explicit observed end marker, explicit settled zero-results view, or reconciled observed total; validate queue counts/receipts. Keep unknown coverage incomplete. Store capture-bound hrefs, visited result URLs and queue receipts; reject URL filter drift excluding known pagination components, and retain agent visual checks. |
| F7 | Updated scope: one selected site per task, Apartments.com or WG-Gesucht. Homepage receipts, capture metadata, agent input, navigation guards, observed detail links, queue saves and screenshot-table validation accept both canonical sites. |
| F8 | One authenticated POST /tasks/{task_id}/save endpoint, discriminated by kind=queue or kind=data. ACKs identify the owner-scoped task and save kind with saved status and outcome counts; direct saved-content comparison enforces replay/conflict handling. Terminal stuck reporting uses /tasks/{task_id}/stuck and the existing failed lifecycle state. |
| F9 | Raw queue and collected evidence use queue_content/data_content columns on apartment_search_tasks, separately from TaskResults. No queue/data fingerprint columns or separate collection table are required; identical retries are recognized by direct JSON comparison. Existing configured analysis may start only after the final data commit. No ranking processor is invented; absent one, evidence is saved awaiting analysis under the existing lifecycle/expiry behavior. |
| F10 | Workflow metadata travels inside the persisted compact element map, so recovery restores exactly the accepted inputs using the existing recovery RPC. A new capture gets a new identity; a resend keeps its identity. |
| F11/F13 | Dedicated concrete queueDiscovery, workflowRunner and listingCollection extension modules keep transitions, orchestration and tab workers separate. Owned listing-tab/source associations and per-listing attempt counts persist across service-worker interruption; recovery reuses owned tabs instead of opening a second pool. |
| D1/F13 | Temporary pause stays nonterminal; stop_stuck ends effects and reports an explained task failure. Terminal local cleanup includes queue/data/attempt state and retains no retry copy. Committed backend records survive. After a successful final data ACK, release acknowledged local artifact payloads. |

Verification uses offline provider/database-client tests, embedded PostgreSQL running the
actual migrations, and isolated Chromium fixture pages with deterministic action decisions.
The browser check covers captured URL resolution, stale references, repeated delivery, native
actions, bounded partial collection, queue-before-collection ordering and final-only data
saving. No live LLM requests or hosted migration application are part of these checks.

### Confirmed simplification and observability follow-up

Use the existing apartment_search_tasks table with queue_content/data_content columns.
The earlier separate-table migration is removed and replaced by an additive column migration.
Direct saved JSON comparison preserves duplicate/conflict handling without queue/data
fingerprints. Task-start and screenshot replay fingerprints are unchanged.

Display a bounded-height turn viewer with exact server-supplied input screenshot identities
and the matching generated action, plus previous/next and follow-latest controls. Do not add
a collected-listings column. Keep full screenshot cache storage separate from React metadata
and render only the selected turn. Trace request boundaries, state changes and recovery
steps on both sides using task/screenshot/tab/attempt correlation; do not dump image bytes,
credentials or user requirement bodies.

## 11. Collection metadata removal (2026-12-20)

Requirements remain fixed during a task. Changing them requires cancelling and starting
a new task. Discovery grows the local queue, then freezes and saves it once before any
listing collection starts. Collection does not add listings to that queue. Accordingly,
`filter_revision` and `queue_version` have been removed from queue/data payloads, save
ACKs, workflow context, extension state, shared frontend types, the UI-agent prompt and
operational logs. These were JSON fields, not separate database columns. `listings` and
each listing's collected content remain unchanged.

### Current save and receipt contracts

The authenticated route remains `POST /api/apartment-search/tasks/{task_id}/save`.
The route's task ID and authenticated owner identify the collection.

| Contract | Fields |
|---|---|
| Queue-save request | `kind: "queue"`, `entries` (`url`, `ss_id`), `evidence`, `expected_total`, `explanation` |
| Final data-save request | `kind: "data"`, `listings` |
| Each listing outcome | `url`, `captured_at`, `status`, `text`, `screenshot`, `reason` |
| Backend save ACK | `task_id`, `kind`, `saved: true`, `successful`, `failed` |
| Local discovery receipt | `ss_id`, `saved`; identifies the capture whose queue action was committed |

Local receipts are checked against the preceding `queue_listings` action before movement
or completion. They do not prove remote persistence. Backend queue ACKs gate collection;
final data ACKs gate release of local listing artifacts. The database accepts identical
JSON retries, rejects a different saved queue or conflicting data, and requires exactly
one outcome for every saved queue URL. URL identity, task ownership, phase restrictions,
bounded retries and terminal cleanup remain enforced without the removed fields.

### Migration, recovery and rollout

- Apply [20261220000000_remove_collection_queue_metadata.sql](../../../../supabase/migrations/20261220000000_remove_collection_queue_metadata.sql)
  after the earlier collection migrations. It replaces the collection RPC and strips only
  the two metadata keys from existing `queue_content` and `data_content`, preserving
  entries, listing artifacts, task state and timestamps. Its metadata-only rewrite holds
  a table lock and restores the lifecycle trigger within the same transaction.
- IndexedDB schema version 4 strips the legacy metadata from persisted workflows, nested
  receipts/ACKs and captured workflow context, preserving listing artifacts and captures.
  This storage version is independent of the removed queue counter.
- Upgrade the backend and extension together; reload the rebuilt extension before testing.
  The migration was applied to the linked HomeScout_AI Supabase project on 2026-12-20.
  Hosted verification confirmed all 24 task rows and 7 listing outcomes were preserved,
  including task state/timestamps and listing artifacts; only the two metadata keys changed.
  No rows retain those keys in queue/data content. Migration history, the restored lifecycle
  trigger, exact-URL coverage check and existing RPC permissions were also verified.

Verification for the implementation included the backend contract/workflow tests, extension
suite and save-client tests, embedded PostgreSQL migration/replay/coverage checks, and an
isolated Playwright workflow covering the legacy IndexedDB upgrade and final-only saves.
