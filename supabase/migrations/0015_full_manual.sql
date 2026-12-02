-- 0015: Manual "Run full now" button.
-- Adds transient full_requested_at / full_requested_by on agent_schedule (same pattern as kill_requested in 0007).
-- The app sets them on button press; the VPN agent polls them in runVektorRxTick, runs a FULL pass once,
-- then clears them. Admin-only today (matches schedule edits) — same policy as agent_schedule_update.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor.

alter table public.agent_schedule add column if not exists full_requested_at timestamptz;
alter table public.agent_schedule add column if not exists full_requested_by text;

revoke all on public.agent_schedule from anon;
grant update (full_requested_at, full_requested_by) on public.agent_schedule to authenticated;
