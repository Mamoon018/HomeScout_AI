"""Transport decisions use real ASGI sockets and JWTs. SQL guarantees have live tests."""

import asyncio
import json
import struct
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import pytest
from PIL import Image
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from src.app.api.routes.ui_agent_action import router
from src.exceptions.apartment_search_sites import ActionProtocolError, ActionStoreError
from src.schemas.apartment_ui_action import ActionRecord, UIActionMessage, decode_action_frame
from src.services.apartment_search_sites.action_channel import ActionChannel
from src.services.apartment_search_sites.ui_agent_action import dummy_response
from tests.conftest import make_access_token_verifier, mint_access_token

TASK, SS, USER = uuid4(), uuid4(), uuid4()
ORIGIN = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
_png = BytesIO()
Image.new("RGB", (900, 600), "#f6f7ed").save(_png, format="PNG")
SCREENSHOT = _png.getvalue()


def binary_frame(**changes):
    elements = json.dumps({"task_id": str(TASK), "ss_id": str(SS), "data": {"content": '[0]<button>Apply</button>', "element_ids": [0]}}).encode()
    header = {"type": "action", "task_id": str(TASK), "ss_id": str(SS), "image_size": len(SCREENSHOT),
              "element_map_size": len(elements), "requirements": "A flat near the river 日本", "target_site": "https://www.apartments.com/", **changes}
    encoded = json.dumps(header, ensure_ascii=False).encode()
    return struct.pack("!I", len(encoded)) + encoded + SCREENSHOT + elements


class TransportStore:
    """Protocol fixture, not evidence for PostgreSQL atomicity or constraints."""
    def __init__(self):
        self.records = {}
        self.requests = {}
        self.saves = 0
        self.fail_save = False
        self.fail_finish = False
        self.inactive = False

    async def read_owned_task(self, user_id, task_id):
        if user_id != USER or task_id != TASK:
            raise ActionProtocolError("TASK_NOT_FOUND", task_id=task_id)
        if self.inactive:
            raise ActionProtocolError("TASK_INACTIVE", task_id=task_id)
        return "collecting"

    async def save_or_replay(self, user_id, request):
        if self.fail_save:
            raise ActionStoreError()
        await self.read_owned_task(user_id, request.header.task_id)
        key = request.header.key
        self.requests.setdefault(key, request)
        if key not in self.records:
            self.saves += 1
            self.records[key] = ActionRecord(task_id=TASK, ss_id=SS, user_id=USER, status="Pending",
                                             ready_at=datetime.now(timezone.utc) + timedelta(seconds=30))
        return self.records[key]

    async def read_action(self, user_id, identity):
        await self.read_owned_task(user_id, identity.task_id)
        if identity.key not in self.records:
            raise ActionProtocolError("ACTION_NOT_FOUND", task_id=identity.task_id, ss_id=identity.ss_id)
        return self.records[identity.key]

    async def read_request(self, user_id, identity):
        await self.read_owned_task(user_id, identity.task_id)
        return self.requests[identity.key]

    async def finish(self, record, result, failure_reason=None):
        if self.fail_finish:
            raise ActionStoreError()
        self.records[record.key] = record.model_copy(update={"status": "Failure" if failure_reason else "Completed",
                                                           "result": result, "failure_reason": failure_reason})
        return self.records[record.key]

    async def list_pending(self):
        return [r for r in self.records.values() if r.status == "Pending"]


def application(responder=None, **options):
    store = TransportStore()
    calls = []

    async def respond(record, request):
        calls.append(record.key)
        if responder:
            return await responder(record)
        return UIActionMessage(task_id=record.task_id, ss_id=record.ss_id, text="fixture")

    channel = ActionChannel(store, make_access_token_verifier(), SimpleNamespace(responder=respond), origins=[ORIGIN], **options)

    @asynccontextmanager
    async def lifespan(app):
        yield
        await channel.shutdown()

    app = FastAPI(lifespan=lifespan)
    app.state.ui_agent_action_channel = channel
    app.include_router(router)

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    return app, channel, store, calls


def authenticate(socket, user=USER):
    socket.send_json({"type": "auth", "task_id": str(TASK), "access_token": mint_access_token(subject=str(user))})
    assert socket.receive_json()["type"] == "ready"
    ping = socket.receive_json()
    assert ping["type"] == "ping"
    socket.send_json({"type": "pong", "task_id": str(TASK), "ping_id": ping["ping_id"]})


def test_binary_utf8_lengths_and_map_identity():
    request = decode_action_frame(binary_frame())
    assert request.header.requirements.endswith("日本")
    assert request.screenshot == SCREENSHOT
    assert request.element_map["ss_id"] == str(SS)


@pytest.mark.parametrize("frame", [b"", b"\x00\x00", b"\xff" * 4, binary_frame() + b"x", binary_frame(image_size=True),
                                   binary_frame(element_map_size=0), binary_frame(requirements="  "), binary_frame(ss_id=str(uuid4()))])
def test_rejects_invalid_envelope_before_storage(frame):
    with pytest.raises(ActionProtocolError):
        decode_action_frame(frame)


def test_origin_and_first_message_authentication_are_required():
    app, _, store, _ = application()
    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": "https://untrusted.invalid"}):
                pass
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            socket.send_bytes(binary_frame())
            assert socket.receive_json()["reason"] == "AUTH_REQUIRED"
    assert not store.records


def test_unowned_task_is_never_registered():
    app, channel, store, _ = application()
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            socket.send_json({"type": "auth", "task_id": str(TASK), "access_token": mint_access_token(subject=str(uuid4()))})
            assert socket.receive_json()["reason"] == "TASK_NOT_FOUND"
        assert not channel.connections
    assert not store.records


def test_save_before_ack_duplicate_reack_and_completed_replay():
    app, _, store, calls = application()
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_bytes(binary_frame())
            assert socket.receive_json()["type"] == "ack"
            assert store.records[(TASK, SS)].status in {"Pending", "Completed"}
            result = socket.receive_json()
            assert result["ss_id"] == str(SS)
            assert "action_id" not in result
            socket.send_bytes(binary_frame())
            assert socket.receive_json()["type"] == "ack"
            assert socket.receive_json() == result
            socket.close()
            assert socket.receive()["type"] == "websocket.close"
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_json({"type": "resume", "task_id": str(TASK), "ss_id": str(SS)})
            assert socket.receive_json() == result
            socket.close()
            assert socket.receive()["type"] == "websocket.close"
    assert store.saves == 1
    assert calls == [(TASK, SS)]


def test_save_failure_never_acknowledges():
    app, _, store, calls = application()
    store.fail_save = True
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_bytes(binary_frame())
            error = socket.receive_json()
            assert error["type"] == "error" and error["reason"] == "SAVE_FAILED" and error["retryable"]
    assert not calls and not store.records


def test_failure_after_ack_is_persisted_and_not_retryable():
    async def fail(_record):
        raise RuntimeError("fixture failure")

    app, _, store, _ = application(fail)
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_bytes(binary_frame())
            assert socket.receive_json()["type"] == "ack"
            error = socket.receive_json()
            assert error["reason"] == "TASK_FAILED" and not error["retryable"]
    assert store.records[(TASK, SS)].status == "Failure"


def test_replacement_survives_old_disconnect_and_receives_inflight_result():
    async def delayed(record):
        await asyncio.sleep(.2)
        return UIActionMessage(task_id=record.task_id, ss_id=record.ss_id, text="delayed")

    app, channel, _, calls = application(delayed)
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as old:
            authenticate(old)
            old.send_bytes(binary_frame())
            assert old.receive_json()["type"] == "ack"
            old_id = channel.connections[TASK].id
            with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as new:
                authenticate(new)
                assert channel.connections[TASK].id != old_id
                assert client.get("/health").json() == {"status": "ok"}
                assert new.receive_json()["text"] == "delayed"
                assert TASK in channel.connections
    assert calls == [(TASK, SS)]


def test_heartbeat_timeout_removes_only_its_connection():
    app, channel, _, _ = application(pong_timeout=.02)
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            socket.send_json({"type": "auth", "task_id": str(TASK), "access_token": mint_access_token(subject=str(USER))})
            assert socket.receive_json()["type"] == "ready"
            assert socket.receive_json()["type"] == "ping"
            with pytest.raises(WebSocketDisconnect) as error:
                socket.receive_json()
            assert error.value.code == 4000
    assert not channel.connections


async def test_dummy_responder_uses_persisted_readiness():
    record = ActionRecord(task_id=TASK, ss_id=SS, user_id=USER, status="Pending", ready_at=datetime.now(timezone.utc))
    result = await dummy_response(record)
    assert result.element_id == 8
    assert result.text == "Apartment in new York city with rent under 2500 dollars"


def test_task_mismatch_is_rejected_after_auth_without_another_owner_lookup():
    app, _, store, _ = application()
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_json({"type": "resume", "task_id": str(uuid4()), "ss_id": str(SS)})
            assert socket.receive_json()["reason"] == "TASK_MISMATCH"
    assert not store.records


def test_result_lookup_failure_after_ack_is_not_reported_as_save_failure():
    app, _, store, _ = application()
    store.records[(TASK, SS)] = ActionRecord(task_id=TASK, ss_id=SS, user_id=USER, status="Completed",
        ready_at=datetime.now(timezone.utc), result=UIActionMessage(task_id=TASK, ss_id=SS, text="saved"))
    owned = store.read_owned_task

    async def unavailable_after_auth(user_id, task_id):
        if getattr(store, "saw_auth", False):
            raise ActionStoreError()
        store.saw_auth = True
        return await owned(user_id, task_id)

    # Keep persistence replay available; only the later eligibility read fails.
    async def replay(_user, _request):
        return store.records[(TASK, SS)]

    store.read_owned_task = unavailable_after_auth
    store.save_or_replay = replay
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_bytes(binary_frame())
            assert socket.receive_json()["type"] == "ack"
            error = socket.receive_json()
            assert error["reason"] == "RESUME_UNAVAILABLE" and error["retryable"]


def test_database_wait_does_not_block_pongs_or_http():
    app, _, store, _ = application(ping_interval=.03, pong_timeout=.03)
    save = store.save_or_replay

    async def delayed_save(user, request):
        await asyncio.sleep(.12)
        return await save(user, request)

    store.save_or_replay = delayed_save
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            authenticate(socket)
            socket.send_bytes(binary_frame())
            pings = 0
            while True:
                message = socket.receive_json()
                if message['type'] == 'ping':
                    pings += 1
                    assert client.get('/health').status_code == 200
                    socket.send_json({'type': 'pong', 'task_id': str(TASK), 'ping_id': message['ping_id']})
                elif message['type'] == 'ack':
                    break
            assert pings >= 1


def test_missing_authentication_message_times_out_without_registering():
    app, channel, _, _ = application(auth_timeout=.02)
    with TestClient(app) as client:
        with client.websocket_connect("/api/apartment-search/ui-agent-action", headers={"origin": ORIGIN}) as socket:
            assert socket.receive_json()['reason'] == 'AUTH_FAILED'
    assert not channel.connections


async def test_restart_recovers_pending_record_without_a_socket():
    app, channel, store, calls = application()
    record = ActionRecord(task_id=TASK, ss_id=SS, user_id=USER, status='Pending', ready_at=datetime.now(timezone.utc))
    store.records[record.key] = record
    store.requests[record.key] = decode_action_frame(binary_frame())
    channel.start()
    try:
        async with asyncio.timeout(1):
            while store.records[record.key].status != 'Completed':
                await asyncio.sleep(.001)
        assert calls == [(TASK, SS)]
        assert store.records[record.key].result.text == 'fixture'
    finally:
        await channel.shutdown()
