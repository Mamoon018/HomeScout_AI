-- Enrich authoritative queue entries during the final data save, never raw outcomes.
-- No backfill or new table/column. All external API work precedes this transaction.
begin;
set local lock_timeout = '3s';

create or replace function public.apartment_collection_operation(
  p_operation text, p_user_id uuid, p_task_id uuid, p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security invoker
set search_path = public, pg_temp set lock_timeout = '3s' set statement_timeout = '8s'
as $$
declare
  t public.apartment_search_tasks%rowtype;
  content jsonb := p_payload->'content';
  kind text := content->>'kind';
  enrichment jsonb := p_payload->'queue_geocoding';
  item jsonb;
  base_queue jsonb;
  enriched_queue jsonb;
  enriched_entries jsonb;
  enrichment_fields text[] := array['address','latitude','longitude','partial_match','geocoding_status'];
  successful integer := 0;
  failed integer := 0;
  replayed boolean := false;
begin
  if p_user_id is null or p_operation is null or p_operation not in ('save','prepare','stuck','done') then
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
  if kind is null or kind not in ('queue','data') or jsonb_typeof(content) is distinct from 'object'
     or content ?| array['filter_revision','queue_version'] then
    return jsonb_build_object('error','invalid_transition');
  end if;
  if kind='queue' then
    if p_operation='prepare' or enrichment is not null then
      return jsonb_build_object('error','invalid_transition');
    end if;
    if jsonb_typeof(content->'entries') is distinct from 'array' then
      return jsonb_build_object('error','queue_conflict');
    end if;
    -- Server-owned enrichment must never arrive on the discovery queue request.
    if exists (select 1 from jsonb_array_elements(content->'entries') e
               where e ?| enrichment_fields) then
      return jsonb_build_object('error','invalid_geocoding');
    end if;
    if t.queue_content is not null then
      select jsonb_set(t.queue_content,'{entries}',coalesce(jsonb_agg(e - enrichment_fields order by n),'[]'::jsonb))
        into base_queue from jsonb_array_elements(t.queue_content->'entries') with ordinality q(e,n);
      if base_queue is distinct from content then return jsonb_build_object('error','queue_conflict'); end if;
      replayed := true;
    else
      if t.state<>'collecting' then return jsonb_build_object('error','invalid_transition'); end if;
      update public.apartment_search_tasks set queue_content=content,
        stage='Queue saved; collecting listings',last_seen=clock_timestamp() where task_id=p_task_id;
    end if;
  else
    if t.queue_content is null then return jsonb_build_object('error','queue_not_saved'); end if;
    if jsonb_typeof(content->'listings') is distinct from 'array' then
      return jsonb_build_object('error','coverage_mismatch');
    end if;
    if exists (
      (select entry->>'url' from jsonb_array_elements(t.queue_content->'entries') entry
       except select listing->>'url' from jsonb_array_elements(content->'listings') listing)
      union all
      (select listing->>'url' from jsonb_array_elements(content->'listings') listing
       except select entry->>'url' from jsonb_array_elements(t.queue_content->'entries') entry)
    ) or jsonb_array_length(content->'listings')<>jsonb_array_length(t.queue_content->'entries')
      or (select count(distinct listing->>'url') from jsonb_array_elements(content->'listings') listing)
         <>jsonb_array_length(content->'listings') then
      return jsonb_build_object('error','coverage_mismatch');
    end if;
    -- A new final save still requires collecting. Existing data may be replayed later.
    if t.data_content is null and t.state<>'collecting' then
      return jsonb_build_object('error','invalid_transition');
    end if;
    if exists (select 1 from jsonb_array_elements(content->'listings') listing
               where listing ?| enrichment_fields) then
      return jsonb_build_object('error','invalid_geocoding');
    end if;
    if p_operation='prepare' then
      if t.data_content is not null and t.data_content is distinct from content then
        return jsonb_build_object('error','data_conflict');
      end if;
      return jsonb_build_object('value',jsonb_build_object('task_id',p_task_id));
    end if;
    if jsonb_typeof(enrichment) is distinct from 'array' then
      return jsonb_build_object('error','invalid_geocoding');
    end if;
    if jsonb_array_length(enrichment)<>jsonb_array_length(content->'listings')
       or (select count(distinct e->>'url') from jsonb_array_elements(enrichment) e)<>jsonb_array_length(enrichment)
       or exists (select e->>'url' from jsonb_array_elements(enrichment) e
                  except select listing->>'url' from jsonb_array_elements(content->'listings') listing) then
      return jsonb_build_object('error','invalid_geocoding');
    end if;
    for item in select value from jsonb_array_elements(enrichment) loop
      if jsonb_typeof(item) is distinct from 'object' then
        return jsonb_build_object('error','invalid_geocoding');
      end if;
      if not item ?& array['url','address','latitude','longitude','partial_match','geocoding_status']
         or exists (select 1 from jsonb_object_keys(item) k
                    where k not in ('url','address','latitude','longitude','partial_match','geocoding_status'))
         or jsonb_typeof(item->'url') is distinct from 'string'
         or coalesce(item->>'geocoding_status','') not in ('available','no_address','no_results','error','timeout','capture_failed')
         or jsonb_typeof(item->'address') not in ('string','null')
         or (jsonb_typeof(item->'address')='string' and (length(btrim(item->>'address'))=0 or length(item->>'address')>1000))
         or jsonb_typeof(item->'partial_match') not in ('boolean','null') then
        return jsonb_build_object('error','invalid_geocoding');
      end if;
      if item->>'geocoding_status'='available' then
        if jsonb_typeof(item->'address') is distinct from 'string'
           or jsonb_typeof(item->'latitude') is distinct from 'number'
           or jsonb_typeof(item->'longitude') is distinct from 'number' then
          return jsonb_build_object('error','invalid_geocoding');
        end if;
        if (item->>'latitude')::numeric not between -90 and 90
           or (item->>'longitude')::numeric not between -180 and 180 then
          return jsonb_build_object('error','invalid_geocoding');
        end if;
      elsif item->'latitude'<>'null'::jsonb or item->'longitude'<>'null'::jsonb
            or item->'partial_match'<>'null'::jsonb then
        return jsonb_build_object('error','invalid_geocoding');
      end if;
    end loop;
    select coalesce(jsonb_agg((q.entry - enrichment_fields) || (e.item - 'url') order by q.n),'[]'::jsonb)
      into enriched_entries
      from jsonb_array_elements(t.queue_content->'entries') with ordinality q(entry,n)
      join jsonb_array_elements(enrichment) e(item) on e.item->>'url'=q.entry->>'url';
    enriched_queue := jsonb_set(t.queue_content,'{entries}',enriched_entries);
    if t.data_content is not null then
      if t.data_content is distinct from content or t.queue_content is distinct from enriched_queue then
        return jsonb_build_object('error','data_conflict');
      end if;
      replayed := true;
    else
      update public.apartment_search_tasks set data_content=content,queue_content=enriched_queue,
        stage='Collected data saved; awaiting analysis',last_seen=clock_timestamp() where task_id=p_task_id;
    end if;
    select count(*) filter(where listing->>'status'='success'),count(*) filter(where listing->>'status'='failure')
      into successful,failed from jsonb_array_elements(content->'listings') listing;
  end if;
  return jsonb_build_object('replayed',replayed,'value',jsonb_build_object('task_id',p_task_id,'kind',kind,
    'saved',true,'successful',successful,'failed',failed));
end;
$$;
revoke all on function public.apartment_collection_operation(text,uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.apartment_collection_operation(text,uuid,uuid,jsonb) to service_role;
commit;
