-- 0075: Partial index for the closed-account sweep's inactive-on-contract expiry lookup.
-- The sweep looks up open INACTIVE_ON_CONTRACT rows whose SAP membership end is already past.
-- Without this index that lookup scans edi845_exceptions and hits the statement timeout
-- (same failure mode as the discontinued-expired sweep before 0062).
-- Run this statement by itself in the VektorRx Supabase SQL Editor.
-- CONCURRENTLY avoids blocking agent writes; it cannot share a run with any other statement.

create index concurrently if not exists edi845_exceptions_open_inactive_exp_idx
  on public.edi845_exceptions (sap_expiration, id)
  where resolved_at is null
    and reason_code = 'INACTIVE_ON_CONTRACT'
    and sap_expiration is not null;
