-- 0071c (run 3 of 3): quiet open LOW UNMATCHED_340B_ID rows, 5,000 per run.
-- Run it repeatedly until the result shows quieted = 0 (about 10 runs for ~47k rows).

with rule as (
  select id
  from public.quiet_rules
  where created_by = 'system'
    and reason_code = 'UNMATCHED_340B_ID'
    and name = 'Auto-quiet unmatched 340B id (not in customer master)'
  limit 1
),
batch as (
  select e.id
  from public.edi845_exceptions e
  where e.reason_code = 'UNMATCHED_340B_ID'
    and e.category = 'ROSTERING_845'
    and e.severity = 'LOW'
    and e.resolved_at is null
    and not e.is_quieted
  limit 5000
),
done as (
  update public.edi845_exceptions e
  set is_quieted = true,
      quiet_reason = '340B id not in SAP customer master — waiting for account; rescan will reopen when SAP adds it',
      quiet_rule_id = (select id from rule),
      quiet_expires_at = null
  from batch
  where e.id = batch.id
    and exists (select 1 from rule)
  returning e.id
)
select count(*) as quieted from done;
