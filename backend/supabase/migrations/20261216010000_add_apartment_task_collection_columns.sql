-- One collection per task; raw evidence stays separate from ranked results.
begin;
alter table public.apartment_search_tasks
  add column if not exists queue_content jsonb,
  add column if not exists data_content jsonb;

create or replace function public.apartment_task_timestamps()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if old.state in ('completed','failed','stalled','cancelled') then
    raise exception 'terminal apartment task is immutable';
  end if;
  if (new.task_id,new.user_id,new.idempotency_key,new.request_fingerprint,new.input_snapshot,new.created_at)
    is distinct from
     (old.task_id,old.user_id,old.idempotency_key,old.request_fingerprint,old.input_snapshot,old.created_at) then
    raise exception 'apartment task identity is immutable';
  end if;
  if new.state <> old.state and not (
    (old.state='created' and new.state in ('collecting','cancelled')) or
    (old.state='collecting' and new.state in ('waiting_for_user','analyzing','failed','cancelled','stalled')) or
    (old.state='waiting_for_user' and new.state in ('collecting','failed','cancelled','stalled')) or
    (old.state='analyzing' and new.state in ('completed','failed','cancelled','stalled'))
  ) then raise exception 'invalid apartment task transition'; end if;
  new.updated_at := greatest(clock_timestamp(),old.updated_at + interval '1 microsecond');
  if new.state <> old.state then new.state_entered_at := new.updated_at; end if;
  return new;
end;
$$;
revoke all on function public.apartment_task_timestamps() from public, anon, authenticated;
drop trigger if exists apartment_task_timestamps on public.apartment_search_tasks;
create trigger apartment_task_timestamps before update on public.apartment_search_tasks
  for each row execute function public.apartment_task_timestamps();

create or replace function public.apartment_collection_operation(
  p_operation text, p_user_id uuid, p_task_id uuid, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security invoker
set search_path = public, pg_temp set lock_timeout = '3s' set statement_timeout = '8s'
as $$
declare
  t public.apartment_search_tasks%rowtype;
  content jsonb := p_payload->'content';
  kind text := content->>'kind';
  successful integer := 0;
  failed integer := 0;
  replayed boolean := false;
begin
  if p_user_id is null or p_operation not in ('save','stuck','done') then
    return jsonb_build_object('error','invalid_transition');
  end if;
  select * into t from public.apartment_search_tasks
    where task_id=p_task_id and user_id=p_user_id for update;
  if not found then return jsonb_build_object('error','task_not_found'); end if;
  if p_operation='stuck' then
    if t.state='failed' and t.failure_code='ui_agent_stuck' then
      return jsonb_build_object('value',jsonb_build_object('task_id',t.task_id,'state',t.state,'stage',t.stage,'updated_at',t.updated_at));
    end if;
    if t.state not in ('collecting','waiting_for_user') then return jsonb_build_object('error','terminal_task'); end if;
    update public.apartment_search_tasks set state='failed',failure_code='ui_agent_stuck',
      stage=left('Stopped (' || (p_payload->>'phase') || '): ' || (p_payload->>'reason'),500)
      where task_id=p_task_id returning * into t;
    return jsonb_build_object('mutation',jsonb_build_object('to','failed','reason','ui_agent_stuck'),
      'value',jsonb_build_object('task_id',t.task_id,'state',t.state,'stage',t.stage,'updated_at',t.updated_at));
  end if;
  if t.state not in ('collecting','waiting_for_user','analyzing','completed') then
    return jsonb_build_object('error','terminal_task');
  end if;
  if p_operation='done' then
    if t.data_content is null then return jsonb_build_object('error','queue_not_saved'); end if;
    return public.apartment_task_operation('event',p_user_id,p_task_id,p_payload);
  end if;
  if kind is null or kind not in ('queue','data') or jsonb_typeof(content)<>'object' then
    return jsonb_build_object('error','invalid_transition');
  end if;
  if kind='queue' then
    if t.queue_content is not null then
      if t.queue_content is distinct from content then return jsonb_build_object('error','queue_conflict'); end if;
      replayed := true;
    else
      if t.state<>'collecting' then return jsonb_build_object('error','invalid_transition'); end if;
      update public.apartment_search_tasks set queue_content=content,
        stage='Queue saved; collecting listings',last_seen=clock_timestamp() where task_id=p_task_id;
    end if;
  else
    if t.queue_content is null then return jsonb_build_object('error','queue_not_saved'); end if;
    if content->>'filter_revision' is distinct from t.queue_content->>'filter_revision'
       or content->>'queue_version' is distinct from t.queue_content->>'queue_version' then
      return jsonb_build_object('error','queue_conflict');
    end if;
    if exists (
      (select entry->>'url' from jsonb_array_elements(t.queue_content->'entries') entry
       except select item->>'url' from jsonb_array_elements(content->'listings') item)
      union all
      (select item->>'url' from jsonb_array_elements(content->'listings') item
       except select entry->>'url' from jsonb_array_elements(t.queue_content->'entries') entry)
    ) or jsonb_array_length(content->'listings')<>jsonb_array_length(t.queue_content->'entries') then
      return jsonb_build_object('error','coverage_mismatch');
    end if;
    if t.data_content is not null then
      if t.data_content is distinct from content then return jsonb_build_object('error','data_conflict'); end if;
      replayed := true;
    else
      if t.state<>'collecting' then return jsonb_build_object('error','invalid_transition'); end if;
      update public.apartment_search_tasks set data_content=content,
        stage='Collected data saved; awaiting analysis',last_seen=clock_timestamp() where task_id=p_task_id;
    end if;
    select count(*) filter(where item->>'status'='success'),count(*) filter(where item->>'status'='failure')
      into successful,failed from jsonb_array_elements(content->'listings') item;
  end if;
  return jsonb_build_object('replayed',replayed,'value',jsonb_build_object('task_id',p_task_id,'kind',kind,
    'filter_revision',content->>'filter_revision','queue_version',(content->>'queue_version')::integer,
    'saved',true,'successful',successful,'failed',failed));
end;
$$;
revoke all on function public.apartment_collection_operation(text,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.apartment_collection_operation(text,uuid,uuid,jsonb) to service_role;
commit;
