-- 0082: Price conversion rules for EDI 845 price reconciliation.
-- Some products (BeneFix, Xyntha) transmit the price of the whole vial while SAP holds the price
-- per IU. For a matching product the sync agent divides the transmitted price by the strength in
-- the SAP product description (e.g. 2000 in "BENEFIX-RT PWDR INJ 2000 IU SDV"), rounds to cents,
-- and compares that with SAP. Date checks are unchanged.
-- The first sync after a rule is added, edited, or re-enabled also rechecks that product's open
-- price variances, including ones older than the normal sync window.
-- Safe to re-run. Run in the VektorRx Supabase SQL Editor.

create table if not exists public.price_conversion_rules (
  id               uuid primary key default gen_random_uuid(),
  -- These three values end up inside Fabric SQL, so only plain characters are allowed.
  product_name     text not null check (product_name ~ '^[A-Z0-9][A-Z0-9 ./-]{2,39}$' and product_name !~ '--'),
  strength_unit    text not null default 'IU' check (strength_unit ~ '^[A-Z]{1,10}$'),
  contract_number  text check (contract_number is null or (contract_number ~ '^[A-Z0-9._/ -]{1,40}$' and contract_number !~ '--')),
  tolerance        numeric(8, 2) not null default 0 check (tolerance >= 0 and tolerance <= 100),
  note             text not null default '' check (char_length(note) <= 200),
  enabled          boolean not null default true,
  created_by       text not null default 'system',
  created_at       timestamptz not null default now(),
  -- Written by the sync agent after it has rechecked existing open lines.
  rechecked_at     timestamptz,
  recheck_note     text
);

comment on column public.price_conversion_rules.product_name is 'Matched at the start of a word in the SAP product description.';
comment on column public.price_conversion_rules.contract_number is 'null = every contract.';
comment on column public.price_conversion_rules.tolerance is 'Largest allowed difference in dollars after conversion. 0 = exact to the cent.';

create unique index if not exists price_conversion_rules_scope_idx
  on public.price_conversion_rules (product_name, coalesce(contract_number, ''));

create or replace function public.price_conversion_rules_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  is_client boolean := auth.uid() is not null;   -- false for service_role / direct SQL
begin
  new.product_name    := upper(regexp_replace(btrim(new.product_name), '\s+', ' ', 'g'));
  new.strength_unit   := upper(btrim(new.strength_unit));
  new.contract_number := nullif(upper(btrim(coalesce(new.contract_number, ''))), '');
  new.note            := btrim(coalesce(new.note, ''));

  if tg_op = 'INSERT' then
    if is_client then
      new.created_by   := coalesce(auth.jwt() ->> 'email', 'unknown');
      new.created_at   := now();
      new.rechecked_at := null;
      new.recheck_note := null;
    end if;
    return new;
  end if;

  if is_client then
    new.created_by   := old.created_by;
    new.created_at   := old.created_at;
    new.rechecked_at := old.rechecked_at;
    new.recheck_note := old.recheck_note;
  end if;

  if (new.enabled and not old.enabled)
     or new.product_name    is distinct from old.product_name
     or new.strength_unit   is distinct from old.strength_unit
     or new.contract_number is distinct from old.contract_number
     or new.tolerance       is distinct from old.tolerance then
    new.rechecked_at := null;
    new.recheck_note := null;
  end if;
  return new;
end $$;

drop trigger if exists price_conversion_rules_guard on public.price_conversion_rules;
create trigger price_conversion_rules_guard before insert or update on public.price_conversion_rules
  for each row execute function public.price_conversion_rules_guard();

alter table public.price_conversion_rules enable row level security;

-- Same access as quiet rules: any active role reads, manager+ manages.
drop policy if exists price_conversion_rules_read on public.price_conversion_rules;
create policy price_conversion_rules_read on public.price_conversion_rules
  for select to authenticated using (public.has_role('viewer'));

drop policy if exists price_conversion_rules_write on public.price_conversion_rules;
create policy price_conversion_rules_write on public.price_conversion_rules
  for all to authenticated using (public.has_role('manager')) with check (public.has_role('manager'));

revoke all on public.price_conversion_rules from public, anon;
grant select, insert, update, delete on public.price_conversion_rules to authenticated;
grant all on public.price_conversion_rules to service_role;

insert into public.price_conversion_rules (product_name, strength_unit, contract_number, tolerance, note)
values
  ('BENEFIX', 'IU', null, 0, 'Pfizer sends the vial price on the 845; SAP holds the price per IU.'),
  ('XYNTHA',  'IU', null, 0, 'Pfizer sends the vial price on the 845; SAP holds the price per IU.')
on conflict do nothing;

notify pgrst, 'reload schema';
