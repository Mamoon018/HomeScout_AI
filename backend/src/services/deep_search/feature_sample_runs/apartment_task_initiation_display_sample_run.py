"""Manual HTTP sample for the frontend increment. No database, LLM, or previous mechanisms.

From backend/: python -m src.services.deep_search.feature_sample_runs.apartment_task_initiation_display_sample_run
Optional --serve starts a loopback-only browser fixture on port 8001. Only that isolated
fixture exposes /api/__sample/session to mint its short-lived, locally signed test cookie.
It never uses production signing keys or alters production authentication dependencies.
"""

import argparse
import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.responses import JSONResponse

from src.app.api.routes.apartment_search_sites import router
from src.app.request_logging import log_requests
from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME, configure_logging
from src.services.apartment_search_sites.fake_task_service import FakeApartmentTaskService
from src.services.auth.access_token import AccessTokenVerifier

ROOT = '/api/apartment-search/tasks'
SAMPLE_INPUT = {'version': 1, 'requirements': 'A three-room flat in Potsdam near a primary school, under 1,650 euros warm rent, with bicycle storage.', 'target_sites': ['Sample Housing North', 'Sample Housing West']}


def create_sample_app(*, clock=None, scenario='happy', browser_session=False):
    """Use actual auth verification with an ephemeral sample-only signing key."""
    key = ec.generate_private_key(ec.SECP256R1())
    app = FastAPI(title='Apartment frontend isolated sample')
    app.include_router(router)
    app.middleware('http')(log_requests)
    app.state.apartment_search_coordinator = FakeApartmentTaskService(clock=clock, scenario=scenario)
    issuer = 'https://apartment-sample.invalid/auth/v1'
    app.state.access_token_verifier = AccessTokenVerifier(audience='authenticated', issuer=issuer, signing_key=key.public_key())
    token = jwt.encode({'sub': str(uuid4()), 'iss': issuer, 'aud': 'authenticated',
                        'exp': datetime.now(timezone.utc) + timedelta(hours=1), 'email': 'sample@example.invalid',
                        'user_metadata': {'full_name': 'Sample Seeker'}}, key, algorithm='ES256')
    if browser_session:
        @app.get('/api/__sample/session', include_in_schema=False)
        async def sample_session():
            response = JSONResponse({'sample': 'local ephemeral authenticated session'})
            response.set_cookie('access_token', token, httponly=True, samesite='lax', max_age=3600)
            return response
    return app, token


class Trail(logging.Handler):
    def __init__(self):
        super().__init__()
        self.events = []

    def emit(self, record):
        self.events.append(record.getMessage())


def section(title, body):
    print(f'\n=== {title} ===')
    print(json.dumps(body, indent=2, ensure_ascii=False))


async def run_sample():
    now = datetime.now(timezone.utc)
    trail = Trail()
    logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
    logger.addHandler(trail)
    try:
        app, token = create_sample_app(clock=lambda: now)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='https://sample.invalid', cookies={'access_token': token}) as client:
            async def call(method, path, body=None, expected=200):
                response = await client.request(method, path, json=body)
                if response.status_code != expected:
                    raise RuntimeError(f'{method} {path}: HTTP {response.status_code}')
                return response.json()

            intent = {'idempotency_key': str(uuid4()), 'input': SAMPLE_INPUT}
            section('Prepared handoff', intent)
            created = await call('POST', ROOT, intent, 202)
            section('Creation', created)
            section('Replay', await call('POST', ROOT, intent, 202))
            path = f"{ROOT}/{created['task_id']}"
            section('Observed status: immediate', await call('GET', path + '/status'))
            now += timedelta(seconds=26)
            section('Observed status: analysis', await call('GET', path + '/status'))
            section('Cancellation', await call('POST', path + '/cancel'))
            section('Cancellation replay', await call('POST', path + '/cancel'))
            now += timedelta(seconds=100)
            section('Cancelled outcome remains frozen', await call('GET', path + '/status'))
            next_task = await call('POST', ROOT, {'idempotency_key': str(uuid4()), 'input': SAMPLE_INPUT}, 202)
            next_path = f"{ROOT}/{next_task['task_id']}"
            now += timedelta(seconds=41)
            section('Terminal conflict', await call('POST', next_path + '/cancel', expected=409))
            section('Terminal reconciliation', await call('GET', next_path + '/status'))
        section('Diagnostic trail', trail.events)
    finally:
        logger.removeHandler(trail)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serve', action='store_true')
    parser.add_argument('--port', type=int, default=8001)
    parser.add_argument('--scenario', choices=['happy', 'waiting', 'failed', 'stalled'], default='happy')
    args = parser.parse_args()
    configure_logging()
    if args.serve:
        import uvicorn
        app, _ = create_sample_app(scenario=args.scenario, browser_session=True)
        uvicorn.run(app, host='127.0.0.1', port=args.port)
    else:
        try:
            asyncio.run(run_sample())
        except Exception as exc:
            section('Failure', {'exception': type(exc).__name__, 'stage': 'http_sample', 'message': str(exc)})
            raise SystemExit(1) from None


if __name__ == '__main__':
    main()
