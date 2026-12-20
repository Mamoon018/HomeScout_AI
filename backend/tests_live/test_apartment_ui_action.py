"""Real PostgreSQL guarantees, isolated from the Supabase project.

Set APARTMENT_ACTION_TEST_DSN to a disposable loopback homescout_* database.
Run separately from tests/: python -m pytest tests_live/test_apartment_ui_action.py -q
"""

import asyncio
import json
import os
import struct
from uuid import uuid4

import pytest

from src.exceptions.apartment_search_sites import ActionProtocolError
from src.schemas.apartment_ui_action import ActionIdentity, UIActionMessage, decode_action_frame
from src.services.apartment_search_sites.action_store import ApartmentActionStore
from src.services.deep_search.feature_sample_runs.apartment_ui_action_sample_run import (
    MIGRATION, PNG, SqlRPCClient, prepare_database, seed_task, remove_seed,
)


@pytest.fixture
def dsn():
    pytest.importorskip('psycopg')
    value = os.environ.get('APARTMENT_ACTION_TEST_DSN')
    if not value:
        pytest.skip('APARTMENT_ACTION_TEST_DSN requires a disposable loopback database')
    prepare_database(value)
    return value


@pytest.fixture
def seeded(dsn):
    user, task, _, snapshot = seed_task(dsn)
    yield user, task, snapshot
    remove_seed(dsn, user)


@pytest.fixture
async def store(dsn):
    rpc = SqlRPCClient(dsn)
    yield ApartmentActionStore(rpc)
    await rpc.aclose()


def request(task, snapshot, ss=None):
    ss = ss or uuid4()
    elements = json.dumps({'task_id': str(task), 'ss_id': str(ss), 'data': {'content': '[8]<input>'}}).encode()
    header = json.dumps({'type': 'action', 'task_id': str(task), 'ss_id': str(ss), 'image_size': len(PNG),
                         'element_map_size': len(elements), 'requirements': snapshot['requirements'], 'target_site': snapshot['target_sites'][0]}).encode()
    return decode_action_frame(struct.pack('!I', len(header)) + header + PNG + elements)


async def test_real_bytes_concurrent_duplicate_and_conflicting_reuse(dsn, seeded, store):
    import psycopg
    user, task, snapshot = seeded
    message = request(task, snapshot)
    results = await asyncio.gather(*(store.save_or_replay(user, message) for _ in range(4)))
    assert all(result.status == 'Pending' for result in results)
    with psycopg.connect(dsn) as conn:
        count, image, elements = conn.execute('select count(*) over(),screenshot,element_map from public.apartment_ui_actions where task_id=%s', (task,)).fetchone()
        assert count == 1 and bytes(image) == PNG and elements == message.element_map
    changed = request(task, {**snapshot, 'requirements': 'Changed requirements'}, message.header.ss_id)
    with pytest.raises(ActionProtocolError, match='IDENTITY_CONFLICT'):
        await store.save_or_replay(user, changed)


async def test_reapplying_migration_preserves_rows_constraints_and_privileges(dsn, seeded, store):
    import psycopg
    user, task, snapshot = seeded
    message = request(task, snapshot)
    record = await store.save_or_replay(user, message)
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute(MIGRATION.read_text(encoding='utf-8'))
        conn.execute(MIGRATION.read_text(encoding='utf-8'))
        assert conn.execute('select count(*) from public.apartment_ui_actions where task_id=%s', (task,)).fetchone()[0] == 1
        assert not conn.execute("select has_table_privilege('authenticated','public.apartment_ui_actions','SELECT')").fetchone()[0]
        assert not conn.execute("select has_function_privilege('anon','public.apartment_ui_action_operation(text,uuid,uuid,uuid,jsonb)','EXECUTE')").fetchone()[0]
        assert conn.execute("select has_function_privilege('service_role','public.apartment_ui_action_operation(text,uuid,uuid,uuid,jsonb)','EXECUTE')").fetchone()[0]
    result = UIActionMessage(task_id=task, ss_id=message.header.ss_id, text='Persisted replay')
    assert (await store.finish(record, result)).result == result
    assert (await store.read_action(user, message.header)).result == result


async def test_cancelled_task_rejects_new_input_and_blocks_pending_completion(dsn, seeded, store):
    import psycopg
    user, task, snapshot = seeded
    message = request(task, snapshot)
    record = await store.save_or_replay(user, message)
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute("update public.apartment_search_tasks set state='cancelled' where task_id=%s", (task,))
    with pytest.raises(ActionProtocolError, match='TASK_INACTIVE'):
        await store.save_or_replay(user, request(task, snapshot))
    result = await store.finish(record, UIActionMessage(task_id=task, ss_id=message.header.ss_id, text='Never execute'))
    assert result.status == 'Failure' and result.failure_reason == 'TASK_INACTIVE'


async def test_owner_checks_do_not_disclose_other_users_records(dsn, seeded, store):
    user, task, snapshot = seeded
    record = await store.save_or_replay(user, request(task, snapshot))
    with pytest.raises(ActionProtocolError, match='TASK_NOT_FOUND'):
        await store.read_action(uuid4(), ActionIdentity(task_id=task, ss_id=record.ss_id))


def test_incompatible_existing_table_fails_without_losing_data(dsn, seeded):
    import psycopg
    with psycopg.connect(dsn) as conn:
        conn.execute('alter table public.apartment_ui_actions rename column screenshot to screenshot_incompatible')
        with pytest.raises(psycopg.Error, match='Incompatible apartment_ui_actions columns'):
            conn.execute(MIGRATION.read_text(encoding='utf-8'))
        conn.rollback()
        # The failed reapplication rolls back the incompatible change as well.
        conn.execute('select screenshot from public.apartment_ui_actions limit 1')
        assert conn.execute('select count(*) from public.apartment_search_tasks where task_id=%s', (seeded[1],)).fetchone()[0] == 1


async def test_competing_completions_preserve_first_committed_outcome(dsn, seeded, store):
    user, task, snapshot = seeded
    record = await store.save_or_replay(user, request(task, snapshot))
    first = UIActionMessage(task_id=task, ss_id=record.ss_id, text='First')
    second = first.model_copy(update={'text': 'Second'})
    outcomes = await asyncio.gather(store.finish(record, first), store.finish(record, second))
    assert outcomes[0].result == outcomes[1].result
    assert (await store.read_action(user, record)).result == outcomes[0].result
