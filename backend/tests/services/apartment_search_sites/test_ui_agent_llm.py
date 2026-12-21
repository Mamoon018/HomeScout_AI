"""UI-agent integration with offline providers, in-memory transport, and fake RPCs."""

import json
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from jsonschema import validate
from pydantic import ValidationError

from src.clients.llm_provider import StructuredLLMCaller
from src.exceptions.apartment_search_sites import ActionProtocolError, ActionStoreError
from src.schemas.apartment_ui_action import ActionRecord, UIActionMessage, decode_action_frame
from src.services.apartment_search_sites.action_store import ApartmentActionStore
from src.services.apartment_search_sites.ui_agent_action import UIAgentAction, action_output_schema
from src.services.apartment_search_sites.screenshot_context import label_screenshot
from tests.services.apartment_search_sites.test_ui_agent_action import (
    TASK, SS, USER, ORIGIN, application, authenticate, binary_frame,
)


class ImageProvider:
    name, model, supports_images = "offline", "offline-image-model", True

    def __init__(self):
        self.calls = []
        self.override = {}

    async def generate_structured(self, **arguments):
        self.calls.append(arguments)
        content = json.loads(arguments["user_content"])
        return {**UIActionMessage(task_id=content["task_id"], ss_id=content["ss_id"],
                                 action="click", element_id=0).model_dump(mode="json"),
                "target_ss_id": content["ss_id"], "filter_updates": [], **self.override}


def pending(request):
    return ActionRecord(task_id=request.header.task_id, ss_id=request.header.ss_id,
                        user_id=USER, status="Pending", ready_at=datetime.now(timezone.utc))


def next_request(request):
    ss_id = uuid4()
    return request.model_copy(update={
        "header": request.header.model_copy(update={"ss_id": ss_id}),
        "screenshot": request.screenshot + b"next-frame",
        "element_map": {**request.element_map, "ss_id": str(ss_id)},
    })


async def test_ui_agent_receives_labeled_image_requirements_and_current_element_map():
    provider = ImageProvider()
    agent = UIAgentAction(StructuredLLMCaller([provider]))
    request = decode_action_frame(binary_frame())
    result = await agent.responder(pending(request), request)
    arguments = provider.calls[0]
    context = json.loads(arguments["user_content"])
    assert arguments["images"][0].data == label_screenshot(request.screenshot, request.header.ss_id, "current")
    assert context["USER_REQUIREMENTS"] == request.header.requirements
    assert context["ELEMENT_MAP"] == request.element_map
    assert context["SCREENSHOT_ORDER"] == ["CURRENT"]
    assert context["SCREENSHOT_CONTEXT"] == [{"role": "CURRENT", "ss_id": str(request.header.ss_id), "targeting_allowed": True}]
    assert context["ACTION_HISTORY"] == []
    validate(result.model_dump(mode="json", exclude={"input_ss_ids"}) | {"target_ss_id": str(request.header.ss_id), "filter_updates": []}, arguments["json_schema"])
    assert "target_ss_id" not in result.model_dump()  # Existing action wire format is preserved.
    assert result.element_id == 0
    assert result.input_ss_ids == [request.header.ss_id]


async def test_later_captures_include_previous_current_banners_and_issued_action_history():
    provider = ImageProvider()
    agent = UIAgentAction(StructuredLLMCaller([provider]))
    first = decode_action_frame(binary_frame())
    action = await agent.responder(pending(first), first)
    second = next_request(first)
    result = await agent.responder(pending(second), second)
    assert result.input_ss_ids == [first.header.ss_id, second.header.ss_id]
    arguments = provider.calls[1]
    assert [image.data for image in arguments["images"]] == [
        label_screenshot(first.screenshot, first.header.ss_id, "previous"),
        label_screenshot(second.screenshot, second.header.ss_id, "current"),
    ]
    context = json.loads(arguments["user_content"])
    assert context["SCREENSHOT_ORDER"] == ["PREVIOUS", "CURRENT"]
    assert context["SCREENSHOT_CONTEXT"] == [
        {"role": "PREVIOUS", "ss_id": str(first.header.ss_id), "targeting_allowed": False},
        {"role": "CURRENT", "ss_id": str(second.header.ss_id), "targeting_allowed": True},
    ]
    assert context["ACTION_HISTORY"] == [action.model_dump(mode="json")]
    # Context is isolated by authenticated user, including when task IDs coincide in a fixture.
    third = next_request(second)
    await agent.responder(pending(third).model_copy(update={"user_id": uuid4()}), third)
    assert len(provider.calls[2]["images"]) == 1


async def test_uncertain_completion_retry_reuses_decision_without_another_model_call():
    provider = ImageProvider()
    agent = UIAgentAction(StructuredLLMCaller([provider]))
    request = decode_action_frame(binary_frame())
    first = await agent.responder(pending(request), request)
    assert await agent.responder(pending(request), request) == first
    assert len(provider.calls) == 1
    with pytest.raises(ValueError, match="fingerprint mismatch"):
        await agent.responder(pending(request), request.model_copy(update={"fingerprint": "changed"}))


async def test_history_retains_only_the_three_most_recent_issued_actions():
    provider = ImageProvider()
    agent = UIAgentAction(StructuredLLMCaller([provider]))
    request = decode_action_frame(binary_frame())
    actions = []
    for _ in range(6):
        actions.append(await agent.responder(pending(request), request))
        request = next_request(request)
    context = json.loads(provider.calls[-1]["user_content"])
    assert context["ACTION_HISTORY"] == [action.model_dump(mode="json") for action in actions[-4:-1]]


async def test_trace_logs_identify_model_inputs_and_decision_without_image_or_requirement_payloads(monkeypatch):
    import src.services.apartment_search_sites.ui_agent_action as module
    entries = []
    monkeypatch.setattr(module.logger, "info", lambda message: entries.append(json.loads(message)))
    request = decode_action_frame(binary_frame())
    await UIAgentAction(StructuredLLMCaller([ImageProvider()])).responder(pending(request), request)
    assert [entry["event"] for entry in entries] == ["apartment.ui_agent_request_prepared", "apartment.ui_agent_decision_validated"]
    assert all(entry["task_id"] == str(request.header.task_id) and entry["ss_id"] == str(request.header.ss_id) for entry in entries)
    assert entries[0]["input_ss_ids"] == [str(request.header.ss_id)]
    assert not any(key in entry for entry in entries for key in ("screenshot", "requirements", "USER_REQUIREMENTS"))


@pytest.mark.parametrize("override", [
    {"task_id": str(uuid4())}, {"ss_id": str(uuid4())}, {"action": "click", "element_id": None},
    {"action": "execute_script"}, {"extra": "unexpected"},
])
async def test_invalid_or_mismatched_results_never_become_browser_actions(override):
    provider = ImageProvider()
    provider.override = override
    request = decode_action_frame(binary_frame())
    with pytest.raises((ValueError, ValidationError)):
        await UIAgentAction(StructuredLLMCaller([provider])).responder(pending(request), request)


async def test_input_identity_is_checked_before_model_call():
    provider = ImageProvider()
    request = decode_action_frame(binary_frame())
    with pytest.raises(ValueError, match="input identity"):
        await UIAgentAction(StructuredLLMCaller([provider])).responder(
            pending(request).model_copy(update={"ss_id": uuid4()}), request,
        )
    assert provider.calls == []


async def test_previous_capture_is_rejected_even_when_its_element_number_exists_in_current():
    provider = ImageProvider()
    agent = UIAgentAction(StructuredLLMCaller([provider]))
    first = decode_action_frame(binary_frame())
    await agent.responder(pending(first), first)
    current = next_request(first)
    # Both maps contain 0. Membership alone cannot disambiguate its source image.
    provider.override = {"target_ss_id": str(first.header.ss_id)}
    with pytest.raises(ValueError, match="previous captures are comparison-only"):
        await agent.responder(pending(current), current)
    # Rejection must not cache an invalid decision or replace the previous context.
    provider.override = {}
    accepted = await agent.responder(pending(current), current)
    assert accepted.ss_id == current.header.ss_id and accepted.element_id == 0
    assert len(provider.calls) == 3


async def test_previous_only_element_is_rejected_even_with_current_capture_reference():
    provider = ImageProvider()
    agent = UIAgentAction(StructuredLLMCaller([provider]))
    first = decode_action_frame(binary_frame())
    await agent.responder(pending(first), first)
    current = next_request(first)
    current = current.model_copy(update={"element_map": {
        **current.element_map, "data": {"content": "[37]<button>Apply</button>", "element_ids": [37]},
    }})
    with pytest.raises(ValueError, match="must exist in the current capture"):
        await agent.responder(pending(current), current)  # Provider still chooses old ID 0.
    provider.override = {"element_id": 37}
    assert (await agent.responder(pending(current), current)).element_id == 37


@pytest.mark.parametrize("parameters", [
    {"action": "click", "element_id": 0},
    {"action": "type", "element_id": 0, "text": "Berlin"},
    {"action": "select", "element_id": 0, "value": "yes"},
    {"action": "press", "element_id": 0, "key": "Enter"},
    {"action": "scroll", "element_id": 0, "direction": "up", "pixels": 200},
    {"action": "queue_listings", "listing_element_ids": [0]},
])
def test_all_element_target_actions_require_current_capture_binding(parameters):
    request = decode_action_frame(binary_frame())
    body = UIActionMessage(task_id=TASK, ss_id=SS, **parameters).model_dump(mode="json")
    for bad_capture in (None, str(uuid4())):
        with pytest.raises(ValueError, match="must reference the current capture"):
            UIAgentAction._validate_targets(body | {"target_ss_id": bad_capture}, request)
    with pytest.raises(ValueError, match="must include target_ss_id"):
        UIAgentAction._validate_targets(body, request)
    assert UIAgentAction._validate_targets(body | {"target_ss_id": str(SS)}, request).action == parameters["action"]


@pytest.mark.parametrize("parameters", [
    {"action": "scroll", "direction": "down", "pixels": 200},
    {"action": "pause", "text": "Waiting for results"},
    {"action": "filters_ready"},
    {"action": "back"},
])
def test_actions_without_element_targets_require_null_target_capture(parameters):
    request = decode_action_frame(binary_frame())
    body = UIActionMessage(task_id=TASK, ss_id=SS, **parameters).model_dump(mode="json")
    assert UIAgentAction._validate_targets(body | {"target_ss_id": None}, request).action == parameters["action"]
    with pytest.raises(ValueError, match="must be null"):
        UIAgentAction._validate_targets(body | {"target_ss_id": str(SS)}, request)


def test_every_listing_reference_must_exist_in_current_capture():
    request = decode_action_frame(binary_frame())
    body = UIActionMessage(task_id=TASK, ss_id=SS, action="queue_listings", listing_element_ids=[0, 21]).model_dump(mode="json")
    with pytest.raises(ValueError, match="must exist in the current capture"):
        UIAgentAction._validate_targets(body | {"target_ss_id": str(SS)}, request)


def test_saved_older_maps_use_only_current_pagecontroller_target_declarations():
    request = decode_action_frame(binary_frame())
    request = request.model_copy(update={"element_map": {**request.element_map, "data": {
        "content": '  [0]<button>Apply</button>\n\t*[21]<select>Ja</select>\nPage prose mentions [99].',
    }}})
    body = UIActionMessage(task_id=TASK, ss_id=SS, action="click", element_id=21).model_dump(mode="json") | {"target_ss_id": str(SS)}
    assert UIAgentAction._validate_targets(body, request).element_id == 21
    with pytest.raises(ValueError, match="must exist in the current capture"):
        UIAgentAction._validate_targets(body | {"element_id": 99}, request)
    # An explicit inventory is authoritative even when text contains another number.
    request.element_map["data"]["element_ids"] = [0]
    with pytest.raises(ValueError, match="must exist in the current capture"):
        UIAgentAction._validate_targets(body, request)


def test_output_schema_is_closed_and_requires_nullable_fields():
    schema = action_output_schema()
    assert schema["additionalProperties"] is False
    assert set(schema["required"]) == set(schema["properties"])
    assert all("default" not in field for field in schema["properties"].values())
    ready = UIActionMessage(task_id=TASK, ss_id=SS, action="filters_ready")
    validate(ready.model_dump(mode="json", exclude={"input_ss_ids"}) | {"target_ss_id": None, "filter_updates": []}, schema)


def test_authenticated_socket_uses_llm_and_never_rereads_normal_capture():
    app, channel, store, _ = application()
    provider = ImageProvider()
    channel.responsibility = UIAgentAction(StructuredLLMCaller([provider]))
    store.read_request = AsyncMock(side_effect=AssertionError("Normal processing must use memory"))
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_bytes(binary_frame())
            assert socket.receive_json()["type"] == "ack"
            assert socket.receive_json()["action"] == "click"
            socket.send_bytes(binary_frame())
            assert socket.receive_json()["type"] == "ack"
            assert socket.receive_json()["action"] == "click"
    assert len(provider.calls) == 1
    store.read_request.assert_not_awaited()
    stored = store.requests[(TASK, SS)]
    assert provider.calls[0]["images"][0].data == label_screenshot(stored.screenshot, SS, "current")


async def test_recovery_loads_saved_input_and_transient_read_failure_stays_pending():
    _, channel, store, _ = application()
    request = decode_action_frame(binary_frame())
    record = pending(request)
    store.records[record.key] = record
    channel.responsibility = UIAgentAction(StructuredLLMCaller([ImageProvider()]))
    store.read_request = AsyncMock(side_effect=ActionStoreError("temporarily unavailable"))
    channel.send_current = AsyncMock()
    try:
        await channel.complete(record)
        assert store.records[record.key].status == "Pending"
        store.read_request.side_effect = None
        store.read_request.return_value = request
        await channel.complete(record)
        assert store.records[record.key].status == "Completed"
        assert store.read_request.await_count == 2
    finally:
        await channel.shutdown()


async def test_recovery_rpc_reconstructs_png_bytes_and_uses_owned_input_function():
    request = decode_action_frame(binary_frame())
    arguments = []

    def rpc(name, payload):
        arguments.append((name, payload))
        return SimpleNamespace(execute=AsyncMock(return_value=SimpleNamespace(data={"value": {
            "requirements": request.header.requirements, "target_site": request.header.target_site,
            "screenshot_hex": request.screenshot.hex(), "element_map": request.element_map,
            "fingerprint": request.fingerprint,
        }})))

    recovered = await ApartmentActionStore(SimpleNamespace(rpc=rpc)).read_request(USER, pending(request))
    assert recovered.screenshot == request.screenshot
    assert recovered.element_map == request.element_map
    assert recovered.header.key == request.header.key
    assert recovered.fingerprint == request.fingerprint
    assert arguments == [("apartment_ui_action_input", {
        "p_user_id": str(USER), "p_task_id": str(TASK), "p_ss_id": str(SS),
    })]


async def test_cancelled_task_recovery_is_terminal_without_calling_the_model():
    _, channel, store, _ = application()
    request = decode_action_frame(binary_frame())
    record = pending(request)
    provider = ImageProvider()
    channel.responsibility = UIAgentAction(StructuredLLMCaller([provider]))
    store.records[record.key] = record
    store.read_request = AsyncMock(side_effect=ActionProtocolError("TASK_INACTIVE"))
    channel.send_current = AsyncMock()
    try:
        await channel.complete(record)
        assert store.records[record.key].status == "Failure"
        assert store.records[record.key].failure_reason == "TASK_INACTIVE"
        assert not provider.calls
    finally:
        await channel.shutdown()


async def test_filter_ledger_survives_short_action_history_and_is_not_sent_as_browser_command():
    provider = ImageProvider()
    agent = UIAgentAction(StructuredLLMCaller([provider]))
    request = decode_action_frame(binary_frame())
    provider.override = {"filter_updates": [{"requirement": "Rent ceiling", "status": "verified", "evidence": "Applied rent chip shows 1800 EUR"}]}
    first_ss = str(request.header.ss_id)
    result = await agent.responder(pending(request), request)
    assert "filter_updates" not in result.model_dump()
    provider.override = {}
    for _ in range(6):
        request = next_request(request)
        await agent.responder(pending(request), request)
    context = json.loads(provider.calls[-1]["user_content"])
    assert len(context["ACTION_HISTORY"]) == 3
    assert context["FILTER_LEDGER"] == [{"requirement": "Rent ceiling", "status": "verified", "evidence": "Applied rent chip shows 1800 EUR", "observed_ss_id": first_ss}]
    other = pending(next_request(request)).model_copy(update={"user_id": uuid4()})
    await agent.responder(other, next_request(request).model_copy(update={"header": request.header.model_copy(update={"ss_id": other.ss_id})}))
    assert json.loads(provider.calls[-1]["user_content"])["FILTER_LEDGER"] == []


async def test_invalid_filter_observation_cannot_enter_ledger():
    provider = ImageProvider()
    provider.override = {"filter_updates": [{"requirement": "Rent", "status": "verified", "evidence": ""}]}
    request = decode_action_frame(binary_frame())
    with pytest.raises(ValidationError):
        await UIAgentAction(StructuredLLMCaller([provider])).responder(pending(request), request)
