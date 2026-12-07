-- 0031: trade org # on EDI 845 exception lines (roster workbench + CSV export).
-- Populated by the fabric agent from Vistex chargeback membership (cb.TradeOrg / customer fallback).

alter table public.edi845_exceptions
  add column if not exists trade_org text;

comment on column public.edi845_exceptions.trade_org is
  'Vistex trade org # (leading zeros trimmed). Roster lines only; null for pricing.';
