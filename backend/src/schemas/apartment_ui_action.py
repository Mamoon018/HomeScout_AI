"""Bounded Flow-D/E/F contracts. The task/screenshot pair identifies one action."""

import hashlib
import json
import struct
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StringConstraints, ValidationError, model_validator

from src.exceptions.apartment_search_sites import ActionProtocolError

HEADER_LIMIT = 64 * 1024
IMAGE_LIMIT = 8 * 1024 * 1024
MAP_LIMIT = 2 * 1024 * 1024
FRAME_LIMIT = 4 + HEADER_LIMIT + IMAGE_LIMIT + MAP_LIMIT
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
TARGET_SITE = "https://www.apartments.com/"


class Closed(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ActionIdentity(Closed):
    task_id: UUID
    ss_id: UUID

    @property
    def key(self) -> tuple[UUID, UUID]:
        return self.task_id, self.ss_id


class AuthMessage(Closed):
    type: Literal["auth"]
    task_id: UUID
    access_token: str = Field(min_length=1, max_length=16384)


class PongMessage(Closed):
    type: Literal["pong"]
    task_id: UUID
    ping_id: UUID


class ResumeMessage(ActionIdentity):
    type: Literal["resume"]


class ActionHeader(ActionIdentity):
    type: Literal["action"]
    image_size: StrictInt = Field(gt=0, le=IMAGE_LIMIT)
    element_map_size: StrictInt = Field(gt=0, le=MAP_LIMIT)
    requirements: Annotated[str, StringConstraints(min_length=1, max_length=20000, pattern=r"\S")]
    target_site: Literal["https://www.apartments.com/"]


class ActionRequest(Closed):
    header: ActionHeader
    screenshot: bytes
    element_map: dict
    fingerprint: str


class UIActionMessage(ActionIdentity):
    type: Literal["action"] = "action"
    action: Literal["type"] = "type"
    element_id: StrictInt = Field(default=8, ge=0)
    text: str = Field(min_length=1, max_length=20000)


class ActionRecord(ActionIdentity):
    user_id: UUID
    status: Literal["Pending", "Failure", "Completed"]
    ready_at: datetime
    result: UIActionMessage | None = None
    failure_reason: str | None = None

    @model_validator(mode="after")
    def consistent_outcome(self):
        if (self.status == "Completed") != (self.result is not None):
            raise ValueError("Completed action requires a result exclusively")
        if (self.status == "Failure") != (self.failure_reason is not None):
            raise ValueError("Failed action requires a failure reason exclusively")
        if self.result is not None and self.result.key != self.key:
            raise ValueError("Saved result identity does not match its record")
        return self


def strict_json(value: str | bytes):
    def invalid_constant(_value):
        raise ValueError("Non-finite JSON number")

    return json.loads(value, parse_constant=invalid_constant)


def decode_action_frame(frame: bytes, *, header_limit=HEADER_LIMIT, image_limit=IMAGE_LIMIT,
                        map_limit=MAP_LIMIT) -> ActionRequest:
    task_id = ss_id = None
    try:
        if len(frame) < 4 or len(frame) > 4 + header_limit + image_limit + map_limit:
            raise ValueError("frame size")
        size = struct.unpack_from("!I", frame)[0]
        if not 0 < size <= header_limit or 4 + size > len(frame):
            raise ValueError("header size")
        raw = strict_json(frame[4:4 + size])
        header = ActionHeader.model_validate(raw)
        task_id, ss_id = header.task_id, header.ss_id
        if header.image_size > image_limit or header.element_map_size > map_limit:
            raise ValueError("component size")
        image_start, map_start = 4 + size, 4 + size + header.image_size
        if map_start + header.element_map_size != len(frame):
            raise ValueError("length mismatch")
        screenshot = frame[image_start:map_start]
        if not screenshot.startswith(PNG_SIGNATURE):
            raise ValueError("PNG signature")
        elements = strict_json(frame[map_start:])
        if not isinstance(elements, dict) or elements.get("task_id") != str(task_id) or elements.get("ss_id") != str(ss_id):
            raise ValueError("map identity")
        canonical = json.dumps(header.model_dump(mode="json"), sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
        digest = hashlib.sha256(struct.pack("!I", len(canonical)) + canonical + frame[image_start:]).hexdigest()
        return ActionRequest(header=header, screenshot=screenshot, element_map=elements, fingerprint=digest)
    except (ValueError, TypeError, UnicodeError, RecursionError, ValidationError) as exc:
        raise ActionProtocolError("INVALID_ACTION", task_id=task_id, ss_id=ss_id) from exc
