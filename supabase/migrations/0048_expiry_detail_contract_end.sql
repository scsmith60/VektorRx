-- 0048: Trade-org expiry rows also store the contract header end date
-- (ContractValidToDate) so the drill-down can show it beside TradOrgValidTo.

alter table public.contract_expiry_details
  add column if not exists contract_end_date date;
