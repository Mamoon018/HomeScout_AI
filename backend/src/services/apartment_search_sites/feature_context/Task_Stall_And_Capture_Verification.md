# Task stall and capture iteration — verification

Implemented against [the iteration report](Task_Stall_And_Capture_Iteration_Report.md).
No live product API, hosted database, listing website or LLM calls were made by verification.

## Implemented behavior

- M1: progress responses retain validated state/directive/timestamp. Confirmed backend stop cleans the workflow locally and notifies the frontend without `/stuck`. A terminal 409 race is nonretryable. Genuine extension failures still report stuck; transient failures retain bounded retries.
- M2: a forward migration replaces only the collecting threshold with 300 seconds. The historical migration remains unchanged; waiting/analyzing clocks, permissions and terminal immutability remain intact. The optional live sample's collection deadline is aligned, but that sample was not run.
- A1: worker and page activities emit correlated started/completed/failed records, elapsed milliseconds, attempt, task/screenshot/tab and source. Activities include context creation, indexing, layout stabilization, annotation, screenshot, validation and cleanup. Raw payloads/results/errors are excluded from these new records. Helper protocol version 5 upgrades the page-side helper on the next capture.
- M3: backend terminal state takes precedence over stale progress text. Pending capture/action/footer messages acknowledge task termination; prior screenshots, action receipts and assessments remain accessible. Missing verification remains Not verified.

## Executed checks

| Check | Result |
|---|---|
| Apartment-search feature and page suite | 315 tests passed across 27 files |
| Backend lifecycle suite with fake persistence | 39 tests passed; strict 300-second boundary covered |
| Isolated real PostgreSQL check | Passed with `postgres:13`, networking disabled, no host data mounts; container removed in finally |
| Actual SQL boundaries | Collecting active at 180/299 seconds and stalled at 301; waiting 599/601 and analyzing 299/301 behave as before |
| SQL safety | Poll-triggered change, terminal immutability, stop directive, restricted permissions and safe migration rerun passed |
| Playwright UI/IndexedDB fixture | Passed desktop/mobile, pending-to-stalled, no contradictory waiting/preparing text, historical action preservation and screenshot attribution |
| Playwright real CDP capture fixtures | 19 scenarios passed, including slow screenshot, helper upgrade, layout changes, retry exhaustion and cleanup |
| Slow capture attribution | Artificial 180 ms delay was recorded in worker `capture_screenshot`; corresponding page-side index/layout activity records were captured |
| Builds | Production frontend and extension TypeScript/Vite builds passed; production mock-code exclusion passed |
| Lint | Touched frontend files passed; shared action classifier moved from component exports into feature utilities |
| Post-lint regression | 23 UI/workflow tests passed after the utility relocation |
| Final outcome regression | 15 UI-step tests passed, including extension-only termination before a decision arrives |

## Issues diagnosed during verification

- The extension directory cannot directly resolve frontend-owned `zod`; the directive schema now lives with the existing shared frontend wire contracts.
- An existing layout-warning test counted all warnings; it now filters the original layout event and separately verifies new activity failures.
- The local SQL fixture initially omitted the analysis token required by an existing database constraint. Corrected the fixture; the constraint was preserved.
- Lint found an existing shared helper exported by a component and a mutable test variable. Corrected placement and declaration without changing behavior.
- Final review found that an extension-only terminal event without an action could show Action unavailable instead of Not verified. Corrected the outcome condition and added a regression test; known action failures and completed assessments remain preserved.

## Deployment and limits

- Original implementation verification did not contact or migrate the hosted database. On 2026-12-21, after explicit user authorization, `20261221000000_extend_collecting_stall_window.sql` was applied to the connected HomeScout_AI project (`nsweeeqsynszfbgvzzyh`). Read-only checks confirmed migration history, thresholds of 300/600/300 seconds, unchanged function body apart from the collecting threshold, service-role execution permission, and no execution permission for anon/authenticated roles. No task operations or LLM calls were triggered by deployment verification.
- The unpacked extension build is in `browser-extension/dist`; reload it in Chrome to activate worker/page diagnostics and backend-stop handling. New capture helpers upgrade automatically once the rebuilt extension is loaded.
- Frontend assets were built and tested locally; the local Docker frontend was rebuilt to serve the new UI. Refresh the existing tab after the rebuild.
- This iteration adds no continuous capture heartbeat, changes no capture timeout and does not claim to resolve the underlying slow live capture. The new activity logs provide the evidence needed for that diagnosis.

Artifacts: `.playwright-mcp/ui-agent-steps/result.json`, `terminal-desktop.png`,
`terminal-mobile.png`; `.playwright-mcp/capture-stability/result.json` and per-scenario
`*.activities.json`. These contain synthetic local fixtures only.
