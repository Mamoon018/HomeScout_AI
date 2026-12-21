# Apartment Outlook: extraction and interpretation-page iteration report

Implementation follow-through (2026-12-21): the iteration below is now implemented. This
report preserves the original before/after baseline and flags. D1 uses exact substrings of
the normalized extraction input; F2 uses an initially unset, view-local single-site choice
that clears on reload/new run, without initiating a search. Version-1 legacy extraction
checkpoints are read with an empty apartment array, without rewriting completed rows.

Validation: **170 focused backend tests, 72 frontend tests, production build and scoped
ESLint passed**. Offline Playwright passed the composer/clarification/finished flow,
restoration, pagination, long text, keyboard controls, independent links, source selection,
empty/failed states and 1440/768/390/320px layouts. No live LLM calls were made. Run the
repeatable browser check from `frontend/` with `npm run check:r1-apartment-outlook`; it uses
the same local Playwright installation as the existing browser checks. The Impeccable finish
review disposition was **ship** for this extension. A pre-existing 320px breakdown-heading
overlap remains outside that scoped disposition.

## 1. Confirmation and scope

Prepared on 2026-12-21 using [the iteration-report skill](../../../../../skills/iteration_report.md).
This is the change report: **what changes and where**, with dependency and verification
coverage. It is not application code or the subsequent implementation plan.

### Inputs read

| Reference | Input and relevant sections |
|---|---|
| S1 — old component spec | [deep_search_context.md](deep_search_context.md), Mechanism 1: Requirement & Persona Extraction, sub-components 1–5, and the category-identity correction. |
| S2 — old HTTP/persistence spec | [R1_HTTP_Pause_Resume_Process_Flow.md](R1_HTTP_Pause_Resume_Process_Flow.md), scope, response/state contracts and finished-output handoff; [R1_Persistence_Schema_Design.md](R1_Persistence_Schema_Design.md) as the persistence baseline referenced by P2. |
| P1 — old extraction plan | [mechanism_1_implementation_plan.md](mechanism_1_implementation_plan.md), sections 1, 3 and 4, explicit exclusions and implementation corrections; [architecture decisions](mechanism_1_architecture_decisions.md). |
| P2 — checkpoint implementation plan | [R1_Step_Persistence_Implementation_Plan.md](R1_Step_Persistence_Implementation_Plan.md), sections 1–2, 4–6 and 8. This later plan supersedes P1's original in-memory-only scope. |
| P3 — category-mapping consumer plan | [mechanism_2_component_2a_implementation_plan.md](mechanism_2_component_2a_implementation_plan.md), sections 1 and 3: mapping input, programmatic attachment and the shared state. |
| N1 — new extraction specification | The latest accepted conversation: add `apartment_requirements`; each stored/API item has only `id`, `description`, `source_quote`; the backend assigns IDs; exclude `needs_clarification` for now. Extend the existing extraction call, preserve legacy runs and the neighborhood handoff. |
| N2 — new presentation specification | The latest Apartment Outlook revision: one compact card between the interpretation breakdown and neighborhood plan; narrow numbered requirement text, no requirement chips/categories; one website selected from two side-by-side choices with logos and links; five planned-result chips; bounded content and pagination. |

The repository was available and checked on `product_wiring_for_complete_hunting_workfllow`.
"Implemented" means the old specs plus their plans and subsequent verified source behavior,
not every aspirational paragraph in the old documents. Apartment Outlook is currently a chat
design preview; it is **not wired into the application**.

There is no standalone R1 frontend implementation plan in the supplied baseline. Frontend
and newly proposed artifact names below are therefore marked **(illustrative)** even when
the existing file was verified in the repository. P1's older short module paths are mapped
to their verified current `feature_schemas`, `feature_prompts` and `feature_sample_runs`
locations; they are the same named artifacts, not invented replacements.

Result: **4 ADD, 3 MODIFY, 0 REMOVE, 1 DECISION-GATED**. D1 concerns source-quote provenance
under the existing input normalization, not whether to add Apartment Outlook.

Safeguards labelled **(inferred)** are consequences of the requested behavior rather than
new product requirements: run-reset isolation, accessible controls, empty/error handling and
brand fallbacks. They do not settle the open selection-lifetime or quotation decisions.

### Accepted target boundaries

- The reasoning model returns apartment descriptions and their source quotes in the same
  logical extraction call. The backend supplies run-local integer IDs afterward.
- The exposed item has exactly `id`, `description`, `source_quote`. No property-type tree,
  grouping, priority, dimensions, score or apartment clarification fields are added.
- A new live extraction includes `apartment_requirements`, using an empty array when the
  brief states no apartment requirement. Known older extraction records remain readable.
- Website selection is user input. Site identity, URLs, logos, result labels and available
  capabilities belong to the application, not the reasoning model.
- This iteration interprets and displays intent. It does not launch a listing search,
  modify extension execution, compute quality scores or replace the R2/R3 contracts.

## 2. Current traceflow and change locations

Artifact names in this overview are shortened; their full paths and plan references appear
in the point tables. UI names carry the illustrative status explained above.

```text
HomePage /home
├─ Composer submits raw brief
│  └─ useR1Run.start ──► authenticated R1 start endpoint
│     └─ R1RunCoordinator.start_run
│        ├─ Intake ──► normalized text plus preserved raw text
│        ├─ Extraction model sees normalized text                    ◄── A1, D1
│        │  └─ Validate three top-level arrays; stamp category IDs   ◄── A1
│        ├─ Save extraction in r1_run_steps                          ◄── M2
│        ├─ Category mapper receives the full extraction object      ◄── M1
│        ├─ Existing category clarification and later R1 mechanisms
│        └─ Finish ──► category metric plans in r1_runs.output
├─ API returns user_requirements_structured plus result              ◄── M2
├─ normalizeRun retains only the three known extraction fields       ◄── M3
└─ R1Stage
   ├─ ExtractionBoard: persona, explicit requests, unclear phrases
   ├─ No Apartment Outlook slot                                      ◄── A2, A3, A4
   └─ PlanResult ──► existing neighborhood plan and next-step link
```

| ID | Class | Independent change |
|---|---|---|
| A1 | ADD | Extract and validate the apartment-requirement array, with backend-owned IDs. |
| A2 | ADD | Add the compact Apartment Outlook shell and numbered requirement presentation. |
| A3 | ADD | Add a single-website selection control with application-owned branding/links. |
| A4 | ADD | Add the five explicitly planned result details, without computed values. |
| M1 | MODIFY | Give neighborhood mapping an explicit input projection instead of the full dump. |
| M2 | MODIFY | Carry new extraction data through checkpoints/API while preserving older runs. |
| M3 | MODIFY | Carry the new field through frontend types, normalization and run state. |
| D1 | DECISION-GATED | Reconcile source quotes with normalized-only model input. |

## 3. ADD points

### A1: Apartment requirements become an extraction output

The stored/API array is `apartment_requirements`. An item contains an integer `id`, a
faithful display `description`, and a supporting `source_quote`. The provider produces the
last two fields; the backend owns identity. Visible list numbering is independent of IDs.

| Artifact | Change |
|---|---|
| `backend/src/services/deep_search/feature_schemas/schemas.py` (P1 §1, §3B; P2 §1) · new apartment item contract (illustrative), `ExtractedRequirements`, `extraction_json_schema` | add: the apartment array and its closed item shape. A fresh provider response must contain the array; an empty array represents no apartment requirements. Provider output does not invent IDs. |
| `backend/src/services/deep_search/feature_prompts/extraction_instruction.py` (P1 §1, §3F; P3 §1) | modify: bucket definitions, cross-bucket rules, schema descriptions and worked pairs cover physical home requirements alongside the existing categories/persona/ambiguity fields. Preserve stated wording and exclusions; do not infer furniture, dimensions, priorities or ratings. |
| `backend/src/services/deep_search/requirement_interpretation.py` (P1 §3D–F) · `build_extraction_instruction`, `execute_and_validate`, extraction assembly | add: validation and backend identity for the new items within the existing extraction path. Unsupported fields or malformed live output retain the existing typed, whole-response rejection behavior. Source-quote grounding depends on D1. |
| `backend/src/services/deep_search/requirement_interpretation.py` (P1 §4.4) · `_bucket_counts`, handoff debug output | modify: report the new bucket count. Check only: existing debug serialization dumps the full extraction and would automatically include apartment quotes; keep the existing logging controls and do not claim these logs are count-only. |
| `backend/tests/services/deep_search/test_r1_pause_resume.py` (P2 §1, §6.2) · fake provider fixtures | modify: cover mixed, apartment-only and neighborhood-only briefs, empty output, invalid item shapes, absence of model-generated IDs and preservation of existing category identities. Use deterministic provider bodies. |
| `backend/src/services/deep_search/feature_sample_runs/requirement_interpretation_sample_run.py` (P1 §1, §4) | modify: display the new array and count in the existing manual runner. An optional later live sample can inspect model placement; it is not part of offline regression execution. |
| Extraction spec and plan (S1, P1) | modify: describe the added apartment bucket and its boundaries; retain neutral examples, all-or-nothing validation and the existing intake/provider rules. |

BEFORE
```text
UserRequirementsInterpretation.start
├─ Build extraction instruction and strict schema
├─ One logical extraction call
│  └─ Categories, nested characteristics, flags and persona facts
├─ Validate body and stamp category IDs
└─ Assemble shared R1 state
```

AFTER
```text
UserRequirementsInterpretation.start
├─ Build instruction and schema with apartment_requirements          ◄── CHANGED
├─ One logical extraction call
│  ├─ Existing extraction fields
│  └─ Apartment descriptions and supporting quotes                   ◄── NEW
├─ Validate the expanded live response                               ◄── CHANGED
│  ├─ Missing/invalid apartment array ──► typed extraction failure   ◄── NEW
│  └─ Valid items ──► backend-owned apartment IDs                    ◄── NEW
└─ Assemble state with apartment requirements                        ◄── CHANGED
```

Behaviour change: the existing extraction call also captures physical apartment intent;
its larger prompt/output may cost more tokens, but no second apartment-extraction call is
introduced. Prompt behavior still requires representative evaluation, not only mock tests.

### A2: Compact Apartment Outlook shell and requirement list

| Artifact | Change |
|---|---|
| `frontend/src/features/r1-interpretation/components/apartment-outlook.tsx` (illustrative, new) | add: the single card, persistent placement outside the collapsible interpretation breakdown, and a narrow semantic numbered text list. No apartment chips, category labels or per-item clarification markers. |
| `frontend/src/features/r1-interpretation/components/r1-stage.tsx` (illustrative, existing) | modify: show Apartment Outlook after extraction is available and before the neighborhood research plan. Existing breakdown folding must not hide it. |
| `frontend/src/features/r1-interpretation/components/r1.css` (illustrative, existing), current `frontend/src/assets/design/theme-olive.css` (illustrative, existing) | modify / check only: supply bounded layout and overflow treatment using the current Frosted Sage tokens. Narrow desktop requirements to the compact column; preserve readable text and the existing page style. Do not repair unrelated design-document drift. |
| `frontend/src/test/r1-interpretation/apartment-outlook.test.tsx` (illustrative, new), `frontend/src/test/pages/HomePage.run.test.tsx` (illustrative, existing) | add / modify: verify placement, visibility after folding, plain numbered text, empty/loading/failure behavior, continued numbering, pagination and bounded long-content access. |

The accepted preview reference is the latest **numbered-list** design, not the earlier chip
grid. Its starting density is five items per page in a fixed content area, with the remaining
items accessible through Previous/Next. Long text wraps and remains accessible through
bounded scrolling. Mobile uses the existing proposed Requirements/Search plan switch.
Numeric IDs are not displayed as list ordinals.
Empty/error handling, semantic numbering and keyboard access are **(inferred)** usability
requirements; they must preserve the application's existing run-state behavior.

BEFORE
```text
R1Stage
├─ ExtractionBoard
│  └─ Persona, explicit requests and unclear phrases
└─ PlanResult ──► neighborhood research plan
```

AFTER
```text
R1Stage
├─ ExtractionBoard
│  └─ Persona, explicit requests and unclear phrases
├─ Apartment Outlook outside the collapsible breakdown              ◄── NEW
│  ├─ Numbered requirement text in a narrow column                  ◄── NEW
│  ├─ More items ──► Previous/Next without outer-height growth      ◄── NEW
│  └─ Empty/long content ──► explicit empty state or bounded view   ◄── NEW
└─ PlanResult ──► neighborhood research plan
```

Behaviour change: users can inspect what the apartment itself should contain without a
large vertical card or inferred apartment facts. Existing neighborhood clarification stays
in its existing UI; this does not add apartment clarification.

### A3: One target website, chosen by the user

| Artifact | Change |
|---|---|
| `frontend/src/features/r1-interpretation/components/apartment-outlook.tsx` (illustrative, new) | add: two side-by-side source options with native single-choice selection, small official logos and separate clickable URLs. Opening a link must not change the selection. |
| `frontend/src/features/apartment-search/types/targetSite.ts` (illustrative, existing) | check only: reuse the existing Apartments.com and WG-Gesucht canonical site identities rather than introduce model-created domains or another conflicting list. |
| Frontend selection state associated with the R1 run (illustrative; exact artifact unresolved, F2) | add: a user-owned selected site. An initially unset choice is proposed (inferred); default/reset/reload policy remains open under F2. It must not be silently treated as an extracted fact. |
| `frontend/public/logos/apartments-com.svg`, `frontend/public/logos/wg-gesucht.svg` (illustrative, new asset destinations) | add: application-owned verified branding with fixed dimensions and accessible labels. These paths are proposed destinations, not files already present in the application. |
| Apartment Outlook component test (illustrative, new) | add: only one site can be selected; URLs stay correct and independent; default behavior follows the explicit F2 decision. Check missing-branding fallback and keyboard/focus behavior (inferred). |

BEFORE
```text
Application routes
├─ HomePage interpretation
│  └─ No source-selection control
└─ ApartmentSearchPage /apartment_search
   └─ Existing independent website choice and task initiation
```

AFTER
```text
Application routes
├─ HomePage interpretation
│  └─ Apartment Outlook                                 ◄── NEW
│     ├─ Two known websites with logos and links        ◄── NEW
│     ├─ Choose one ──► user-owned selection state      ◄── NEW
│     └─ Open website link ──► selection is unchanged   ◄── NEW
└─ ApartmentSearchPage /apartment_search
   └─ Existing independent task initiation; no automatic handoff
```

Behaviour change: the interpretation page captures the intended source, while the actual
listing-search launch and any handoff to the separate search page remain outside this
iteration until F2 is resolved. No extension task is created by selecting a website.

### A4: Application-owned planned result details

| Artifact | Change |
|---|---|
| Apartment Outlook component and display configuration (illustrative, new) | add: the five fixed planned-result chips: Link, Pictures, Address, Apartment quality score, Neighborhood quality score. Keep their labels and capability status outside the model output. |
| `frontend/src/features/r1-interpretation/components/r1.css` (illustrative, existing) | modify: keep the result-detail area bounded, wrapping or scrolling when necessary; preserve the compact desktop layout and mobile section switch. |
| Apartment Outlook component/page tests (illustrative, new/existing) | add: all five details are reachable, no numeric result is invented and the interpretation view does not imply that listing/area assessment has already completed. |
| User-facing setup/feature documentation (illustrative) | modify: describe these as planned details. Actual collection and scoring availability must match the downstream capability status, not merely the displayed chip. |

BEFORE
```text
HomePage interpretation
└─ Neighborhood plan describes future research
```

AFTER
```text
HomePage interpretation
├─ Apartment Outlook planned results                           ◄── NEW
│  ├─ Link, Pictures and Address                               ◄── NEW
│  ├─ Apartment and Neighborhood quality scores                ◄── NEW
│  └─ Planned labels ──► no computed values or success claim   ◄── NEW
└─ Neighborhood plan describes future research
```

Behaviour change: the user sees the intended apartment-result package without treating
extraction as a listing search or an evidence-backed scoring stage.

## 4. MODIFY points

### M1: Explicit neighborhood-mapping input boundary

| Artifact | Change |
|---|---|
| `backend/src/services/deep_search/requirement_interpretation.py` (P3 §1, §3) · `_render_extracted`, `execute_taxonomy_mapping` | modify: the mapper receives the existing category, persona and ambiguity context through an explicit projection. The new apartment array remains on the shared extraction state and is not forwarded as another set of amenity candidates. |
| `backend/src/services/deep_search/feature_prompts/category_resolution_instruction.py` (P3 §1) | check only / modify if inconsistent: keep the input description and examples aligned with the projected mapping context. No new taxonomy nodes or apartment inference are requested. |
| Existing mapping fixtures and the fake-provider path in `backend/tests/services/deep_search/test_r1_pause_resume.py` (P2 §6.2; mapping-specific fixture targets illustrative) | modify: assert that apartment-only additions do not alter the structured mapping payload and that legitimate neighborhood requests keep their category IDs and characteristics. |
| `ResolvedRequirements`, inference/depth/metric renderers in `schemas.py` / `requirement_interpretation.py` (P3 §3; related downstream references illustrative) | check only: they already assemble their own context. Preserve their existing field selection and final category-plan contract; do not copy apartment furniture into those contracts. |

BEFORE
```text
execute_taxonomy_mapping
└─ _render_extracted ──► complete extracted.model_dump()
   └─ Existing extraction fields reach the mapping model
```

AFTER
```text
execute_taxonomy_mapping
└─ Mapping input projection                                  ◄── CHANGED
   ├─ Existing category/persona/ambiguity context
   └─ Apartment array stays outside the structured payload   ◄── NEW
```

Behaviour change: extending the extraction contract does not silently expand the mapping
model's structured input. This is not a promise to hide all apartment context: later R1
prompts still receive the original brief where they already did, and mixed-input behavior
must be checked. M1 prevents new array forwarding, not all semantic model variability.

### M2: Durable extraction, legacy reads and the full API response

| Artifact | Change |
|---|---|
| `backend/src/services/deep_search/r1_run_store.py` (P2 §1, §2D) · extraction adapter, `dump_step_output`, `load_step_output` | modify: store and restore the new apartment array in the existing extraction checkpoint. Known older extraction payloads without that field remain valid and expose an empty array, without recomputation or rewriting completed steps. |
| `backend/src/services/deep_search/feature_schemas/schemas.py` (P2 §1, §2B) · extraction/read contracts | modify: distinguish compatibility for stored old data from strict fresh provider output. Do not weaken the fresh response requirement just to accept an older checkpoint. |
| `backend/src/services/deep_search/r1_run_coordinator.py` (P2 §1, §2D–F) · `_view`, `_settle`, replay | check only / modify as needed: start, pause, answers, retry and restored finished/failed views carry the same extraction array. A running response that currently has no extraction remains in its existing loading state. |
| `backend/src/schemas/requirement_interpretation.py` (P2 §1) · `RunResponse` | check only: it already embeds `ExtractedRequirements`; ensure the new array survives serialization under `user_requirements_structured`. Keep response statuses and `result` unchanged. |
| `backend/src/app/api/controllers/requirement_interpretation.py` (illustrative, existing) · `_run_response` | check only: confirm response serialization preserves the field; adding a new endpoint is unnecessary. |
| `backend/tests/services/deep_search/test_r1_pause_resume.py` (P2 §6.2) | modify: new/old codec round trips, zero-call replay, pause/answer/retry parity, unchanged IDs, malformed new output rejection, unknown-version rejection, and the response assertion that currently expects exactly three extraction keys. |
| `backend/src/services/deep_search/feature_sample_runs/r1_step_persistence_sample_run.py` (P2 §6.1), persistence spec/plan (S2, P2) | modify: show how old and new extraction checkpoints appear after replay and describe the compatibility boundary. Do not turn the sample into a mandatory live regression test. |
| `r1_runs`, `r1_run_steps` JSONB schema (P2 §1), `get_finished_output` in `r1_run_store.py` (P2 artifact, later restored method) | check only: no new table/column is implied by the new JSON field. Preserve immutable checkpoints, owner filtering and the `CategoryMetricPlan` output that R2 reads. |

BEFORE
```text
R1 checkpoint and response path
├─ Save extraction ──► three-field data in the step envelope
├─ Load saved extraction ──► validate against the current model
├─ Replay ──► reuse saved steps without another model call
└─ API ──► existing structured extraction plus result
```

AFTER
```text
R1 checkpoint and response path
├─ Save extraction ──► apartment array included                   ◄── CHANGED
├─ Load known saved extraction                                    ◄── CHANGED
│  ├─ New payload ──► original apartment items and IDs            ◄── NEW
│  └─ Older payload ──► empty apartment array, no paid backfill   ◄── NEW
├─ Unknown/corrupt version ──► existing failure behavior
├─ Replay ──► reuse saved steps without another model call
└─ API ──► expanded extraction; result contract unchanged         ◄── CHANGED
```

Behaviour change: apartment intent survives the same request/restart/replay paths as persona
facts, while pre-existing runs remain readable. A blanket step/workflow-version increment
would currently make old runs fail; compatibility must be explicit, not achieved by turning
off version validation. The exact supported-envelope policy is recorded under F3.

### M3: Frontend response normalization and state delivery

| Artifact | Change |
|---|---|
| `frontend/src/features/r1-interpretation/types/r1.ts`, `types/run.ts` (illustrative, existing) | modify: describe the three-field apartment item and the new array on wire/view extraction shapes. Accept missing data from older responses without inventing requirements. |
| `frontend/src/features/r1-interpretation/utils/normalizeRun.ts` (illustrative, existing) · `normalizeExtraction` | modify: preserve the array instead of dropping it; normalize a missing legacy field to an empty list. Keep the existing status/plan validity checks. |
| `frontend/src/features/r1-interpretation/hooks/useR1Run.ts`, `frontend/src/pages/HomePage.tsx` (illustrative, existing) | check only / modify as needed: carry the extraction data to R1Stage through the existing start/restore/retry path, and clear it with the original run on reset (inferred). Requirements and selection must remain associated with their owning run/user. |
| `frontend/src/features/r1-interpretation/api/r1Api.ts` (illustrative, existing) | check only: existing start/read/answer/retry endpoints already carry the extraction response; no second apartment-extraction request is needed. |
| `frontend/src/mocks/fixtures/r1Extraction.ts` and related mock run bodies (illustrative, existing) | modify: include representative apartment requirements while retaining separate old-response fixtures to exercise compatibility. |
| `frontend/src/test/r1-interpretation/normalizeRun.test.ts`, `r1Api.test.ts`, `frontend/src/test/pages/HomePage.run.test.tsx` (illustrative, existing) | modify: assert the field survives networking/normalization, old responses stay valid, restored values match saved values and existing persona/explicit/clarification/plan views remain correct. |

BEFORE
```text
R1 API response
└─ normalizeExtraction
   ├─ Copy persona_facts
   ├─ Copy ambiguity_flags
   ├─ Copy explicit_categories
   └─ Any apartment field ──► not retained
```

AFTER
```text
R1 API response
└─ normalizeExtraction
   ├─ Copy persona_facts
   ├─ Copy ambiguity_flags
   ├─ Copy explicit_categories
   ├─ Preserve apartment items; missing legacy field becomes []   ◄── NEW
   └─ Existing run state ──► R1Stage and Apartment Outlook        ◄── CHANGED
```

Behaviour change: the new data reaches the page on both live and restored runs, while older
responses remain usable. This point carries data; A2 owns the new presentation.

## 5. REMOVE points

**None in the implemented application.** Existing extraction fields, endpoint statuses,
category ambiguity handling, research plans, R2/R3 and the extension workflow are retained.

The earlier preview's requirement chips, group headings, rich `apartment_outlook` model and
apartment clarification marker are superseded design ideas, not existing runtime features
to delete. The accepted new card excludes them. This avoids falsely reporting a production
removal or reintroducing a field the user already removed.

## 6. DECISION-GATED point

### D1: Exact source quotation versus normalized-only model input

S1/P1 intentionally preserve raw text but give the extraction call normalized text. The
normalizer performs transformations such as NFKC and whitespace/control-character cleanup;
P1 explicitly decided not to preserve character offsets. The new `source_quote` is intended
to retain the user's original supporting wording. A quote copied exactly from the model's
input is therefore not guaranteed to be an exact substring of the original raw input.

The raw-quote/provenance requirement needs an explicit representation decision. Ordinary
ASCII examples do not expose this boundary, so passing them would not settle it.

| Artifact | Change if original-input quotation is intended |
|---|---|
| `requirement_interpretation.py` · `intake_and_assemble_payload`, `execute_and_validate` (P1 §3D–F) | modify: establish which input representation grounds a quote and where an unsupported quote fails. Keep existing normalization and intake policy unless a separately approved change says otherwise. |
| `feature_schemas/schemas.py` · `PayloadRecord`, new apartment item (P1 §3B) | modify: state the provenance guarantee precisely. Do not present normalized text as a verified literal raw quotation. |
| `feature_prompts/extraction_instruction.py` (P1 §3F) | modify: align quotation instructions with the representation actually supplied to the model. |
| Existing fake-provider tests (P2 §6.2), quote-focused fixtures (illustrative) | add: Unicode/whitespace transformation cases and fabricated/mismatched quote rejection according to the chosen contract. |

AS BUILT
```text
Raw brief
└─ Intake
   ├─ Preserve raw text; no character offsets
   └─ Normalize text ──► extraction model
      └─ No apartment source_quote contract
```

IF INTENDED — exact original-input provenance
```text
Raw brief
└─ Intake
   ├─ Preserve raw text; normalization stays in place
   └─ Defined quotation-grounding boundary                       ◄── CHANGED
      ├─ Supported source quote ──► apartment item               ◄── NEW
      └─ Unsupported source quote ──► typed validation failure   ◄── NEW
```

IF INTENDED — normalized-input quotation instead
```text
Raw brief
└─ Intake
   └─ Normalize text ──► extraction model
      ├─ Quote grounds against normalized text                    ◄── NEW
      └─ Original-text provenance promise is relaxed explicitly   ◄── CHANGED
```

Behaviour change: the source field gets a verifiable meaning instead of an accidental one.
Exact quotation was not planned for in P1. This report does not select a grounding mechanism
or silently weaken the agreed provenance intent; that choice belongs before the detailed
implementation plan. D1 does not authorize an extra reasoning-model call.

## 7. Unchanged behavior

- Intake normalization, the 100-word minimum and English-language gate; no new input policy.
- Neutral, non-taxonomy few-shot vocabulary; named avoidance versus persona-only negation.
- One logical extraction call, current provider ordering and fallback/failure semantics.
- Existing category IDs, category-flag identity checks and neighborhood clarification flow.
- Shared R1 state ownership, sequential save-before-next-call and immutable completed steps.
- Authenticated owner filtering, statuses, retry claims and replay without new paid calls.
- Persona and explicit-request panels, their collapse behavior and neighborhood PlanResult.
- `r1_runs.output` remains the neighborhood category/metric plan for R2; R2/R3 are not given
  a different structural contract by this iteration.
- Separate apartment-search initiation, extension receipts, WebSocket actions and collection.
- No apartment scoring implementation, listing findings, owner outreach or automatic search.
- No requirement chips/categories, extra apartment metadata or apartment clarification UI
  in the new Apartment Outlook target.

## 8. Focused verification coverage

These are acceptance checks to plan, **not claims of executed or passing tests**. Use fake
providers and the existing R1 test harness. Reuse the frontend test areas listed above; a
new component test is illustrative until the implementation plan names its final artifact.

| Check | Expected proof | Points |
|---|---|---|
| Mixed valid-length brief | Physical features reach only the new apartment bucket; neighborhood/persona information retains its intended buckets. | A1, M1 |
| No apartment details | Fresh output explicitly contains an empty apartment array; existing persona/plan behavior stays correct. | A1, M3 |
| Apartment-only valid-length brief | Apartment items can display even with an empty neighborhood plan; no invented amenities are added to fill the page. | A1, A2, M1 |
| Invalid fresh response | Missing/ill-typed array or forbidden item fields are rejected through the existing typed failure path. | A1 |
| ID ownership | Provider output does not supply IDs; exposed IDs persist across pause, retry and reload, separately from category IDs and visible list numbering. | A1, M2 |
| Quotation fidelity | Positive and negative cases cover the D1 contract, including normalized/raw differences. | A1, D1 |
| Mapper input | The structured mapping context retains existing fields but excludes the new apartment array. | M1 |
| New/old checkpoint reads | New items round-trip; old absent-field records restore empty; unknown/corrupt versions still fail appropriately. | M2 |
| Replay and R2 parity | Restored apartment data matches the saved checkpoint; replay makes zero calls for saved steps; the R2 plan shape is unchanged. | M2 |
| API and normalization | Live and restored API bodies retain the array; older wire responses remain usable; strict key-set assertions are updated. | M2, M3 |
| Numbered-list UI | No requirement chips or group headings; readable aligned numbering continues across pages; long/empty content remains usable at narrow and desktop widths. | A2 |
| Placement and run state | Card stays outside the folded breakdown, follows the correct run and clears on reset; loading/failure states do not fabricate requirements. | A2, M3 |
| Source control | Native mutually exclusive selection, independent valid links, accessible branding and defined unset/reset behavior. | A3 |
| Planned outputs | All five details remain accessible and explicitly planned; no model-generated promises or numeric scores. | A4 |

Do not run unrelated full suites or live services by default. A representative opt-in model
sample can assess semantic prompt placement after the contract changes, because deterministic
mocked responses cannot establish real-model extraction quality. Existing suite expansion is
justified only by a shared failure or a demonstrated dependency.

## 9. Flags, document drift and unresolved boundaries

| ID | Flag / consequence |
|---|---|
| F1 | **Latest contract wins.** Earlier preview notes/data still describe rich `apartment_outlook` objects, groups, priorities and clarification proposals. Those are superseded by `apartment_requirements` items with only `id`, `description`, `source_quote`. Remove the preview-only apartment ambiguity marker in the eventual application card; keep existing neighborhood flags. |
| F2 | **Website selection default/lifetime/handoff is unspecified.** Decide the initial state, whether selection survives refresh for a run, and what later action consumes it. An unset initial choice is a proposal, not an accepted default. Until specified, do not claim durable selection, add a database column or automatically create extension/search tasks. The existing `/apartment_search` route remains independent. |
| F3 | **Compatibility is a required outcome; version policy is not yet a mechanism.** The current loader rejects any step/workflow version mismatch. Do not blanket-bump a global version or weaken every step decoder. The later plan must name the known legacy extraction envelopes accepted and preserve unknown-version failure behavior. |
| F4 | **Planned scores are not implemented scoring.** The card may explain intended output, but actual score availability and collection evidence require the relevant downstream capabilities. This iteration does not implement those capabilities. |
| F5 | **The short furnished-apartment sentence is an excerpt.** Current intake requires at least 100 words. Use it inside an otherwise valid end-to-end brief, or as a stage-level fixture. Lowering the intake threshold is not included. |
| F6 | **No silent data rerouting.** Physical fixtures belong in the new array; nearby cafés/parks remain neighborhood requests. Mixed phrases, negatives and conditional requirements need examples. Do not globally remove useful original-brief context from later prompts just to exclude the new structured array. |
| F7 | **Historical documentation is not all current.** P1 predates checkpoint persistence; P2 deferred R2 and listed `get_finished_output` as removed, while the current repository restores it and R2 consumes the output. The current source also exposes structured extraction in run views. Preserve these later behaviors; do not regress to a historical plan snapshot. |
| F8 | **Testing scope is bounded.** P1 excluded the original dedicated extraction/rubric-test subsystem, while later P2 explicitly supplies fake-provider regression tests. This report extends the latter. It does not reinstate a second-model rubric scorer, live mandatory fixture calls, raw provider-body persistence or a new test architecture. |
| F9 | **ID scope and display numbering differ.** IDs identify items within a saved run, independently of category IDs. Equal numeric values across those separate collections are harmless. List numbers follow the visible ordered requirements. No global identity, cross-run matching or re-extraction stability is claimed. |
| F10 | **UI source names are illustrative.** Existing frontend files were verified, but are not named by the old backend plans. New card/test/logo names are proposed; the detailed plan must settle them without treating them as already implemented. |

Current repository review and document comparison are the evidence for this report. No
application source, database state, environment configuration or runtime behavior was changed;
no application tests or LLM calls were executed to produce it.

## 10. Overall related flow — before and after

These final traceflows combine the component points, page placement, saved-run recovery and
the unchanged downstream boundary. They describe the resulting behavior, not an ordered
implementation checklist. The after flow is conditional on resolving D1 and F2/F3's policy
details; it does not hide an unimplemented search/score stage inside the new card.

BEFORE
```text
Authenticated renter opens /home
├─ Composer accepts the raw brief
│  └─ Existing R1 endpoint ──► R1RunCoordinator
│     ├─ Intake ──► normalized text and preserved raw input
│     ├─ Extract categories, characteristics, ambiguity and persona
│     ├─ Stamp category IDs and save extraction checkpoint
│     ├─ Resolve neighborhood categories
│     │  └─ If needed ──► ask, save answers and resume
│     ├─ Infer categories, assign depth and define metrics
│     └─ Save category metric plans ──► r1_runs.output
├─ API ──► structured extraction and final result
├─ Frontend normalizes the three existing extraction fields
├─ Interpretation view
│  ├─ User Persona
│  ├─ What you asked for
│  ├─ Not sure yet
│  └─ Neighborhood research plan
├─ Refresh/status ──► saved-step replay, without repeating saved calls
├─ Next research step ──► R2/R3 consume their existing contracts
└─ Separate /apartment_search page
   └─ Independent brief, source selection and extension initiation
```

AFTER
```text
Authenticated renter opens /home
├─ Composer accepts the raw brief
│  └─ Existing R1 endpoint ──► R1RunCoordinator
│     ├─ Intake ──► normalized text and preserved raw input
│     ├─ Extract existing fields plus apartment requirements              ◄── A1
│     │  ├─ Same logical model call; no apartment-specific extra call     ◄── A1
│     │  └─ Descriptions and quotes ──► validate, then backend IDs        ◄── A1, D1
│     ├─ Save the expanded extraction checkpoint                          ◄── M2
│     ├─ Resolve neighborhood categories through explicit input context   ◄── M1
│     │  └─ If needed ──► existing ask/answer/resume flow
│     ├─ Infer categories, assign depth and define metrics
│     └─ Save category metric plans ──► unchanged r1_runs.output
├─ API ──► expanded structured extraction; same final-result contract     ◄── M2
├─ Normalize and retain the apartment array in run state                  ◄── M3
├─ Interpretation view
│  ├─ Existing persona, explicit-request and unclear-phrase breakdown
│  ├─ Apartment Outlook, outside the breakdown's collapse region          ◄── A2
│  │  ├─ One user-selected website; known logos and independent links     ◄── A3
│  │  ├─ Narrow numbered apartment text; bounded pagination               ◄── A2
│  │  └─ Five planned result details; no computed scores                  ◄── A4
│  └─ Existing neighborhood research plan and next-step link
├─ Refresh/status ──► restore saved apartment items and the same plans    ◄── M2, M3
│  └─ Known older extraction ──► empty apartment list, no paid backfill   ◄── M2
├─ Next research step ──► R2/R3 consume their existing contracts
└─ Separate /apartment_search and extension execution remain unchanged
```
