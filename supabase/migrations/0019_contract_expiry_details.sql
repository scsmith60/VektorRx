-- 0019: Drill-down detail for the Overview "Expiring" tile.
-- Stores the actual contracts / trade orgs / price lines / roster lines behind each tile count,
-- so clicking 0–30 / 31–60 / 61–90 shows WHAT is expiring (not just how many).
-- The agent rewrites this snapshot on each expiry refresh (delete-then-insert per kind/bucket).
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0018).

create table if not exists public.contract_expiry_details (
  kind                  text not null check (kind in ('PRICING', 'ROSTER', 'CONTRACTS', 'TRADE_ORG')),
  bucket                int not null check (bucket in (30, 60, 90)),
  contract_number       text,
  trade_org             text,
  customer_account      text,
  customer_name         text,
  ndc                   text,
  product_description   text,
  manufacturer          text,
  end_date              date,
  snapshot_at           timestamptz not null default now()
);

create index if not exists contract_expiry_details_kind_bucket_idx
  on public.contract_expiry_details (kind, bucket, end_date);

alter table public.contract_expiry_details enable row level security;

drop policy if exists expiry_details_select on public.contract_expiry_details;
create policy expiry_details_select on public.contract_expiry_details
  for select to authenticated
  using (public.has_role('viewer'));

revoke all on public.contract_expiry_details from anon;
grant select on public.contract_expiry_details to authenticated;
-- Only the service-role agent writes here (RLS bypass); no anon/authenticated writes needed.
