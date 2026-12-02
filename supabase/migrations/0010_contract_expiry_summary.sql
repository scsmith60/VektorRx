-- 0010: Overview "Expiring in 30 / 60 / 90 days" tile. Idempotent; safe to re-run.
-- Run in the Supabase Dashboard SQL Editor (after 0009).
--
-- The agent writes one row per kind x window from vektorrx_contract_expiry.sql (SAP / Vistex chargeback
-- agreements, not just flagged lines). The app only reads. Windows are cumulative ("60" includes "30") and
-- contracts is a distinct count per window, so the app shows the numbers as they are - it never adds rows up.

create table if not exists public.contract_expiry_summary (
  kind        text        not null check (kind in ('PRICING', 'ROSTER')),
  bucket      int         not null check (bucket in (30, 60, 90)),
  contracts   int         not null default 0,
  lines       int         not null default 0,
  updated_at  timestamptz not null default now(),
  primary key (kind, bucket)
);

alter table public.contract_expiry_summary enable row level security;

drop policy if exists contract_expiry_read on public.contract_expiry_summary;
create policy contract_expiry_read on public.contract_expiry_summary
  for select to authenticated using (public.has_role('viewer'));

grant select on public.contract_expiry_summary to authenticated;
