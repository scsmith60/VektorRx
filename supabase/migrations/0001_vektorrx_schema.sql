-- =====================================================================================
-- VektorRx - Pharma Pricing & Contracts Command Center
-- Schema + Row Level Security + roles + audit triggers
--
-- Write model
--   * Vortex / TracePlus agents write facts with the SERVICE ROLE key (server-side only).
--     service_role bypasses RLS, so no insert/update policies are granted to end users on fact tables.
--   * Signed-in users (anon key + JWT) can only: read (any active role), and the narrow mutations below,
--     all enforced here in the database - the React UI only hides buttons.
--
-- Roles (profiles.role): admin > manager > analyst > viewer
--   viewer  : read dashboards
--   analyst : + quiet / restore exception lines, stage contracts, Query Center, read audit log
--   manager : + create/edit quiet rules, request an EDI -> SAP sync
--   admin   : + manage profiles (approve users, change roles)
--
-- EDI NOTE: EDI 845 is the incoming feed for BOTH contract pricing AND rostering. 844 is outbound
-- chargeback context only and is not modelled as a roster source here.
-- =====================================================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------------ roles & profiles
-- Enum order matters: earlier = more privileged, so `role <= 'analyst'` means analyst or higher.
create type public.app_role as enum ('admin', 'manager', 'analyst', 'viewer');

create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text not null,
  full_name   text,
  role        public.app_role not null default 'viewer',
  -- Invite-only: new sign-ups are inactive until an admin approves them (the very first user bootstraps as admin).
  is_active   boolean not null default false,
  created_at  timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  first_user boolean;
begin
  select not exists (select 1 from public.profiles) into first_user;
  insert into public.profiles (id, email, full_name, role, is_active)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.email),
    (case when first_user then 'admin' else 'viewer' end)::public.app_role,
    first_user
  );
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Effective role of the caller; NULL when not signed in or not approved.
create or replace function public.app_role_of(uid uuid default auth.uid())
returns public.app_role language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = uid and is_active
$$;

-- True when the caller's role is at least `min` (admin >= manager >= analyst >= viewer).
create or replace function public.has_role(min public.app_role)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.app_role_of() <= min, false)
$$;

-- ------------------------------------------------------------------ fact tables (written by agents)
create table public.email_items (
  id              text primary key,
  received_at     timestamptz not null,
  subject         text not null,
  from_address    text not null,
  category        text not null check (category in ('EDI_845_DROP','CONTRACT_AMENDMENT','ROSTER_REQUEST','PRICING_INQUIRY','PORTAL_NOTICE')),
  status          text not null default 'OPEN' check (status in ('OPEN','IN_PROGRESS','RESOLVED')),
  resolved_at     timestamptz,
  assigned_to     text,
  contract_number text,
  source_agent    text not null default 'vortex' check (source_agent in ('vortex','traceplus','manual'))
);
create index email_items_received_idx on public.email_items (received_at desc);
create index email_items_status_idx on public.email_items (status);

-- One row per day x manufacturer x 845 feed kind (PRICING | ROSTER).
create table public.edi845_daily_stats (
  day           date not null,
  manufacturer  text not null,
  gpo           text not null default '',
  kind          text not null check (kind in ('PRICING','ROSTER')),
  received      integer not null default 0,
  loaded        integer not null default 0,
  failed        integer not null default 0,
  pending       integer not null default 0,
  auto_loaded   integer not null default 0,
  source_agent  text not null default 'vortex' check (source_agent in ('vortex','traceplus','manual')),
  primary key (day, manufacturer, kind)
);

create table public.quiet_rules (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  reason_code     text,
  category        text check (category in ('PRICING_845','ROSTERING_845')),
  manufacturer    text,
  ndc             text,
  reason          text not null,
  expires_in_days integer check (expires_in_days is null or expires_in_days > 0),
  enabled         boolean not null default true,
  created_by      text not null default 'system',
  created_at      timestamptz not null default now(),
  constraint quiet_rules_has_criteria check (reason_code is not null or category is not null or manufacturer is not null or ndc is not null)
);

create table public.edi845_exceptions (
  id               text primary key,
  category         text not null check (category in ('PRICING_845','ROSTERING_845')),
  reason_code      text not null,
  reason_label     text not null,
  severity         text not null default 'MEDIUM' check (severity in ('HIGH','MEDIUM','LOW')),
  contract_number  text not null,
  manufacturer     text not null,
  gpo              text not null default '',
  batch_id         text not null,
  received_at      timestamptz not null,
  effective_date   date not null,
  expiration_date  date not null,
  -- pricing context
  ndc              text,
  item_description text,
  edi_price        numeric(14,4),
  sap_price        numeric(14,4),
  uom              text,
  -- roster context
  dea_number       text,
  hin              text,
  customer_name    text,
  customer_account text,
  -- quiet state (TracePulse-style). quieted_by / quieted_at are stamped by trigger - never trusted from clients.
  is_quieted       boolean not null default false,
  quiet_reason     text,
  quieted_by       text,
  quieted_at       timestamptz,
  quiet_expires_at timestamptz,
  quiet_rule_id    uuid references public.quiet_rules (id) on delete set null,
  source_agent     text not null default 'vortex' check (source_agent in ('vortex','traceplus','manual'))
);
create index edi845_exceptions_received_idx on public.edi845_exceptions (received_at desc);
create index edi845_exceptions_active_idx on public.edi845_exceptions (category, is_quieted);
create index edi845_exceptions_contract_idx on public.edi845_exceptions (contract_number);
create index edi845_exceptions_ndc_idx on public.edi845_exceptions (ndc);

create table public.unloaded_contracts (
  contract_number     text primary key,
  manufacturer        text not null,
  gpo                 text not null default '',
  effective_date      date not null,
  expiration_date     date not null,
  line_count          integer not null default 0,
  pricing_line_count  integer not null default 0,
  roster_line_count   integer not null default 0,
  source              text not null check (source in ('EDI_845','EMAIL','PORTAL')),
  detected_at         timestamptz not null default now(),
  sap_status          text not null check (sap_status in ('MISSING','UNPOSTED','PARTIAL')),
  staging_status      text not null default 'NOT_STAGED' check (staging_status in ('NOT_STAGED','STAGED','ON_HOLD','INFO_REQUESTED')),
  staged_by           text,
  staged_at           timestamptz,
  suggested_action    text not null default '',
  source_agent        text not null default 'vortex' check (source_agent in ('vortex','traceplus','manual'))
);
create index unloaded_contracts_detected_idx on public.unloaded_contracts (detected_at desc);

create table public.edi_sap_comparison (
  id                  text primary key,
  kind                text not null check (kind in ('PRICING','ROSTER')),
  contract_number     text not null,
  manufacturer        text not null,
  gpo                 text not null default '',
  ndc                 text,
  item_description    text,
  dea_number          text,
  hin                 text,
  customer_name       text,
  edi_received_at     timestamptz not null,
  edi_price           numeric(14,4),
  sap_price           numeric(14,4),
  edi_uom             text,
  sap_uom             text,
  edi_effective       date not null,
  edi_expiration      date not null,
  sap_effective       date,
  sap_expiration      date,
  edi_roster_status   text check (edi_roster_status in ('ACTIVE','ADD','DROP','NONE')),
  sap_roster_status   text check (sap_roster_status in ('ACTIVE','ADD','DROP','NONE')),
  sap_condition_status text not null default 'ACTIVE' check (sap_condition_status in ('ACTIVE','INACTIVE','NOT_FOUND','BLOCKED')),
  -- PRICE_DELTA | UOM_MISMATCH | DATE_OVERLAP | MISSING_DEA_HIN | MISSING_IN_SAP | ROSTER_STATUS_DIFF
  issues              text[] not null default '{}',
  source_agent        text not null default 'vortex' check (source_agent in ('vortex','traceplus','manual'))
);
create index edi_sap_comparison_received_idx on public.edi_sap_comparison (edi_received_at desc);

-- Agents upsert a heartbeat after each run; the UI derives LIVE / STALE / ERROR from it.
create table public.agent_heartbeats (
  agent      text primary key check (agent in ('vortex','traceplus')),
  last_seen  timestamptz not null default now(),
  status     text not null default 'OK' check (status in ('OK','ERROR')),
  message    text
);

-- "Sync now" requests from managers; the Vortex agent polls REQUESTED rows, runs, then marks DONE / FAILED.
create table public.sync_requests (
  id            uuid primary key default gen_random_uuid(),
  requested_by  text not null,
  requested_at  timestamptz not null default now(),
  status        text not null default 'REQUESTED' check (status in ('REQUESTED','RUNNING','DONE','FAILED')),
  completed_at  timestamptz,
  message       text
);

create table public.exception_audit (
  id           bigint generated always as identity primary key,
  exception_id text not null,
  action       text not null check (action in ('QUIET','UNQUIET','RULE_QUIET')),
  reason       text,
  actor        text not null,
  actor_id     uuid,
  at           timestamptz not null default now()
);
create index exception_audit_exception_idx on public.exception_audit (exception_id, at desc);

-- ------------------------------------------------------------------ triggers
-- Stamp creator on quiet rules from the JWT.
create or replace function public.quiet_rules_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.created_by := coalesce(auth.jwt() ->> 'email', 'unknown');
    new.created_at := now();
  end if;
  return new;
end $$;
create trigger quiet_rules_stamp before insert on public.quiet_rules
  for each row execute function public.quiet_rules_stamp();

-- Quiet guard: server-side stamping, column lock for end users, rule auto-quiet on ingest, audit trail.
create or replace function public.exceptions_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  actor_email text := coalesce(auth.jwt() ->> 'email', 'unknown');
  is_client   boolean := auth.uid() is not null;     -- false for service_role / direct SQL
  quiet_cols  text[] := array['is_quieted','quiet_reason','quieted_by','quieted_at','quiet_expires_at','quiet_rule_id'];
  matched     public.quiet_rules%rowtype;
  rule_name   text;
begin
  if tg_op = 'INSERT' then
    -- Auto-quiet new lines that match an enabled quiet rule (recurring non-actionable noise).
    if not new.is_quieted then
      select * into matched from public.quiet_rules r
      where r.enabled
        and (r.reason_code  is null or r.reason_code  = new.reason_code)
        and (r.category     is null or r.category     = new.category)
        and (r.manufacturer is null or lower(r.manufacturer) = lower(new.manufacturer))
        and (r.ndc          is null or replace(r.ndc,'-','') = replace(coalesce(new.ndc,''),'-',''))
      order by r.created_at
      limit 1;
      if found then
        new.is_quieted       := true;
        new.quiet_reason     := matched.reason;
        new.quiet_rule_id    := matched.id;
        new.quieted_by       := 'Rule: ' || matched.name;
        new.quieted_at       := now();
        new.quiet_expires_at := case when matched.expires_in_days is null then null else now() + make_interval(days => matched.expires_in_days) end;
        insert into public.exception_audit (exception_id, action, reason, actor)
        values (new.id, 'RULE_QUIET', new.quiet_reason, new.quieted_by);
      end if;
    end if;
    return new;
  end if;

  -- UPDATE
  if is_client then
    if (to_jsonb(new) - quiet_cols) is distinct from (to_jsonb(old) - quiet_cols) then
      raise exception 'Only quiet fields may be modified on EDI 845 exception lines' using errcode = '42501';
    end if;
  end if;

  if new.is_quieted then
    if coalesce(btrim(new.quiet_reason), '') = '' then
      raise exception 'A quiet reason is required' using errcode = '23514';
    end if;
    if not old.is_quieted or new.quiet_reason is distinct from old.quiet_reason or new.quiet_rule_id is distinct from old.quiet_rule_id then
      if new.quiet_rule_id is not null then
        select name into rule_name from public.quiet_rules where id = new.quiet_rule_id;
        new.quieted_by := 'Rule: ' || coalesce(rule_name, 'unknown');
      elsif is_client then
        new.quieted_by := actor_email;
      end if;
      if is_client or new.quieted_at is null then new.quieted_at := now(); end if;
      insert into public.exception_audit (exception_id, action, reason, actor, actor_id)
      values (new.id, case when new.quiet_rule_id is not null then 'RULE_QUIET' else 'QUIET' end, new.quiet_reason, new.quieted_by, auth.uid());
    else
      -- Unchanged quiet: keep the original audit stamp.
      new.quieted_by := old.quieted_by;
      new.quieted_at := old.quieted_at;
    end if;
  elsif old.is_quieted then
    new.quiet_reason := null; new.quieted_by := null; new.quieted_at := null;
    new.quiet_expires_at := null; new.quiet_rule_id := null;
    insert into public.exception_audit (exception_id, action, reason, actor, actor_id)
    values (new.id, 'UNQUIET', old.quiet_reason, case when is_client then actor_email else 'system' end, auth.uid());
  end if;
  return new;
end $$;
create trigger exceptions_guard before insert or update on public.edi845_exceptions
  for each row execute function public.exceptions_guard();

-- Contracts: end users may only change staging_status; staged_by / staged_at are stamped server-side.
create or replace function public.unloaded_contracts_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  stage_cols text[] := array['staging_status','staged_by','staged_at'];
begin
  if auth.uid() is not null then
    if (to_jsonb(new) - stage_cols) is distinct from (to_jsonb(old) - stage_cols) then
      raise exception 'Only staging fields may be modified on unloaded contracts' using errcode = '42501';
    end if;
    if new.staging_status is distinct from old.staging_status then
      new.staged_by := coalesce(auth.jwt() ->> 'email', 'unknown');
      new.staged_at := now();
    else
      new.staged_by := old.staged_by;
      new.staged_at := old.staged_at;
    end if;
  end if;
  return new;
end $$;
create trigger unloaded_contracts_guard before update on public.unloaded_contracts
  for each row execute function public.unloaded_contracts_guard();

-- Profiles: admins cannot be locked out by a self-demotion, and users can never change their own role.
create or replace function public.profiles_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and new.id = auth.uid() and (new.role is distinct from old.role or new.is_active is distinct from old.is_active) then
    raise exception 'You cannot change your own role or access' using errcode = '42501';
  end if;
  if new.id is distinct from old.id or new.email is distinct from old.email then
    raise exception 'id and email are managed by Supabase Auth' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.profiles_guard();

-- ------------------------------------------------------------------ Row Level Security
alter table public.profiles            enable row level security;
alter table public.email_items         enable row level security;
alter table public.edi845_daily_stats  enable row level security;
alter table public.edi845_exceptions   enable row level security;
alter table public.unloaded_contracts  enable row level security;
alter table public.edi_sap_comparison  enable row level security;
alter table public.quiet_rules         enable row level security;
alter table public.agent_heartbeats    enable row level security;
alter table public.sync_requests       enable row level security;
alter table public.exception_audit     enable row level security;

-- No anonymous access to anything.
revoke all on all tables in schema public from anon;
revoke all on all functions in schema public from anon;

-- profiles
create policy profiles_select_self_or_admin on public.profiles for select to authenticated
  using (id = auth.uid() or public.has_role('admin'));
create policy profiles_update_admin on public.profiles for update to authenticated
  using (public.has_role('admin')) with check (public.has_role('admin'));

-- read-only fact tables (agents write via service_role, which bypasses RLS)
create policy email_items_read        on public.email_items        for select to authenticated using (public.has_role('viewer'));
create policy daily_stats_read        on public.edi845_daily_stats for select to authenticated using (public.has_role('viewer'));
create policy comparison_read         on public.edi_sap_comparison for select to authenticated using (public.has_role('viewer'));
create policy heartbeats_read         on public.agent_heartbeats   for select to authenticated using (public.has_role('viewer'));

-- exceptions: any active role reads; analyst+ may quiet / restore (columns locked by trigger)
create policy exceptions_read   on public.edi845_exceptions for select to authenticated using (public.has_role('viewer'));
create policy exceptions_quiet  on public.edi845_exceptions for update to authenticated
  using (public.has_role('analyst')) with check (public.has_role('analyst'));

-- contracts: any active role reads; analyst+ may stage (columns locked by trigger)
create policy unloaded_read   on public.unloaded_contracts for select to authenticated using (public.has_role('viewer'));
create policy unloaded_stage  on public.unloaded_contracts for update to authenticated
  using (public.has_role('analyst')) with check (public.has_role('analyst'));

-- quiet rules: any active role reads; manager+ manages
create policy quiet_rules_read    on public.quiet_rules for select to authenticated using (public.has_role('viewer'));
create policy quiet_rules_insert  on public.quiet_rules for insert to authenticated with check (public.has_role('manager'));
create policy quiet_rules_update  on public.quiet_rules for update to authenticated
  using (public.has_role('manager')) with check (public.has_role('manager'));
create policy quiet_rules_delete  on public.quiet_rules for delete to authenticated using (public.has_role('manager'));

-- sync requests: any active role reads queue state; manager+ may request
create policy sync_read    on public.sync_requests for select to authenticated using (public.has_role('viewer'));
create policy sync_insert  on public.sync_requests for insert to authenticated
  with check (public.has_role('manager') and status = 'REQUESTED');

-- audit log: analyst+ reads; rows are only written by the security-definer triggers above
create policy audit_read on public.exception_audit for select to authenticated using (public.has_role('analyst'));

-- ------------------------------------------------------------------ privileges for the signed-in role
grant usage on schema public to authenticated;
grant select on all tables in schema public to authenticated;
grant update (is_quieted, quiet_reason, quieted_by, quieted_at, quiet_expires_at, quiet_rule_id) on public.edi845_exceptions to authenticated;
grant update (staging_status, staged_by, staged_at) on public.unloaded_contracts to authenticated;
grant update (role, is_active) on public.profiles to authenticated;
grant insert, update, delete on public.quiet_rules to authenticated;
grant insert (requested_by, status) on public.sync_requests to authenticated;
grant execute on function public.app_role_of(uuid), public.has_role(public.app_role) to authenticated;
