-- 0032: auto-quiet INVALID_NDC (NDC not in SAP product master / end-of-life).
--
-- Intent: analysts should not chase products that are not in dw.vw_etl_dim_Product at all.
-- When the NDC later appears in master, the agent rescan clears the INVALID_NDC row and
-- inserts the real follow-up (PRODUCT_NOT_ON_CONTRACT / price / dates) as an open line.
--
-- Uses the existing quiet-rule machinery (exceptions_guard on INSERT + apply_quiet_rule RPC).

insert into public.quiet_rules (
  name,
  reason_code,
  category,
  reason,
  expires_in_days,
  enabled,
  created_by,
  conditions
)
select
  'Auto-quiet unknown NDCs (not in product master)',
  'INVALID_NDC',
  'PRICING_845',
  'NDC not in SAP product master (or end-of-life) — waiting for material; rescan will reopen if actionable',
  null,
  true,
  'system',
  jsonb_build_array(
    jsonb_build_object('field', 'reason_code', 'op', 'eq', 'value', 'INVALID_NDC'),
    jsonb_build_object('field', 'category', 'op', 'eq', 'value', 'PRICING_845')
  )
where not exists (
  select 1
  from public.quiet_rules r
  where r.created_by = 'system'
    and r.reason_code = 'INVALID_NDC'
    and r.name = 'Auto-quiet unknown NDCs (not in product master)'
);

-- Backfill: quiet currently open INVALID_NDC lines that are not already quieted.
do $$
declare
  rid uuid;
  n integer := 0;
begin
  select id into rid
  from public.quiet_rules
  where created_by = 'system'
    and reason_code = 'INVALID_NDC'
    and name = 'Auto-quiet unknown NDCs (not in product master)'
  limit 1;

  if rid is null then
    return;
  end if;

  -- Prefer the apply_quiet_rule RPC when present (migration 0028); else direct update.
  begin
    n := public.apply_quiet_rule(rid);
  exception
    when undefined_function then
      update public.edi845_exceptions e
      set is_quieted = true,
          quiet_reason = 'NDC not in SAP product master (or end-of-life) — waiting for material; rescan will reopen if actionable',
          quiet_rule_id = rid,
          quiet_expires_at = null
      where e.reason_code = 'INVALID_NDC'
        and e.category = 'PRICING_845'
        and e.resolved_at is null
        and not e.is_quieted;
      get diagnostics n = row_count;
  end;

  raise notice '0032: quieted % open INVALID_NDC line(s)', coalesce(n, 0);
end $$;
