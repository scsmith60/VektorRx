-- 0055: Per-line quieting for Roster expiry rows (contract_number + customer_account).
-- Quieting a roster line only hides that customer on that contract, instead of quieting
-- the entire contract across Unique contracts / Trade orgs / Price lines / other customers.

create table if not exists public.contract_expiry_quieted_roster (
  contract_number  text not null,
  customer_account text not null,
  reason           text not null default 'Not renewing',
  quieted_by       text not null,
  quieted_at       timestamptz not null default now(),
  primary key (contract_number, customer_account)
);

alter table public.contract_expiry_quieted_roster enable row level security;

drop policy if exists contract_expiry_quieted_roster_read on public.contract_expiry_quieted_roster;
create policy contract_expiry_quieted_roster_read on public.contract_expiry_quieted_roster
  for select to authenticated using (public.has_role('viewer'));

drop policy if exists contract_expiry_quieted_roster_write on public.contract_expiry_quieted_roster;
create policy contract_expiry_quieted_roster_write on public.contract_expiry_quieted_roster
  for all to authenticated using (public.has_role('analyst')) with check (public.has_role('analyst'));

revoke all on public.contract_expiry_quieted_roster from public, anon;
grant select, insert, update, delete on public.contract_expiry_quieted_roster to authenticated;
grant all on public.contract_expiry_quieted_roster to service_role;

create or replace function public.vektorrx_expiry_summary()
returns table (
  kind       text,
  bucket     integer,
  contracts  integer,
  lines      integer,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with quieted_rows as (
    select d.kind, d.bucket, d.contract_number
    from public.contract_expiry_details d
    where exists (
      select 1 from public.contract_expiry_quieted q
      where q.contract_number = d.contract_number
    )
    or (
      d.kind = 'ROSTER'
      and exists (
        select 1 from public.contract_expiry_quieted_roster qr
        where qr.contract_number = d.contract_number
          and qr.customer_account = coalesce(d.customer_account, '')
      )
    )
  ),
  quieted_counts as (
    select
      kind,
      bucket,
      count(distinct contract_number)::integer as q_contracts,
      count(*)::integer as q_lines
    from quieted_rows
    group by kind, bucket
  )
  select
    s.kind,
    s.bucket,
    greatest(0, s.contracts - coalesce(qc.q_contracts, 0))::integer as contracts,
    greatest(0, s.lines - coalesce(qc.q_lines, 0))::integer as lines,
    s.updated_at
  from public.contract_expiry_summary s
  left join quieted_counts qc
    on qc.kind = s.kind and qc.bucket = s.bucket
  where public.has_role('viewer');
$$;

revoke all on function public.vektorrx_expiry_summary() from public, anon;
grant execute on function public.vektorrx_expiry_summary() to authenticated;
