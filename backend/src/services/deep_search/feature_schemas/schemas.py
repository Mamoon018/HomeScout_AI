from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator

from src.services.deep_search.feature_schemas.amenity_taxonomy import (
    AMENITY_TAXONOMY_NODES,
)

# The schema name the provider echoes back with the constrained body.
EXTRACTION_SCHEMA_NAME = "extracted_requirements"

# Component 2A's two constrained operations echo these schema names back with their bodies.
TAXONOMY_MAPPING_SCHEMA_NAME = "taxonomy_mapping_result"
FLAG_RESOLUTION_SCHEMA_NAME = "flag_resolution_result"

# Component 2B's constrained question-generation call echoes this schema name back.
CLARIFICATION_QUESTIONS_SCHEMA_NAME = "clarification_questions"

# Mechanism 4's constrained inference call echoes this schema name back with the body.
INFERRED_CATEGORIES_SCHEMA_NAME = "inferred_categories_schema"

# Mechanism 5's constrained depth-assignment call echoes this schema name back with the body.
DEPTH_ASSIGNMENT_SCHEMA_NAME = "depth_assignment_schema"

# Three-level information band stamped onto each remaining category by Mechanism 5.
DepthLevel = Literal["basic_profile", "operating_details", "specific_attributes"]

# Mechanism 6's constrained metric-definition call echoes this schema name back with the body.
METRIC_DEFINITION_SCHEMA_NAME = "metric_definition_schema"

# R3.M1.3's structured candidate-selection turn echoes this schema name back with the body.
WEBSITE_SELECTION_SCHEMA_NAME = "website_selection"

# Where a work item's resolved website came from (R3.M1.3). `google` = Google's websiteUri passed
# the official-URL gate; `discovered` = the discovery search + selection resolved it; `none` = no
# official site (gate declined and discovery found nothing usable).
WebsiteOrigin = Literal["google", "discovered", "none"]

# Value sets a metric may carry. `number_with_unit`, `enum`, and `date_time` map to the
# contract's number+unit, enum[fixed set], and date/time value types.
MetricValueType = Literal["number_with_unit", "boolean", "enum", "date_time"]
NullPolicy = Literal["null", "unknown"]
ResolutionTool = Literal["google_maps", "parallel_web_search", "firecrawl"]
# An LLM-defined metric names no tool. `google_maps` never applies (every value Google Maps can
# supply is a code-owned pre-defined metric), and `parallel_web_search` / `firecrawl` are both
# implied: per RC10 every LLM-defined metric carries both a web-search target and a page-fetch
# (firecrawl) target, so the tool is fixed by which target a later stage reads, not chosen.
# The two dynamic depth bands the model defines metrics for; basic_profile is fixed.
MetricBand = Literal["operating_details", "specific_attributes"]
# Whether an LLM-defined metric's value is officially confirmable (`factual`) or only
# establishable from lived customer experience (`experiential`). The single authoritative
# signal: acquisition and every downstream fork read it instead of parsing verification text.
# It also fixes the second `resolution_source` key (`scrape_target` for factual,
# `review_target` for experiential). A metric that merely looks experiential but is officially
# confirmable is `factual`.
EvidenceClass = Literal["factual", "experiential"]
# The bands a pre-defined (code-owned, Google-Maps-resolved) metric belongs to. Includes
# basic_profile, which dynamic metrics never use; excludes specific_attributes, which has no
# fixed dimensions of its own.
PredefinedBand = Literal["basic_profile", "operating_details"]

# Upper bound on surviving metrics per band per category; code drops the extras.
MAX_METRICS_PER_BAND = 4

_BASIC_PROFILE_DIMENSIONS: tuple[str, ...] = (
    "name",
    "category",
    "address",
    "website",
    "place_id",
    "coordinates",
    "travel distance per mode (walk, drive, cycle)",
    "travel duration per mode (walk, drive, cycle)",
    "transit travel distance",
    "transit travel duration",
    "google_maps_uri",
)
_OPERATING_DETAILS_DIMENSIONS: tuple[str, ...] = _BASIC_PROFILE_DIMENSIONS + (
    "opening hours",
    "contact phone",
    "rating",
    "review volume",
    "price level",
    "reviews",
)

# Fixed dimensions later stages fetch for a depth, cumulative by band. Not model output and
# not stored on the state; the metric instruction lists them as "do not propose these".
FIXED_DIMENSIONS_BY_DEPTH: dict[str, tuple[str, ...]] = {
    "basic_profile": _BASIC_PROFILE_DIMENSIONS,
    "operating_details": _OPERATING_DETAILS_DIMENSIONS,
    "specific_attributes": _OPERATING_DETAILS_DIMENSIONS,
}

# Router destination after each inspect of a fresh 2A output.
CategoryResolutionRoute = Literal["component_2b", "mechanism_3"]

# Provenance values a resolved category can carry: a confident mapping, or a nearest-node
# fallback applied only in Operation 2 once a user response exists.
Provenance = Literal["confident", "nearest_node"]


class ExtractedCategory(BaseModel):
    """One amenity category the customer stated, with the traits stated for it."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(
        description=(
            "The amenity category exactly as the customer worded it. Do not translate it "
            "into any predefined category list and do not rename it."
        )
    )
    characteristics: list[str] = Field(
        description=(
            "The qualities the customer stated for this category, in the customer's own "
            "wording. Empty list when the category was named with no qualities attached."
        )
    )
    # Assigned in code by list position after the extraction call. Excluded from the
    # provider schema so the model never emits or invents it.
    category_id: int | None = Field(
        default=None,
        description=(
            "Stable identity of this explicit category, assigned programmatically by list "
            "position when extraction is assembled. Not produced by the extraction model."
        ),
    )


class AmbiguityFlag(BaseModel):
    """One phrase that has two or more reasonable readings."""

    model_config = ConfigDict(extra="forbid")

    phrase: str = Field(
        description="The exact phrase from the input that carries the competing readings."
    )
    target: Literal["category", "characteristic", "persona"] = Field(
        description=(
            "What the ambiguous phrase is about: 'category' when the amenity category "
            "itself is unclear, 'characteristic' when a stated quality is unclear, "
            "'persona' when a situation or lifestyle statement is unclear."
        )
    )
    category: str | None = Field(
        default=None,
        description=(
            "The explicit category this flag belongs to, in the customer's own wording, "
            "when the flag is about a quality of a named category. Null when the category "
            "itself is what is ambiguous, or when the flag is about a persona fact."
        ),
    )
    characteristic: str | None = Field(
        default=None,
        description=(
            "The specific quality that is ambiguous, when the flag targets a "
            "characteristic. Null for category and persona flags."
        ),
    )
    # Stamped in the same extraction-assembly pass as ExtractedCategory.category_id.
    # Excluded from the extraction provider schema; required on every target=category flag.
    category_id: int | None = Field(
        default=None,
        description=(
            "The category_id of the backing explicit_categories entry, when this flag "
            "targets a category. Null for characteristic and persona flags."
        ),
    )


class ApartmentRequirement(BaseModel):
    """One stated home requirement, grounded in the normalized extraction input."""

    model_config = ConfigDict(extra="forbid")

    description: str = Field(
        strict=True,
        min_length=1,
        description=(
            "A concise faithful description of one stated apartment requirement; "
            "preserve negations and conditions."
        ),
    )
    source_quote: str = Field(
        strict=True,
        min_length=1,
        description=(
            "An exact supporting substring of the supplied normalized input, "
            "preserving its wording."
        ),
    )
    # Like category_id, this identity belongs to code rather than the provider.
    id: int | None = Field(default=None, strict=True, ge=1)

    @field_validator("description", "source_quote")
    @classmethod
    def reject_blank_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Requirement text must not be blank")
        return value


class ExtractedRequirements(BaseModel):
    """Neighborhood, persona and apartment intent from one extraction pass."""

    model_config = ConfigDict(extra="forbid")

    explicit_categories: list[ExtractedCategory] = Field(
        description=(
            "Categories the customer directly named or clearly referred to as wanted, "
            "preferred, needed, avoided, or considered, each with its stated "
            "characteristics nested underneath. Empty list when none were stated."
        )
    )
    ambiguity_flags: list[AmbiguityFlag] = Field(
        description=(
            "Phrases with two or more reasonable readings that would lead to different "
            "categories, characteristics, or scopes, where the input gives no confident "
            "basis to pick one. Empty list when nothing was ambiguous."
        )
    )
    persona_facts: list[str] = Field(
        description=(
            "Facts about who the customer is, their situation, and their lifestyle, "
            "including negations and conditional statements. Empty list when none were "
            "stated."
        )
    )
    apartment_requirements: list[ApartmentRequirement] = Field(
        description=(
            "Physical apartment requirements, each with a description and exact source "
            "quote. Empty list when none were stated."
        )
    )


def extraction_json_schema() -> dict:
    """Strict provider schema derived from the wire model.

    Category and apartment identities are stamped in code after the call, so they are
    stripped before the schema is closed. The provider returns ordered items without IDs.
    """
    schema = ExtractedRequirements.model_json_schema()
    _strip_programmatic_identity_fields(schema)
    _apply_strict_object_rules(schema)
    return schema


_PROGRAMMATIC_IDENTITY_FIELDS = frozenset({"category_id", "id"})


def _strip_programmatic_identity_fields(node: Any) -> None:
    """Remove fields the extraction model must not emit from a JSON-schema tree."""
    if isinstance(node, dict):
        properties = node.get("properties")
        if isinstance(properties, dict):
            for field_name in _PROGRAMMATIC_IDENTITY_FIELDS:
                properties.pop(field_name, None)
        for value in node.values():
            _strip_programmatic_identity_fields(value)
    elif isinstance(node, list):
        for value in node:
            _strip_programmatic_identity_fields(value)


def _apply_strict_object_rules(node: Any) -> None:
    """Close every object in the schema tree: no extra keys, every property required."""
    if isinstance(node, dict):
        if node.get("type") == "object":
            properties = node.get("properties", {})
            node["additionalProperties"] = False
            node["required"] = list(properties)
        for value in node.values():
            _apply_strict_object_rules(value)
    elif isinstance(node, list):
        for value in node:
            _apply_strict_object_rules(value)


class MappedCategory(BaseModel):
    """One confident Operation 1 mapping of a labeled explicit category onto a taxonomy node."""

    model_config = ConfigDict(extra="forbid")

    taxonomy_node: str = Field(
        description=(
            "The single taxonomy node this category maps to. Must be one of the nodes "
            "in the provided taxonomy exactly; do not invent, rename, or return a node "
            "outside the list."
        )
    )
    category_id: int = Field(
        description=(
            "The category_id of the explicit category being mapped, echoed from the input. "
            "Do not invent an id or copy a name; echo only the id you were handed."
        )
    )


class TaxonomyMappingResult(BaseModel):
    """Operation 1 output: confident mappings plus ids for what could not be mapped."""

    model_config = ConfigDict(extra="forbid")

    resolved_categories: list[MappedCategory] = Field(
        description=(
            "Every explicit category that maps confidently to exactly one taxonomy node. "
            "Empty list when none mapped confidently."
        )
    )
    unmapped_category_ids: list[int] = Field(
        description=(
            "The category_id of every explicit category that cannot be confidently mapped "
            "to a single taxonomy node. Empty list when every category mapped."
        )
    )


class ResolvedFlagEntry(BaseModel):
    """One Operation 2 resolution of a category flag against its paired user response."""

    model_config = ConfigDict(extra="forbid")

    taxonomy_node: str = Field(
        description=(
            "The single taxonomy node this category flag resolves to. Must be one of the "
            "nodes in the provided taxonomy exactly."
        )
    )
    category_id: int = Field(
        description=(
            "The category_id of the category flag being resolved, echoed from the input. "
            "Do not invent an id or copy a name."
        )
    )
    provenance: Provenance = Field(
        description=(
            "'confident' when the paired user response gives clear evidence for the node; "
            "'nearest_node' when the response is still insufficient and the nearest "
            "most-fitting node was chosen."
        )
    )


class FlagResolutionResult(BaseModel):
    """Operation 2 output: one resolved entry per category flag that was submitted."""

    model_config = ConfigDict(extra="forbid")

    resolved_categories: list[ResolvedFlagEntry] = Field(
        description="One resolved taxonomy entry for every {flag, response} pair submitted."
    )


class UserResponse(BaseModel):
    """One clarification answer Component 2B wrote, keyed on the state by category_id."""

    model_config = ConfigDict(extra="forbid")

    question: str = Field(description="The clarification question that was asked.")
    options: list[str] = Field(
        description="The candidate interpretations that were shown with the question."
    )
    response: str = Field(description="The customer's answer to that question.")


class ClarificationQuestion(BaseModel):
    """One generated clarification question for a single category flag."""

    model_config = ConfigDict(extra="forbid")

    category_id: int = Field(
        description=(
            "The category_id of the category flag this question is for, echoed from the "
            "input. Do not invent an id."
        )
    )
    category: str = Field(
        description="The flagged category phrase, echoed from the input for display and grounding."
    )
    question: str = Field(
        description=(
            "The clarification question that asks which amenity type the stated category "
            "maps to, not a preference or a new need."
        )
    )
    options: list[str] = Field(
        min_length=5,
        max_length=5,
        description=(
            "Exactly five candidate interpretations to show the customer. One option must "
            "be the literal 'other' so the customer can describe a different meaning."
        ),
    )

    @field_validator("options")
    @classmethod
    def options_must_include_other(cls, value: list[str]) -> list[str]:
        if value.count("other") != 1:
            raise ValueError('options must contain the literal "other" exactly once')
        return value


class ClarificationResult(BaseModel):
    """Component 2B generation output: one question per submitted category flag."""

    model_config = ConfigDict(extra="forbid")

    questions: list[ClarificationQuestion] = Field(
        description="One clarification question for every submitted category flag."
    )


class InferredCategoryEntry(BaseModel):
    """One wire proposal from the Mechanism 4 inference call."""

    model_config = ConfigDict(extra="forbid")

    taxonomy_node: str = Field(
        description=(
            "The single taxonomy node being inferred. Must be one of the nodes in the "
            "provided taxonomy exactly; do not invent, rename, or return a node outside "
            "the list."
        )
    )
    reasoning: str = Field(
        min_length=1,
        description=(
            "Which persona facts back this inference, in enough detail that a reader can "
            "see the evidence. Not a plausibility score and not a purpose-reason for the "
            "amenity."
        ),
    )


class InferredCategoriesResult(BaseModel):
    """Mechanism 4 wire body: zero to two inferred category proposals."""

    model_config = ConfigDict(extra="forbid")

    inferred_categories: list[InferredCategoryEntry] = Field(
        max_length=2,
        description=(
            "Additional taxonomy nodes inferred from persona evidence. Empty list when "
            "none are justified. At most two entries."
        ),
    )


class DepthAssignmentEntry(BaseModel):
    """One wire assignment from the Mechanism 5 depth call."""

    model_config = ConfigDict(extra="forbid")

    category_id: int = Field(
        description=(
            "The category_id of the submitted category being assigned a depth, echoed "
            "from the input. Do not invent an id."
        )
    )
    depth: DepthLevel = Field(
        description=(
            "The information band for this category: 'basic_profile', "
            "'operating_details', or 'specific_attributes'. Start at the origin floor "
            "and escalate only on a trigger."
        )
    )


class DepthAssignmentResult(BaseModel):
    """Mechanism 5 wire body: one depth assignment per submitted category."""

    model_config = ConfigDict(extra="forbid")

    assignments: list[DepthAssignmentEntry] = Field(
        description=(
            "One depth assignment for every submitted category. Length must equal the "
            "number of submitted categories. Do not invent, drop, or duplicate ids."
        )
    )


class ResolutionSourceEntry(BaseModel):
    """Wire shape of where later stages resolve one LLM-defined metric.

    Per RC10 (revised): `web_target` is always present; the second target is
    class-conditional — `scrape_target` for a factual metric, `review_target` for an
    experiential one. Exactly one secondary is non-null (enforced in code; strict provider
    schemas cannot express the conditional, so both keys are present and nullable). The tool
    is implied by the field, never chosen by the model.
    """

    model_config = ConfigDict(extra="forbid")

    web_target: str = Field(
        description=(
            "The parallel_web_search hint (both classes): names the attribute or question to "
            "resolve, in the entity's domain terms, phrased as a direction (for example "
            "'availability of a dedicated powerlifting platform at the gym'). Never a verdict "
            "to confirm, a source type (no 'reviews', 'listings', 'official site'), or bare "
            "keywords. Specific enough that the search keywords follow directly from it."
        )
    )
    scrape_target: str | None = Field(
        description=(
            "FACTUAL metrics only: the official first-party page to crawl for this metric "
            "(for example the facilities/equipment section on the official site). Must name "
            "something specific. Null for an experiential metric."
        )
    )
    review_target: str | None = Field(
        description=(
            "EXPERIENTIAL metrics only: what to look for in the pre-supplied customer-reviews "
            "block — a resolution reading hint, not a fetch target (reviews are never "
            "fetched). Null for a factual metric."
        )
    )


class MetricEntry(BaseModel):
    """One wire metric proposed for a category by the Mechanism 6 call."""

    model_config = ConfigDict(extra="forbid")

    label: str = Field(description="Human-readable metric name.")
    question: str = Field(
        description=(
            "The exact decision question this metric answers for this customer, tied to "
            "their request, a persona fact, or the category's own request or inference."
        )
    )
    value_type: MetricValueType = Field(
        description=(
            "'number_with_unit', 'boolean', 'enum', or 'date_time'. Free-form prose is "
            "not a value type."
        )
    )
    unit: str | None = Field(
        description="The unit when value_type is 'number_with_unit'. Null otherwise."
    )
    enum_values: list[str] = Field(
        description=(
            "At least two distinct members when value_type is 'enum'. Empty list otherwise."
        )
    )
    evidence_class: EvidenceClass = Field(
        description=(
            "'factual' when an official/authoritative source can confirm the value; "
            "'experiential' when only lived customer experience can. The authoritative signal "
            "that fixes the second resolution_source key (scrape_target for factual, "
            "review_target for experiential) and downstream review eligibility. A metric that "
            "merely looks experiential but is officially confirmable is 'factual'."
        )
    )
    # No description here: strict provider schemas reject any keyword beside a $ref, and
    # this field is a bare reference to ResolutionSourceEntry. The model's own docstring
    # and field descriptions carry the meaning.
    resolution_source: ResolutionSourceEntry
    verification: str = Field(
        description=(
            "The concrete evidentiary standard the evidence must meet to commit the value "
            "(what must be shown, how much/how strong). The bar only — no source-acceptability "
            "clause; source trust is derived from evidence_class."
        )
    )
    null_policy: NullPolicy = Field(
        description=(
            "What to emit if the value cannot be resolved: 'null' or 'unknown'. Never a guess."
        )
    )
    band: MetricBand = Field(
        description=(
            "The band this metric belongs to: 'operating_details' or 'specific_attributes'. "
            "Never above the category's assigned depth."
        )
    )


class CategoryMetricsEntry(BaseModel):
    """Wire metrics proposed for one submitted category."""

    model_config = ConfigDict(extra="forbid")

    category_id: int = Field(
        description=(
            "The category_id of the submitted category, echoed from the input. Do not "
            "invent an id."
        )
    )
    metrics: list[MetricEntry] = Field(
        description="The metrics for this category. Empty list when none pass the contract."
    )


class MetricDefinitionResult(BaseModel):
    """Mechanism 6 wire body: one metrics entry per submitted category."""

    model_config = ConfigDict(extra="forbid")

    categories: list[CategoryMetricsEntry] = Field(
        description=(
            "One entry for every submitted category. Do not invent, drop, or duplicate ids."
        )
    )


def taxonomy_mapping_json_schema() -> dict:
    """Strict Operation 1 schema derived from the wire model, with the taxonomy enum."""
    schema = TaxonomyMappingResult.model_json_schema()
    _apply_strict_object_rules(schema)
    _inject_taxonomy_node_enum(schema)
    return schema


def flag_resolution_json_schema() -> dict:
    """Strict Operation 2 schema derived from the wire model, with the taxonomy enum."""
    schema = FlagResolutionResult.model_json_schema()
    _apply_strict_object_rules(schema)
    _inject_taxonomy_node_enum(schema)
    return schema


def clarification_questions_json_schema() -> dict:
    """Strict 2B schema derived from the wire model. No taxonomy enum — 2B does not select a node."""
    schema = ClarificationResult.model_json_schema()
    _apply_strict_object_rules(schema)
    return schema


def inferred_categories_json_schema() -> dict:
    """Strict inference schema derived from the wire model, with the taxonomy enum and cap two."""
    schema = InferredCategoriesResult.model_json_schema()
    _apply_strict_object_rules(schema)
    _inject_taxonomy_node_enum(schema)
    return schema


def depth_assignment_json_schema() -> dict:
    """Strict depth-assignment schema derived from the wire model. No taxonomy enum."""
    schema = DepthAssignmentResult.model_json_schema()
    _apply_strict_object_rules(schema)
    return schema


def metric_definition_json_schema() -> dict:
    """Strict metric-definition schema derived from the wire model. No taxonomy enum.

    Carries closed objects, required keys, types, and closed enums only. Length, count, and
    conditional rules are checked in code because strict provider mode does not support them.
    """
    schema = MetricDefinitionResult.model_json_schema()
    _apply_strict_object_rules(schema)
    return schema


class WebsiteSelectionResult(BaseModel):
    """R3.M1.3 structured selection body: a candidate id or the `none` sentinel — never a URL.

    `selected_id` is `None` when the LLM judged that no candidate is the amenity's own first-party
    official site. A non-null value must be one of the issued candidate ids (`c1`..`cN`); R3.M1.3's
    body-level verdict check resolves it against the app's id→url map (membership is not enforced
    by the schema, so an out-of-set id is caught there, not here).
    """

    model_config = ConfigDict(extra="forbid")

    selected_id: str | None = Field(
        description="The id of the chosen candidate (its own first-party official site), or null "
        "if none of the candidates is the amenity's official site."
    )


def website_selection_json_schema() -> dict:
    """Strict selection schema derived from the wire model. No enum — the id set is runtime data."""
    schema = WebsiteSelectionResult.model_json_schema()
    _apply_strict_object_rules(schema)
    return schema


def _inject_taxonomy_node_enum(node: Any) -> None:
    """Constrain every `taxonomy_node` property to the real maintained nodes by enum."""
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "taxonomy_node" and isinstance(value, dict):
                value["enum"] = list(AMENITY_TAXONOMY_NODES)
            else:
                _inject_taxonomy_node_enum(value)
    elif isinstance(node, list):
        for value in node:
            _inject_taxonomy_node_enum(value)


@dataclass(frozen=True)
class PayloadRecord:
    """The bounded, normalized input the extraction call is made against."""

    normalized_text: str
    raw_text: str


@dataclass
class ResolvedCategory:
    """One taxonomy-mapped category carried on the ResolvedRequirements output object."""

    category_id: int
    taxonomy_node: str
    raw_name: str
    characteristics: list[str]
    provenance: Provenance
    depth: DepthLevel | None = None


@dataclass
class InferredCategory:
    """One inferred taxonomy node stored after Mechanism 4 strip and identity stamp."""

    taxonomy_node: str
    category_id: int
    reasoning: str
    depth: DepthLevel | None = None


@dataclass
class ResolutionSource:
    """Stored tool and target of one pre-defined (code-owned) metric."""

    tool: ResolutionTool
    target: str


@dataclass
class MetricResolutionSource:
    """Stored resolution targets of one LLM-defined metric (never `google_maps`).

    Per RC10 (revised): `web_target` is always present; the second target is class-conditional
    — `scrape_target` for a factual metric, `review_target` for an experiential one — and
    exactly one of the two is set. The tool is implied by the field, not stored.
    """

    web_target: str
    scrape_target: str | None = None
    review_target: str | None = None


@dataclass
class PredefinedMetric:
    """One code-owned metric resolved from Google Maps for a fixed dimension.

    Pre-defined metrics are not model output. Each names the depth band it belongs to and the
    Google Maps target a later retrieval stage reads. `label` matches the corresponding entry
    in FIXED_DIMENSIONS_BY_DEPTH for the same band.
    """

    label: str
    band: PredefinedBand
    resolution_source: ResolutionSource


# Google Maps target for each fixed dimension, keyed by the dimension label. Most targets are
# Places searchNearby field-mask tokens (see SEARCH_NEARBY_FIELD_MASK in
# src/clients/google_places.py). Travel distance/duration for walk/drive/cycle come from
# `routingSummaries` in that same searchNearby response (one call per mode). Transit is two
# separate predefined metrics (`transit travel distance`, `transit travel duration`) fetched
# from the Routes API computeRouteMatrix with travelMode TRANSIT; bus, subway, and train are
# allowed in that same call (not one call per transit mode). Predefined metrics are fetch-only;
# derived metrics are not in this
# catalog. Tool stays "google_maps" for all of these. The label is the exact string used
# in FIXED_DIMENSIONS_BY_DEPTH so the two lists cannot drift.
_BASIC_PROFILE_TARGETS: dict[str, str] = {
    "name": "places.displayName",
    "category": "places.primaryType",
    "address": "places.formattedAddress",
    "website": "places.websiteUri",
    "place_id": "places.id",
    "coordinates": "places.location",
    "travel distance per mode (walk, drive, cycle)": (
        "routingSummaries.legs.distanceMeters via searchNearby for walk/drive/cycle "
        "(one call per mode)"
    ),
    "travel duration per mode (walk, drive, cycle)": (
        "routingSummaries.legs.duration via searchNearby for walk/drive/cycle "
        "(one call per mode)"
    ),
    "transit travel distance": (
        "Routes API computeRouteMatrix distanceMeters, travelMode TRANSIT "
        "(bus, subway, train allowed in the same call)"
    ),
    "transit travel duration": (
        "Routes API computeRouteMatrix duration, travelMode TRANSIT "
        "(bus, subway, train allowed in the same call)"
    ),
    "google_maps_uri": "places.googleMapsUri",
}
_OPERATING_DETAILS_TARGETS: dict[str, str] = {
    "opening hours": "places.regularOpeningHours",
    "contact phone": "places.internationalPhoneNumber",
    "rating": "places.rating",
    "review volume": "places.userRatingCount",
    "price level": "places.priceLevel",
    "reviews": "places.reviews",
}

# Dimensions that operating_details adds on top of basic_profile, in order.
_OPERATING_DETAILS_ONLY_DIMENSIONS: tuple[str, ...] = _OPERATING_DETAILS_DIMENSIONS[
    len(_BASIC_PROFILE_DIMENSIONS) :
]

_BASIC_PROFILE_PREDEFINED: tuple[PredefinedMetric, ...] = tuple(
    PredefinedMetric(
        label=dimension,
        band="basic_profile",
        resolution_source=ResolutionSource(
            tool="google_maps", target=_BASIC_PROFILE_TARGETS[dimension]
        ),
    )
    for dimension in _BASIC_PROFILE_DIMENSIONS
)
_OPERATING_DETAILS_PREDEFINED: tuple[PredefinedMetric, ...] = _BASIC_PROFILE_PREDEFINED + tuple(
    PredefinedMetric(
        label=dimension,
        band="operating_details",
        resolution_source=ResolutionSource(
            tool="google_maps", target=_OPERATING_DETAILS_TARGETS[dimension]
        ),
    )
    for dimension in _OPERATING_DETAILS_ONLY_DIMENSIONS
)

# Pre-defined metrics later stages resolve from Google Maps for a depth, cumulative by band and
# parallel to FIXED_DIMENSIONS_BY_DEPTH. basic_profile carries the basic set; operating_details
# and specific_attributes both carry the basic set plus the operating set.
PREDEFINED_METRICS_BY_DEPTH: dict[str, tuple[PredefinedMetric, ...]] = {
    "basic_profile": _BASIC_PROFILE_PREDEFINED,
    "operating_details": _OPERATING_DETAILS_PREDEFINED,
    "specific_attributes": _OPERATING_DETAILS_PREDEFINED,
}


@dataclass
class MetricSpec:
    """One stored metric that passed the contract rules."""

    label: str
    question: str
    value_type: MetricValueType
    unit: str | None
    enum_values: list[str]
    evidence_class: EvidenceClass
    resolution_source: MetricResolutionSource
    verification: str
    null_policy: NullPolicy
    band: MetricBand


@dataclass
class CategoryMetricSet:
    """Metrics for one category, written by Mechanism 6 and keyed by category_id.

    `metrics` is None for a basic_profile category (no dynamic metrics are defined at that
    depth) and a list, possibly empty, for an eligible category.
    """

    category_id: int
    taxonomy_node: str
    metrics: list[MetricSpec] | None


@dataclass
class CategoryMetricPlan:
    """Compiled metric picture for one category, keyed by category_id.

    Holds the pre-defined metrics (code-owned, resolved from Google Maps) and the LLM-defined
    metrics (resolved from Parallel web search and Firecrawl, in either band; never Google
    Maps) side by side but separate, so a later retrieval stage fetches each subset through
    its own tools. `specific_metrics` is the
    surviving set from the matching CategoryMetricSet, and is an empty list for a basic_profile
    category. `depth` is carried so retrieval does not look the category back up.
    """

    category_id: int
    taxonomy_node: str
    depth: DepthLevel
    predefined_metrics: list[PredefinedMetric]
    specific_metrics: list[MetricSpec]


@dataclass
class ResolvedRequirements:
    """Component 2A's output object; Operation 2 appends resolved categories in place."""

    payload: PayloadRecord
    resolved_explicit_categories: list[ResolvedCategory]
    ambiguity_flags: list[AmbiguityFlag]
    persona_facts: list[str]


@dataclass
class RequirementInterpretationState:
    """Mutable handoff object later mechanisms read and write across the responsibility."""

    payload: PayloadRecord
    extracted: ExtractedRequirements
    user_responses: dict[int, UserResponse] = field(default_factory=dict)
    resolved: ResolvedRequirements | None = None
    category_resolution_passes: int = 0
    inferred_categories: list[InferredCategory] = field(default_factory=list)
    category_metrics: list[CategoryMetricSet] = field(default_factory=list)
    category_metric_plans: list[CategoryMetricPlan] = field(default_factory=list)
    # The 2B questions generated at the pause, kept so a later request can match answers to
    # them. Empty when the run never paused.
    clarification_questions: list[ClarificationQuestion] = field(default_factory=list)


# ---------------------------------------------------------------------------------
# Responsibility 1 over HTTP — run and step-checkpoint contracts (R1 Step Persistence).
# ---------------------------------------------------------------------------------

# The one status a run reports. `running` is set while a request works on the run.
R1RunStatus = Literal["running", "needs_answers", "finished", "failed"]

# The 8 non-reproducible steps of R1, in run order. Each one is one `r1_run_steps` row.
R1StepId = Literal[
    "extraction",
    "taxonomy_mapping",
    "clarification_questions",
    "clarification_answers",
    "flag_resolution",
    "category_inference",
    "depth_assignment",
    "metric_definition",
]
R1_STEP_ORDER: tuple[R1StepId, ...] = (
    "extraction",
    "taxonomy_mapping",
    "clarification_questions",
    "clarification_answers",
    "flag_resolution",
    "category_inference",
    "depth_assignment",
    "metric_definition",
)

# A step row's status. `started` only exists while a retry works on its claimed step.
R1StepStatus = Literal["started", "completed", "failed"]


class ClarificationAnswer(BaseModel):
    """One raw answer to a stored clarification question, from the web page or the terminal.

    `option` is the 1-based number of the chosen option. When the chosen option is the literal
    "other", `description` carries the customer's own meaning; otherwise it must be absent.
    """

    model_config = ConfigDict(extra="forbid")

    category_id: int = Field(description="The category_id of the question being answered.")
    option: int = Field(ge=1, le=5, description="The chosen option number (1-5).")
    description: str | None = Field(
        default=None,
        description="The customer's description, required only when 'other' is chosen.",
    )


@dataclass(frozen=True)
class R1StartOutcome:
    """What `start` returns: whether R1 paused for answers or finished, plus the state."""

    status: Literal["needs_answers", "finished"]
    state: RequirementInterpretationState


# The validated result one step saves: an `execute_*` result, or the customer's raw answers.
StepResult = (
    ExtractedRequirements
    | TaxonomyMappingResult
    | ClarificationResult
    | list[ClarificationAnswer]
    | FlagResolutionResult
    | InferredCategoriesResult
    | DepthAssignmentResult
    | MetricDefinitionResult
)


@dataclass(frozen=True)
class R1StepRecord:
    """One `r1_run_steps` row, decoded. `output` is set only when the step is completed."""

    step_id: R1StepId
    status: R1StepStatus
    output: Any = None
    error_type: str | None = None
    error_message: str | None = None
    retryable: bool | None = None


@dataclass(frozen=True)
class R1RunRecord:
    """One `r1_runs` row and all its step rows, as the coordinator reads them."""

    run_id: str
    user_id: str
    status: R1RunStatus
    raw_input: str
    attempts: int
    updated_at: str
    steps: dict[R1StepId, R1StepRecord] = field(default_factory=dict)

    @property
    def completed(self) -> dict[R1StepId, Any]:
        """The saved result of every completed step, keyed by step."""
        return {
            step_id: step.output
            for step_id, step in self.steps.items()
            if step.status == "completed"
        }

    @property
    def failed_step(self) -> R1StepRecord | None:
        """The step that failed, when one did."""
        return next((step for step in self.steps.values() if step.status == "failed"), None)


@dataclass
class R1StepCheckpoints:
    """What R1 sees of one run's saved steps during one request.

    `completed` holds the saved result of each completed step; a step found here is returned
    without an LLM call. With `allow_calls` False, reaching an unsaved step raises instead of
    calling (used to rebuild a paused or finished run). `claimed_step` is the failed step a retry
    claimed, so its save updates the existing row. `in_flight` names the step being called, so a
    failure can be recorded against it. `on_completed` saves a new result; None saves nothing.
    """

    completed: dict[R1StepId, Any] = field(default_factory=dict)
    allow_calls: bool = True
    claimed_step: R1StepId | None = None
    in_flight: R1StepId | None = None
    on_completed: Callable[[R1StepId, Any], Awaitable[None]] | None = None


@dataclass(frozen=True)
class R1RunView:
    """What the page needs for one run: questions while paused, the result once finished.

    `user_requirements_structured` is the extraction step's output, set whenever that step is
    saved (paused, finished, or failed after it). It is what extraction found, so its ambiguity
    flags stay as extracted after the customer answers; the resolved categories are in `result`.
    """

    run_id: str
    status: R1RunStatus
    user_requirements_structured: ExtractedRequirements | None = None
    questions: list[ClarificationQuestion] | None = None
    result: list[CategoryMetricPlan] | None = None
    retryable: bool | None = None


# ---------------------------------------------------------------------------------
# Responsibility 2 — Mechanism 1, Component M1.1 (Place Discovery) contracts.
# ---------------------------------------------------------------------------------

# Locked M1.1 caps. Configurable later; kept as module constants like MIN_INPUT_WORD_COUNT.
DISCOVERY_MAX_RESULTS = 10
DEFAULT_RADIUS_KM = 2.0


@dataclass(frozen=True)
class GeoPoint:
    """The listing origin the neighborhood radius is measured from."""

    latitude: float
    longitude: float


@dataclass(frozen=True)
class DiscoveryRequest:
    """One validated, no-routing searchNearby call spec for a single category."""

    category_id: int
    primary_type: str
    latitude: float
    longitude: float
    radius_meters: float
    field_mask: str
    max_result_count: int


@dataclass(frozen=True)
class CanonicalPlace:
    """One deduplicated place; `place` holds the returned fields with no unit conversion."""

    place_id: str
    place: dict


# ---------------------------------------------------------------------------------
# Responsibility 2 — Mechanism 1, Component M1.2 (Accessibility Enrichment) contracts.
# ---------------------------------------------------------------------------------

# The three non-transit modes M1.2.a re-searches, in fixed order. Each maps to a Places
# TravelMode at the client boundary (walk→WALK, drive→DRIVE, cycle→BICYCLE).
TravelModeName = Literal["walk", "drive", "cycle"]
ROUTING_MODES: tuple[TravelModeName, ...] = ("walk", "drive", "cycle")

# computeRouteMatrix with one origin allows up to 100 origin-by-destination elements for
# TRANSIT, so destinations are split into batches of at most this many. Configurable later.
TRANSIT_MATRIX_MAX_DESTINATIONS = 100


@dataclass(frozen=True)
class RouteLeg:
    """One non-transit mode leg for a place, in raw units (M1.3 converts to km/minutes)."""

    distance_m: int
    duration_s: int


@dataclass(frozen=True)
class TransitLeg:
    """One transit leg for a place, in raw units. `used_fallback` set when fallbackInfo was present."""

    distance_m: int
    duration_s: int
    used_fallback: bool


@dataclass(frozen=True)
class EnrichmentBundle:
    """One place's accessibility, keyed by the deduplicated union of place_ids across categories.

    `routing` carries every mode in ROUTING_MODES, each a RouteLeg or None when that mode returned
    no leg. `transit` is a TransitLeg or None when no route was returned. A None leg is a nullable
    value the caller must narrow before reading distance_m/duration_s; the reason for absence is
    not stored here — M1.3 derives it from the record's depth. Units stay raw; conversion happens
    in M1.3.
    """

    place_id: str
    routing: dict[str, RouteLeg | None]
    transit: TransitLeg | None


# ---------------------------------------------------------------------------------
# Responsibility 2 — Mechanism 1, Component M1.3 (Deterministic Result Attachment) contracts.
# ---------------------------------------------------------------------------------

# Version tag for the combined AmenityMetricsSet shape (built by Mechanism 3 C3.2.5). Stamped
# once on that envelope, never per record. M1.3's PredefinedMetricsRecord carries no version.
AMENITY_METRICS_CONTRACT_VERSION = "1.0"


@dataclass(frozen=True)
class RouteView:
    """One non-transit mode leg converted to output units (km, minutes)."""

    distance_km: float
    duration_min: float


@dataclass(frozen=True)
class TransitView:
    """One transit leg converted to output units; `used_fallback` carried through from M1.2."""

    distance_km: float
    duration_min: float
    used_fallback: bool


@dataclass(frozen=True)
class PredefinedMetricsRecord:
    """One amenity per category: the M1.3 join of profile + accessibility, keyed (category_id, place_id).

    Renamed from `AmenityRecord` (fields unchanged). It is the M1.3 output, held in
    `state.predefined_records`; Mechanism 3 C3.2.5 later pairs it with a `SpecificMetricsRecord`.

    Every profile field is nullable: a missing value is None (M1.1/M1.2 returned nothing for it),
    and the reason (not requested at this depth vs. requested-but-not-returned) is derived on read
    from `depth`, not stored per field. `routing` carries every ROUTING_MODES key, each a RouteView
    or None; `transit` is a TransitView or None. No contract_version here — it lives on the
    combined AmenityMetricsSet envelope built by C3.2.5.
    """

    category_id: int
    taxonomy_node: str
    depth: DepthLevel
    place_id: str
    name: str | None
    category: str | None
    address: str | None
    website: str | None
    google_maps_uri: str | None
    coordinates: GeoPoint | None
    opening_hours: dict | None
    contact_phone: str | None
    rating: float | None
    review_volume: int | None
    # The Places `PriceLevel` enum value as `Place.to_dict` returns it (an int). The annotation
    # was `str | None`; the value never changed, and the R2 state codec needs the true type.
    price_level: int | None
    reviews: list | None
    routing: dict[str, RouteView | None]
    transit: TransitView | None


# ---------------------------------------------------------------------------------
# Mechanism 3 C3.2.5 record contracts. Defined here (the shared schemas module) as the
# M1.3/state prerequisite; the logic that populates them lives in Mechanism 3 (not built yet).
# ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class EvidenceItem:
    """One piece of evidence behind a resolved value (C3.2.4)."""

    source: Literal["web", "scrape", "google_reviews"]
    url: str | None
    quote: str
    retrieved_at: str


@dataclass(frozen=True)
class ResolvedMetric:
    """One LLM-defined metric after resolution (C3.2.5), keyed by `label` within its category."""

    label: str
    status: Literal["resolved", "unresolved"]
    value: float | bool | str | None
    unit: str | None
    support: Literal["both_sources", "single_source"] | None
    evidence: tuple[EvidenceItem, ...]
    as_of: str | None
    unresolved_reason: str | None


@dataclass(frozen=True)
class SpecificMetricsRecord:
    """The Mechanism 3 output, one per eligible amenity, keyed (category_id, place_id).

    Shares identity fields with `PredefinedMetricsRecord` so C3.2.5 can pair them. Carries no
    contract_version. Held in `state.specific_records`.
    """

    category_id: int
    taxonomy_node: str
    depth: DepthLevel
    place_id: str
    specific_metrics: dict[str, ResolvedMetric]


@dataclass(frozen=True)
class AmenityMetricsRecord:
    """C3.2.5 pairing of the two record halves for one (category_id, place_id).

    `specific` is None when the category has no `specific_metrics` (not applicable).
    """

    predefined: PredefinedMetricsRecord
    specific: SpecificMetricsRecord | None


@dataclass(frozen=True)
class AmenityMetricsSet:
    """The combined, versioned envelope built by C3.2.5: one contract_version plus the records.

    Replaces the removed `AmenityRecordSet`. Written to `state.amenity_records`, None until
    C3.2.5 runs. `records` is keyed category_id then place_id, mirroring `discovered_places`.
    """

    contract_version: str
    records: dict[int, dict[str, AmenityMetricsRecord]]


# ---------------------------------------------------------------------------------
# Responsibility 3 — Mechanism R3.M1.3 (Website-URL discovery) contracts.
# The three stores are keyed by a (category_id, place_id) tuple (the spec's keying for
# discovery), which differs from the nested category_id→place_id dicts above on purpose.
# ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class WebsiteSearchResult:
    """One work item's resolved website verdict (R3.M1.3) — the Step-4 handoff.

    `website_url` is the official first-party site (from Google via the gate, or discovered by the
    search + selection) or `None` when no official site was confirmed. `website_origin` records
    which path produced it. This is the whole verdict; nothing raw-result-derived is carried here
    (the indexed candidates live in `DiscoverySearchRecord`).
    """

    website_url: str | None
    website_origin: WebsiteOrigin


@dataclass(frozen=True)
class DiscoveryCandidate:
    """One indexed Stage-1 search hit under an opaque id (`c1`..`cN`), selection-only.

    The LLM is shown the `id` (+ `title`/`text` for judgment) and resolves a `selected_id` to a
    real URL via the app's id→url map, so a hallucinated host is impossible by construction.
    """

    id: str
    url: str
    title: str | None
    text: str


@dataclass(frozen=True)
class DiscoverySearchRecord:
    """Stage-1 telemetry for one declined work item that searched (eval, not correctness).

    Persisted to `state.discovery_search_results` so web-search quality can be audited offline;
    kept separate from the clean verdict in `website_search_results`.
    """

    objective: str
    search_queries: tuple[str, ...]
    candidates: tuple[DiscoveryCandidate, ...]
    selected_id: str | None
    resolved_url: str | None
    retrieved_at: str


@dataclass(frozen=True)
class OfficialGateRecord:
    """Stage-0 gate telemetry for EVERY work item (both verdicts), for offline audit/tuning.

    Persisted to `state.official_gate_results`. Fields that do not apply to a `reason_code` (for
    example `sld`/`compact_sld` when `presence_empty` or `no_registrable_domain`) are `None`.
    `reason_code` ∈ {presence_empty, no_registrable_domain, denylist_hit, sld_match, sld_no_match}.
    No `retrieved_at` — this is decision telemetry, not time-sensitive.
    """

    name: str | None
    website: str | None
    host: str | None
    registered_domain: str | None
    sld: str | None
    suffix: str | None
    compact_name: str | None
    compact_sld: str | None
    verdict: Literal["official", "discovery"]
    reason_code: str


# ---------------------------------------------------------------------------------
# R3.M1.4 step 1 (Phase-1 Loop) contracts. Phase 1 fills one `Phase1Result` per amenity; R3.M2.2
# carries it on the pipeline's `AmenityResolutionRecord` (see below).
# ---------------------------------------------------------------------------------

# Where one evidence item came from. Phase 1 writes `web`; phase 2 adds `scrape`; R3.M2 adds the
# amenity-level `google_reviews` item.
EvidenceSourceKind = Literal["web", "scrape", "google_reviews"]
# A metric's phase-1 state. `not_searched` = no call was ever attributed to it (coverage); `ok` /
# `empty` are terminal clean outcomes; `failed` = the last attempt failed or was rejected.
MetricSearchStatus = Literal["not_searched", "ok", "empty", "failed"]
AmenityPipelineOutcome = Literal["completed", "resolution_call_failed", "pipeline_error"]


@dataclass
class MetricEvidenceItem:
    """One distinct finding in `metrics_source_content`.

    Identity is `(source_kind, url, shaped_text)`. `evidence_id` is assigned when the item is first
    recorded and kept when a later identical finding merges in; only `metric_labels` grows.
    `shaped_text` is exactly the text the LLM saw in the tool message (R3.M2.4 checks quotes on it).
    """

    evidence_id: str
    source_kind: EvidenceSourceKind
    url: str | None
    shaped_text: str
    retrieved_at: str
    metric_labels: set[str]


@dataclass
class MetricsSourceContent:
    """The amenity-scoped normalized evidence set (R3.M1.4 `metrics_source_content` shape).

    A flat list of items; identical findings are stored once with their labels unioned, while the
    same URL with different text stays a distinct item. Maps one-to-one to the evidence /
    evidence_metric tables. Owned by one amenity pipeline, never shared.
    """

    items: list[MetricEvidenceItem] = field(default_factory=list)
    _index: dict[tuple[str, str | None, str], MetricEvidenceItem] = field(
        default_factory=dict, repr=False
    )

    def record(
        self,
        source_kind: EvidenceSourceKind,
        url: str | None,
        shaped_text: str,
        retrieved_at: str,
        metric_label: str | None,
    ) -> MetricEvidenceItem:
        """Add a new item, or merge `metric_label` into the item with the same identity triple."""
        key = (source_kind, url, shaped_text)
        item = self._index.get(key)
        if item is None:
            item = MetricEvidenceItem(
                evidence_id=str(uuid4()),
                source_kind=source_kind,
                url=url,
                shaped_text=shaped_text,
                retrieved_at=retrieved_at,
                metric_labels=set(),
            )
            self._index[key] = item
            self.items.append(item)
        if metric_label is not None:
            item.metric_labels.add(metric_label)
        return item

    def items_for(self, metric_label: str) -> tuple[MetricEvidenceItem, ...]:
        """One metric's evidence bucket: the items whose `metric_labels` contain the label."""
        return tuple(item for item in self.items if metric_label in item.metric_labels)


@dataclass
class MetricSearchOutcome:
    """One metric's phase-1 budget row, owned by the app (the LLM never counts attempts).

    `attempts_used` counts executed searches AND guard-rejected attempts (max 2: one search plus one
    retry). `failure_kind` is the gateway kind (`timeout`, `transport`, ...) or `rejected` for a
    guard rejection; `None` unless `status == "failed"`. `empty` vs `failed` is kept for R3.M2.
    """

    label: str
    status: MetricSearchStatus = "not_searched"
    attempts_used: int = 0
    failure_kind: str | None = None


@dataclass
class Phase1Result:
    """Phase-1 handoff for one amenity: the shared conversation plus its evidence and ledger.

    `messages` is the amenity's single provider-neutral message list; triage and phase 2 continue it.
    `uncovered_labels` are metrics no phase-1 call was attributed to (forced unresolved later).
    """

    messages: list[dict]
    metrics_source_content: MetricsSourceContent
    metric_outcomes: dict[str, MetricSearchOutcome]
    uncovered_labels: tuple[str, ...]
    turns_run: int


# ---------------------------------------------------------------------------------
# R3.M2.1 (Resolution) wire contract. One static strict schema for the resolution turn; per-metric
# enum / unit / value_type conformance of `final_value` is a code check in R3.M2.3, not schema.
# ---------------------------------------------------------------------------------

# The resolution call echoes this schema name back with the body.
RESOLUTION_SCHEMA_NAME = "metric_resolution"

# How the two source kinds behind a value relate. `none` = only one source kind is present (no
# cross-source relationship), NOT "no value"; it is read together with `basis`.
ResolutionRelation = Literal["agree", "refined_by_scrape", "conflict", "none"]
# What a value rests on. `web_and_reviews` = an experiential value resting on web evidence and the
# Google-reviews block (relation is then `agree` or `conflict`); `none` = no value.
ResolutionBasis = Literal["web", "scrape", "web_and_reviews", "google_reviews", "none"]


class ResolutionEvidenceEntry(BaseModel):
    """One quote the LLM cites for a resolved value."""

    model_config = ConfigDict(extra="forbid")

    source: EvidenceSourceKind = Field(
        description="The kind of the evidence item quoted: 'web', 'scrape', or 'google_reviews'."
    )
    url: str | None = Field(
        description="The quoted item's url, copied from the input. Null for 'google_reviews'."
    )
    quote: str = Field(
        description=(
            "Text copied character-for-character from that one evidence item's text. Never "
            "paraphrased, shortened with ellipses, or joined across items."
        )
    )


class MetricResolutionEntry(BaseModel):
    """One metric's resolution. Fields are in decision order: sources first, then the verdict."""

    model_config = ConfigDict(extra="forbid")

    metric_label: str = Field(description="The submitted metric label, copied verbatim.")
    web_value: str | None = Field(
        description=(
            "One short phrase: the answer the allowed web evidence gives, in the metric's own "
            "terms (for a split: 'split: busy (2 sites), quiet (1)'). Null if no allowed web "
            "evidence answers. Never a summary or a pasted excerpt."
        )
    )
    scrape_value: str | None = Field(
        description=(
            "One short phrase: the answer scraped official pages give. Null when there is no "
            "scrape evidence."
        )
    )
    reviews_value: str | None = Field(
        description=(
            "One short phrase: the answer the Google-reviews block gives. Always null for a "
            "factual metric and when no reviews are supplied."
        )
    )
    relation: ResolutionRelation = Field(
        description=(
            "How the two source kinds behind the value relate: 'agree', 'conflict', "
            "'refined_by_scrape', or 'none' (only one source kind present; not 'no value')."
        )
    )
    verification_met: bool = Field(
        description="True only when the allowed evidence meets the metric's verification bar."
    )
    # Union order keeps JSON types: `true` stays bool, `22.5` stays float, `"busy"` stays str.
    final_value: str | float | bool | None = Field(
        description=(
            "The resolved value in the metric's value_type: a plain number in the metric's unit, "
            "true/false, one enum member spelled exactly, or an ISO-8601 string. Null when "
            "verification_met is false."
        )
    )
    opinion_mixed: bool = Field(
        description=(
            "True when the value was chosen between disagreeing sources (experiential sources, "
            "or factual sources of the same tier). False when unresolved."
        )
    )
    basis: ResolutionBasis = Field(
        description=(
            "What the value rests on: 'web', 'scrape', 'web_and_reviews', 'google_reviews', or "
            "'none' when there is no value."
        )
    )
    evidence: list[ResolutionEvidenceEntry] = Field(
        description=(
            "Verbatim quotes backing the value, from both sides when opinion_mixed is true. "
            "Empty when verification_met is false."
        )
    )


class MetricResolutionResult(BaseModel):
    """R3.M2 resolution wire body: one entry per submitted metric label."""

    model_config = ConfigDict(extra="forbid")

    metrics: list[MetricResolutionEntry] = Field(
        description=(
            "Exactly one entry for every submitted metric label. Do not invent, drop, or repeat "
            "labels."
        )
    )


def resolution_json_schema() -> dict:
    """Strict resolution schema derived from the wire model. Static: no per-amenity data.

    Carries closed objects, required keys, types, and closed enums only. Value conformance per
    metric (enum membership, unit, value_type) is checked in code (R3.M2.3).
    """
    schema = MetricResolutionResult.model_json_schema()
    _apply_strict_object_rules(schema)
    return schema


# ---------------------------------------------------------------------------------
# R3.M2.2 (Run the resolution turn and validate the body) contracts.
# ---------------------------------------------------------------------------------

# The closed set of reasons a specific metric ends unresolved (spec R3.M2.5). R3.M2.2 writes
# `no_evidence`, `resolution_call_failed` and `resolution_body_invalid`; R3.M2.3 / R3.M2.4 add
# the others.
UnresolvedReason = Literal[
    "no_evidence",
    "verification_unmet",
    "type_violation",
    "enum_violation",
    "quote_unverified",
    "basis_inconsistent",
    "resolution_call_failed",
    "resolution_body_invalid",
]


@dataclass(frozen=True)
class AmenityResolutionRecord:
    """One amenity pipeline's output after R3.M2.2 (temporary, until R3.M2.4 builds records).

    Every submitted label is in exactly one of `kept` (a correctly returned entry, passed on to
    R3.M2.3) or `unresolved` (with its reason), on every outcome. `phase1` is None when the
    amenity's evidence was discarded (a phase-1 or first-resolution-call provider failure, or a
    `pipeline_error`); otherwise its `metrics_source_content` holds the web items plus the
    `google_reviews` item R3.M2.4 checks quotes against. `resolution_calls` is 0, 1 or 2.
    `failed_stage` / `failed_cause` are set only for `resolution_call_failed`.
    """

    category_id: int
    place_id: str
    outcome: AmenityPipelineOutcome
    kept: dict[str, MetricResolutionEntry]
    unresolved: dict[str, UnresolvedReason]
    phase1: Phase1Result | None
    resolution_calls: int = 0
    failed_stage: str | None = None
    failed_cause: str | None = None


@dataclass
class AmenitySearchState:
    """Responsibility 2 (R2) state: its inputs and its own outputs only (R2-C1).

    M1.1 writes `discovered_places`, M1.2 writes `enrichment`, M1.3 writes `predefined_records`.
    `discovered_places` is keyed category_id then place_id, so dedup is within a category
    only (a place matching two categories is one record per category). `enrichment` is keyed by
    the deduplicated union of place_ids across categories (routing/transit from a fixed origin do
    not vary by category). `radius_km` defaults to DEFAULT_RADIUS_KM.

    `predefined_records` is the M1.3 output: a plain nested dict (no envelope, no version) keyed
    category_id then place_id, None-free (an empty dict until M1.3 runs). R3's fields live in
    `SpecificMetricResolutionState`; R3 receives `AmenitySearchOutput`.
    """

    origin: GeoPoint
    radius_km: float
    category_metric_plans: list[CategoryMetricPlan]
    discovered_places: dict[int, dict[str, CanonicalPlace]] = field(default_factory=dict)
    enrichment: dict[str, EnrichmentBundle] = field(default_factory=dict)
    predefined_records: dict[int, dict[str, PredefinedMetricsRecord]] = field(
        default_factory=dict
    )


@dataclass(frozen=True)
class AmenitySearchOutput:
    """The R2 → R3 handoff (R2-C1): exactly what R3 reads. `enrichment` is not handed over."""

    category_metric_plans: list[CategoryMetricPlan]
    discovered_places: dict[int, dict[str, CanonicalPlace]]
    predefined_records: dict[int, dict[str, PredefinedMetricsRecord]]


@dataclass
class SpecificMetricResolutionState:
    """Responsibility 3 (R3) state: R2's handoff fields plus R3's own outputs (R3-C1).

    The inputs are copied from `AmenitySearchOutput` at R3 start. The output fields moved here
    unchanged from the old shared state, with the same names, types and defaults.
    `specific_records` is the Mechanism 3 output, same keying as `predefined_records`, populated
    by C3.2.5. `amenity_records` holds the combined, versioned `AmenityMetricsSet`, None until
    C3.2.5 runs.
    """

    category_metric_plans: list[CategoryMetricPlan]
    discovered_places: dict[int, dict[str, CanonicalPlace]] = field(default_factory=dict)
    predefined_records: dict[int, dict[str, PredefinedMetricsRecord]] = field(
        default_factory=dict
    )
    specific_records: dict[int, dict[str, SpecificMetricsRecord]] = field(default_factory=dict)
    amenity_records: AmenityMetricsSet | None = None
    # R3.M1.3 discovery stores, keyed (category_id, place_id). `website_search_results` is the
    # Step-4 handoff (one entry per work item, RC8); `discovery_search_results` is Stage-1 eval
    # telemetry (only the declined subset that searched); `official_gate_results` is Stage-0 eval
    # telemetry (every work item). All three are empty until R3.M1.3 runs.
    website_search_results: dict[tuple[int, str], WebsiteSearchResult] = field(
        default_factory=dict
    )
    discovery_search_results: dict[tuple[int, str], DiscoverySearchRecord] = field(
        default_factory=dict
    )
    official_gate_results: dict[tuple[int, str], OfficialGateRecord] = field(
        default_factory=dict
    )
    # R3.M2.2, TEMPORARY: one `AmenityResolutionRecord` per work item, written once after the
    # STEP 4 barrier. R3.M2.4 / R3.M2.5 take over this output (`specific_records`) when built.
    resolution_results: dict[tuple[int, str], AmenityResolutionRecord] = field(
        default_factory=dict
    )


# ---------------------------------------------------------------------------------
# Responsibility 2 over HTTP — run and step-record contracts (R2-C2, R2-C4, R2-C6).
# ---------------------------------------------------------------------------------

# The run status the page reads. `running` covers a live task and a crashed, not-yet-stale run.
R2RunStatus = Literal["running", "finished", "failed"]

# R2's step plan, in run order (R2-C2). Only `discovery` is checkpointed on `r2_runs`.
R2StepName = Literal["discovery", "enrichment", "attachment"]

# The two non-reproducible steps that get an `r2_run_steps` row (attachment is pure).
R2StepId = Literal["discovery", "enrichment"]

# A step row's status. `started` only exists while a retry works on its claimed step.
R2StepStatus = Literal["started", "completed", "failed"]


@dataclass(frozen=True)
class R2StepRecord:
    """One `r2_run_steps` row, as the coordinator reads it (outputs are not loaded)."""

    step_id: R2StepId
    status: R2StepStatus
    error_type: str | None = None
    retryable: bool | None = None


@dataclass(frozen=True)
class R2RunRecord:
    """One `r2_runs` row with its step rows, decoded. `output` is set only when finished."""

    run_id: str
    user_id: str
    r1_run_id: str
    status: R2RunStatus
    state: AmenitySearchState
    completed_step: Literal["discovery"] | None
    attempts: int
    retryable: bool
    updated_at: str
    output: AmenitySearchOutput | None = None
    failure_stage: str | None = None
    steps: dict[R2StepId, R2StepRecord] = field(default_factory=dict)


@dataclass(frozen=True)
class R2RunView:
    """What the page needs for one R2 run: progress, the records once finished, or retryable.

    `r1_run_id`, `origin` and `radius_km` name the R1 run and the search area this run belongs
    to, so a page can follow the chain by id instead of guessing from browser state. Every view
    built from a row, a live task or a start/retry carries them; only the version-mismatch reply,
    which has no readable row, leaves them None.
    """

    run_id: str
    status: R2RunStatus
    completed_step: Literal["discovery"] | None = None
    result: dict[int, dict[str, PredefinedMetricsRecord]] | None = None
    retryable: bool | None = None
    r1_run_id: str | None = None
    origin: GeoPoint | None = None
    radius_km: float | None = None


# ---------------------------------------------------------------------------------
# Responsibility 3 over HTTP — run and step-record contracts (R3-C3, R3-C5, R3-C7).
# ---------------------------------------------------------------------------------

# The run status the page reads. `running` covers a live task and a crashed, not-yet-stale run.
R3RunStatus = Literal["running", "finished", "failed"]

# The one checkpoint on `r3_runs` (R3-C3): STEP 3 saved cleanly, so a retry starts at STEP 4.
R3CompletedStep = Literal["discovery_batch"]

# R3's two expensive steps, each with an `r3_run_steps` record row (R3-C5 Iteration 1).
R3StepId = Literal["discovery_batch", "pipelines"]

# A step row's status. `degraded` = STEP 3 ended with the breaker open (kept as a record only);
# `started` only exists while a retry works on a claimed row.
R3StepStatus = Literal["started", "completed", "degraded", "failed"]

# The R3-C3 hook awaited at STEP 3's barrier: (step, state, breaker_open). It may raise to stop
# the run (a lost fence or a store error); the method's `finally` still closes the gateway.
StepCompletedCallback = Callable[[str, "SpecificMetricResolutionState", bool], Awaitable[None]]


@dataclass(frozen=True)
class R3StepRecord:
    """One `r3_run_steps` row, as the coordinator reads it (outputs are not loaded)."""

    step_id: R3StepId
    status: R3StepStatus
    error_type: str | None = None
    retryable: bool | None = None


@dataclass(frozen=True)
class R3ResultRow:
    """One entry of R3's finished output: the amenity's STEP 3 website verdict beside its record.

    Built once at finish by pairing `resolution_results` with `website_search_results` on the same
    `(category_id, place_id)` key. `website` is `WebsiteSearchResult(None, "none")` when no verdict
    was found for the key. Stored as `{category_id, place_id, website: {url, origin}, value}`.
    """

    website: WebsiteSearchResult
    record: AmenityResolutionRecord


@dataclass(frozen=True)
class R3RunRecord:
    """One `r3_runs` row with its step rows, decoded. `output` is set only when finished."""

    run_id: str
    user_id: str
    r2_run_id: str
    status: R3RunStatus
    state: SpecificMetricResolutionState
    completed_step: R3CompletedStep | None
    attempts: int
    retryable: bool
    updated_at: str
    output: dict[tuple[int, str], R3ResultRow] | None = None
    failure_stage: str | None = None
    steps: dict[R3StepId, R3StepRecord] = field(default_factory=dict)


@dataclass(frozen=True)
class R3RunView:
    """What the page needs for one R3 run: progress, the result once finished, or retryable.

    `result` is already JSON-ready: one `{category_id, place_id, website: {url, origin}, value}`
    row per amenity, built by the R3 store codec (the records hold tuple-keyed data FastAPI's
    encoder cannot write).

    `r2_run_id` names the R2 run this run started from, so a page can follow the chain by id. It
    is None only on the version-mismatch reply, which has no readable row.
    """

    run_id: str
    status: R3RunStatus
    completed_step: R3CompletedStep | None = None
    result: list[dict] | None = None
    retryable: bool | None = None
    r2_run_id: str | None = None
