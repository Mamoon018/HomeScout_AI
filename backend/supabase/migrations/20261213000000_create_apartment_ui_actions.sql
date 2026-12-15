-- Additive, reapplicable Flow-E/F storage. Never replaces existing task data.
begin;
CREATE TABLE IF NOT EXISTS public.apartment_ui_actions (
  task_id uuid not null references public.apartment_search_tasks(task_id) on delete cascade,
  ss_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  requirements text not null,
  target_site text not null,
  screenshot bytea not null,
  element_map jsonb not null,
  payload_fingerprint text not null,
  status text not null default 'Pending',
  result jsonb,
  failure_reason text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  ready_at timestamptz not null default clock_timestamp() + interval '30 seconds',
  constraint apartment_ui_actions_pkey primary key (task_id, ss_id),
  constraint apartment_ui_actions_status check (status in ('Pending','Failure','Completed')),
  constraint apartment_ui_actions_payload check (
    length(requirements) between 1 and 20000 and requirements ~ '\S'
    and target_site = 'https://www.apartments.com/'
    and octet_length(screenshot) between 8 and 8388608
    and jsonb_typeof(element_map) = 'object'
    and element_map->>'task_id' = task_id::text and element_map->>'ss_id' = ss_id::text
    and length(payload_fingerprint) = 64),
  constraint apartment_ui_actions_outcome check (
    (status = 'Completed') = (result is not null)
    and (status = 'Failure') = (failure_reason is not null))
);

-- IF NOT EXISTS must not hide an incompatible pre-existing table.
do $$
declare missing text;
begin
  select string_agg(e.name, ', ') into missing
  from (values ('task_id','uuid'),('ss_id','uuid'),('user_id','uuid'),
    ('requirements','text'),('target_site','text'),('screenshot','bytea'),
    ('element_map','jsonb'),('payload_fingerprint','text'),('status','text'),
    ('result','jsonb'),('failure_reason','text'),('created_at','timestamp with time zone'),
    ('updated_at','timestamp with time zone'),('ready_at','timestamp with time zone')) e(name,typ)
  where not exists (select 1 from pg_attribute a
    where a.attrelid='public.apartment_ui_actions'::regclass and a.attname=e.name
      and not a.attisdropped and format_type(a.atttypid,a.atttypmod)=e.typ);
  if missing is not null then raise exception 'Incompatible apartment_ui_actions columns: %', missing; end if;
  if (select count(*) from pg_constraint where conrelid='public.apartment_ui_actions'::regclass
    and conname in ('apartment_ui_actions_pkey','apartment_ui_actions_status',
      'apartment_ui_actions_payload','apartment_ui_actions_outcome') and convalidated) <> 4
    or not exists (select 1 from pg_constraint where conrelid='public.apartment_ui_actions'::regclass
      and contype='p' and pg_get_constraintdef(oid)='PRIMARY KEY (task_id, ss_id)') then
    raise exception 'Incompatible apartment_ui_actions constraints';
  end if;
end $$;

CREATE INDEX IF NOT EXISTS apartment_ui_actions_pending
  on public.apartment_ui_actions(ready_at, task_id, ss_id) where status='Pending';
alter table public.apartment_ui_actions enable row level security;
revoke all on public.apartment_ui_actions from public, anon, authenticated;
grant select, insert, update, delete on public.apartment_ui_actions to service_role;

CREATE OR REPLACE FUNCTION public.apartment_ui_action_operation(
  p_operation text, p_user_id uuid default null, p_task_id uuid default null,
  p_ss_id uuid default null, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security invoker
set search_path = public, pg_temp set lock_timeout = '3s' set statement_timeout = '8s'
as $$
declare
  a public.apartment_ui_actions%rowtype;
  task_state text;
  inserted boolean := false;
  value jsonb;
begin
  if p_operation='pending' then
    return jsonb_build_object('value',coalesce((select jsonb_agg(q.body) from (
      select jsonb_build_object('task_id',task_id,'ss_id',ss_id,'user_id',user_id,
        'status',status,'ready_at',ready_at,'result',result,'failure_reason',failure_reason) body
      from public.apartment_ui_actions where status='Pending' and ready_at <= clock_timestamp() order by ready_at limit 100
    ) q),'[]'::jsonb));
  end if;
  if p_user_id is null or p_task_id is null or p_operation not in ('owned','save','read','finish') then
    raise exception 'Invalid action operation';
  end if;
  -- The lock serializes action writes with existing HTTP cancellation.
  if p_operation='owned' then
    select state into task_state from public.apartment_search_tasks where task_id=p_task_id and user_id=p_user_id;
  else
    select state into task_state from public.apartment_search_tasks where task_id=p_task_id and user_id=p_user_id for update;
  end if;
  if not found then return jsonb_build_object('reject','TASK_NOT_FOUND'); end if;
  if p_operation='owned' then return jsonb_build_object('value',jsonb_build_object('state',task_state)); end if;
  if p_operation <> 'finish' and task_state not in ('collecting','waiting_for_user') then
    return jsonb_build_object('reject','TASK_INACTIVE');
  end if;
  if p_operation='save' then
    insert into public.apartment_ui_actions(task_id,ss_id,user_id,requirements,target_site,screenshot,element_map,payload_fingerprint)
      values(p_task_id,p_ss_id,p_user_id,p_payload->>'requirements',p_payload->>'target_site',
        decode(p_payload->>'screenshot_hex','hex'),p_payload->'element_map',p_payload->>'fingerprint')
      on conflict(task_id,ss_id) do nothing;
    inserted := found;
  end if;
  select * into a from public.apartment_ui_actions
    where task_id=p_task_id and ss_id=p_ss_id and user_id=p_user_id for update;
  if not found then return jsonb_build_object('reject','ACTION_NOT_FOUND'); end if;
  if p_operation='save' and a.payload_fingerprint <> p_payload->>'fingerprint' then
    return jsonb_build_object('reject','IDENTITY_CONFLICT');
  end if;
  if p_operation='finish' and a.status='Pending' then
    if task_state not in ('collecting','waiting_for_user') then
      update public.apartment_ui_actions set status='Failure',failure_reason='TASK_INACTIVE',updated_at=clock_timestamp()
        where task_id=p_task_id and ss_id=p_ss_id returning * into a;
    elsif p_payload->>'failure_reason' is not null then
      update public.apartment_ui_actions set status='Failure',failure_reason=p_payload->>'failure_reason',updated_at=clock_timestamp()
        where task_id=p_task_id and ss_id=p_ss_id returning * into a;
    else
      if p_payload->'result'->>'task_id' <> p_task_id::text or p_payload->'result'->>'ss_id' <> p_ss_id::text
        or coalesce(p_payload->'result'->>'type','') <> 'action' then raise exception 'Invalid result identity'; end if;
      update public.apartment_ui_actions set status='Completed',result=p_payload->'result',updated_at=clock_timestamp()
        where task_id=p_task_id and ss_id=p_ss_id returning * into a;
    end if;
  end if;
  value := jsonb_build_object('task_id',a.task_id,'ss_id',a.ss_id,'user_id',a.user_id,
    'status',a.status,'ready_at',a.ready_at,'result',a.result,'failure_reason',a.failure_reason);
  return jsonb_build_object('value',value,'inserted',inserted);
end;
$$;
revoke all on function public.apartment_ui_action_operation(text,uuid,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.apartment_ui_action_operation(text,uuid,uuid,uuid,jsonb) to service_role;
commit;
