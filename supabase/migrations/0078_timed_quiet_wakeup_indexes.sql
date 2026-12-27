-- 0078: Timed-quiet wakeup scans the whole exceptions table and hits the statement timeout.
-- Each sync does two updates:
--   1. Resolve open TO-verified quiets whose expiration_date is already past.
--   2. Unquiet open rows whose quiet_expires_at has passed.
-- The second lookup has no usable index. It sequential-scans edi845_exceptions
-- (about 3.1 million rows removed by the filter) and took 18.2s while idle, so the
-- API statement timeout cancels it. The TO-verified lookup uses a broad open-count
-- index and took 4.9s while idle, close enough to fail during sync. Both failures
-- are logged as "timed-quiet wakeup skipped".
-- These partial indexes cover only the open quiet rows each update reads.
-- Run each statement by itself in the VektorRx Supabase SQL Editor.
-- CONCURRENTLY avoids blocking agent writes; it cannot share a run with any other statement.

create index concurrently if not exists edi845_exceptions_timed_quiet_wakeup_idx
  on public.edi845_exceptions (quiet_expires_at)
  where resolved_at is null
    and is_quieted
    and quiet_expires_at is not null;

create index concurrently if not exists edi845_exceptions_to_verified_exp_idx
  on public.edi845_exceptions (expiration_date)
  where resolved_at is null
    and is_quieted
    and quiet_reason = 'TO effective date verified';
