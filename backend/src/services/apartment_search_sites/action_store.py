"""Short async RPCs; the commit, duplicate guard and cancellation check live in SQL."""

import json
import logging
from uuid import UUID

import httpx
from postgrest.exceptions import APIError
from pydantic import ValidationError

from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME
from src.exceptions.apartment_search_sites import ActionProtocolError, ActionStoreError
from src.schemas.apartment_ui_action import ActionIdentity, ActionRecord, ActionRequest, UIActionMessage

logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)


class ApartmentActionStore:
    def __init__(self, client):
        self.client = client

    async def _call(self, operation, user_id=None, identity=None, payload=None):
        try:
            response = await self.client.rpc("apartment_ui_action_operation", {
                "p_operation": operation, "p_user_id": str(user_id) if user_id else None,
                "p_task_id": str(identity.task_id) if identity else None,
                "p_ss_id": str(identity.ss_id) if identity and getattr(identity, "ss_id", None) else None,
                "p_payload": payload or {},
            }).execute()
            body = response.data
            if not isinstance(body, dict) or not ({"value", "reject"} & body.keys()):
                raise ValueError("Invalid action store response")
        except (APIError, httpx.HTTPError, ValueError, TypeError) as exc:
            raise ActionStoreError("Action storage is unavailable") from exc
        if body.get("reject"):
            raise ActionProtocolError(body["reject"], task_id=identity.task_id, ss_id=getattr(identity, "ss_id", None))
        return body

    @staticmethod
    def _record(value):
        try:
            return ActionRecord.model_validate(value)
        except (ValidationError, TypeError) as exc:
            raise ActionStoreError("Invalid saved action") from exc

    async def read_owned_task(self, user_id: UUID, task_id: UUID) -> str:
        from types import SimpleNamespace
        body = await self._call("owned", user_id, SimpleNamespace(task_id=task_id))
        if not isinstance(body["value"], dict):
            raise ActionStoreError("Invalid ownership response")
        state = body["value"].get("state")
        if state not in {"collecting", "waiting_for_user"}:
            raise ActionProtocolError("TASK_INACTIVE", task_id=task_id)
        return state

    async def save_or_replay(self, user_id: UUID, request: ActionRequest) -> ActionRecord:
        h = request.header
        body = await self._call("save", user_id, h, {
            "requirements": h.requirements, "target_site": h.target_site,
            "screenshot_hex": request.screenshot.hex(), "element_map": request.element_map,
            "fingerprint": request.fingerprint,
        })
        record = self._record(body["value"])
        logger.info(json.dumps({"event": "apartment.action_committed", "task_id": str(h.task_id),
                                "ss_id": str(h.ss_id), "user_id": str(user_id), "status": record.status,
                                "duplicate": not body["inserted"], "image_size": h.image_size,
                                "element_map_size": h.element_map_size}))
        return record

    async def read_action(self, user_id: UUID, identity: ActionIdentity) -> ActionRecord:
        return self._record((await self._call("read", user_id, identity))["value"])

    async def finish(self, record: ActionRecord, result: UIActionMessage | None, failure_reason=None) -> ActionRecord:
        body = await self._call("finish", record.user_id, record, {
            "result": result.model_dump(mode="json") if result else None, "failure_reason": failure_reason,
        })
        saved = self._record(body["value"])
        logger.info(json.dumps({"event": "apartment.action_outcome_committed", "task_id": str(saved.task_id),
                                "ss_id": str(saved.ss_id), "user_id": str(saved.user_id), "status": saved.status}))
        return saved

    async def list_pending(self) -> list[ActionRecord]:
        values = (await self._call("pending"))["value"]
        if not isinstance(values, list):
            raise ActionStoreError("Invalid pending action list")
        return [self._record(value) for value in values]
