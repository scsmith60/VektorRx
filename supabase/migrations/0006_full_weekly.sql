-- 0006: full refresh cadence (nightly vs weekly). Idempotent; safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0005).

alter table public.agent_schedule add column if not exists full_frequency text not null default 'nightly';

alter table public.agent_schedule drop constraint if exists agent_schedule_full_frequency_check;
alter table public.agent_schedule add constraint agent_schedule_full_frequency_check
  check (full_frequency in ('nightly', 'weekly'));

grant update (full_frequency) on public.agent_schedule to authenticated;
