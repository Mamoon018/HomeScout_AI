"""Offline decoder and real WebSocket logging checks; no providers or external storage."""

import json
import logging
import struct
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME
from src.exceptions.apartment_search_sites import ActionProtocolError
from src.schemas.apartment_ui_action import decode_action_frame
from tests.services.apartment_search_sites.test_ui_agent_action import (
    TASK, SS, ORIGIN, SCREENSHOT, application, authenticate,
)

PRIVATE = "PRIVATE-REQUIREMENTS-COOKIE-PAGE-TEXT"


def frame(*, header_changes=None, elements=None, screenshot=SCREENSHOT, raw_map=None):
    if elements is None:
        elements = {"task_id": str(TASK), "ss_id": str(SS), "data": PRIVATE}
    encoded_map = raw_map if raw_map is not None else json.dumps(elements).encode()
    header = {"type": "action", "task_id": str(TASK), "ss_id": str(SS),
              "image_size": len(screenshot), "element_map_size": len(encoded_map),
              "requirements": PRIVATE, "target_site": "https://www.wg-gesucht.de/",
              **(header_changes or {})}
    encoded_header = json.dumps(header).encode()
    return struct.pack("!I", len(encoded_header)) + encoded_header + screenshot + encoded_map


@pytest.mark.parametrize("payload, reason", [
    (b"", "frame_size_out_of_bounds"),
    (b"\xff" * 4, "header_size_out_of_bounds"),
    (struct.pack("!I", 1) + b"{", "invalid_header_json"),
    (frame(header_changes={"requirements": [PRIVATE]}), "invalid_header_fields"),
    (frame() + b"x", "declared_lengths_do_not_match_frame"),
    (frame(screenshot=b"not-a-png"), "invalid_png_signature"),
    (frame(raw_map=b"{"), "invalid_element_map_json"),
    (frame(elements=[]), "element_map_must_be_object"),
    (frame(elements={"task_id": str(uuid4()), "ss_id": str(SS)}), "element_map_identity_mismatch"),
    (frame(elements={"task_id": str(TASK), "ss_id": str(SS), "workflow": {"no_progress_count": "bad"}}), "invalid_workflow_fields"),
    (frame(elements={"task_id": str(TASK), "ss_id": str(SS), "workflow": {
        "last_action": {"task_id": str(uuid4()), "ss_id": str(SS), "action": "back"}
    }}), "previous_action_task_mismatch"),
])
def test_diagnostics_identify_validation_failure_without_payload(payload, reason):
    with pytest.raises(ActionProtocolError) as caught:
        decode_action_frame(payload)
    assert caught.value.reason == "INVALID_ACTION"
    assert caught.value.diagnostics["validation_reason"] == reason
    assert caught.value.diagnostics["frame_bytes"] == len(payload)
    assert PRIVATE not in json.dumps(caught.value.diagnostics)


def test_runtime_limits_and_invalid_json_positions_are_reported():
    with pytest.raises(ActionProtocolError) as caught:
        decode_action_frame(frame(), image_limit=len(SCREENSHOT) - 1)
    details = caught.value.diagnostics
    assert details["validation_reason"] == "component_size_out_of_bounds"
    assert details["image_bytes"] == len(SCREENSHOT)
    assert details["image_limit_bytes"] == len(SCREENSHOT) - 1
    with pytest.raises(ActionProtocolError) as caught:
        decode_action_frame(frame(raw_map=b'{\n"data":'))
    assert caught.value.diagnostics["json_line"] == 2
    assert caught.value.diagnostics["json_column"] > 0


def test_schema_diagnostics_include_fields_and_types_but_never_values_or_unknown_keys():
    with pytest.raises(ActionProtocolError) as caught:
        decode_action_frame(frame(header_changes={"requirements": [PRIVATE], PRIVATE: PRIVATE}))
    details = caught.value.diagnostics
    assert {"field": "requirements", "type": "string_type"} in details["validation_errors"]
    assert {"field": "<unknown_field>", "type": "extra_forbidden"} in details["validation_errors"]
    assert details["validation_error_count"] == 2
    assert PRIVATE not in json.dumps(details)
    assert "input" not in details and "ctx" not in details


def test_workflow_legacy_field_mismatch_is_named_and_diagnostic_count_is_bounded():
    workflow = {"filter_revision": 1, **{f"unexpected_{i}": PRIVATE for i in range(25)}}
    with pytest.raises(ActionProtocolError) as caught:
        decode_action_frame(frame(elements={"task_id": str(TASK), "ss_id": str(SS), "workflow": workflow}))
    details = caught.value.diagnostics
    assert details["validation_stage"] == "workflow_schema"
    assert details["validation_error_count"] == 26
    assert len(details["validation_errors"]) == 20
    assert {"field": "filter_revision", "type": "extra_forbidden"} in details["validation_errors"]
    assert PRIVATE not in json.dumps(details)


def test_authenticated_rejection_logs_details_once_without_changing_client_contract(caplog):
    app, _, store, calls = application()
    logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
    logger.addHandler(caplog.handler)
    try:
        with TestClient(app) as client:
            with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
                authenticate(socket)
                socket.send_bytes(frame(elements={"task_id": str(TASK), "ss_id": str(SS), "workflow": {"no_progress_count": PRIVATE}}))
                assert socket.receive_json() == {"type": "reject", "reason": "INVALID_ACTION", "task_id": str(TASK), "ss_id": str(SS)}
                socket.close()
                assert socket.receive()["type"] == "websocket.close"
    finally:
        logger.removeHandler(caplog.handler)
    # caplog can receive the same record through propagation and its direct handler.
    events = {id(record): json.loads(record.getMessage()) for record in caplog.records
              if '"event": "apartment.action_rejected"' in record.getMessage()}
    assert len(events) == 1
    event = next(iter(events.values()))
    assert event["task_id"] == str(TASK) and event["ss_id"] == str(SS)
    assert event["diagnostics"]["validation_stage"] == "workflow_schema"
    assert event["diagnostics"]["validation_errors"] == [{"field": "no_progress_count", "type": "int_type"}]
    assert PRIVATE not in json.dumps(event)
    assert not calls and not store.records


def test_valid_wg_gesucht_upload_remains_accepted():
    request = decode_action_frame(frame())
    assert request.header.target_site == "https://www.wg-gesucht.de/"
    assert request.header.requirements == PRIVATE
