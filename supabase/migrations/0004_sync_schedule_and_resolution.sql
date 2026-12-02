-- 0004: (1) Command Center sync schedule, (2) remember cleared exceptions so auto vs manual load can be measured.
-- Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor.

-- ------------------------------------------------------------------ 1. Sync schedule
-- One row (id = 1). Admins edit it in the VektorRx Command Center (Admin tab > Sync schedule); the Vortex agent on the
-- VPN laptop reads it every poll and records which slot it last ran, exactly like the Vortex / TracePulse schedules.
create table if not exists public.agent_schedule (
  id               integer primary key default 1 check (id = 1),
  enabled          boolean not null default true,
  frequency        text    not null default 'every_30m'
                   check (frequency in ('every_15m','every_30m','hourly','every_2h','every_4h','every_6h','every_12h','daily','weekdays')),
  -- Run time for daily / weekdays; anchor minute (or hour:minute) for the interval frequencies.
  time_local       text    not null default '02:00' check (time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone         text    not null default 'America/Chicago',
  -- Window of the rolling refresh. The nightly full pass always goes back to Jan 1 of last year.
  lookback_days    integer not null default 45 check (lookback_days between 7 and 400),
  full_enabled     boolean not null default true,
  full_time_local  text    not null default '02:00' check (full_time_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  -- Written by the agent only (clients have no UPDATE grant on these columns).
  last_fired_slot  text,
  last_full_slot   text,
  last_run_at      timestamptz,
  last_run_mode    text,
  last_run_message text,
  updated_by       text,
  updated_at       timestamptz not null default now()
);

insert into public.agent_schedule (id) values (1) on conflict (id) do nothing;

alter table public.agent_schedule enable row level security;

drop policy if exists agent_schedule_read on public.agent_schedule;
create policy agent_schedule_read on public.agent_schedule for select to authenticated using (public.has_role('viewer'));

drop policy if exists agent_schedule_update on public.agent_schedule;
create policy agent_schedule_update on public.agent_schedule for update to authenticated
  using (public.has_role('admin')) with check (public.has_role('admin'));

revoke all on public.agent_schedule from anon;
grant select on public.agent_schedule to authenticated;
grant update (enabled, frequency, time_local, timezone, lookback_days, full_enabled, full_time_local)
  on public.agent_schedule to authenticated;

-- Stamp who changed it, from the JWT (cannot be spoofed by the client).
create or replace function public.agent_schedule_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.updated_by := coalesce(auth.jwt() ->> 'email', 'unknown');
    new.updated_at := now();
  end if;
  return new;
end $$;

drop trigger if exists agent_schedule_stamp on public.agent_schedule;
create trigger agent_schedule_stamp before update on public.agent_schedule
  for each row execute function public.agent_schedule_stamp();

-- ------------------------------------------------------------------ 2. Cleared exceptions are kept
-- A line that disappears from the SAP recon was fixed (manually loaded). Instead of deleting it, the agent
-- stamps resolved_at. "Auto-loaded" = received lines that never appeared on the exception list;
-- "manually loaded" = lines that appeared and were later cleared. The app only shows rows where resolved_at is null.
alter table public.edi845_exceptions add column if not exists resolved_at timestamptz;
alter table public.edi845_exceptions add column if not exists line_key text;

create index if not exists edi845_exceptions_open_idx
  on public.edi845_exceptions (received_at desc) where resolved_at is null;
create index if not exists edi845_exceptions_line_key_idx
  on public.edi845_exceptions (line_key);
