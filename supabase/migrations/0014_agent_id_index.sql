-- 0014: Covering keyset index for the agent's fast diff RPC (0013).
-- INCLUDE (received_at, resolved_at, expiration_date) lets Postgres satisfy every 2,000-row keyset page
-- via a pure Index-Only Scan (zero random heap reads on 637k+ rows → ~10-20ms per page instead of timing out).
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor.

drop index if exists public.edi845_exceptions_agent_id_idx;

create index if not exists edi845_exceptions_agent_id_cover_idx
  on public.edi845_exceptions (source_agent, id)
  include (received_at, resolved_at, expiration_date);

-- Refresh planner stats so the covering index is chosen immediately.
analyze public.edi845_exceptions;
