-- 0011: Keep dashboard loads near-instant even with 600k+ open exceptions.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0010).
--
-- 1) Partial index on open rows by (severity, received_at desc) so the workbench pulls all
--    HIGH & MEDIUM rows first in milliseconds without scanning 600k LOW rows.
-- 2) Partial index on open rows for the exact KPI counts RPC.
-- 3) Single-call RPC returning { pricing, roster, quieted } counts for the active timeframe.

create index if not exists edi845_exceptions_open_sev_idx
  on public.edi845_exceptions (severity, received_at desc)
  where resolved_at is null;

create index if not exists edi845_exceptions_open_counts_idx
  on public.edi845_exceptions (received_at, expiration_date, category, is_quieted)
  where resolved_at is null;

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
        'pricing', count(*) filter (where category = 'PRICING_845' and not is_quieted),
        'roster',  count(*) filter (where category = 'ROSTERING_845' and not is_quieted),
        'quieted', count(*) filter (where is_quieted)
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
