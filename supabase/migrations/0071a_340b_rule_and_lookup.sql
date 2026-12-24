-- 0071a (run 1 of 3): 340B rescan lookup + system auto-quiet rule. Instant.

create or replace function public.vektorrx_open_unmatched_340b_keys(p_ids text[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select jsonb_agg(distinct e.id_340b)
    from public.edi845_exceptions e
    where e.resolved_at is null
      and e.source_agent = 'vortex'
      and e.reason_code = 'UNMATCHED_340B_ID'
      and e.id_340b is not null
      and e.id_340b = any(p_ids)
  ), '[]'::jsonb);
$$;

revoke all on function public.vektorrx_open_unmatched_340b_keys(text[]) from public, anon, authenticated;
grant execute on function public.vektorrx_open_unmatched_340b_keys(text[]) to service_role;

-- LOW only: MEDIUM rows are fuzzy matches and stay active.
insert into public.quiet_rules (
  name, reason_code, category, reason, expires_in_days, enabled, created_by, conditions
)
select
  'Auto-quiet unmatched 340B id (not in customer master)',
  'UNMATCHED_340B_ID',
  'ROSTERING_845',
  '340B id not in SAP customer master — waiting for account; rescan will reopen when SAP adds it',
  null,
  true,
  'system',
  jsonb_build_array(
    jsonb_build_object('field', 'reason_code', 'op', 'eq', 'value', 'UNMATCHED_340B_ID'),
    jsonb_build_object('field', 'category', 'op', 'eq', 'value', 'ROSTERING_845'),
    jsonb_build_object('field', 'severity', 'op', 'eq', 'value', 'LOW')
  )
where not exists (
  select 1 from public.quiet_rules r
  where r.created_by = 'system'
    and r.reason_code = 'UNMATCHED_340B_ID'
    and r.name = 'Auto-quiet unmatched 340B id (not in customer master)'
);
