-- Extend the existing screenshot-input constraint; no new tables or columns.
begin;
alter table public.apartment_ui_actions drop constraint apartment_ui_actions_payload;
alter table public.apartment_ui_actions add constraint apartment_ui_actions_payload check (
  length(requirements) between 1 and 20000 and requirements ~ '\S'
  and target_site in ('https://www.apartments.com/', 'https://www.wg-gesucht.de/')
  and octet_length(screenshot) between 8 and 8388608
  and jsonb_typeof(element_map) = 'object'
  and element_map->>'task_id' = task_id::text and element_map->>'ss_id' = ss_id::text
  and length(payload_fingerprint) = 64
);
commit;
