"""Agent action contract and WebSocket projection for the original extension."""

from uuid import uuid4

import pytest
from pydantic import ValidationError
from fastapi.testclient import TestClient

from src.schemas.apartment_ui_action import UIActionMessage
from tests.services.apartment_search_sites.test_ui_agent_action import (
    TASK, SS, ORIGIN, application, authenticate, binary_frame,
)

UNUSED = dict(element_id=None, text=None, value=None, key=None, direction=None, pixels=None, url=None,
              listing_element_ids=None, assessment=None, evidence=None, expected_total=None, input_ss_ids=None)
EXAMPLES = [
    dict(action="type", element_id=0, text=""),
    dict(action="click", element_id=8),
    dict(action="select", element_id=8, value="studio"),
    dict(action="press", element_id=8, key="Enter"),
    dict(action="scroll", direction="down", pixels=500),
    dict(action="scroll", element_id=8, direction="up", pixels=500),
    dict(action="navigate", url="https://www.apartments.com/new-york-ny/"),
    dict(action="back"),
    dict(action="filters_ready"),
]


@pytest.mark.parametrize("fields", EXAMPLES)
def test_compact_and_nullable_agent_messages(fields):
    for params in (fields, {**UNUSED, **fields}):
        result = UIActionMessage(task_id=uuid4(), ss_id=uuid4(), **params)
        assert UIActionMessage.model_validate_json(result.model_dump_json()) == result


@pytest.mark.parametrize("fields", [
    dict(action="click"), dict(action="click", element_id=-1), dict(action="click", element_id=True),
    dict(action="click", element_id=1, text="extra"), dict(action="type", element_id=1),
    dict(action="select", element_id=1), dict(action="press", element_id=1, key="F12"),
    dict(action="scroll", direction="up", pixels=0), dict(action="scroll", direction="up", pixels=5001),
    dict(action="scroll", direction="up", pixels="500"), dict(action="back", element_id=1),
    *[dict(action="navigate", url=url) for url in (
        "javascript:alert(1)", "data:text/html,test", "/relative", "https://user:pass@example.com/",
        "https://example.com/\nnext", "https:\\example.com",
    )],
])
def test_invalid_action_parameters(fields):
    with pytest.raises(ValidationError):
        UIActionMessage(task_id=uuid4(), ss_id=uuid4(), **fields)


@pytest.mark.parametrize("fields", EXAMPLES)
def test_action_is_saved_and_delivered_over_authenticated_websocket(fields):
    async def responder(record):
        return {"type": "action", "task_id": str(record.task_id), "ss_id": str(record.ss_id), **UNUSED, **fields}

    app, _, store, calls = application(responder)
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_bytes(binary_frame())
            assert socket.receive_json()["type"] == "ack"
            result = socket.receive_json()
            assert result == {"type": "action", "task_id": str(TASK), "ss_id": str(SS), **UNUSED, **fields}
            assert store.records[(TASK, SS)].result.model_dump(mode="json") == result
            assert len(calls) == 1
