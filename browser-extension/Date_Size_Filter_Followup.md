# Date, size and repeated-filter diagnosis — 2026-12-21

## Evidence from the reported run

Read-only inspection of the saved task's actions and their exact element-map
declarations showed that, after opening Größe, the agent issued a click on the
rent toolbar button. Its assessment explicitly said no minimum/maximum area was
requested and that it intended to inspect rent next. The submitted requirements
contain a EUR 1,800 budget and furnished/kitchen preferences but no numeric area
limit. Thus that transition was an agent decision, not an input action being
redirected to rent. Applying an invented size would be incorrect. The repeated
inspection/reapplication of already satisfied requirements is the decision defect.

The saved date action typed 21.03.2027, then clicked Apply. The next assessment
treated a closed dialog as progress without verifying persisted date state.

## Live reproduction and fix

The sandbox could not resolve WG-Gesucht. With approved network access outside
the sandbox, Playwright reached the real site. Tests used a fresh Chromium profile,
a copied packaged extension, its production executor and IndexedDB, and current
captures. No real search task was created, messages sent, or listings submitted.

Before the fix, the real date field visibly contained 01.02.2027 immediately
after native text insertion, but became empty on Tab/blur. The datepicker keeps
internal date state that is updated by keyboard events. CDP Input.insertText
emits input, not a trailing keyup, so visible text and widget state disagreed.

The worker now follows replacement text with a native End keydown/keyup. This
completes keyboard processing without submitting the form. Live tests verify:

- Date remains 01.02.2027 after extension-driven Tab.
- After extension-driven Apply and reopening the modal, it remains 01.02.2027.
- The committed URL contains the date filter, not merely a closed modal.
- Extension-driven min_size=50 and Apply retain 50 after reopening Size; rent
  stays closed and the committed URL contains min_size=50/sMin=50.

## Decision context changes

The LLM previously received only three recent actions and previous/current images.
It now additionally receives a task-local FILTER_LEDGER, with bounded structured
filter_updates (requirement, pending/verified/not_found/blocked status, evidence).
Observations retain their source screenshot identity beyond the three-action
window. These fields are model-only and are stripped from browser action messages.
Verified entries require evidence text; the prompt requires committed visible state,
not an issued command or a modal closing. Existing complete-inspection/not-found
and bounded recovery policies still apply. The model must skip verified entries
unless current evidence shows a regression, and must not invent a size limit or
click Apply solely to reconfirm unchanged settings.

The element map now includes current control value properties, label/name/type,
panel context and document language. In the live baseline, simplified markup still
omitted the edited min_size value although its live property was 50. Structured
controls expose the live value and distinguish adjacent size/rent panels.

Ledger memory is bounded to 40 requirements and the existing 16 user/task-isolated
contexts. It is not durable across backend restarts/eviction. When absent, the
prompt requires inspecting current state without blindly resetting/reapplying it.
Ledger entries remain model assessments; schema validity alone does not establish
that the assessment is true or guarantee future model choices.

## Tests and artifacts

From frontend, with PLAYWRIGHT_BROWSERS_PATH set to installed browsers:

```powershell
npm run build:extension
npm run test:extension
node scripts/filterEffectsBrowserCheck.mjs --baseline
node scripts/filterEffectsBrowserCheck.mjs
node scripts/agentActionsBrowserCheck.mjs
node scripts/captureStabilityBrowserCheck.mjs
node scripts/wgFilterLiveCheck.mjs
```

The last command needs actual internet access and operates on live search controls
in a fresh test profile. Its fixture-selected values are test inputs, not inferred
preferences for the user's task. Production files are not changed by test harnesses.

Backend checks:

```powershell
.venv\Scripts\python.exe -m pytest tests/services/apartment_search_sites/test_ui_agent_llm.py tests/services/apartment_search_sites/test_ui_agent_action.py -q
```

Evidence: `.playwright-mcp/filter-followup/baseline-live-result.json` records the
date disappearing on blur; `live-result.json` records committed/reopened values,
receipts and correlated activity logs; `live.trace.zip` and per-step maps/screenshots
record live browser execution. The tests also cover input/change/trusted/keyup
listeners, deliberate no-op Apply and canceled editing. Ledger tests verify that
observations survive six turns despite a three-action history, remain isolated by
user, and reject empty evidence.

Final verification passed: extension TypeScript/Vite build, 160 extension unit
tests, 54 backend action/agent tests, 21 capture browser scenarios, five legacy
input scenarios, six updated input/effect scenarios, packaged extension action
regression, and live date/size persistence assertions with the latest helper.

A further replay of private saved screenshots/requirements through the real
external image model was blocked by automatic approval review for lack of specific
authorization to send that private replay payload. It was not performed. Therefore
the real-site browser actions are verified, but a complete autonomous LLM-guided
run with the new ledger is not yet verified.

Reload the rebuilt extension and start a fresh task. Backend prompt/context code
also changed; the repository's development Compose override reloads mounted src.
Deployments without that override need a backend update/restart. No frontend
container rebuild is required.
