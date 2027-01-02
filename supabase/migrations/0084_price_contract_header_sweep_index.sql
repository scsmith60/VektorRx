-- 0084: Index for the price half of the contract-header sweep.
-- The roster half already probes edi845_exceptions_open_header_contract_idx.
-- PRICE_CONTRACT_DATES has no matching partial index, so that lookup walks the reason index.
-- This partial index covers only open, un-quieted price contract-date rows.

create index if not exists edi845_exceptions_open_price_header_contract_idx
  on public.edi845_exceptions (contract_number)
  include (manufacturer, id)
  where resolved_at is null
    and not is_quieted
    and reason_code = 'PRICE_CONTRACT_DATES';

analyze public.edi845_exceptions;
