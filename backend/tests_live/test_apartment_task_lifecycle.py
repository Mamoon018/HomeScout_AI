"""Opt-in real database checks AFTER the user applies the migration.

Run separately from tests/ (its conftest substitutes fake Supabase settings):
  python -m pytest tests_live/test_apartment_task_lifecycle.py -q

Needs APARTMENT_TEST_USER_ID_A/B (dedicated existing auth.users), Supabase settings.
Direct checks also need SUPABASE_DB_URL and tests_live/requirements.txt.
Only the explicitly opted-in rerun test applies SQL; normal tests never migrate.
"""

import asyncio
import os
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from dotenv import dotenv_values

from src.clients.supabase import create_supabase_db_client
from src.core.config import Settings
from src.exceptions.apartment_search_sites import TaskConflictError, TaskNotFoundError
from src.schemas.apartment_search_sites import AnalysisOutcome, ExtensionEvent, StartTaskRequest, TaskInputSnapshot, TaskResults
from src.services.apartment_search_sites.task_coordinator import ApartmentSearchCoordinator
from src.services.apartment_search_sites.task_store import ApartmentTaskStore, TASK_TABLE

BACKEND = Path(__file__).resolve().parents[1]
MIGRATION = BACKEND / "supabase/migrations/20261206000000_create_apartment_search_tasks.sql"


@pytest.fixture
def apartment_env():
    values = {**dotenv_values(BACKEND / ".env"), **os.environ}
    if not values.get("APARTMENT_TEST_USER_ID_A") or not values.get("APARTMENT_TEST_USER_ID_B"):
        pytest.skip("Set APARTMENT_TEST_USER_ID_A/B to dedicated development auth users")
    return values


@pytest.fixture
async def apartment_db(apartment_env):
    settings = Settings()
    if not settings.supabase_service_role_key:
        pytest.skip("SUPABASE_SERVICE_ROLE_KEY is required")
    client = await create_supabase_db_client(settings)
    yield client
    await client.postgrest.aclose()


@pytest.fixture
def apartment_users(apartment_env):
    return UUID(apartment_env["APARTMENT_TEST_USER_ID_A"]), UUID(apartment_env["APARTMENT_TEST_USER_ID_B"])


@pytest.fixture
def sql_connection(apartment_env):
    psycopg = pytest.importorskip("psycopg")
    if not apartment_env.get("SUPABASE_DB_URL"):
        pytest.skip("SUPABASE_DB_URL is required for direct database checks")
    with psycopg.connect(apartment_env["SUPABASE_DB_URL"], autocommit=True, connect_timeout=10) as conn:
        yield conn


def start_request():
    return StartTaskRequest(idempotency_key=uuid4(),input=TaskInputSnapshot(
        requirements="Dedicated lifecycle integration fixture",target_sites=("Mock Integration Rentals",)))


async def no_analysis(handoff):
    await asyncio.sleep(60)


async def test_real_concurrent_starts_replay_and_one_active(apartment_db, apartment_users):
    user, _ = apartment_users
    store = ApartmentTaskStore(apartment_db)
    first, second = ApartmentSearchCoordinator(store,analyze=no_analysis), ApartmentSearchCoordinator(store,analyze=no_analysis)
    body = start_request()
    a, b = await asyncio.gather(first.start_task(user,body), second.start_task(user,body))
    try:
        assert a.task_id == b.task_id
        outcomes = await asyncio.gather(first.start_task(user,start_request()),second.start_task(user,start_request()),return_exceptions=True)
        assert all(isinstance(outcome,TaskConflictError) for outcome in outcomes)
        result = await apartment_db.table(TASK_TABLE).select("task_id").eq("user_id",str(user)).in_("state",["created","collecting","waiting_for_user","analyzing"]).execute()
        assert len(result.data) == 1
    finally:
        await first.cancel_task(user,a.task_id)
        await apartment_db.table(TASK_TABLE).delete().eq("task_id",str(a.task_id)).eq("user_id",str(user)).execute()


async def test_real_done_claim_cancel_and_original_late_write(apartment_db, apartment_users):
    user, other = apartment_users
    store = ApartmentTaskStore(apartment_db)
    task = await store.create_or_replay(user,start_request(),str(uuid4()))
    try:
        with pytest.raises(TaskNotFoundError):
            await store.cancel(other,task.task_id)
        updates = await asyncio.gather(*(store.apply_extension_event(user,task.task_id,ExtensionEvent(status="done")) for _ in range(5)))
        handoffs = [update.handoff for update in updates if update.handoff]
        assert len(handoffs) == 1
        await store.cancel(user,task.task_id)
        before = (await apartment_db.table(TASK_TABLE).select("*").eq("task_id",str(task.task_id)).eq("user_id",str(user)).single().execute()).data
        assert not await store.finish(handoffs[0],AnalysisOutcome(kind="complete",results=TaskResults(listings=(),market_summary="late")))
        callback = await store.apply_extension_event(user,task.task_id,ExtensionEvent(status="working",stage="late"))
        after = (await apartment_db.table(TASK_TABLE).select("*").eq("task_id",str(task.task_id)).eq("user_id",str(user)).single().execute()).data
        assert callback.directive.directive == "stop" and before == after and after["results"] is None
    finally:
        await store.cancel(user,task.task_id)
        await apartment_db.table(TASK_TABLE).delete().eq("task_id",str(task.task_id)).eq("user_id",str(user)).execute()


async def test_real_completion_results_and_monotonic_timestamps(apartment_db, apartment_users):
    user, _ = apartment_users
    store = ApartmentTaskStore(apartment_db)
    task = await store.create_or_replay(user,start_request(),str(uuid4()))
    try:
        first = await store.read_status(user,task.task_id)
        second = await store.apply_extension_event(user,task.task_id,ExtensionEvent(status="working"))
        claim = await store.apply_extension_event(user,task.task_id,ExtensionEvent(status="done"))
        result = TaskResults(listings=(),market_summary="empty is valid")
        assert await store.finish(claim.handoff,AnalysisOutcome(kind="complete",results=result))
        completed = await store.read_status(user,task.task_id)
        assert first.updated_at < second.directive.updated_at < claim.directive.updated_at < completed.updated_at
        assert await store.read_results(user,task.task_id) == result
        assert (await store.read_status(user,task.task_id)).updated_at == completed.updated_at
        assert len(completed.model_dump(mode="json")["updated_at"].split(".")[1].removesuffix("Z")) == 6
    finally:
        await apartment_db.table(TASK_TABLE).delete().eq("task_id",str(task.task_id)).eq("user_id",str(user)).execute()


def test_real_permissions_and_constraints(sql_connection):
    conn = sql_connection
    assert conn.execute("select relrowsecurity from pg_class where oid='public.apartment_search_tasks'::regclass").fetchone()[0]
    for role in ("anon","authenticated"):
        assert not conn.execute("select has_function_privilege(%s,'public.apartment_task_operation(text,uuid,uuid,jsonb)','EXECUTE')",(role,)).fetchone()[0]
        assert not conn.execute("select has_table_privilege(%s,'public.apartment_search_tasks','SELECT')",(role,)).fetchone()[0]
    assert conn.execute("select has_function_privilege('service_role','public.apartment_task_operation(text,uuid,uuid,jsonb)','EXECUTE')").fetchone()[0]
    definition = conn.execute("select indexdef from pg_indexes where indexname='apartment_tasks_one_active_user'").fetchone()[0]
    assert "UNIQUE" in definition and "WHERE" in definition


def test_real_unique_index_and_publication_constraint(sql_connection, apartment_users):
    conn, user = sql_connection, apartment_users[0]
    psycopg = pytest.importorskip("psycopg")
    # Roll back all fixture writes; never create schema here.
    with conn.transaction():
        tid = uuid4()
        conn.execute("insert into public.apartment_search_tasks(task_id,user_id,idempotency_key,request_fingerprint,input_snapshot,state) values(%s,%s,%s,'test','{}','collecting')",(tid,user,uuid4()))
        with pytest.raises(psycopg.errors.UniqueViolation), conn.transaction():
            conn.execute("insert into public.apartment_search_tasks(user_id,idempotency_key,request_fingerprint,input_snapshot,state) values(%s,%s,'test','{}','collecting')",(user,uuid4()))
        with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
            conn.execute("insert into public.apartment_search_tasks(user_id,idempotency_key,request_fingerprint,input_snapshot,state) values(%s,%s,'test','{}','completed')",(user,uuid4()))
        conn.execute("delete from public.apartment_search_tasks where task_id=%s",(tid,))


def test_migration_rerun_preserves_row_and_schema(sql_connection, apartment_users, apartment_env):
    if apartment_env.get("APARTMENT_TEST_MIGRATION_RERUN") != "1":
        pytest.skip("Only set APARTMENT_TEST_MIGRATION_RERUN=1 when explicitly authorizing migration execution")
    conn, user = sql_connection, apartment_users[0]
    with conn.transaction():
        conn.execute(MIGRATION.read_text(encoding="utf-8"))
        tid = uuid4()
        conn.execute("insert into public.apartment_search_tasks(task_id,user_id,idempotency_key,request_fingerprint,input_snapshot,state) values(%s,%s,%s,'rerun','{}','cancelled')",(tid,user,uuid4()))
        before = conn.execute("select * from public.apartment_search_tasks where task_id=%s",(tid,)).fetchone()
        counts = conn.execute("select (select count(*) from pg_indexes where tablename='apartment_search_tasks'),(select count(*) from pg_trigger where tgrelid='public.apartment_search_tasks'::regclass and not tgisinternal)").fetchone()
        conn.execute(MIGRATION.read_text(encoding="utf-8"))
        assert conn.execute("select * from public.apartment_search_tasks where task_id=%s",(tid,)).fetchone() == before
        assert conn.execute("select (select count(*) from pg_indexes where tablename='apartment_search_tasks'),(select count(*) from pg_trigger where tgrelid='public.apartment_search_tasks'::regclass and not tgisinternal)").fetchone() == counts
        conn.execute("delete from public.apartment_search_tasks where task_id=%s",(tid,))
