-- Date-extension pricing lines (e.g. Sandoz "New End Date" sheets with no price column).
-- An extension line carries only NDC + new expiration: the agent keeps the current Vistex
-- price and effective date and checks that SAP's expiration was pushed out.

alter table public.mira_staging_pricing_lines
  add column if not exists is_extension boolean not null default false,
  alter column unit_price drop not null,
  alter column price_effective drop not null;

alter table public.mira_processed_pricing_lines
  add column if not exists is_extension boolean not null default false,
  alter column unit_price drop not null,
  alter column price_effective drop not null;

alter table public.mira_staging_pricing_lines
  drop constraint if exists mira_staging_pricing_lines_price_chk;
alter table public.mira_staging_pricing_lines
  add constraint mira_staging_pricing_lines_price_chk
  check (is_extension or (unit_price is not null and price_effective is not null));

alter table public.mira_processed_pricing_lines
  drop constraint if exists mira_processed_pricing_lines_price_chk;
alter table public.mira_processed_pricing_lines
  add constraint mira_processed_pricing_lines_price_chk
  check (is_extension or (unit_price is not null and price_effective is not null));
