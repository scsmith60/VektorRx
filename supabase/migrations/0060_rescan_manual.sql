-- 0060: Manual "Rescan now" button in Admin (mirrors 0015_full_manual.sql).
-- Adds transient rescan_requested_at / rescan_requested_by on agent_schedule.
-- Idempotent. Safe to re-run. Run in the Supabase SQL Editor.

alter table public.agent_schedule add column if not exists rescan_requested_at timestamptz;
alter table public.agent_schedule add column if not exists rescan_requested_by text;

grant update (rescan_requested_at, rescan_requested_by) on public.agent_schedule to authenticated;
