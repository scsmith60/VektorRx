-- Add admin-configurable schedule and manual "Recheck now" trigger for open MIRA manual exceptions.
-- The agent reads these columns on every poll (no restart needed).

alter table public.agent_schedule
  add column if not exists mira_recheck_enabled boolean not null default true,
  add column if not exists mira_recheck_hours integer not null default 2
    check (mira_recheck_hours between 1 and 48),
  add column if not exists mira_recheck_requested_at timestamptz,
  add column if not exists mira_recheck_requested_by text;
