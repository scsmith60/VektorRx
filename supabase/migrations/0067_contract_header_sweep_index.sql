-- 0067: Index for the contract-header sweep (vektorrx.mts clearStaleContractHeaderRows).
-- The sweep looks up OPEN ROSTER_CONTRACT_DATES rows by contract_number. The planner had only the
-- reason_code index for that, which reads every open header row (~18k) to find a few hundred matches,
-- and it timed out while the sync was busy.
-- This partial index covers only open, un-quieted contract-header rows, so each lookup is a direct probe.
-- Idempotent. Safe to re-run. Run in the VektorRx Supabase SQL Editor.

create index if not exists edi845_exceptions_open_header_contract_idx
  on public.edi845_exceptions (contract_number)
  include (manufacturer, id)
  where resolved_at is null
    and not is_quieted
    and reason_code = 'ROSTER_CONTRACT_DATES';

analyze public.edi845_exceptions;
