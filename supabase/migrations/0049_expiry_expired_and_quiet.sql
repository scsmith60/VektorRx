-- 0049: Add "Expired (1–30d)" band (bucket = -30) to expiry summary & detail tables,
-- and add contract_expiry_quieted so contracts that will not be renewed can be quieted.

do $$
declare
  con text;
begin
  select c.conname into con
  from pg_constraint c
  where c.conrelid = 'public.contract_expiry_summary'::regclass
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%bucket%';
  if con is not null then
    execute format('alter table public.contract_expiry_summary drop constraint %I', con);
  end if;
end $$;

alter table public.contract_expiry_summary
  add constraint contract_expiry_summary_bucket_check
  check (bucket in (-30, 30, 60, 90));

do $$
declare
  con text;
begin
  select c.conname into con
  from pg_constraint c
  where c.conrelid = 'public.contract_expiry_details'::regclass
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%bucket%';
  if con is not null then
    execute format('alter table public.contract_expiry_details drop constraint %I', con);
  end if;
end $$;

alter table public.contract_expiry_details
  add constraint contract_expiry_details_bucket_check
  check (bucket in (-30, 30, 60, 90));

create table if not exists public.contract_expiry_quieted (
  contract_number text primary key,
  reason          text not null default 'Not renewing',
  quieted_by      text not null,
  quieted_at      timestamptz not null default now()
);

alter table public.contract_expiry_quieted enable row level security;

drop policy if exists expiry_quieted_select on public.contract_expiry_quieted;
create policy expiry_quieted_select on public.contract_expiry_quieted
  for select to authenticated
  using (public.has_role('viewer'));

drop policy if exists expiry_quieted_write on public.contract_expiry_quieted;
create policy expiry_quieted_write on public.contract_expiry_quieted
  for all to authenticated
  using (public.has_role('analyst'))
  with check (public.has_role('analyst'));

revoke all on public.contract_expiry_quieted from anon;
grant select, insert, update, delete on public.contract_expiry_quieted to authenticated;
grant all on public.contract_expiry_quieted to service_role;
