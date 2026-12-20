"""Explicit development/test lifecycle fake. One instance, one process, no persistence."""

import asyncio
import json
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal
from uuid import UUID, uuid4

from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME
from src.exceptions.apartment_search_sites import ProcessingUnavailableError, TaskConflictError, TaskNotFoundError, TaskResultError
from src.schemas.apartment_search_sites import (
    TERMINAL_STATES, ExtensionDirective, ExtensionEvent, StartTaskRequest, TaskReference, TaskResults, TaskState, TaskStatus,
)

Scenario = Literal['happy', 'waiting', 'failed', 'stalled']
logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)


@dataclass
class FakeTaskRecord:
    user_id: UUID
    request: StartTaskRequest
    created_at: datetime
    snapshot: TaskReference


class FakeApartmentTaskService:
    """Simulate the existing service boundary without invoking processing or the database."""

    def __init__(self, *, scenario: Scenario = 'happy', clock: Callable[[], datetime] | None = None):
        if scenario not in ('happy', 'waiting', 'failed', 'stalled'):
            raise ValueError('Unknown apartment task scenario')
        self.scenario = scenario
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._records: dict[UUID, FakeTaskRecord] = {}
        self._keys: dict[tuple[UUID, UUID], UUID] = {}
        self._lock = asyncio.Lock()
        logger.info(json.dumps({'event': 'apartment.fake_selected', 'scenario': scenario, 'scope': 'process_local'}))

    def _owned(self, user_id: UUID, task_id: UUID) -> FakeTaskRecord:
        record = self._records.get(task_id)
        if record is None or record.user_id != user_id:
            raise TaskNotFoundError('Task not found')
        return record

    def _change(self, record: FakeTaskRecord, state: TaskState, stage: str | None, now: datetime) -> None:
        previous = record.snapshot
        if previous.state == state and previous.stage == stage:
            return
        record.snapshot = TaskReference(task_id=previous.task_id, state=state, stage=stage,
                                        updated_at=max(now, previous.updated_at + timedelta(microseconds=1)))
        logger.info(json.dumps({'event': 'apartment.fake_transition', 'task_id': str(previous.task_id),
                                'user_id': str(record.user_id), 'previous_state': previous.state,
                                'state': state, 'previous_stage': previous.stage, 'stage': stage,
                                'updated_at': record.snapshot.model_dump(mode='json')['updated_at']}))

    def _advance(self, record: FakeTaskRecord, now: datetime) -> None:
        if record.snapshot.state in TERMINAL_STATES or now <= record.snapshot.updated_at:
            return
        elapsed = (now - record.created_at).total_seconds()
        # Snapshot reflects time, never how many times status was requested.
        if elapsed >= 40:
            final = {'failed': TaskState.FAILED, 'stalled': TaskState.STALLED}.get(self.scenario, TaskState.COMPLETED)
            self._change(record, final, record.snapshot.stage if final != TaskState.COMPLETED else 'Analyzing listings', now)
        elif elapsed >= 25:
            self._change(record, TaskState.ANALYZING, 'Analyzing listings', now)
        elif elapsed >= 10 and self.scenario == 'waiting':
            self._change(record, TaskState.WAITING, 'Waiting for sign-in', now)

    async def start_task(self, user_id: UUID, request: StartTaskRequest) -> TaskReference:
        async with self._lock:
            now = self._clock()
            key = (user_id, request.idempotency_key)
            if key in self._keys:
                record = self._records[self._keys[key]]
                if record.request.input != request.input:
                    raise TaskConflictError('Key was used with different input', code='idempotency_key_reused')
                self._advance(record, now)
                return record.snapshot
            for record in self._records.values():
                if record.user_id == user_id:
                    self._advance(record, now)
                    if record.snapshot.state not in TERMINAL_STATES:
                        raise TaskConflictError('A task is already active', code='task_already_active', task_id=record.snapshot.task_id)
            snapshot = TaskReference(task_id=uuid4(), state=TaskState.COLLECTING, stage='Collecting listings', updated_at=now)
            self._records[snapshot.task_id] = FakeTaskRecord(user_id, request, now, snapshot)
            self._keys[key] = snapshot.task_id
            logger.info(json.dumps({'event': 'apartment.fake_created', 'idempotency_key': str(request.idempotency_key),
                                    'task_id': str(snapshot.task_id), 'user_id': str(user_id), 'state': snapshot.state,
                                    'updated_at': snapshot.model_dump(mode='json')['updated_at']}))
            return snapshot

    async def get_task_status(self, user_id: UUID, task_id: UUID) -> TaskStatus:
        async with self._lock:
            record = self._owned(user_id, task_id)
            self._advance(record, self._clock())
            return TaskStatus(**record.snapshot.model_dump(exclude={'task_id'}))

    async def cancel_task(self, user_id: UUID, task_id: UUID) -> TaskReference:
        async with self._lock:
            record = self._owned(user_id, task_id)
            now = self._clock()
            self._advance(record, now)
            if record.snapshot.state == TaskState.CANCELLED:
                return record.snapshot
            if record.snapshot.state in TERMINAL_STATES:
                raise TaskConflictError('Task has already ended', code='terminal_task', task_id=task_id)
            self._change(record, TaskState.CANCELLED, record.snapshot.stage, now)
            return record.snapshot

    async def get_latest_task(self, user_id: UUID) -> TaskReference | None:
        async with self._lock:
            records = [record for record in self._records.values() if record.user_id == user_id]
            if not records:
                return None
            record = max(records, key=lambda item: item.created_at)
            self._advance(record, self._clock())
            return record.snapshot

    async def get_task_results(self, user_id: UUID, task_id: UUID) -> TaskResults:
        self._owned(user_id, task_id)
        raise TaskResultError('Results are not provided by the frontend development fake', task_id=task_id)

    async def handle_extension_event(self, user_id: UUID, task_id: UUID, event: ExtensionEvent) -> ExtensionDirective:
        self._owned(user_id, task_id)
        raise ProcessingUnavailableError('Extension execution is not provided by the frontend development fake', task_id=task_id)

    async def save_collection(self, user_id: UUID, task_id: UUID, request):
        self._owned(user_id, task_id)
        raise ProcessingUnavailableError('Collection persistence is not provided by the development fake', task_id=task_id)

    async def report_stuck(self, user_id: UUID, task_id: UUID, report):
        self._owned(user_id, task_id)
        raise ProcessingUnavailableError('UI-agent execution is not provided by the development fake', task_id=task_id)
