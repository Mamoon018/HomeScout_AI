"""Flow-D/E/F transport. Socket lifetimes never own acknowledged completion work."""

import asyncio
import contextvars
import json
import logging
import re
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from uuid import UUID, uuid4

from fastapi import WebSocket, WebSocketDisconnect
from anyio import BrokenResourceError, ClosedResourceError, CancelScope
from pydantic import ValidationError

from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME, run_id_var
from src.exceptions.apartment_search_sites import ActionProtocolError, ActionStoreError
from src.schemas.apartment_ui_action import (
    AuthMessage, PongMessage, ResumeMessage, ActionIdentity, ActionRecord, UIActionMessage,
    decode_action_frame, strict_json,
)
from src.services.auth.access_token import TokenVerificationError, TokenExpiredError

logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)


@dataclass(eq=False)
class Connection:
    socket: WebSocket
    task_id: UUID
    user_id: UUID
    expires_at: float | None = None
    id: UUID = field(default_factory=uuid4)
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    pong: asyncio.Event = field(default_factory=asyncio.Event)
    ping_id: UUID | None = None
    first_pong: bool = False


class ActionChannel:
    def __init__(self, store, verifier, responsibility, *, origins, auth_timeout=10,
                 ping_interval=20, pong_timeout=10, header_limit=65536,
                 image_limit=8388608, map_limit=2097152):
        self.store, self.verifier, self.responsibility = store, verifier, responsibility
        self.origins = frozenset(origins)
        if any(not re.fullmatch(r"chrome-extension://[a-p]{32}", origin) for origin in self.origins):
            raise ValueError("WebSocket origins must be exact chrome-extension:// origins")
        self.auth_timeout, self.ping_interval, self.pong_timeout = auth_timeout, ping_interval, pong_timeout
        self.limits = dict(header_limit=header_limit, image_limit=image_limit, map_limit=map_limit)
        self.connections: dict[UUID, Connection] = {}
        self.jobs: dict[tuple[UUID, UUID], asyncio.Task] = {}
        self.executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="apartment-jwt")
        self.verification_slots = asyncio.Semaphore(4)
        self.recovery_task = None
        self.closing = False

    def log(self, event, connection=None, *, level=logging.INFO, **fields):
        context = {"connection_id": str(connection.id), "task_id": str(connection.task_id),
                   "user_id": str(connection.user_id)} if connection else {}
        logger.log(level, json.dumps({"event": "apartment." + event, **context, **fields}))

    def start(self):
        self.recovery_task = asyncio.create_task(self._recover(), name="apartment-action-recovery")

    async def _recover(self):
        while not self.closing:
            try:
                for record in await self.store.list_pending():
                    self._schedule(record)
            except ActionStoreError as exc:
                self.log("action_recovery_unavailable", level=logging.WARNING, error_class=type(exc).__name__)
            await asyncio.sleep(10)

    async def _verify(self, token):
        await self.verification_slots.acquire()
        loop = asyncio.get_running_loop()
        context = contextvars.copy_context()
        future = loop.run_in_executor(self.executor, context.run, self.verifier.verify, token)
        # A cancelled authentication must not free a slot while its thread is running.
        def verified(done):
            self.verification_slots.release()
            if not done.cancelled():
                done.exception()  # Observe late failures after authentication cancellation.
        future.add_done_callback(verified)
        return await asyncio.shield(future)

    async def authenticate(self, socket):
        async with asyncio.timeout(self.auth_timeout):
            message = await socket.receive()
            if not message.get("text") or len(message["text"].encode()) > 32768:
                raise ActionProtocolError("AUTH_REQUIRED")
            auth = AuthMessage.model_validate(strict_json(message["text"]))
            verified = await self._verify(auth.access_token)
            user_id = UUID(verified.subject)
            await self.store.read_owned_task(user_id, auth.task_id)
            return Connection(socket, auth.task_id, user_id, verified.expires_at)

    async def register(self, connection):
        old = self.connections.get(connection.task_id)
        self.connections[connection.task_id] = connection
        self.log("connection_registered", connection, replaced=str(old.id) if old else None)
        if old is not None:
            await self._close(old, 4001, "REPLACED")

    def unregister(self, connection):
        if self.connections.get(connection.task_id) is connection:
            del self.connections[connection.task_id]
            self.log("connection_removed", connection)

    async def _close(self, connection, code=1000, reason=""):
        async with connection.send_lock:
            try:
                async with asyncio.timeout(3):
                    await connection.socket.close(code=code, reason=reason)
            except (RuntimeError, OSError, WebSocketDisconnect, TimeoutError, BrokenResourceError, ClosedResourceError):
                pass  # Closing an already disconnected transport has no further side effect.

    async def send_current(self, task_id, message):
        connection = self.connections.get(task_id)
        if connection is None:
            self.log("action_delivery_deferred", level=logging.WARNING, task_id=str(task_id), type=message["type"])
            return False
        async with connection.send_lock:
            if self.connections.get(task_id) is not connection:
                return False
            try:
                async with asyncio.timeout(5):
                    await connection.socket.send_json(message)
                return True
            except (RuntimeError, OSError, WebSocketDisconnect, TimeoutError, BrokenResourceError, ClosedResourceError):
                self.unregister(connection)
                self.log("action_send_failed", connection, level=logging.WARNING, type=message["type"])
                return False

    async def serve(self, socket):
        if self.closing or socket.headers.get("origin") not in self.origins or len(self.connections) >= 128:
            await socket.close(code=1008)
            return
        await socket.accept()
        connection = None
        owned_tasks = set()
        token = None
        try:
            connection = await self.authenticate(socket)
            token = run_id_var.set(str(connection.task_id))
            await self.register(connection)
            await self.send_current(connection.task_id, {"type": "ready", "task_id": str(connection.task_id), "connection_id": str(connection.id)})
            owned_tasks = {asyncio.create_task(self.receive(connection)), asyncio.create_task(self.heartbeat(connection))}
            done, _ = await asyncio.wait(owned_tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except TokenExpiredError:
            await socket.send_json(self._error("AUTH_EXPIRED", retryable=True))
            await socket.close(code=4401)
        except (TokenVerificationError, ValidationError, ValueError, TimeoutError):
            self.log("socket_rejected", connection, level=logging.WARNING, reason="AUTH_FAILED")
            try:
                await socket.send_json(self._error("AUTH_FAILED"))
                await socket.close(code=4401)
            except (RuntimeError, OSError, WebSocketDisconnect):
                pass
        except ActionProtocolError as exc:
            self.log("socket_rejected", connection, level=logging.WARNING, reason=exc.reason)
            if connection:
                await self.send_current(connection.task_id, self._reject(exc))
            else:
                await socket.send_json(self._reject(exc))
            await socket.close(code=1008)
        except ActionStoreError:
            self.log("socket_storage_unavailable", connection, level=logging.WARNING)
            await socket.close(code=1013)
        except (WebSocketDisconnect, OSError, RuntimeError):
            self.log("socket_disconnected", connection)
        finally:
            if connection:
                self.unregister(connection)
            if token is not None:
                run_id_var.reset(token)
            # Finish connection cleanup even when the ASGI request scope is
            # cancelled immediately after the peer's disconnect frame.
            with CancelScope(shield=True):
                for task in owned_tasks:
                    task.cancel()
                await asyncio.gather(*owned_tasks, return_exceptions=True)
                if connection:
                    await self._close(connection)

    @staticmethod
    def _error(reason, identity=None, retryable=False):
        return {"type": "error", "reason": reason, "retryable": retryable,
                "task_id": str(identity.task_id) if identity else None,
                "ss_id": str(identity.ss_id) if identity and getattr(identity, "ss_id", None) else None}

    @staticmethod
    def _reject(exc):
        return {"type": "reject", "reason": exc.reason,
                "task_id": str(exc.task_id) if exc.task_id else None,
                "ss_id": str(exc.ss_id) if exc.ss_id else None}

    async def receive(self, connection):
        handlers = set()
        try:
            while self.connections.get(connection.task_id) is connection:
                frame = await connection.socket.receive()
                if frame["type"] == "websocket.disconnect":
                    return
                if connection.expires_at and time.time() >= connection.expires_at:
                    await self._close(connection, 4401, "AUTH_EXPIRED")
                    return
                try:
                    if frame.get("bytes") is not None:
                        request = decode_action_frame(frame["bytes"], **self.limits)
                        identity = request.header
                        if not connection.first_pong:
                            raise ActionProtocolError("PONG_REQUIRED", task_id=identity.task_id, ss_id=identity.ss_id)
                        operation = lambda request=request: self.accept_action(connection, request)
                    else:
                        text = frame.get("text", "")
                        if len(text.encode()) > 32768:
                            raise ActionProtocolError("INVALID_CONTROL")
                        raw = strict_json(text)
                        if isinstance(raw, dict) and raw.get("type") == "pong":
                            pong = PongMessage.model_validate(raw)
                            if pong.task_id != connection.task_id or pong.ping_id != connection.ping_id:
                                raise ActionProtocolError("INVALID_PONG", task_id=pong.task_id)
                            connection.first_pong = True
                            connection.pong.set()
                            continue
                        identity = ResumeMessage.model_validate(raw)
                        operation = lambda identity=identity: self.resume(connection, identity)
                    if identity.task_id != connection.task_id:
                        raise ActionProtocolError("TASK_MISMATCH", task_id=identity.task_id, ss_id=identity.ss_id)
                    if len(handlers) >= 2:
                        await self._close(connection, 1013, "BUSY")
                        return
                    # The receive loop must keep accepting pongs during database waits.
                    task = asyncio.create_task(self._run_handler(connection, operation))
                    handlers.add(task)
                    task.add_done_callback(handlers.discard)
                except (ValidationError, ValueError, TypeError, RecursionError):
                    await self.send_current(connection.task_id, self._reject(ActionProtocolError("INVALID_CONTROL")))
                except ActionProtocolError as exc:
                    self.log("action_rejected", connection, level=logging.WARNING, reason=exc.reason,
                             ss_id=str(exc.ss_id) if exc.ss_id else None, diagnostics=exc.diagnostics)
                    await self.send_current(connection.task_id, self._reject(exc))
        finally:
            for task in handlers:
                task.cancel()
            await asyncio.gather(*handlers, return_exceptions=True)

    async def _run_handler(self, connection, operation):
        try:
            await operation()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            self.log("action_handler_failed", connection, level=logging.ERROR, error_class=type(exc).__name__)
            await self._close(connection, 1011, "INTERNAL_ERROR")

    async def heartbeat(self, connection):
        while self.connections.get(connection.task_id) is connection:
            if connection.expires_at and time.time() >= connection.expires_at:
                await self._close(connection, 4401, "AUTH_EXPIRED")
                return
            started = asyncio.get_running_loop().time()
            connection.ping_id = uuid4()
            connection.pong.clear()
            if not await self.send_current(connection.task_id, {"type": "ping", "task_id": str(connection.task_id), "ping_id": str(connection.ping_id)}):
                return
            try:
                await asyncio.wait_for(connection.pong.wait(), self.pong_timeout)
            except TimeoutError:
                self.log("heartbeat_expired", connection, level=logging.WARNING, ping_id=str(connection.ping_id))
                await self._close(connection, 4000, "PONG_TIMEOUT")
                return
            await asyncio.sleep(max(0, self.ping_interval - (asyncio.get_running_loop().time() - started)))

    async def accept_action(self, connection, request):
        try:
            if self.connections.get(connection.task_id) is not connection:
                return
            record = await self.store.save_or_replay(connection.user_id, request)
        except ActionProtocolError as exc:
            self.log("action_rejected", connection, level=logging.WARNING, reason=exc.reason)
            await self.send_current(connection.task_id, self._reject(exc))
            return
        except ActionStoreError:
            self.log("action_save_failed", connection, level=logging.WARNING, ss_id=str(request.header.ss_id))
            await self.send_current(connection.task_id, self._error("SAVE_FAILED", request.header, True))
            return
        sent = await self.send_current(record.task_id, {"type": "ack", "task_id": str(record.task_id), "ss_id": str(record.ss_id)})
        if sent:
            self.log("action_ack_sent", connection, ss_id=str(record.ss_id))
        try:
            await self._dispatch(record, request)
        except ActionProtocolError as exc:
            await self.send_current(connection.task_id, self._reject(exc))
        except ActionStoreError:
            # Acceptance already committed. Never advertise SAVE_FAILED after ACK.
            await self.send_current(connection.task_id, self._error("RESUME_UNAVAILABLE", record, True))

    async def resume(self, connection, identity):
        try:
            await self._dispatch(await self.store.read_action(connection.user_id, identity))
        except ActionProtocolError as exc:
            await self.send_current(connection.task_id, self._reject(exc))
        except ActionStoreError:
            await self.send_current(connection.task_id, self._error("RESUME_UNAVAILABLE", identity, True))

    async def _dispatch(self, record, request=None):
        if record.status == "Pending":
            self._schedule(record, request)
        elif record.status == "Completed":
            await self.store.read_owned_task(record.user_id, record.task_id)
            await self.send_current(record.task_id, record.result.model_dump(mode="json"))
        else:
            await self.send_current(record.task_id, self._error("TASK_FAILED", record))

    def _schedule(self, record, request=None):
        if self.closing or record.key in self.jobs or len(self.jobs) >= 64:
            return
        task = asyncio.create_task(self.complete(record, request), name=f"apartment-action:{record.task_id}:{record.ss_id}")
        self.jobs[record.key] = task
        task.add_done_callback(lambda _done: self.jobs.pop(record.key, None))

    async def complete(self, record, request=None):
        token = run_id_var.set(str(record.task_id))
        try:
            # A transient recovery read failure leaves the acknowledged action
            # pending, just like an uncertain completion write.
            if request is None:
                try:
                    request = await self.store.read_request(record.user_id, record)
                except ActionProtocolError as exc:
                    if exc.reason != "TASK_INACTIVE":
                        raise
                    # Cancellation can precede restart recovery. Persist the terminal
                    # outcome without sending a cancelled task's capture to the LLM.
                    await self._dispatch(await self.store.finish(record, None, "TASK_INACTIVE"))
                    return
            try:
                result = UIActionMessage.model_validate(await self.responsibility.responder(record, request))
                if result.identity_key != record.key:
                    raise ValueError("Responder identity mismatch")
                failure = None
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.log("action_responder_failed", level=logging.ERROR, task_id=str(record.task_id),
                         ss_id=str(record.ss_id), error_class=type(exc).__name__)
                result, failure = None, "TASK_FAILED"
            saved = await self.store.finish(record, result, failure)
            await self._dispatch(saved)
        except ActionProtocolError as exc:
            self.log("action_delivery_rejected", level=logging.WARNING, task_id=str(record.task_id), reason=exc.reason)
        except ActionStoreError:
            # Keep Pending when commit is uncertain; the recovery loop will retry it.
            self.log("action_completion_unavailable", level=logging.WARNING, task_id=str(record.task_id), ss_id=str(record.ss_id))
        finally:
            run_id_var.reset(token)

    async def shutdown(self):
        self.closing = True
        tasks = [*self.jobs.values(), *([self.recovery_task] if self.recovery_task else [])]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.gather(*(self._close(c, 1001, "SHUTDOWN") for c in list(self.connections.values())))
        self.connections.clear()
        await asyncio.to_thread(self.executor.shutdown, wait=True, cancel_futures=True)
