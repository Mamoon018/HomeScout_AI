-- Increase only collecting inactivity to five minutes. Preserve existing rows,
-- poll-time evaluation, other thresholds and restricted execution permissions.
begin;
create or replace function public.apartment_task_operation(
  p_operation text, p_user_id uuid, p_task_id uuid default null, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security invoker
set search_path = public, pg_temp
set lock_timeout = '3s'
set statement_timeout = '8s'
as $$
declare
  t public.apartment_search_tasks%rowtype;
  previous_state text;
  value jsonb;
  mutation jsonb := null;
  handoff jsonb := null;
  elapsed double precision;
  threshold_seconds integer;
  clock_name text;
  next_state text;
  is_new boolean := false;
begin
  if p_user_id is null or p_operation not in ('start','event','cancel','status','latest','finish','results') then
    raise exception 'invalid apartment task operation';
  end if;

  if p_operation = 'start' then
    perform pg_advisory_xact_lock(hashtextextended('apartment:' || p_user_id::text, 0));
    select * into t from public.apartment_search_tasks
      where user_id = p_user_id and idempotency_key = (p_payload->>'idempotency_key')::uuid;
    if found then
      if t.request_fingerprint <> p_payload->>'fingerprint' then
        return jsonb_build_object('error','idempotency_key_reused','task_id',t.task_id);
      end if;
    else
      select * into t from public.apartment_search_tasks
        where user_id = p_user_id and state in ('created','collecting','waiting_for_user','analyzing');
      if found then return jsonb_build_object('error','task_already_active','task_id',t.task_id); end if;
      insert into public.apartment_search_tasks(user_id,idempotency_key,request_fingerprint,input_snapshot,state)
        values(p_user_id,(p_payload->>'idempotency_key')::uuid,p_payload->>'fingerprint',p_payload->'input','collecting')
        returning * into t;
      is_new := true;
    end if;
  else
    -- Narrow row projection: status/latest do not retrieve input or result JSON.
    if p_operation = 'latest' then
      select task_id into p_task_id from public.apartment_search_tasks
        where user_id = p_user_id order by created_at desc, task_id desc limit 1;
      if not found then return jsonb_build_object('value',null); end if;
    end if;
    select task_id,user_id,state,stage,updated_at,state_entered_at,last_seen,analysis_token
      into t.task_id,t.user_id,t.state,t.stage,t.updated_at,t.state_entered_at,t.last_seen,t.analysis_token
      from public.apartment_search_tasks where task_id = p_task_id and user_id = p_user_id for update;
    if not found then
      if p_operation = 'finish' then
        return jsonb_build_object('value',false,'discard',jsonb_build_object('reason','missing_or_unowned'));
      end if;
      return jsonb_build_object('error','task_not_found');
    end if;
    previous_state := t.state;

    if p_operation in ('status','latest') then
      if t.state = 'collecting' then
        elapsed := extract(epoch from clock_timestamp() - t.last_seen); threshold_seconds := 300; clock_name := 'last_seen';
      elsif t.state = 'waiting_for_user' then
        elapsed := extract(epoch from clock_timestamp() - t.state_entered_at); threshold_seconds := 600; clock_name := 'state_entered_at';
      elsif t.state = 'analyzing' then
        elapsed := extract(epoch from clock_timestamp() - t.state_entered_at); threshold_seconds := 300; clock_name := 'state_entered_at';
      end if;
      if elapsed > threshold_seconds then
        update public.apartment_search_tasks set state = 'stalled' where task_id = t.task_id
          returning state,updated_at into t.state,t.updated_at;
        mutation := jsonb_build_object('from',previous_state,'to',t.state,'elapsed',elapsed,
          'threshold',threshold_seconds,'clock',clock_name);
      end if;
    elsif p_operation = 'cancel' then
      if t.state in ('completed','failed','stalled') then
        return jsonb_build_object('error','terminal_task','task_id',t.task_id);
      elsif t.state <> 'cancelled' then
        update public.apartment_search_tasks set state = 'cancelled' where task_id = t.task_id
          returning state,updated_at into t.state,t.updated_at;
      end if;
    elsif p_operation = 'event' then
      if p_payload->>'status' is null or p_payload->>'status' not in ('working','needs_login','done') then
        return jsonb_build_object('error','invalid_extension_event','task_id',t.task_id);
      end if;
      if t.state not in ('completed','failed','stalled','cancelled') then
        if (t.state = 'waiting_for_user' and p_payload->>'status' = 'done')
          or (t.state = 'analyzing' and p_payload->>'status' <> 'done') or t.state = 'created' then
          return jsonb_build_object('error','invalid_transition','task_id',t.task_id);
        end if;
        if t.state = 'collecting' and p_payload->>'status' = 'done'
          and not coalesce((p_payload->>'processing_available')::boolean,false) then
          return jsonb_build_object('error','processing_unavailable','task_id',t.task_id);
        end if;
        next_state := case when t.state = 'analyzing' or p_payload->>'status' = 'done' then 'analyzing'
          when p_payload->>'status' = 'needs_login' then 'waiting_for_user' else 'collecting' end;
        update public.apartment_search_tasks set state = next_state,
          last_seen = clock_timestamp(), stage = coalesce(p_payload->>'stage',stage),
          analysis_token = case when t.state = 'collecting' and next_state = 'analyzing'
            then gen_random_uuid() else analysis_token end
          where task_id = t.task_id
          returning state,stage,updated_at,analysis_token into t.state,t.stage,t.updated_at,t.analysis_token;
        if previous_state = 'collecting' and t.state = 'analyzing' then
          select input_snapshot into t.input_snapshot from public.apartment_search_tasks where task_id = t.task_id;
          handoff := jsonb_build_object('task_id',t.task_id,'user_id',p_user_id,
            'analysis_token',t.analysis_token,'input_snapshot',t.input_snapshot);
        end if;
      end if;
      value := jsonb_build_object('directive',jsonb_build_object('directive',case
        when t.state = 'collecting' then 'continue' when t.state = 'waiting_for_user' then 'wait' else 'stop' end,
        'state',t.state,'updated_at',t.updated_at),'handoff',handoff);
    elsif p_operation = 'finish' then
      if t.state <> 'analyzing' or t.analysis_token is distinct from (p_payload->>'analysis_token')::uuid then
        return jsonb_build_object('value',false,'discard',jsonb_build_object('state',t.state,'reason','state_or_token_mismatch'));
      end if;
      if p_payload->>'kind' = 'complete' and p_payload->'results' is not null
        and p_payload->'results' <> 'null'::jsonb and p_payload->>'failure_code' is null then
        update public.apartment_search_tasks set state = 'completed', results = p_payload->'results',
          result_version = (p_payload->'results'->>'version')::integer where task_id = t.task_id
          returning state,updated_at into t.state,t.updated_at;
      elsif p_payload->>'kind' = 'fail' and nullif(p_payload->>'failure_code','') is not null
        and coalesce(p_payload->'results','null'::jsonb) = 'null'::jsonb then
        update public.apartment_search_tasks set state = 'failed', failure_code = p_payload->>'failure_code'
          where task_id = t.task_id returning state,updated_at into t.state,t.updated_at;
      else raise exception 'invalid analysis outcome'; end if;
      value := 'true'::jsonb;
    elsif p_operation = 'results' then
      if t.state <> 'completed' then return jsonb_build_object('error','results_not_ready','task_id',t.task_id); end if;
      select jsonb_build_object('results',results,'result_version',result_version) into value
        from public.apartment_search_tasks where task_id = t.task_id;
    end if;
    if previous_state <> t.state and mutation is null then
      mutation := jsonb_build_object('from',previous_state,'to',t.state);
    end if;
  end if;
  if p_operation in ('start','cancel','latest','status') then
    value := jsonb_build_object('state',t.state,'stage',t.stage,'updated_at',t.updated_at);
    if p_operation <> 'status' then value := value || jsonb_build_object('task_id',t.task_id); end if;
  end if;
  return jsonb_build_object('value',value,'task_id',t.task_id,'mutation',mutation,'created',is_new,'updated_at',t.updated_at);
end;
$$;
revoke all on function public.apartment_task_operation(text,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.apartment_task_operation(text,uuid,uuid,jsonb) to service_role;

-- Refresh PostgREST's function cache after this migration commits.
notify pgrst, 'reload schema';

commit;
