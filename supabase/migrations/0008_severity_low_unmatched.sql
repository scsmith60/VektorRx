-- 0008: Unknown-to-SAP exceptions are LOW, not HIGH. Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0007).

-- Severity = "is this a known BCSD customer/product that failed to match its contract?"
--   HIGH  = known entity mismatch (price variance, not on contract) - blocks a real load.
--   LOW   = unknown to SAP master (out-of-scope feed) - nothing to fix, just confirm scope.
-- The agent (vektorrx.mts) and app (src/lib/labels.ts) now write LOW for these codes;
-- this patches rows already written as HIGH.

update public.edi845_exceptions
set severity = 'LOW'
where reason_code in ('UNMATCHED_DEA', 'UNMATCHED_HIN', 'UNMATCHED_PARTY_TYPE', 'INVALID_NDC')
  and severity <> 'LOW';
