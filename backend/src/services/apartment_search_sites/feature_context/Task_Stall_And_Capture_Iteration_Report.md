# Task termination, stall timing, capture diagnostics and terminal UI iteration

## 1. Confirmation and sources

Read baseline specification `Task_Initiation_Progress_Cancellation_Frontend_Spec.md`
(S), the lifecycle specification in `Task_Management_Lifecycle_Implementation_Plan.md`
(T, especially §2F), and `apartment_sites.md` as referenced by T. Read baseline plans
T §1–3 and `WebSocket_UI_Agent_Action_Implementation_Plan.md` (W §1–3), together with
the implemented queue iteration `Queue_Discovery_End_to_End_Iteration_Report.md` (Q).
The new specification is the four decisions finalized in this conversation on
2026-12-21. The repository is available; current code was checked against these documents.
Names not supplied by T/W are explicitly marked illustrative, including later-built artifacts.

Result: **1 ADD, 3 MODIFY, 0 REMOVE, 0 unresolved DECISION-GATED points**.
The explicit user decision to replace 120 seconds supersedes the old timeout value.
This report describes behavior and affected artifacts, without implementation steps or code.
The user has separately authorized implementation after this report; no further stage approval is needed.

## 2. Current traceflow and index

```text
Apartment task / original extension
├─ Status/latest request ──► database stall evaluation             ◄── M2
│  └─ Collecting inactivity >120 seconds ──► stalled               ◄── M2
├─ Progress response ──► taskCreationClient.reportWorking          ◄── M1
│  └─ Stop directive loses state ──► generic workflow error         ◄── M1
│     └─ Report stuck to an already-ended task; retry 409          ◄── M1
├─ Next capture ──► annotatedScreenshot                            ◄── A1
│  └─ One coarse duration for indexing, layout, image and cleanup  ◄── A1
└─ Terminal status ──► existing frontend task controller
   └─ Pending Action panel can still say waiting for decision      ◄── M3
```

| ID | Class | Summary |
|---|---|---|
| A1 | ADD | Activity timing and failure diagnostics throughout annotated capture |
| M1 | MODIFY | Backend-ended tasks stop locally without a redundant stuck report |
| M2 | MODIFY | Collecting inactivity threshold becomes 300 seconds |
| M3 | MODIFY | Pending UI steps reflect the authoritative terminal task state |

## 3. ADD points

### A1: Activity-level capture diagnostics

| Artifact | Change |
|---|---|
| `browser-extension/src/annotatedScreenshot.ts` (W §1) | add: correlated start/end/failure timing for context creation, helper initialization, capture validation, Chrome screenshot and cleanup |
| `frontend/scripts/screenshotCaptureLayout.ts` (illustrative) | add: separate observations for element indexing, layout settling, annotation, validation and cleanup inside the injected helper |
| `frontend/scripts/screenshotTagger.ts` (illustrative) | modify: carry task/screenshot/attempt correlation into the injected capture activities |
| `browser-extension/src/captureActivity.ts` (illustrative) | add: consistent timing records and checks for pending operations, errors, retries and payload redaction |
| `frontend/src/test/apartment-search/annotatedScreenshot.test.ts` (W §4 fixture scope; concrete name illustrative) | add: stalled substep attribution and preservation of original failures |
| local capture browser checks (illustrative) | modify: verify activity logs with local page fixtures and the real capture helper |

BEFORE
```text
targetSiteExecution
└─ annotated capture started
   └─ annotatedScreenshot ──► captured or failed
```

AFTER
```text
targetSiteExecution
└─ annotatedScreenshot
   ├─ Context/helper activity start/end/failure with elapsed time  ◄── NEW
   ├─ Index/layout/annotation activity start/end/failure           ◄── NEW
   ├─ Pre-validation/image/post-validation activity records       ◄── NEW
   └─ Cleanup activity records, including failure                 ◄── NEW
      └─ Task, screenshot, attempt and activity identify the wait ◄── NEW
```

Behavior change: a pending capture can be traced to its unfinished activity without logging screenshots, page contents, requirements or credentials.

## 4. MODIFY points

### M1: Distinguish backend stop from extension failure

| Artifact | Change |
|---|---|
| `browser-extension/src/taskCreationClient.ts` (W §1) | modify: preserve validated backend state/directive and recognize terminal-state conflicts as nonretryable |
| `browser-extension/src/workflowRunner.ts` (illustrative; Q continuation flow) | modify: confirmed backend stop leads to local cleanup and frontend notification without `/stuck`; genuine local blockers retain reporting |
| `browser-extension/src/actionTransport.ts` (W §1) | check only: its existing stop directive already closes transport and cleans locally without a stuck report |
| `browser-extension/src/taskDirective.ts` and `frontend/src/features/apartment-search/types/task.ts` (illustrative) | add: safe state metadata and an explicit already-ended outcome so transient delivery retries cannot repeat terminal conflicts |
| client and workflow tests (illustrative) | modify: cover stalled/cancelled/completed/failed signals, local failures, and a task ending between detection and its stuck report |

BEFORE
```text
Workflow progress check
└─ Backend stop ──► generic workflow failure
   └─ reportStuck ──► 409 terminal_task
      └─ Retry after 8 and 16 seconds
```

AFTER
```text
Workflow progress check
├─ Backend stop ──► preserve backend state                       ◄── CHANGED
│  └─ Local cleanup and frontend notification; no stuck request  ◄── CHANGED
└─ Local blocker ──► reportStuck
   ├─ Temporary failure ──► existing bounded retries
   └─ Already-ended response ──► cleanup without retries         ◄── CHANGED
```

Behavior change: a backend termination does not become a second extension-originated termination request.

### M2: Collecting inactivity threshold 120 to 300 seconds

| Artifact | Change |
|---|---|
| `backend/supabase/migrations/<timestamp>_create_apartment_search_tasks.sql` (T §1) | check only: preserve the historical migration and its lifecycle behavior as the baseline |
| `backend/supabase/migrations/20261221000000_extend_collecting_stall_window.sql` (illustrative) | add: change only the collecting timeout to 300 seconds, retaining transaction ownership, function permissions, data and other thresholds |
| `backend/tests/services/apartment_search_sites/test_task_lifecycle.py` (T §1) | modify: boundary fixtures use 300 seconds and continue checking poll-triggered stalls and terminal immutability |
| `backend/tests/services/apartment_search_sites/check_stall_migration.py` (illustrative) | add: check the resulting database function at the boundary without a hosted database or API |
| `backend/src/services/deep_search/feature_sample_runs/apartment_task_lifecycle_sample_run.py` (T §1) | modify: collection-timeout samples describe and wait for the new threshold; do not execute the live sample during this iteration |
| `browser-extension/README.md` and this report (illustrative) | modify: document the new timeout and deployment prerequisite |

BEFORE
```text
Status/latest request
└─ apartment_task_operation
   └─ Collecting last_seen older than 120 seconds ──► stalled
```

AFTER
```text
Status/latest request
└─ apartment_task_operation
   ├─ Collecting last_seen older than 300 seconds ──► stalled   ◄── CHANGED
   ├─ Waiting state older than 600 seconds ──► stalled
   └─ Analyzing state older than 300 seconds ──► stalled
```

Behavior change: collecting remains eligible to continue for five minutes without a recorded activity update; no scheduled sweep or periodic state mutation is introduced.

### M3: Pending frontend steps respect terminal task state

| Artifact | Change |
|---|---|
| `frontend/src/features/apartment-search/components/ui-action-status.tsx` (W §1) | modify: pending decisions use an ended message when the task is terminal; existing dispatched actions remain visible |
| `frontend/src/features/apartment-search/components/ui-agent-steps.tsx` (illustrative) | modify: pass terminal state/reason into the Action panel and remove contradictory waiting/preparing placeholders |
| `frontend/src/features/apartment-search/utils/taskTermination.ts` and `utils/uiAgentSteps.ts` (illustrative) | modify: keep terminal-state wording and action classification in feature utilities, outside page composition |
| `frontend/src/pages/ApartmentSearchPage.tsx` (T frontend follow-on / W §1) | modify: pass authoritative backend task state and terminal reason alongside existing controller data |
| `frontend/src/features/apartment-search/components/ui-action-outcome.tsx` (illustrative) | modify: preserve Not verified for terminal steps without a decision, including extension-only termination; retain known action failures and confirmed assessments |
| step component tests and Playwright fixture (illustrative) | modify: cover state-only termination, extension-only termination, historical actions and missing first capture |

BEFORE
```text
Backend task status ──► terminal
└─ UIAgentSteps
   ├─ Outcome ──► Not verified
   └─ Action without delivery ──► Waiting for agent decision
```

AFTER
```text
Backend task status ──► terminal
└─ UIAgentSteps
   ├─ Pending Action ──► Task ended; no decision received       ◄── CHANGED
   ├─ Reason ──► known stalled/cancelled/failed/completed state ◄── CHANGED
   ├─ Pending capture/preparing placeholders ──► ended text    ◄── CHANGED
   ├─ Outcome ──► Not verified
   └─ Historical screenshots, actions and assessments remain
```

Behavior change: every pending panel acknowledges termination while preserving the evidence already collected.

## 5. REMOVE points

None. The redundant stuck request is replaced behavior under M1, not removal of the legitimate stuck-report capability.

## 6. DECISION-GATED points

None unresolved. The user explicitly authorized all four changes and superseded the old collecting timeout. Existing terminal immutability and bounded transient retries are preserved.

## 7. Unchanged

- Original brief/site handoff, initiation identity and recovery.
- Screenshot/map binding, captured element IDs and bounded layout-instability retries.
- No live API/model calls in tests; no weakened request validation.
- Waiting/analyzing thresholds, poll-triggered evaluation, terminal-state immutability.
- Existing terminal transport cleanup and verified historical action results.

## 8. Combined resulting traceflow

```text
Apartment task / original extension
├─ Status/latest ──► database evaluates collecting at 300 seconds  ◄── M2
├─ Progress response ──► preserve backend directive and state     ◄── M1
│  ├─ Backend ended ──► local cleanup and frontend notice          ◄── M1
│  └─ Local blocker ──► report; terminal conflict is not retried    ◄── M1
├─ Capture ──► correlated activity timing and failures             ◄── A1
└─ Frontend terminal state ──► pending panels show ended reason    ◄── M3
   └─ Preserve screenshots, receipts and verified assessments
```

## 9. Flags and scope limits

- F1: This iteration does not add a continuous capture heartbeat, change capture timeouts, or claim to fix the unknown slow capture substep. A1 supplies the evidence needed for that investigation.
- F2: The 300-second threshold requires a database migration. Tests must use an isolated local database/fixture; no hosted database migration or live API call is authorized by the testing request.
- F3: The source tree already contains unrelated user changes. Preserve them; artifacts introduced after baseline plans are marked illustrative here.
- F4: Diagnostics cover both worker-side awaited activities and page-side indexing/layout/annotation; instrumentation must preserve exception propagation, cleanup, capture identity and existing retry limits.
- F5: The confirmed backend state takes precedence over generic extension text in terminal UI. An ended task must not manufacture a model decision or verification result.
