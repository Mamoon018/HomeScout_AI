"""Standalone local SQL check. Uses an existing Docker image, no network or hosted API.

Run from the repo root: python backend/tests/services/apartment_search_sites/check_stall_migration.py
The uniquely named disposable container is always removed, including after failure.
"""

import json
from pathlib import Path
import subprocess
import time
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[4]
MIGRATIONS = ROOT / "backend/supabase/migrations"
NAME = "homescout-stall-check-" + uuid4().hex[:12]


def docker(*args, sql=None, check=True):
    result = subprocess.run(["docker", *args], input=sql, text=True, capture_output=True)
    if check and result.returncode:
        raise RuntimeError(result.stderr or result.stdout)
    return result


def psql(sql):
    return docker("exec", "-i", NAME, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "homescout_iteration", sql=sql)


def main():
    started = False
    try:
        docker("run", "--pull=never", "-d", "--rm", "--network", "none", "--name", NAME,
               "--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_PASSWORD=local-fixture",
               "-e", "POSTGRES_DB=homescout_iteration", "postgres:13")
        started = True
        for _ in range(50):
            if docker("exec", NAME, "pg_isready", "-U", "postgres", check=False).returncode == 0:
                break
            time.sleep(0.2)
        else:
            raise RuntimeError("Local fixture database did not become ready")
        psql("create schema auth; create table auth.users(id uuid primary key); create role anon; create role authenticated; create role service_role;")
        psql((MIGRATIONS / "20261206000000_create_apartment_search_tasks.sql").read_text(encoding="utf-8"))
        migration = (MIGRATIONS / "20261221000000_extend_collecting_stall_window.sql").read_text(encoding="utf-8")
        psql(migration)
        # Actual function, rows, timestamp triggers and permissions; no mock RPC.
        psql("""
do $$
declare u uuid := gen_random_uuid(); t uuid; result jsonb; old_row jsonb; new_row jsonb;
        s text; age integer; expected text;
begin
  insert into auth.users values(u);
  for s, age, expected in values ('collecting',180,'collecting'), ('collecting',299,'collecting'),
      ('collecting',301,'stalled'), ('waiting_for_user',599,'waiting_for_user'),
      ('waiting_for_user',601,'stalled'), ('analyzing',299,'analyzing'), ('analyzing',301,'stalled')
  loop
    t := gen_random_uuid();
    insert into public.apartment_search_tasks(task_id,user_id,idempotency_key,request_fingerprint,input_snapshot,state,last_seen,state_entered_at,analysis_token)
      values(t,u,gen_random_uuid(),'fixture','{}',s,clock_timestamp()-make_interval(secs=>age),clock_timestamp()-make_interval(secs=>age),case when s='analyzing' then gen_random_uuid() else null end);
    if (select state from public.apartment_search_tasks where task_id=t) <> s then raise exception 'Unexpected background mutation'; end if;
    result := public.apartment_task_operation('status',u,t);
    if result->'value'->>'state' <> expected then raise exception 'Wrong boundary: %, %, %',s,age,result; end if;
    if expected='stalled' then
      select to_jsonb(row) into old_row from public.apartment_search_tasks row where task_id=t;
      result := public.apartment_task_operation('event',u,t,'{"status":"working"}');
      if result->'value'->'directive'->>'directive' <> 'stop' then raise exception 'Missing terminal stop'; end if;
      select to_jsonb(row) into new_row from public.apartment_search_tasks row where task_id=t;
      if new_row is distinct from old_row then raise exception 'Terminal record mutated'; end if;
    else
      perform public.apartment_task_operation('cancel',u,t);
    end if;
  end loop;
  if has_function_privilege('authenticated','public.apartment_task_operation(text,uuid,uuid,jsonb)','execute') then raise exception 'Public privilege expanded'; end if;
  if not has_function_privilege('service_role','public.apartment_task_operation(text,uuid,uuid,jsonb)','execute') then raise exception 'Service privilege lost'; end if;
end $$;
create table fixture_snapshot as select to_jsonb(t) payload from public.apartment_search_tasks t;
""")
        psql(migration)
        psql("""do $$ begin
if exists ((select payload from fixture_snapshot except select to_jsonb(t) from public.apartment_search_tasks t)
union all (select to_jsonb(t) from public.apartment_search_tasks t except select payload from fixture_snapshot))
then raise exception 'Migration reapplication changed existing rows'; end if;
end $$;""")
        print(json.dumps({"ok": True, "checks": ["collecting 180/299 seconds active; 301 stalled", "waiting 600 and analyzing 300 thresholds preserved",
                         "poll-triggered evaluation", "terminal immutability and stop directive", "permissions preserved", "migration rerun preserves rows"], "liveApiCalls": False}))
    finally:
        if started:
            docker("rm", "-f", NAME, check=False)


if __name__ == "__main__":
    main()
