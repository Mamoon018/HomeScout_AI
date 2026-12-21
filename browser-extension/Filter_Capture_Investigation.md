# Capture and filter investigation — 2026-12-21

## Findings and proof

The screenshot from the live run identifies `CONTROL_SET_CHANGED`, but does not
identify which controls changed. The live WG-Gesucht DOM and event handlers were
not available in this investigation. The following are verified defects and
reproductions in the production code, not a claim that the historical site's
specific handler has been inspected.

1. Capture previously waited on the geometry/state of an already indexed set.
   A newly appearing control could leave those targets stable while changing the
   subsequent index. The strict comparison then discarded the attempt. The local
   late-control fixture records 5 initial controls, 6 refreshed controls, 1 added,
   0 removed, and 0 remapped. Capture now reindexes and settles the refreshed
   inventory within the existing 1.5-second budget. It does not accept a mismatched
   screenshot/map or increase the three-attempt limit.
2. The former typing path called PageController.inputText. That dependency sets
   the native value property and dispatches a synthetic input event; for ordinary
   inputs it does not dispatch change or create a browser editing transaction.
   A visible-value comparison therefore passed while application state remained
   at its default. In both change-driven and trusted-input fixtures the old path
   displayed 900, closed the filter on Apply, and committed 0. The input-driven
   fixture already worked.
3. Chrome CDP native editing produces trusted beforeinput/input, then change on
   normal focus departure. The same fixtures now commit 900. This fixes the event
   transaction rather than appending a synthetic change event that some sites
   can still ignore. Empty replacement, text entry, stale targets and deduplication
   are also covered by the packaged-extension browser regression.

## Observability and outcome semantics

- `apartment.extension.capture_activity`: paired start/completed/failed spans
  for capture/index/settle/annotation/validation/cleanup, in worker and page worlds.
- `apartment.extension.capture_index_difference`: task, screenshot, attempt,
  initial/refreshed counts and added/removed/remapped counts. It records the actual
  inventory mismatch without page text, input values or URLs.
- `apartment.extension.action_activity`: paired spans for worker preparation,
  validation, each awaited CDP dispatch, input verification and debugger cleanup;
  the isolated-world handler also logs preparation.
- `ui_action_effect_observed`: the typed value remained present after a short
  asynchronous checkpoint. This is a DOM observation, not proof of filter state.
- `ui_action_executed` explicitly reports `application_effect: unverified`.
  Existing workflow progress assessments and bounded no-progress handling remain
  responsible for the next observed page. A command receipt alone is not progress.

All span records include timestamp, task/screenshot/tab correlation when known,
source, status and elapsed time. Existing transport/receipt/workflow logs cover
agent handoff, execution deduplication, assessments and phase commits. These are
console diagnostics, not a durable telemetry upload service. To inspect a live
run, preserve the extension service-worker console and execution-tab console,
then correlate by task_id and ss_id. No input text or full page dumps were added
to production tracing.

For testing only, `filterEffectsBrowserCheck.mjs` records the fixture's native
event sequence, visible value, committed result and URL, and asserts the intended
result after Apply. It includes a deliberately ineffective Apply handler: its
click executes, but the oracle records `no_progress`. A beforeinput cancellation
is detected as INPUT_NOT_RETAINED/uncertain and is not reported as successful
typing. This test oracle is fixture-specific; URL/DOM change alone is never
treated as generic proof that a real site's filter worked.

## Repeatable checks

From frontend, with PLAYWRIGHT_BROWSERS_PATH pointing to installed browsers:

```powershell
npm run build:extension
npm run test:extension
node scripts/filterEffectsBrowserCheck.mjs --baseline
node scripts/filterEffectsBrowserCheck.mjs
node scripts/captureStabilityBrowserCheck.mjs
node scripts/agentActionsBrowserCheck.mjs
```

`--baseline` reconstructs only the former input implementation through an
esbuild test plugin. It does not change repository source. The normal invocation
uses the production implementation. These tests use local fixtures, real Chromium
and CDP, and no LLM calls. The packaged-extension check runs the real service
worker and IndexedDB with an inactive execution tab, including a numeric rent
filter whose application state requires a trusted change event.

Evidence is written under `.playwright-mcp/filter-effects/` (`baseline.json`,
`result.json`, before/after screenshots and per-scenario Playwright trace ZIPs), `.playwright-mcp/capture-stability/result.json`
(plus per-scenario activity records and screenshots), and
`.playwright-mcp/agent-actions/`.

Validation completed: extension TypeScript/Vite build passed; all 160 extension
unit tests passed; all 21 capture browser scenarios passed; four legacy input
scenarios and five current input/effect scenarios passed their expected outcomes;
the packaged extension action/workflow regression passed, including the numeric
filter effect, duplicate suppression, stale/covered target rejection, ordinary
selects, scrolling, navigation, queueing and background-tab preservation. The
never-converging inventory scenario exhausted three attempts with zero screenshots.

## MVP scope and remaining validation

Native text editing, bounded index convergence and correlated tracing are small
MVP changes with browser regression coverage. Truly unstable pages must still
fail capture. There is no universal DOM predicate proving any site's business
operation succeeded. Real-site result verification still needs the subsequent
observation/agent assessment, or a test-only oracle for known site state.

Native selects still use the existing value plus input/change implementation;
these tests verify ordinary select handlers, not every custom widget or a select
handler requiring trusted events. Debounced handlers, keyboard-only plugins and
server-side rejection also need site-specific evidence if symptoms persist.

Reload the rebuilt unpacked extension and start a fresh test task before live
validation. Helper protocol version 6 upgrades the helper on the next capture.
On WG-Gesucht, confirm the maximum value persists after reopening the rent filter
and check the committed query/result state. Keep the correlated trace if it fails.
The historical live failure and all other filters are not yet proven resolved.
