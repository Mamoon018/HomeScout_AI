"""Seeded real-Chrome/WebSocket/PostgreSQL Flow-D/E/F sample; no earlier mechanism runs.

From backend/: python -m src.services.deep_search.feature_sample_runs.apartment_ui_action_sample_run
Set APARTMENT_ACTION_TEST_DSN to a disposable loopback database named homescout_*.
Uses real production stores/channels and a sample-only SQL RPC adapter instead of hosted
PostgREST. Never reads production database credentials or modifies the production build.
"""

import argparse
import asyncio
import base64
import json
import logging
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import jwt
import uvicorn
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse

from src.app.api.routes.apartment_search_sites import router as task_router
from src.app.api.routes.ui_agent_action import router
from src.app.api.routes.welcome import router as welcome_router
from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME
from src.schemas.apartment_ui_action import ActionIdentity
from src.services.auth.access_token import AccessTokenVerifier
from src.services.apartment_search_sites.action_channel import ActionChannel
from src.services.apartment_search_sites.action_store import ApartmentActionStore
from src.services.apartment_search_sites.task_coordinator import ApartmentSearchCoordinator
from src.services.apartment_search_sites.task_store import ApartmentTaskStore
from src.services.apartment_search_sites.ui_agent_action import dummy_response

BACKEND = Path(__file__).resolve().parents[4]
ROOT = BACKEND.parent
MIGRATION = BACKEND / 'supabase/migrations/20261213000000_create_apartment_ui_actions.sql'
INPUT_MIGRATION = BACKEND / 'supabase/migrations/20261216000000_add_apartment_ui_action_input.sql'
COLLECTION_MIGRATION = BACKEND / 'supabase/migrations/20261216010000_add_apartment_task_collection_columns.sql'
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVxkAAAAASUVORK5CYII=')


def checked_dsn(dsn):
    from psycopg.conninfo import conninfo_to_dict
    info = conninfo_to_dict(dsn)
    if info.get('host') not in ('127.0.0.1', 'localhost', '::1') or not info.get('dbname', '').startswith('homescout_'):
        raise ValueError('Sample requires a disposable loopback database named homescout_*')
    return dsn


def prepare_database(dsn):
    import psycopg
    with psycopg.connect(checked_dsn(dsn), autocommit=True, connect_timeout=5) as conn:
        conn.execute("""do $$ begin
          if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
          if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
          if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
        end $$; create schema if not exists auth;
        create table if not exists auth.users(id uuid primary key);""")
        conn.execute((BACKEND / 'supabase/migrations/20261206000000_create_apartment_search_tasks.sql').read_text(encoding='utf-8'))
        conn.execute(MIGRATION.read_text(encoding='utf-8'))
        conn.execute(INPUT_MIGRATION.read_text(encoding='utf-8'))
        conn.execute(COLLECTION_MIGRATION.read_text(encoding='utf-8'))


class SqlRPCClient:
    """Sample/test-only async adapter to the exact production SQL functions."""
    def __init__(self, dsn):
        self.dsn = checked_dsn(dsn)
        # Psycopg async connections do not support Windows' subprocess-capable
        # Proactor loop. Keep this sample-only blocking driver off the event loop.
        self.executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix='sample-pg')
        self.slots = asyncio.Semaphore(4)

    async def aclose(self):
        await asyncio.to_thread(self.executor.shutdown, wait=True, cancel_futures=True)

    def rpc(self, name, params):
        if name not in {'apartment_ui_action_operation', 'apartment_ui_action_input', 'apartment_task_operation', 'apartment_collection_operation'}:
            raise ValueError('Unknown sample RPC')

        def execute_sql():
            import psycopg
            from psycopg.types.json import Jsonb
            from src.exceptions.apartment_search_sites import ActionStoreError
            columns = list(params)
            bindings = ','.join(f'{key} => %s' for key in columns)
            values = [Jsonb(value) if isinstance(value, dict) else value for value in params.values()]
            try:
                with psycopg.connect(self.dsn, connect_timeout=5) as conn:
                    cursor = conn.execute(f'SELECT public.{name}({bindings})', values)
                    row = cursor.fetchone()
                return SimpleNamespace(data=row[0])
            except psycopg.Error as exc:
                raise ActionStoreError('Sample database RPC failed') from exc

        async def execute():
            async with self.slots:
                return await asyncio.get_running_loop().run_in_executor(self.executor, execute_sql)

        return SimpleNamespace(execute=execute)


def seed_task(dsn, *, requirements='A quiet studio by the botanical gardens in Hamburg, budget 1400 EUR.'):
    import psycopg
    from psycopg.types.json import Jsonb
    user_id, task_id, key = uuid4(), uuid4(), uuid4()
    snapshot = {'version': 1, 'requirements': requirements, 'target_sites': ['https://www.apartments.com/']}
    with psycopg.connect(checked_dsn(dsn), autocommit=True, connect_timeout=5) as conn:
        conn.execute('insert into auth.users(id) values(%s)', (user_id,))
        conn.execute("""insert into public.apartment_search_tasks(task_id,user_id,idempotency_key,request_fingerprint,input_snapshot,state)
          values(%s,%s,%s,%s,%s,'collecting')""", (task_id, user_id, key, hashlib.sha256(str(key).encode()).hexdigest(), Jsonb(snapshot)))
    return user_id, task_id, key, snapshot


def remove_seed(dsn, user_id):
    import psycopg
    with psycopg.connect(checked_dsn(dsn), autocommit=True, connect_timeout=5) as conn:
        conn.execute('delete from auth.users where id=%s', (user_id,))


def section(title, value):
    print(f'\n=== {title} ===\n{json.dumps(value, default=str, indent=2)}', flush=True)


async def run_sample(dsn, port):
    prepare_database(dsn)
    user_id, task_id, key, snapshot = seed_task(dsn)
    channel = server = server_task = browser = rpc = None
    try:
        frontend = ROOT / 'frontend'
        origin = f'https://localhost:{port}'
        extension_dir = ROOT / 'browser-extension/dist-ui-action-sample'
        frontend_dir = ROOT / '.tmp/ui-action-frontend'
        manifest = json.loads((ROOT / 'browser-extension/manifest.json').read_text())
        digest = hashlib.sha256(base64.b64decode(manifest['key'])).digest()[:16].hex()
        extension_id = ''.join(chr(97 + int(c, 16)) for c in digest)
        env = {**os.environ, 'EXTENSION_FRONTEND_ORIGINS': origin, 'EXTENSION_API_FACADE': origin,
               'EXTENSION_OUTPUT_DIR': 'browser-extension/dist-ui-action-sample', 'EXTENSION_BACKGROUND_PROBE': 'false',
               'VITE_APARTMENT_EXTENSION_ID': extension_id, 'VITE_APARTMENT_DEMO': 'false', 'VITE_MOCK_MODE': 'false'}
        vite = str(frontend / 'node_modules/vite/bin/vite.js')
        # Build only isolated sample outputs. No source modification or prior mechanism calls.
        for args in (["node", vite, 'build', '--config', 'vite.extension.config.ts'],
                     ["node", vite, 'build', '--outDir', str(frontend_dir)]):
            await asyncio.to_thread(subprocess.run, args, cwd=frontend, env=env, check=True, stdout=subprocess.DEVNULL)
        rpc = SqlRPCClient(dsn)
        store = ApartmentActionStore(rpc)
        coordinator = ApartmentSearchCoordinator(ApartmentTaskStore(rpc))
        signing_key = ec.generate_private_key(ec.SECP256R1())
        issuer = 'https://sample.homescout.local/auth/v1'
        verifier = AccessTokenVerifier(audience='authenticated', issuer=issuer, signing_key=signing_key.public_key())
        channel = ActionChannel(store, verifier, SimpleNamespace(responder=dummy_response), origins=[f'chrome-extension://{extension_id}'])
        events = []

        class Collector(logging.Handler):
            def emit(self, record):
                try:
                    value = json.loads(record.getMessage())
                    if value.get('task_id') == str(task_id):
                        events.append(value)
                except (ValueError, TypeError):
                    pass

        handler = Collector()
        logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
        logger.setLevel(logging.INFO)
        logger.addHandler(handler)

        @asynccontextmanager
        async def lifespan(app):
            channel.start()
            yield
            await channel.shutdown()

        app = FastAPI(lifespan=lifespan)
        app.state.ui_agent_action_channel = channel
        app.state.apartment_search_coordinator = coordinator
        app.state.access_token_verifier = verifier
        app.include_router(router)
        app.include_router(task_router)
        app.include_router(welcome_router)

        @app.get('/health')
        async def health():
            return {'status': 'ok'}

        @app.get('/{path:path}')
        async def files(path: str, request: Request):
            if request.headers.get('host', '').startswith('www.apartments.com'):
                fields = ''.join(f'<input id="field{i}" aria-label="Fixture {i}" placeholder="Fixture {i}">' for i in range(9))
                return HTMLResponse(f'<!doctype html><title>Seeded apartment fixture</title><h1>Apartment action fixture</h1>{fields}')
            if path == 'sample-blank':
                return HTMLResponse('<!doctype html><title>Seed handoff</title>')
            target = (frontend_dir / path).resolve()
            if target.is_relative_to(frontend_dir) and target.is_file():
                return FileResponse(target)
            return FileResponse(frontend_dir / 'index.html')

        token = jwt.encode({'sub': str(user_id), 'iss': issuer, 'aud': 'authenticated',
                            'exp': datetime.now(timezone.utc) + timedelta(hours=1), 'email': 'fixture@homescout.local',
                            'user_metadata': {'full_name': 'Action Fixture'}}, signing_key, algorithm='ES256')
        config = uvicorn.Config(app, host='127.0.0.1', port=port,
                                ssl_certfile=str(BACKEND / 'certs/localhost+1.pem'),
                                ssl_keyfile=str(BACKEND / 'certs/localhost+1-key.pem'), log_level='warning', timeout_graceful_shutdown=5)
        server = uvicorn.Server(config)
        server_task = asyncio.create_task(server.serve())
        while not server.started:
            if server_task.done():
                await server_task
                raise RuntimeError('Sample server did not start')
            await asyncio.sleep(.05)
        reference = await coordinator.get_task_status(user_id, task_id)
        payload = {'origin': origin, 'extension_dir': str(extension_dir), 'task_id': str(task_id), 'ss_id': str(uuid4()),
                   'key': str(key), 'input': snapshot, 'token': token, 'png': base64.b64encode(PNG).decode(),
                   'reference': {'task_id': str(task_id), **reference.model_dump(mode='json')}}
        section('Seeded handoff', {k: v for k, v in payload.items() if k not in {'token', 'png'}})
        browser = subprocess.Popen(['node', str(frontend / 'scripts/uiAgentActionBrowserCheck.mjs')], stdin=subprocess.PIPE)
        await asyncio.to_thread(browser.stdin.write, json.dumps(payload).encode())
        await asyncio.to_thread(browser.stdin.close)
        browser_wait = asyncio.create_task(asyncio.to_thread(browser.wait))
        # Drop the transport after durable ACK; the original worker must resume, not upload again.
        async with asyncio.timeout(85):
            while not any(e['event'] == 'apartment.action_ack_sent' for e in events):
                if browser.poll() is not None:
                    raise RuntimeError('Browser exited before ACK')
                await asyncio.sleep(.05)
            await asyncio.sleep(.25)
            connection = channel.connections.get(task_id)
            if connection:
                await channel._close(connection, 1012, 'SAMPLE_RECONNECT')
            code = await browser_wait
        if code:
            raise RuntimeError(f'Browser check exited {code}')
        record = await store.read_action(user_id, ActionIdentity(task_id=task_id, ss_id=payload['ss_id']))
        if record.status != 'Completed':
            raise RuntimeError('Expected committed completed action')
        commits = [event for event in events if event['event'] == 'apartment.action_committed']
        if len(commits) != 1:
            raise RuntimeError('Reconnect unexpectedly resent the upload')
        section('Persistence and replay', {'status': record.status, 'uploads': len(commits), 'result': record.result.model_dump(mode='json')})
        section('Diagnostics', events)
        logger.removeHandler(handler)
    finally:
        if browser and browser.poll() is None:
            browser.terminate()
            await asyncio.to_thread(browser.wait, timeout=10)
        if server:
            server.should_exit = True
        if server_task:
            try:
                await asyncio.wait_for(server_task, 10)
            except TimeoutError:
                server_task.cancel()
                await asyncio.gather(server_task, return_exceptions=True)
        elif channel:
            await channel.shutdown()
        if rpc:
            await rpc.aclose()
        remove_seed(dsn, user_id)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dsn', default=os.environ.get('APARTMENT_ACTION_TEST_DSN'))
    parser.add_argument('--port', type=int, default=58443)
    parser.add_argument('--offline-queue', action='store_true', help='Run embedded SQL and isolated Chromium queue/collection fixtures, without an LLM or database server')
    args = parser.parse_args()
    if args.offline_queue:
        subprocess.run(['node', 'backend/tests/queue_persistence_check.mjs'], cwd=ROOT, check=True)
        subprocess.run(['node', 'scripts/agentActionsBrowserCheck.mjs'], cwd=ROOT / 'frontend', check=True)
        return
    if not args.dsn:
        parser.error('Set APARTMENT_ACTION_TEST_DSN to a disposable loopback homescout_* database')
    try:
        # Windows Selector avoids Proactor TLS peer-reset callback errors during
        # Chrome preconnection/shutdown. Subprocess waits run on a worker above.
        asyncio.run(run_sample(args.dsn, args.port), loop_factory=asyncio.SelectorEventLoop if sys.platform == 'win32' else None)
    except Exception as exc:
        section('Sample failed', {'exception': type(exc).__name__, 'stage': 'ui_action_sample', 'message': str(exc)})
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
