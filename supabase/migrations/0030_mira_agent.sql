-- Allow MIRA HQ agent to write heartbeats and source_agent stamps.
-- Idempotent. Keeps any agent names already present in agent_heartbeats.

do $$
declare
  con text;
  allowed text;
begin
  select c.conname into con
  from pg_constraint c
  where c.conrelid = 'public.agent_heartbeats'::regclass
    and c.contype = 'c'
    and (
      c.conname = 'agent_heartbeats_agent_check'
      or pg_get_constraintdef(c.oid) ilike '%vortex%'
    );
  if con is not null then
    execute format('alter table public.agent_heartbeats drop constraint %I', con);
  end if;

  update public.agent_heartbeats
  set agent = 'vortex'
  where agent is null or btrim(agent) = '';

  select string_agg(quote_literal(a), ', ' order by a)
  into allowed
  from (
    select distinct lower(btrim(agent)) as a from public.agent_heartbeats
    union
    select 'vortex'
    union
    select 'traceplus'
    union
    select 'mira'
  ) s
  where a is not null and a <> '';

  -- Normalize casing so the check matches.
  update public.agent_heartbeats set agent = lower(btrim(agent));

  execute format(
    'alter table public.agent_heartbeats add constraint agent_heartbeats_agent_check check (agent in (%s))',
    allowed
  );
end $$;

alter table public.edi845_exceptions drop constraint if exists edi845_exceptions_source_agent_check;
alter table public.edi845_exceptions
  add constraint edi845_exceptions_source_agent_check
  check (source_agent in ('vortex', 'traceplus', 'manual', 'mira'));

alter table public.unloaded_contracts drop constraint if exists unloaded_contracts_source_agent_check;
alter table public.unloaded_contracts
  add constraint unloaded_contracts_source_agent_check
  check (source_agent in ('vortex', 'traceplus', 'manual', 'mira'));

alter table public.edi_sap_comparison drop constraint if exists edi_sap_comparison_source_agent_check;
alter table public.edi_sap_comparison
  add constraint edi_sap_comparison_source_agent_check
  check (source_agent in ('vortex', 'traceplus', 'manual', 'mira'));
