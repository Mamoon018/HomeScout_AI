from datetime import datetime, timedelta, timezone
from uuid import uuid4
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI

from src.app.api.routes.apartment_search_sites import router
from src.services.auth.access_token import AccessTokenVerifier
from src.services.apartment_search_sites.fake_task_service import FakeApartmentTaskService


@pytest.mark.asyncio
async def test_existing_authenticated_routes_use_fake_and_closed_wire_shapes():
    key = ec.generate_private_key(ec.SECP256R1())
    app = FastAPI()
    app.include_router(router)
    app.state.apartment_search_coordinator = FakeApartmentTaskService()
    app.state.access_token_verifier = AccessTokenVerifier(audience='authenticated', issuer='https://sample.invalid/auth/v1', signing_key=key.public_key())
    token = jwt.encode({'sub': str(uuid4()), 'iss': 'https://sample.invalid/auth/v1', 'aud': 'authenticated',
                        'exp': datetime.now(timezone.utc) + timedelta(minutes=5), 'email': 'sample@example.invalid',
                        'user_metadata': {'full_name': 'Sample Seeker'}}, key, algorithm='ES256')
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='https://sample.invalid') as client:
        assert (await client.post('/api/apartment-search/tasks', json={})).status_code == 401
        client.cookies.set('access_token', token)
        body = {'idempotency_key': str(uuid4()), 'input': {'version': 1, 'requirements': 'Near a park', 'target_sites': ['Demo']}}
        created = await client.post('/api/apartment-search/tasks', json=body)
        assert created.status_code == 202
        reference = created.json()
        assert set(reference) == {'task_id', 'state', 'stage', 'updated_at'}
        assert len(reference['updated_at'].split('.')[1]) == 7
        path = f"/api/apartment-search/tasks/{reference['task_id']}"
        status = await client.get(path + '/status')
        assert set(status.json()) == {'state', 'stage', 'updated_at'}
        cancelled = await client.post(path + '/cancel')
        assert cancelled.json()['state'] == 'cancelled'
        assert (await client.post(path + '/cancel')).json() == cancelled.json()
        assert (await client.get(path + '/results')).status_code == 503
        assert (await client.post(path + '/extension', json={'status': 'working'})).status_code == 503
        assert (await client.post('/api/apartment-search/tasks', json={**body, 'extra': 1})).status_code == 422
        reservation = {'idempotency_key': str(uuid4())}
        reserved = await client.post('/api/apartment-search/tasks', json=reservation)
        assert reserved.status_code == 202
        assert (await client.post('/api/apartment-search/tasks', json=reservation)).json() == reserved.json()
        assert (await client.post('/api/apartment-search/tasks', json={**reservation, 'input': body['input']})).status_code == 409


@pytest.mark.asyncio
async def test_explicit_fake_binding_does_not_require_database_credentials():
    from src.app.main import lifespan

    settings = SimpleNamespace(log_level='INFO', supabase_service_role_key=None,
                               apartment_search_fake_enabled=True, apartment_search_fake_scenario='waiting')
    app = FastAPI()
    with patch('src.app.main.get_settings', return_value=settings), \
         patch('src.app.main.create_supabase_client'), \
         patch('src.app.main.create_access_token_verifier'), \
         patch('src.app.main.create_supabase_db_client') as database:
        async with lifespan(app):
            assert isinstance(app.state.apartment_search_coordinator, FakeApartmentTaskService)
            assert app.state.apartment_search_coordinator.scenario == 'waiting'
            database.assert_not_called()
