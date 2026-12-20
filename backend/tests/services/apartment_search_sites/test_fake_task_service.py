import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from src.exceptions.apartment_search_sites import TaskConflictError, TaskNotFoundError
from src.schemas.apartment_search_sites import StartTaskRequest, TaskInputSnapshot
from src.services.apartment_search_sites.fake_task_service import FakeApartmentTaskService
from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME


def request(key=None, text='A compact apartment near the river in Erfurt'):
    return StartTaskRequest(idempotency_key=key or uuid4(), input=TaskInputSnapshot(requirements=text, target_sites=('Demo Rentals',)))


@pytest.mark.asyncio
async def test_replay_conflicts_and_concurrent_active_slot():
    service = FakeApartmentTaskService()
    user, body = uuid4(), request()
    first, replay = await asyncio.gather(service.start_task(user, body), service.start_task(user, body))
    assert first == replay
    with pytest.raises(TaskConflictError, match='different input') as failure:
        await service.start_task(user, request(body.idempotency_key, 'Changed input'))
    assert failure.value.code == 'idempotency_key_reused'
    with pytest.raises(TaskConflictError) as failure:
        await service.start_task(user, request())
    assert failure.value.code == 'task_already_active'
    assert failure.value.task_id == first.task_id
    with pytest.raises(TaskNotFoundError):
        await service.get_task_status(uuid4(), first.task_id)


@pytest.mark.asyncio
async def test_elapsed_progression_cancel_replay_microseconds_and_restart():
    now = datetime(2026, 12, 7, tzinfo=timezone.utc)
    service = FakeApartmentTaskService(clock=lambda: now, scenario='waiting')
    user = uuid4()
    first = await service.start_task(user, request())
    assert (await service.get_task_status(user, first.task_id)).updated_at == first.updated_at
    now += timedelta(seconds=12)
    assert (await service.get_task_status(user, first.task_id)).state == 'waiting_for_user'
    cancelled = await service.cancel_task(user, first.task_id)
    assert cancelled.updated_at.microsecond == 1
    assert await service.cancel_task(user, first.task_id) == cancelled
    now += timedelta(seconds=100)
    assert (await service.get_task_status(user, first.task_id)).state == 'cancelled'
    assert (await service.start_task(user, request())).task_id != first.task_id
    assert await FakeApartmentTaskService().get_latest_task(user) is None


@pytest.mark.asyncio
@pytest.mark.parametrize('scenario,terminal', [('happy', 'completed'), ('failed', 'failed'), ('stalled', 'stalled')])
async def test_terminal_elapsed_before_cancel(scenario, terminal):
    now = datetime(2026, 12, 7, tzinfo=timezone.utc)
    service = FakeApartmentTaskService(clock=lambda: now, scenario=scenario)
    user = uuid4()
    first = await service.start_task(user, request())
    now += timedelta(seconds=41)
    with pytest.raises(TaskConflictError) as failure:
        await service.cancel_task(user, first.task_id)
    assert failure.value.code == 'terminal_task'
    status = await service.get_task_status(user, first.task_id)
    assert status.state == terminal
    assert status.stage == ('Analyzing listings' if terminal == 'completed' else first.stage)


@pytest.mark.asyncio
async def test_state_change_logs_link_intent_to_task_without_requirement_text(caplog, monkeypatch):
    logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
    monkeypatch.setattr(logger, 'propagate', True)
    user, body = uuid4(), request()
    with caplog.at_level(logging.INFO, logger=APARTMENT_SEARCH_LOGGER_NAME):
        service = FakeApartmentTaskService()
        task = await service.start_task(user, body)
        await service.cancel_task(user, task.task_id)
    records = [json.loads(record.message) for record in caplog.records if record.name == APARTMENT_SEARCH_LOGGER_NAME]
    created = next(record for record in records if record['event'] == 'apartment.fake_created')
    assert created['idempotency_key'] == str(body.idempotency_key)
    assert created['task_id'] == str(task.task_id)
    assert created['user_id'] == str(user)
    assert any(record.get('state') == 'cancelled' for record in records)
    assert body.input.requirements not in caplog.text
