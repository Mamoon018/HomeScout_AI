-- Recovery-only capture reads. Normal action processing uses the frame in memory.
begin;
CREATE OR REPLACE FUNCTION public.apartment_ui_action_input(
  p_user_id uuid, p_task_id uuid, p_ss_id uuid
) returns jsonb language plpgsql security invoker
set search_path = public, pg_temp set statement_timeout = '8s'
as $$
declare
  task_state text;
  a public.apartment_ui_actions%rowtype;
begin
  select state into task_state from public.apartment_search_tasks
    where task_id=p_task_id and user_id=p_user_id;
  if not found then return jsonb_build_object('reject','TASK_NOT_FOUND'); end if;
  if task_state not in ('collecting','waiting_for_user') then
    return jsonb_build_object('reject','TASK_INACTIVE');
  end if;
  select * into a from public.apartment_ui_actions
    where task_id=p_task_id and ss_id=p_ss_id and user_id=p_user_id;
  if not found then return jsonb_build_object('reject','ACTION_NOT_FOUND'); end if;
  return jsonb_build_object('value',jsonb_build_object(
    'requirements',a.requirements,'target_site',a.target_site,
    'screenshot_hex',encode(a.screenshot,'hex'),'element_map',a.element_map,
    'fingerprint',a.payload_fingerprint));
end;
$$;
revoke all on function public.apartment_ui_action_input(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.apartment_ui_action_input(uuid,uuid,uuid) to service_role;
commit;
