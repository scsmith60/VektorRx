-- 0073b: run AFTER 0073 and after the VPN agent has refreshed roster rows (sap_trade_org_expiration populated).
-- Re-quiets open ROSTER_DATE_CONFLICT rows that pass tradeorg_quiet_eligible().
-- Run it repeatedly until the result shows quieted = 0.

with batch as (
  select e.id
  from public.edi845_exceptions e
  where e.resolved_at is null
    and not e.is_quieted
    and public.tradeorg_quiet_eligible(e)
  limit 5000
),
done as (
  update public.edi845_exceptions e
  set is_quieted = true,
      quiet_reason = 'TO effective date verified',
      quieted_by = 'system',
      quieted_at = now(),
      quiet_expires_at = (e.expiration_date::timestamp at time zone 'UTC')
  from batch
  where e.id = batch.id
  returning e.id
)
select count(*) as quieted from done;
