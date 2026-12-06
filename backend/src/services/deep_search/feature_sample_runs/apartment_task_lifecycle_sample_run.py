"""Live lifecycle demonstration: real authenticated routes and real Supabase persistence.

From backend/ after separately applying the migration:
  python -m src.services.deep_search.feature_sample_runs.apartment_task_lifecycle_sample_run --enable-simulator

Uses backend/.env SUPABASE settings and DEMO_EMAIL/DEMO_PASSWORD, or environment
APARTMENT_SAMPLE_ACCESS_TOKEN. Never prints credentials. A local ASGI sample-server
fixture mounts the production router/auth/store, so correlated server events and a
bounded late-outcome simulator can be observed without debug endpoints or a second
server process. This does not call an already-running uvicorn server. No schema setup,
mock persistence, direct task writes, report files, or previous mechanisms are used.

Default: all short scenarios. --scenario collection_stall/login_timeout/analysis_timeout
uses the real 120/600/300 second deadlines. Rows remain in the development database.
"""

import argparse
import asyncio
import json
import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

import httpx
from dotenv import dotenv_values
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse

from src.app.api.routes.apartment_search_sites import router
from src.app.request_logging import log_requests
from src.clients.supabase import create_supabase_db_client
from src.core.config import get_settings
from src.core.logging import APARTMENT_SEARCH_LOGGER_NAME, configure_logging
from src.schemas.apartment_search_sites import StartTaskRequest, TaskInputSnapshot
from src.services.apartment_search_sites.analysis_simulator import simulate_analysis
from src.services.apartment_search_sites.task_coordinator import ApartmentSearchCoordinator
from src.services.apartment_search_sites.task_store import ApartmentTaskStore, TASK_TABLE
from src.services.auth.access_token import create_access_token_verifier

ROOT = "/api/apartment-search/tasks"
SHORT_SCENARIOS = ("happy", "same_key", "duplicate_done", "cancel_restart", "late_extension", "late_analysis", "failure", "reconnect")
SCENARIOS = SHORT_SCENARIOS + ("collection_stall", "login_timeout", "analysis_timeout")
INTENTS = {
    "happy": ("start, working, needs_login, working, done, poll, results", "completed with separately retrieved results"),
    "same_key": ("start twice with the same key and input", "same task identity"),
    "duplicate_done": ("start, done, done, poll, inspect server events", "one analysis claim and dispatch"),
    "cancel_restart": ("start A, cancel A, start B, read A", "A cancelled and distinct B accepted"),
    "late_extension": ("start A, cancel A, snapshot, working A, snapshot", "stop with unchanged terminal row"),
    "late_analysis": ("start, done, await analysis, cancel, release original outcome", "original outcome discarded after cancellation"),
    "failure": ("start, done, failing simulator, status, results", "failed state and results rejected"),
    "reconnect": ("start, create fresh authenticated client, latest, status", "same persisted task identity"),
    "collection_stall": ("start, record heartbeat, wait over 120 seconds, poll", "poll commits collecting-to-stalled"),
    "login_timeout": ("start, needs_login, record entry, wait over 600 seconds, poll", "poll commits waiting-to-stalled"),
    "analysis_timeout": ("start, done, hold analysis, wait over 300 seconds, poll", "poll commits analyzing-to-stalled"),
}


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


class EventCapture(logging.Handler):
    def __init__(self):
        super().__init__(logging.INFO)
        self.events = []

    def emit(self, record):
        try:
            self.events.append({**json.loads(record.getMessage()), "recorded_at": timestamp()})
        except (ValueError, TypeError):
            pass


class SampleProcessor:
    """Development-only fixture; deliberately late completion is bounded and explicit."""
    def __init__(self):
        self.mode = "normal"
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    def reset(self, mode):
        self.mode = mode
        self.started = asyncio.Event()
        self.release = asyncio.Event()

    async def __call__(self, handoff):
        mode = self.mode
        self.started.set()
        log = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
        context = {"task_id": str(handoff.task_id), "user_id": str(handoff.user_id), "analysis_token": str(handoff.analysis_token)}
        log.info(json.dumps({"event": "sample.analysis_started", **context}))
        if mode == "late":
            try:
                async with asyncio.timeout(15):
                    await self.release.wait()
            except asyncio.CancelledError:
                # Only this bounded sample fixture survives cancellation, preserving its
                # ORIGINAL handoff. Production simulator cancellation is never weakened.
                async with asyncio.timeout(10):
                    await self.release.wait()
            log.info(json.dumps({"event": "sample.original_outcome_delivered", **context}))
        elif mode == "held":
            await asyncio.sleep(330)
        return await simulate_analysis(handoff, delay_seconds=0 if mode == "late" else 3,
                                       fail=mode == "failure")


class SampleRun:
    def __init__(self, client, db, user_id, processor, capture, coordinator):
        self.client, self.db, self.user_id = client, db, user_id
        self.processor, self.capture, self.coordinator = processor, capture, coordinator
        self.sample_run_id = str(uuid4())
        self.scenario = ""
        self.verdicts = []
        self.created = []

    def record(self, event, **fields):
        print(json.dumps({"event": event, "sample_run_id": self.sample_run_id,
                          "scenario": self.scenario, "timestamp": timestamp(), **fields}, default=str), flush=True)

    def section(self, title):
        print(f"\n--- {title} ---", flush=True)

    def proof(self, expected, observed, *, source, confirmed, task_id=None, missing=False):
        self.section("Outcome proof")
        verdict = "unconfirmed" if missing else "confirmed" if confirmed else "failed"
        self.record("sample.scenario_outcome", task_id=task_id, expected=expected,
                    observed=observed, evidence_source=source, verdict=verdict)
        self.verdicts.append((self.scenario, verdict))

    async def call(self, method, path, *, body=None, expected=200, title=None):
        if title:
            self.section(title)
        response = await self.client.request(method, ROOT + path, json=body)
        # All returned task bodies are synthetic/safe; never print request headers or cookies.
        if title or response.status_code != expected:
            self.record("sample.http_response", method=method, path=ROOT + path,
                        http_status=response.status_code, body=response.json())
        if response.status_code != expected:
            payload = response.json()
            raise RuntimeError(f"{method} {path}: HTTP {response.status_code}, code={payload.get('code', 'request_failed')}")
        return response.json()

    async def start(self):
        body = StartTaskRequest(idempotency_key=uuid4(), input=TaskInputSnapshot(
            requirements="Synthetic Leipzig search: two rooms, tram access, monthly budget 1100 EUR.",
            target_sites=("Mock Leipzig Rentals A", "Mock Leipzig Rentals B"))).model_dump(mode="json")
        self.section("Seeded input")
        self.record("sample.seed", schema="TaskInputSnapshot", input=body["input"])
        task = await self.call("POST", "", body=body, expected=202, title="Start")
        self.created.append(task["task_id"])
        return task, body

    async def event(self, tid, status, stage=None):
        return await self.call("POST", f"/{tid}/extension", body={"status":status,"stage":stage}, title=status)

    async def persisted(self, tid):
        response = await self.db.table(TASK_TABLE).select(
            "task_id,user_id,state,stage,updated_at,created_at,state_entered_at,last_seen,results,analysis_token"
        ).eq("task_id", tid).eq("user_id", str(self.user_id)).single().execute()
        row = dict(response.data)
        row["results_present"] = row.pop("results") is not None
        return row

    def events(self, tid, name):
        return [event for event in self.capture.events if event.get("task_id") == tid and event.get("event") == name]

    async def terminal(self, tid, seconds=25):
        async with asyncio.timeout(seconds):
            while True:
                value = await self.call("GET", f"/{tid}/status")
                if value["state"] in ("completed","failed","stalled","cancelled"):
                    self.section("Terminal status")
                    self.record("sample.terminal", task_id=tid, **value)
                    return value
                await asyncio.sleep(.2)

    async def execute(self, scenario):
        self.scenario = scenario
        self.section("Scenario under testing")
        self.record("sample.scenario_started", intended_action_sequence=INTENTS[scenario][0], expected_outcome=INTENTS[scenario][1])
        self.processor.reset("late" if scenario == "late_analysis" else "failure" if scenario == "failure"
                             else "held" if scenario == "analysis_timeout" else "normal")
        try:
            task, body = await self.start()
            tid = task["task_id"]
            if scenario == "same_key":
                replay = await self.call("POST", "", body=body, expected=202, title="Same-key replay")
                self.proof(tid, replay["task_id"], source="HTTP start responses", confirmed=replay["task_id"] == tid, task_id=tid)
            elif scenario == "happy":
                states = [task["state"]]
                for status, stage in [("working",None),("needs_login","Sign in to Mock Leipzig Rentals A"),("working",None),("done",None)]:
                    states.append((await self.event(tid,status,stage))["state"])
                final = await self.terminal(tid)
                result = await self.call("GET", f"/{tid}/results", title="Separate results")
                expected_states = ["collecting","collecting","waiting_for_user","collecting","analyzing"]
                self.proof({"states":expected_states,"terminal":"completed","results_http":200},
                           {"states":states,"terminal":final["state"],"result_version":result.get("version")},
                           source="HTTP progression, status, results", confirmed=states == expected_states and final["state"] == "completed" and result.get("version") == 1, task_id=tid)
            elif scenario == "duplicate_done":
                first = await self.event(tid,"done")
                second = await self.event(tid,"done")
                await self.terminal(tid)
                launches = self.events(tid,"apartment.analysis_dispatched")
                claims = [e for e in self.events(tid,"apartment.state_changed") if e.get("to") == "analyzing"]
                self.proof({"launches":1,"claims":1,"directive":"stop"},
                           {"first":first,"second":second,"launches":len(launches),"claims":len(claims)},
                           source="HTTP acknowledgements and captured committed claim/dispatch events",
                           confirmed=len(launches) == len(claims) == 1 and first["directive"] == second["directive"] == "stop",
                           missing=not (launches and claims) and first["directive"] == second["directive"] == "stop", task_id=tid)
            elif scenario in ("cancel_restart","late_extension"):
                cancelled = await self.call("POST",f"/{tid}/cancel",title="Cancel A")
                before = await self.persisted(tid)
                if scenario == "cancel_restart":
                    new, _ = await self.start()
                    after = await self.call("GET",f"/{tid}/status")
                    self.proof({"A":"cancelled","B":"distinct accepted task"},
                               {"A":after,"B":new},source="HTTP cancellation, status, new start",
                               confirmed=cancelled["state"] == after["state"] == "cancelled" and new["task_id"] != tid, task_id=tid)
                else:
                    directive = await self.event(tid,"working","Late synthetic callback")
                    after = await self.persisted(tid)
                    self.proof({"directive":"stop","row_unchanged":True},
                               {"directive":directive,"before":before,"after":after},
                               source="HTTP callback and owner-scoped persisted reads",
                               confirmed=directive["directive"] == "stop" and before == after, task_id=tid)
            elif scenario == "late_analysis":
                await self.event(tid,"done")
                async with asyncio.timeout(10):
                    await self.processor.started.wait()
                await self.call("POST",f"/{tid}/cancel",title="Cancel running analysis")
                before = await self.persisted(tid)
                self.processor.release.set()
                await self.drain()
                after = await self.persisted(tid)
                started = self.events(tid,"sample.analysis_started")
                delivered = self.events(tid,"sample.original_outcome_delivered")
                discards = self.events(tid,"apartment.late_outcome_discarded")
                available = bool(started and delivered and discards)
                self.proof({"state":"cancelled","results_present":False,"original_outcome_discarded":True},
                           {"before":before,"after":after,"started":started,"delivered":delivered,"discards":discards},
                           source="Owner-scoped persisted reads and captured original-token delivery/discard events",
                           confirmed=available and before == after and after["state"] == "cancelled" and not after["results_present"]
                             and delivered[0]["analysis_token"] == discards[0]["analysis_token"] == before["analysis_token"],
                           missing=not available and before == after and after["state"] == "cancelled" and not after["results_present"], task_id=tid)
            elif scenario == "failure":
                await self.event(tid,"done")
                final = await self.terminal(tid)
                await self.call("GET",f"/{tid}/results",expected=409,title="Results unavailable")
                events = self.events(tid,"apartment.simulator_outcome")
                self.proof({"state":"failed","results_http":409}, {"state":final["state"],"simulator_events":events},
                           source="Simulator event, persisted status, results response",
                           confirmed=final["state"] == "failed" and bool(events) and events[0]["outcome"] == "fail",
                           missing=not events and final["state"] == "failed",task_id=tid)
            elif scenario == "reconnect":
                # A fresh client repeats real authentication using the original verified session.
                async with httpx.AsyncClient(transport=self.client._transport, base_url=self.client.base_url,
                                             cookies=dict(self.client.cookies), timeout=15) as restored:
                    response = await restored.get(ROOT + "/latest")
                    latest = response.json()
                    status = await restored.get(f"{ROOT}/{tid}/status")
                self.proof({"task_id":tid,"http":200}, {"latest":latest,"status":status.json()},
                           source="Fresh authenticated HTTP client latest/status",
                           confirmed=response.status_code == status.status_code == 200 and latest["task_id"] == tid, task_id=tid)
            else:
                expected_state = "collecting"
                seconds = 120
                if scenario == "login_timeout":
                    await self.event(tid,"needs_login","Sign in to Mock Leipzig Rentals A")
                    expected_state, seconds = "waiting_for_user", 600
                elif scenario == "analysis_timeout":
                    await self.event(tid,"done")
                    async with asyncio.timeout(10):
                        await self.processor.started.wait()
                    expected_state, seconds = "analyzing", 300
                before = await self.persisted(tid)
                self.record("sample.waiting_for_real_timeout",task_id=tid,seconds=seconds + 1)
                await asyncio.sleep(seconds + 1)
                final = await self.terminal(tid)
                after = await self.persisted(tid)
                stalls = self.events(tid,"apartment.task_stalled")
                self.proof({"from":expected_state,"to":"stalled","elapsed_greater_than":seconds},
                           {"before":before,"after":after,"stalls":stalls},source="Persisted clocks and captured poll-time stall event",
                           confirmed=final["state"] == "stalled" and bool(stalls) and stalls[0]["from"] == expected_state
                             and stalls[0]["elapsed"] > seconds,missing=not stalls and final["state"] == "stalled",task_id=tid)
        except Exception as exc:
            self.proof("scenario completed with evidence", {"exception_class":type(exc).__name__,"message":str(exc)},
                       source="Runner boundary",confirmed=False)
        finally:
            self.processor.release.set()
            # Only cancel this runner's own nonterminal tasks. Never sweep existing user work.
            for created in self.created:
                try:
                    status = await self.call("GET",f"/{created}/status")
                    if status["state"] not in ("completed","failed","stalled","cancelled"):
                        await self.call("POST",f"/{created}/cancel")
                except Exception as exc:
                    self.record("sample.cleanup_failed",task_id=created,error_class=type(exc).__name__)
            await self.drain()

    async def drain(self):
        tasks = [execution.task for execution in self.coordinator.tasks.values()]
        if tasks:
            async with asyncio.timeout(15):
                await asyncio.gather(*tasks,return_exceptions=True)
        await asyncio.sleep(0)


async def authenticate(settings):
    values = {**dotenv_values(Path(__file__).resolve().parents[4] / ".env"), **os.environ}
    token = values.get("APARTMENT_SAMPLE_ACCESS_TOKEN")
    async with httpx.AsyncClient(timeout=15) as auth:
        headers = {"apikey":settings.supabase_publishable_key}
        if not token:
            email, password = values.get("DEMO_EMAIL"), values.get("DEMO_PASSWORD")
            if not email or not password:
                raise RuntimeError("Set APARTMENT_SAMPLE_ACCESS_TOKEN or DEMO_EMAIL and DEMO_PASSWORD in backend/.env")
            response = await auth.post(settings.supabase_url.rstrip("/") + "/auth/v1/token?grant_type=password",
                                       headers=headers,json={"email":email,"password":password})
            if response.status_code != 200:
                raise RuntimeError(f"Sample sign-in failed (HTTP {response.status_code}); use a valid access token if captcha is required")
            token = response.json()["access_token"]
        response = await auth.get(settings.supabase_url.rstrip("/") + "/auth/v1/user",headers={**headers,"Authorization":f"Bearer {token}"})
        if response.status_code != 200:
            raise RuntimeError(f"Sample session rejected (HTTP {response.status_code})")
        user_id = UUID(response.json()["id"])
    return token, user_id


async def run(args):
    settings = get_settings()
    if not (args.enable_simulator or settings.apartment_search_simulator_enabled):
        raise RuntimeError("Enable development simulation with --enable-simulator or APARTMENT_SEARCH_SIMULATOR_ENABLED=true")
    if not settings.supabase_service_role_key:
        raise RuntimeError("SUPABASE_SERVICE_ROLE_KEY is required for the real development database")
    token, user_id = await authenticate(settings)
    configure_logging()
    capture = EventCapture()
    logger = logging.getLogger(APARTMENT_SEARCH_LOGGER_NAME)
    logger.addHandler(capture)
    db = await create_supabase_db_client(settings)
    processor = SampleProcessor()
    coordinator = ApartmentSearchCoordinator(ApartmentTaskStore(db),analyze=processor)
    app = FastAPI()
    app.include_router(router)
    app.middleware("http")(log_requests)
    app.state.apartment_search_coordinator = coordinator
    app.state.access_token_verifier = create_access_token_verifier(settings)
    @app.exception_handler(HTTPException)
    async def error_body(request, exc):
        return JSONResponse(status_code=exc.status_code, content=exc.detail if isinstance(exc.detail,dict) else {"error":str(exc.detail)})
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="https://apartment-sample.local",
                                     cookies={"access_token":token},timeout=15) as client:
            sample = SampleRun(client,db,user_id,processor,capture,coordinator)
            for scenario in args.scenario or SHORT_SCENARIOS:
                await sample.execute(scenario)
            sample.section("Per-scenario verdicts")
            print("Scenario | Verdict\n--- | ---")
            for scenario, verdict in sample.verdicts:
                print(f"{scenario} | {verdict}")
            return 0 if all(verdict == "confirmed" for _,verdict in sample.verdicts) else 1
    finally:
        processor.release.set()
        await coordinator.shutdown()
        await db.postgrest.aclose()
        logger.removeHandler(capture)


def main():
    parser = argparse.ArgumentParser(description=__doc__,formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--enable-simulator",action="store_true",help="Explicitly enable the development sample-server simulator")
    parser.add_argument("--scenario",choices=SCENARIOS,action="append",help="Repeat to select scenarios; defaults to all short scenarios")
    args = parser.parse_args()
    try:
        return asyncio.run(run(args))
    except Exception as exc:
        print(json.dumps({"event":"sample.failed","stage":"initialization_or_cleanup","exception_class":type(exc).__name__,
                          "message":str(exc) if isinstance(exc,RuntimeError) else "Sample setup failed; check development configuration and migration"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
