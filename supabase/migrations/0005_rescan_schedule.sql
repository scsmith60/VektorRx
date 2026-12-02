-- 0005: scheduled RESCAN of unmatched products / customers.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0004).
--
-- What the rescan does (agent side): when SAP gets a product (dw.dim_Product) or customer (dw.dim_Customer) that open
-- exceptions were waiting for, the agent re-checks every EDI 845 line for just those NDCs / HIN / DEA numbers back to
-- the start of the full-refresh window. Lines that now match are cleared, and the contract / price / date problems
-- that were hidden behind "unknown NDC" / "unmatched customer" now show up on the exception list.

-- ------------------------------------------------------------------ 1. Schedule columns
alter table public.agent_schedule add column if not exists rescan_enabled boolean not null default true;
alter table public.agent_schedule add column if not exists rescan_frequency text not null default 'every_6h';
alter table public.agent_schedule add column if not exists rescan_time_local text not null default '03:00';
-- Written by the agent only.
alter table public.agent_schedule add column if not exists last_rescan_slot text;
alter table public.agent_schedule add column if not exists last_rescan_at timestamptz;
alter table public.agent_schedule add column if not exists last_rescan_message text;

alter table public.agent_schedule drop constraint if exists agent_schedule_rescan_frequency_check;
alter table public.agent_schedule add constraint agent_schedule_rescan_frequency_check
  check (rescan_frequency in ('every_15m','every_30m','hourly','every_2h','every_4h','every_6h','every_12h','daily','weekdays'));

alter table public.agent_schedule drop constraint if exists agent_schedule_rescan_time_check;
alter table public.agent_schedule add constraint agent_schedule_rescan_time_check
  check (rescan_time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- Admins edit the new settings (same policy as the rest of the row); last_rescan_* stay agent-only.
grant update (rescan_enabled, rescan_frequency, rescan_time_local) on public.agent_schedule to authenticated;

-- ------------------------------------------------------------------ 2. Which open exceptions can now be matched?
-- The agent sends the NDC / HIN / DEA keys that SAP knows today; this returns only those that still have an OPEN
-- unmatched exception, as one small JSON document (a plain set-returning call would be cut off at 1000 rows).
create or replace function public.vektorrx_open_unmatched_keys(p_ndcs text[], p_hins text[], p_deas text[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'ndcs', coalesce((
      select jsonb_agg(distinct replace(e.ndc, '-', ''))
      from public.edi845_exceptions e
      where e.resolved_at is null and e.source_agent = 'vortex' and e.reason_code = 'INVALID_NDC'
        and replace(e.ndc, '-', '') in (select unnest(p_ndcs))
    ), '[]'::jsonb),
    'hins', coalesce((
      select jsonb_agg(distinct e.hin)
      from public.edi845_exceptions e
      where e.resolved_at is null and e.source_agent = 'vortex' and e.reason_code in ('UNMATCHED_HIN', 'UNMATCHED_PARTY_TYPE')
        and e.hin in (select unnest(p_hins))
    ), '[]'::jsonb),
    'deas', coalesce((
      select jsonb_agg(distinct e.dea_number)
      from public.edi845_exceptions e
      where e.resolved_at is null and e.source_agent = 'vortex' and e.reason_code in ('UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE')
        and e.dea_number in (select unnest(p_deas))
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.vektorrx_open_unmatched_keys(text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.vektorrx_open_unmatched_keys(text[], text[], text[]) to service_role;
