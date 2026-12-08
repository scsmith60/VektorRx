-- 0033: MIRA manual roster/pricing staging inbox + post-staging archive.
-- EDI 845 path is unchanged. MIRA inserts staging only; Vortex agent processes and moves to archive.
-- Idempotent. Run in Supabase SQL Editor after 0030/0032.

-- Allow Contracts Not Loaded rows from digitized manuals.
do $$
declare
  con text;
begin
  select c.conname into con
  from pg_constraint c
  where c.conrelid = 'public.unloaded_contracts'::regclass
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%EDI_845%';
  if con is not null then
    execute format('alter table public.unloaded_contracts drop constraint %I', con);
  end if;
end $$;

alter table public.unloaded_contracts
  drop constraint if exists unloaded_contracts_source_check;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.unloaded_contracts'::regclass
      and conname = 'unloaded_contracts_source_check'
  ) then
    alter table public.unloaded_contracts
      add constraint unloaded_contracts_source_check
      check (source in ('EDI_845', 'EMAIL', 'PORTAL', 'MIRA'));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Staging inbox (MIRA write; agent claim / delete)
-- ---------------------------------------------------------------------------

create table if not exists public.mira_staging_batches (
  id                   uuid primary key default gen_random_uuid(),
  kind                 text not null check (kind in ('ROSTER', 'PRICING')),
  contract_number      text not null,
  manufacturer         text not null,
  gpo                  text not null default '',
  contract_effective   date,
  contract_expiration  date,
  source_filename      text not null default '',
  source_message_id    text,
  received_at          timestamptz not null default now(),
  status               text not null default 'pending'
                         check (status in ('pending', 'processing', 'error')),
  error_message        text,
  line_count           integer not null default 0 check (line_count >= 0),
  created_by           text not null default 'mira',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create index if not exists mira_staging_batches_pending_idx
  on public.mira_staging_batches (status, received_at)
  where status in ('pending', 'error');

create table if not exists public.mira_staging_roster_lines (
  batch_id             uuid not null references public.mira_staging_batches (id) on delete cascade,
  line_no              integer not null check (line_no > 0),
  contract_number      text not null,
  party_code           text not null,
  party_code_type      text not null,
  party_name           text not null default '',
  party_address1       text,
  party_address2       text,
  party_city           text,
  party_state          text,
  party_zip            text,
  member_effective     date not null,
  member_expiration    date not null,
  trade_org            text,
  notes                text,
  primary key (batch_id, line_no)
);

create table if not exists public.mira_staging_pricing_lines (
  batch_id             uuid not null references public.mira_staging_batches (id) on delete cascade,
  line_no              integer not null check (line_no > 0),
  contract_number      text not null,
  ndc                  text not null,
  item_description     text,
  uom                  text not null default '',
  unit_price           numeric(18, 6) not null,
  price_effective      date not null,
  price_expiration     date not null,
  sap_product_number   text,
  notes                text,
  primary key (batch_id, line_no)
);

-- ---------------------------------------------------------------------------
-- Post-staging archive (agent write only)
-- ---------------------------------------------------------------------------

create table if not exists public.mira_processed_batches (
  id                   uuid primary key,
  kind                 text not null check (kind in ('ROSTER', 'PRICING')),
  contract_number      text not null,
  manufacturer         text not null,
  gpo                  text not null default '',
  contract_effective   date,
  contract_expiration  date,
  source_filename      text not null default '',
  source_message_id    text,
  received_at          timestamptz not null,
  line_count           integer not null default 0,
  created_by           text not null default 'mira',
  processed_at         timestamptz not null default now(),
  contract_loaded      boolean,
  action_taken         text not null default '',
  exception_count      integer not null default 0,
  exception_codes      text[] not null default '{}',
  stats_day            date,
  error_message        text
);

create index if not exists mira_processed_batches_received_idx
  on public.mira_processed_batches (received_at desc);

create index if not exists mira_processed_batches_contract_idx
  on public.mira_processed_batches (contract_number, manufacturer);

create table if not exists public.mira_processed_roster_lines (
  batch_id             uuid not null references public.mira_processed_batches (id) on delete cascade,
  line_no              integer not null,
  contract_number      text not null,
  party_code           text not null,
  party_code_type      text not null,
  party_name           text not null default '',
  party_address1       text,
  party_address2       text,
  party_city           text,
  party_state          text,
  party_zip            text,
  member_effective     date not null,
  member_expiration    date not null,
  trade_org            text,
  notes                text,
  primary key (batch_id, line_no)
);

create table if not exists public.mira_processed_pricing_lines (
  batch_id             uuid not null references public.mira_processed_batches (id) on delete cascade,
  line_no              integer not null,
  contract_number      text not null,
  ndc                  text not null,
  item_description     text,
  uom                  text not null default '',
  unit_price           numeric(18, 6) not null,
  price_effective      date not null,
  price_expiration     date not null,
  sap_product_number   text,
  notes                text,
  primary key (batch_id, line_no)
);

-- ---------------------------------------------------------------------------
-- RLS: authenticated viewers can read; service role (agent / MIRA) bypasses RLS
-- ---------------------------------------------------------------------------

alter table public.mira_staging_batches enable row level security;
alter table public.mira_staging_roster_lines enable row level security;
alter table public.mira_staging_pricing_lines enable row level security;
alter table public.mira_processed_batches enable row level security;
alter table public.mira_processed_roster_lines enable row level security;
alter table public.mira_processed_pricing_lines enable row level security;

drop policy if exists mira_staging_batches_read on public.mira_staging_batches;
create policy mira_staging_batches_read on public.mira_staging_batches
  for select to authenticated using (public.has_role('viewer'));

drop policy if exists mira_staging_roster_read on public.mira_staging_roster_lines;
create policy mira_staging_roster_read on public.mira_staging_roster_lines
  for select to authenticated using (public.has_role('viewer'));

drop policy if exists mira_staging_pricing_read on public.mira_staging_pricing_lines;
create policy mira_staging_pricing_read on public.mira_staging_pricing_lines
  for select to authenticated using (public.has_role('viewer'));

drop policy if exists mira_processed_batches_read on public.mira_processed_batches;
create policy mira_processed_batches_read on public.mira_processed_batches
  for select to authenticated using (public.has_role('viewer'));

drop policy if exists mira_processed_roster_read on public.mira_processed_roster_lines;
create policy mira_processed_roster_read on public.mira_processed_roster_lines
  for select to authenticated using (public.has_role('viewer'));

drop policy if exists mira_processed_pricing_read on public.mira_processed_pricing_lines;
create policy mira_processed_pricing_read on public.mira_processed_pricing_lines
  for select to authenticated using (public.has_role('viewer'));

grant select on public.mira_staging_batches to authenticated;
grant select on public.mira_staging_roster_lines to authenticated;
grant select on public.mira_staging_pricing_lines to authenticated;
grant select on public.mira_processed_batches to authenticated;
grant select on public.mira_processed_roster_lines to authenticated;
grant select on public.mira_processed_pricing_lines to authenticated;
