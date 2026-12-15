"""Responsibility declaration only. Domain mechanisms/stage methods are not defined yet."""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timezone

from src.schemas.apartment_ui_action import ActionRecord, UIActionMessage


async def dummy_response(record: ActionRecord) -> UIActionMessage:
    # ready_at is durable; reconnect/restart does not restart the delay.
    await asyncio.sleep(max(0, (record.ready_at - datetime.now(timezone.utc)).total_seconds()))
    return UIActionMessage(task_id=record.task_id, ss_id=record.ss_id, element_id=8,
                          text="Apartment in new York city with rent under 2500 dollars")


@dataclass(frozen=True)
class UIAgentAction:
    responder: Callable[[ActionRecord], Awaitable[UIActionMessage]] = dummy_response
