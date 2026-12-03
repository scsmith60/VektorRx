-- 0017: Live EDI 845 lookup bridge (browser -> Supabase queue -> VPN agent -> Fabric -> Supabase).
-- Lets analysts search ALL EDI 845 lines (including clean/auto-loaded lines, street addresses, and live SAP
-- contract eligibility) without copying 8M+ raw rows into Supabase.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor.

create table if not exists public.edi_lookup_requests (
  id            uuid primary key default gen_random_uuid(),
  requested_by  text not null,
  requested_at  timestamptz not null default now(),
  params        jsonb not null default '{}'::jsonb,
  status        text not null default 'REQUESTED' check (status in ('REQUESTED','RUNNING','DONE','FAILED')),
  started_at    timestamptz,
  completed_at  timestamptz,
  row_count     integer,
  results       jsonb,
  error         text
);

create index if not exists edi_lookup_requests_status_idx
  on public.edi_lookup_requests (status, requested_at);

alter table public.edi_lookup_requests enable row level security;

drop policy if exists edi_lookup_select on public.edi_lookup_requests;
create policy edi_lookup_select on public.edi_lookup_requests
  for select to authenticated
  using (public.has_role('analyst'));

drop policy if exists edi_lookup_insert on public.edi_lookup_requests;
create policy edi_lookup_insert on public.edi_lookup_requests
  for insert to authenticated
  with check (public.has_role('analyst') and status = 'REQUESTED');

revoke all on public.edi_lookup_requests from anon;
grant select, insert on public.edi_lookup_requests to authenticated;
