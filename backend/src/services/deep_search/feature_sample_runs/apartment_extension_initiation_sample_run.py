"""Manual real-browser initiation sample. No LLM or preceding mechanisms are called.

From backend/: python -m src.services.deep_search.feature_sample_runs.apartment_extension_initiation_sample_run
Use --serve for an isolated loopback fixture behind the frontend HTTPS facade.
The fixture uses the existing real routes, access-token verifier, and development fake.
Its sample-only session endpoint issues an ephemeral Secure/HttpOnly/SameSite=Strict cookie.
It does not use production credentials or alter production authentication.
"""

import argparse
import asyncio
import json
from pathlib import Path
from uuid import uuid4

from fastapi.responses import JSONResponse

from src.services.deep_search.feature_sample_runs.apartment_task_initiation_display_sample_run import create_sample_app


def create_extension_sample_app():
    app, token = create_sample_app()

    @app.get('/api/__sample/session', include_in_schema=False)
    async def session():
        response = JSONResponse({'sample': 'extension initiation; ephemeral local user'})
        response.set_cookie('access_token', token, httponly=True, secure=True, samesite='strict', max_age=3600, path='/')
        return response

    return app


async def run_sample(args):
    root = Path(__file__).resolve().parents[5]
    intent = {'idempotency_key': str(uuid4()), 'input': {
        'version': 1, 'requirements': 'A two-room apartment in Leipzig near a tram stop, with a balcony, under 1,300 euros warm rent.',
        'target_sites': ['https://www.apartments.com/'],
    }}
    print('\n=== Seeded frontend handoff ===\n' + json.dumps(intent, indent=2), flush=True)
    command = ['node', str(root / 'frontend/scripts/apartmentExtensionBrowserCheck.mjs'), '--sample', '--origin', args.origin]
    if args.checks:
        command.append('--checks')
    if args.preview:
        command.append('--preview')
    if args.screenshots:
        command.append('--screenshots')
    process = await asyncio.create_subprocess_exec(*command, cwd=root, stdin=asyncio.subprocess.PIPE)
    try:
        await process.communicate(json.dumps(intent).encode())
        if process.returncode:
            raise RuntimeError(f'Browser driver exited with code {process.returncode}')
    finally:
        if process.returncode is None:
            process.terminate()
            await process.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serve', action='store_true')
    parser.add_argument('--port', type=int, default=8001)
    parser.add_argument('--origin', default='https://localhost:5173')
    parser.add_argument('--checks', action='store_true')
    parser.add_argument('--preview', action='store_true')
    parser.add_argument('--screenshots', action='store_true')
    args = parser.parse_args()
    if args.serve:
        import uvicorn
        uvicorn.run(create_extension_sample_app(), host='127.0.0.1', port=args.port)
    else:
        try:
            asyncio.run(run_sample(args))
        except Exception as exc:
            print(json.dumps({'exception': type(exc).__name__, 'stage': 'browser_sample', 'message': str(exc)}))
            raise SystemExit(1) from None


if __name__ == '__main__':
    main()
