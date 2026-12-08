-- 0035 PART 1/2 — paste this once (fast).
-- Installs quiet rules + fixes the 2.9M KPI immediately.
-- Fuzzy MEDIUM name/address matches stay active.

insert into public.quiet_rules (
  name, reason_code, category, reason, expires_in_days, enabled, created_by, conditions
)
select
  v.name, v.reason_code, 'ROSTERING_845', v.reason, null, true, 'system',
  jsonb_build_array(
    jsonb_build_object('field', 'reason_code', 'op', 'eq', 'value', v.reason_code),
    jsonb_build_object('field', 'category', 'op', 'eq', 'value', 'ROSTERING_845'),
    jsonb_build_object('field', 'severity', 'op', 'eq', 'value', 'LOW')
  )
from (
  values
    ('Auto-quiet unmatched HIN (not in customer master)', 'UNMATCHED_HIN',
     'HIN not in SAP customer master — waiting for account; rescan will reopen if actionable'),
    ('Auto-quiet unmatched DEA (not in customer master)', 'UNMATCHED_DEA',
     'DEA not in SAP customer master — waiting for account; rescan will reopen if actionable'),
    ('Auto-quiet unmatched party type (not HIN/DEA)', 'UNMATCHED_PARTY_TYPE',
     'Party code type is not HIN/DEA (or does not resolve) — waiting; rescan will reopen if actionable')
) as v(name, reason_code, reason)
where not exists (
  select 1 from public.quiet_rules r
  where r.created_by = 'system' and r.reason_code = v.reason_code and r.name = v.name
);

create or replace function public.vektorrx_exception_counts(p_since timestamptz, p_today date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not public.has_role('viewer') then
      jsonb_build_object('pricing', 0, 'roster', 0, 'quieted', 0)
    else (
      select jsonb_build_object(
        'pricing', count(*) filter (
          where category = 'PRICING_845' and not is_quieted
        ),
        'roster', count(*) filter (
          where category = 'ROSTERING_845'
            and not is_quieted
            and not (
              severity = 'LOW'
              and reason_code in ('UNMATCHED_HIN', 'UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
              and coalesce(fuzzy_match, false) = false
            )
        ),
        'quieted', count(*) filter (
          where is_quieted
             or (
               category = 'ROSTERING_845'
               and not is_quieted
               and severity = 'LOW'
               and reason_code in ('UNMATCHED_HIN', 'UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
               and coalesce(fuzzy_match, false) = false
             )
        )
      )
      from public.edi845_exceptions
      where resolved_at is null
        and received_at >= p_since
        and expiration_date >= p_today
    )
  end;
$$;

revoke all on function public.vektorrx_exception_counts(timestamptz, date) from public, anon;
grant execute on function public.vektorrx_exception_counts(timestamptz, date) to authenticated;
