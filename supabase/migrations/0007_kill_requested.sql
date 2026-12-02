-- 0007: Release job (kill a hung scheduled / manual scan). Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0006).

-- The agent polls this during a run; setting it aborts the in-flight Fabric queries and discards their results.
-- Cleared by the agent once it has acted on it. Admin-only (same audience as the Schedule tab).
alter table public.agent_schedule add column if not exists kill_requested_at timestamptz;
alter table public.agent_schedule add column if not exists kill_requested_by text;

grant update (kill_requested_at, kill_requested_by) on public.agent_schedule to authenticated;

-- Manual "Run now" releases: let the requester (manager+) cancel REQUESTED / RUNNING rows.
drop policy if exists sync_cancel on public.sync_requests;
create policy sync_cancel on public.sync_requests for update to authenticated
  using (public.has_role('manager')) with check (public.has_role('manager'));

grant update (status, message, completed_at) on public.sync_requests to authenticated;
