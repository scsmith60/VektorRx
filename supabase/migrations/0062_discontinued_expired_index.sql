-- 0062: Partial index for the agent's expired DISCONTINUED_STILL_LOADED sweep.
-- Without this, querying open DISCONTINUED_STILL_LOADED rows with sap_expiration < today
-- scans the full 7M-row edi845_exceptions table and hits statement timeout.
-- Idempotent. Safe to re-run. Run in the VektorRx Supabase SQL Editor.

create index if not exists edi845_exceptions_open_discontinued_exp_idx
  on public.edi845_exceptions (sap_expiration, id)
  where resolved_at is null
    and reason_code = 'DISCONTINUED_STILL_LOADED'
    and sap_expiration is not null;
