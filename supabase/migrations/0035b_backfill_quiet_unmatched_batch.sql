-- 0035 PART 2/2 — optional backfill. Paste/re-run until notice says quieted 0.
-- Quiets 2,000 plain LOW unmatched rows per run (fuzzy MEDIUM left alone).

do $$
declare
  n integer := 0;
begin
  alter table public.edi845_exceptions disable trigger exceptions_guard;

  with pick as (
    select e.id, e.reason_code
    from public.edi845_exceptions e
    where e.category = 'ROSTERING_845'
      and e.reason_code in ('UNMATCHED_HIN', 'UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
      and e.resolved_at is null
      and e.is_quieted = false
      and e.severity = 'LOW'
      and e.fuzzy_match = false
    order by e.id
    limit 2000
  ),
  joined as (
    select p.id, r.id as rule_id, r.name as rule_name, r.reason as rule_reason
    from pick p
    join public.quiet_rules r
      on r.created_by = 'system'
     and r.enabled
     and r.reason_code = p.reason_code
  )
  update public.edi845_exceptions e
  set is_quieted = true,
      quiet_reason = j.rule_reason,
      quiet_rule_id = j.rule_id,
      quiet_expires_at = null,
      quieted_by = 'Rule: ' || j.rule_name,
      quieted_at = now()
  from joined j
  where e.id = j.id;

  get diagnostics n = row_count;
  alter table public.edi845_exceptions enable trigger exceptions_guard;
  raise notice '0035b: quieted % — re-run until 0', n;
exception
  when others then
    begin
      alter table public.edi845_exceptions enable trigger exceptions_guard;
    exception when others then null;
    end;
    raise;
end $$;
