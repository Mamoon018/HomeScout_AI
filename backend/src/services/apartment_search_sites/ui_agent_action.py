"""Decide one UI action from the current capture using the shared LLM contract."""

import asyncio
import json
import logging
import re
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field

from src.clients.llm_provider import LLMImage, StructuredLLMCaller
from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME
from src.exceptions.apartment_search_sites import UIAgentProviderError
from src.schemas.apartment_ui_action import ActionRecord, ActionRequest, UIActionMessage, WorkflowContext
from src.services.apartment_search_sites.feature_prompts.ui_agent_actions import UI_AGENT_PROMPT
from src.services.apartment_search_sites.screenshot_context import label_screenshot

logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)


class FilterObservation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    requirement: str = Field(min_length=1, max_length=200)
    status: Literal["pending", "verified", "not_found", "blocked"]
    evidence: str = Field(min_length=1, max_length=500)



async def dummy_response(record: ActionRecord, request: ActionRequest | None = None) -> UIActionMessage:
    """Explicit offline/sample responder; production always injects an LLM caller."""
    await asyncio.sleep(max(0, (record.ready_at - datetime.now(timezone.utc)).total_seconds()))
    return UIActionMessage(task_id=record.task_id, ss_id=record.ss_id, element_id=8,
                          text="Apartment in new York city with rent under 2500 dollars")


def action_output_schema(phase: str = "filtering") -> dict:
    """Every property is required; unused action parameters are nullable."""
    schema = UIActionMessage.model_json_schema()
    schema["properties"].pop("input_ss_ids")
    # Model-only field. The transport already binds actions to ss_id; require the
    # model to explicitly identify the source capture of its element references too.
    schema["properties"]["target_ss_id"] = {
        "anyOf": [{"type": "string", "format": "uuid"}, {"type": "null"}],
        "description": "Current screenshot ss_id for all element targets; null when there are no element targets. Previous captures are comparison-only.",
    }
    schema["$defs"]["FilterObservation"] = FilterObservation.model_json_schema()
    schema["properties"]["filter_updates"] = {"type": "array", "maxItems": 40,
        "items": {"$ref": "#/$defs/FilterObservation"},
        "description": "Updates from CURRENT visible evidence for requested filters; empty when none. Verified means committed, not merely typed or clicked."}
    def close(value):
        if isinstance(value, dict):
            value.pop("default", None)
            if "properties" in value:
                value["required"] = list(value["properties"])
            for child in value.values():
                close(child)
        elif isinstance(value, list):
            for child in value:
                close(child)
    close(schema)
    excluded = {"queue_listings", "queue_complete"} if phase == "filtering" else {"filters_ready", "type", "select"}
    schema["properties"]["action"]["enum"] = [a for a in schema["properties"]["action"]["enum"] if a not in excluded]
    return schema


@dataclass
class _Context:
    request: ActionRequest
    actions: list[dict]
    filters: dict[str, dict]


class UIAgentAction:
    def __init__(self, llm_caller: StructuredLLMCaller):
        self._llm_caller = llm_caller
        # Bounded, user/task-isolated progress context. Durable action outcomes remain
        # the store's responsibility. A restart can act from the current capture.
        self._contexts: OrderedDict[tuple, _Context] = OrderedDict()

    async def responder(self, record: ActionRecord, request: ActionRequest) -> UIActionMessage:
        if request.header.key != record.key:
            raise ValueError("UI-agent input identity mismatch")
        context_key = (record.user_id, record.task_id)
        previous = self._contexts.get(context_key)
        workflow = WorkflowContext.model_validate(request.element_map["workflow"]) if "workflow" in request.element_map else None
        if previous is not None and previous.request.header.ss_id == record.ss_id:
            if previous.request.fingerprint != request.fingerprint:
                raise ValueError("UI-agent capture fingerprint mismatch")
            # Reuse an already generated decision after an uncertain completion save;
            # do not pay for a second LLM call or invent another browser turn.
            logger.info(json.dumps({"event": "apartment.ui_agent_decision_reused", "task_id": str(record.task_id), "ss_id": str(record.ss_id)}))
            return UIActionMessage.model_validate(previous.actions[-1])
        images = []
        if previous:
            images.append(LLMImage(label_screenshot(previous.request.screenshot, previous.request.header.ss_id, "previous")))
        images.append(LLMImage(label_screenshot(request.screenshot, record.ss_id, "current")))
        input_ss_ids = [previous.request.header.ss_id, record.ss_id] if previous else [record.ss_id]
        content = json.dumps({
            "USER_REQUIREMENTS": request.header.requirements,
            "target_site": request.header.target_site,
            "task_id": str(record.task_id), "ss_id": str(record.ss_id),
            "ELEMENT_MAP": request.element_map,
            "SCREENSHOT_ORDER": ["PREVIOUS", "CURRENT"] if previous else ["CURRENT"],
            "SCREENSHOT_CONTEXT": [
                *([{"role": "PREVIOUS", "ss_id": str(previous.request.header.ss_id), "targeting_allowed": False}] if previous else []),
                {"role": "CURRENT", "ss_id": str(record.ss_id), "targeting_allowed": True},
            ],
            "ACTION_HISTORY": previous.actions if previous else [],
            "FILTER_LEDGER": list(previous.filters.values()) if previous else [],
            "FILTER_LEDGER_NOTE": "Task-local observations, never element references. Preserve verified/not_found requirements across turns. Current visible regression overrides older evidence. After restart this can be empty; inspect current state without blindly reapplying filters.",
            "WORKFLOW_STATE": workflow.model_dump(mode="json") if workflow else {"phase": "filtering"},
            "QUEUE_STATE": workflow.model_dump(mode="json") if workflow else None,
            "DISCOVERY_STATE": {"visited_urls": workflow.visited_urls} if workflow else None,
            "LAST_ACTION_RESULT": workflow.last_action_result if workflow else None,
            "history_note": "Previously issued actions; execution is verified from screenshots. "
                            "If history is empty, reason from the current screenshot alone.",
        }, ensure_ascii=False)
        logger.info(json.dumps({"event": "apartment.ui_agent_request_prepared", "task_id": str(record.task_id),
                                "ss_id": str(record.ss_id), "input_ss_ids": [str(i) for i in input_ss_ids],
                                "phase": workflow.phase if workflow else "filtering", "history_count": len(previous.actions) if previous else 0,
                                "image_count": len(images), "input_bytes": len(content.encode())}))
        body, provider = await self._llm_caller.call_structured(
            instruction=UI_AGENT_PROMPT, user_content=content,
            images=images, json_schema=action_output_schema(workflow.phase if workflow else "filtering"), schema_name="ui_agent_action",
            stage="ui_agent_action", provider_error_cls=UIAgentProviderError,
        )
        # Syntax is schema-constrained; action-specific rules remain application checks.
        result = self._validate_targets(body, request)
        observations = [FilterObservation.model_validate(item) for item in body.get("filter_updates", [])]
        if len(observations) > 40:
            raise ValueError("Too many filter observations")
        filters = dict(previous.filters) if previous else {}
        for observation in observations:
            filters[observation.requirement.casefold().strip()] = {
                **observation.model_dump(), "observed_ss_id": str(record.ss_id)}
        if len(filters) > 40:
            raise ValueError("Too many tracked filter requirements")
        if result.identity_key != record.key:
            raise ValueError("UI-agent output identity mismatch")
        if workflow:
            self._validate_decision(result, workflow)
        result = result.model_copy(update={"input_ss_ids": input_ss_ids})
        logger.info(json.dumps({"event": "apartment.ui_agent_decision_validated", "task_id": str(record.task_id),
                                "ss_id": str(record.ss_id), "provider": provider, "action": result.action,
                                "element_id": result.element_id, "listing_reference_count": len(result.listing_element_ids or []),
                                "filter_update_count": len(observations), "tracked_filter_count": len(filters),
                                "assessment": result.assessment.status if result.assessment else None}))
        actions = [*(previous.actions if previous else []), result.model_dump(mode="json")][-3:]
        self._contexts[context_key] = _Context(request, actions, filters)
        self._contexts.move_to_end(context_key)
        while len(self._contexts) > 16:
            self._contexts.popitem(last=False)
        return result

    @staticmethod
    def _validate_targets(body: dict, request: ActionRequest) -> UIActionMessage:
        if "target_ss_id" not in body:
            raise ValueError("UI-agent decision must include target_ss_id")
        result = UIActionMessage.model_validate({key: value for key, value in body.items() if key not in {"target_ss_id", "filter_updates"}})
        targets = ([result.element_id] if result.element_id is not None else []) + (result.listing_element_ids or [])
        if not targets:
            if body["target_ss_id"] is not None:
                raise ValueError("target_ss_id must be null without element targets")
            return result
        if body["target_ss_id"] != str(request.header.ss_id):
            raise ValueError("Element targets must reference the current capture; previous captures are comparison-only")
        data = request.element_map.get("data", {})
        if not isinstance(data, dict):
            raise ValueError("Invalid current-capture element map")
        ids = data.get("element_ids")
        if ids is None:
            # Compatibility with saved captures from before the explicit inventory.
            # Only parse PageController target declarations, never page prose or history.
            content = data.get("content", "")
            if not isinstance(content, str):
                raise ValueError("Invalid current-capture element map")
            ids = [int(match) for match in re.findall(r"^\s*\*?\[(\d+)\]<", content, re.MULTILINE)]
        if not isinstance(ids, list) or any(type(element_id) is not int or element_id < 0 for element_id in ids):
            raise ValueError("Invalid current-capture element inventory")
        if not set(targets).issubset(ids):
            raise ValueError("Element targets must exist in the current capture element map")
        return result

    @staticmethod
    def _validate_decision(result: UIActionMessage, state: WorkflowContext) -> None:
        if state.last_action:
            if not result.assessment or result.assessment.previous_ss_id != state.last_action.ss_id:
                raise ValueError("Assessment must identify the preceding action")
        elif result.assessment:
            raise ValueError("Initial turn has no preceding action")
        if state.last_action and state.last_action.action == "queue_listings":
            confirmed = bool(state.queue_receipt and state.queue_receipt.saved
                             and state.queue_receipt.ss_id == state.last_action.ss_id)
            if not confirmed and ((result.assessment and result.assessment.status == "progress")
                                  or result.action in {"click", "press", "scroll", "navigate", "back", "queue_complete"}):
                raise ValueError("Previous queue update requires its matching receipt before movement")
        progressed = result.assessment and result.assessment.status == "progress"
        blocked = not progressed and state.no_progress_count + int(bool(result.assessment and result.assessment.status == "no_progress")) >= state.recovery_limit
        unclear = not progressed and state.uncertain_count + int(bool(result.assessment and result.assessment.status == "uncertain")) >= state.observation_limit
        if (blocked or unclear) and result.action != "stop_stuck":
            raise ValueError("Exhausted recovery requires a terminal stuck decision")
        if result.action == "stop_stuck" and not (blocked or unclear):
            raise ValueError("Stuck decision requires exhausted recovery")
        if state.phase == "filtering" and result.action in {"queue_listings", "queue_complete"}:
            raise ValueError("Discovery action during filtering")
        if state.phase == "queue_discovery" and result.action in {"filters_ready", "type", "select"}:
            raise ValueError("Filter changes during discovery")
        if result.action == "queue_complete":
            if state.queued_urls and (not state.queue_receipt or not state.queue_receipt.saved):
                raise ValueError("Queue updates must be confirmed")
            if result.evidence == "zero_results" and state.queued_urls:
                raise ValueError("Nonempty queue cannot be zero results")
            if result.evidence == "total_reconciled" and result.expected_total != len(state.queued_urls):
                raise ValueError("Queue count does not match observed total")
