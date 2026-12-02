-- VektorRx 0002: email folder lifecycle (received -> archived, stuck-in-folder tracking).
-- Safe to re-run. Paste into the SQL editor or `supabase db push`.

-- 1. Lifecycle columns on email_items
alter table public.email_items
  add column if not exists current_folder        text not null default 'Inbox',
  add column if not exists archived_at           timestamptz,
  add column if not exists last_folder_change_at timestamptz;

create index if not exists email_items_folder_idx on public.email_items (current_folder, status);

-- 2. Folder movement trail (one row per folder change)
create table if not exists public.email_movements (
  message_id   text        not null references public.email_items (id) on delete cascade,
  from_folder  text,
  to_folder    text        not null,
  moved_at     timestamptz not null,
  source_agent text not null default 'vortex' check (source_agent in ('vortex','traceplus','manual')),
  primary key (message_id, moved_at, to_folder)
);

create index if not exists email_movements_moved_idx on public.email_movements (moved_at desc);

-- 3. RLS: read-only for signed-in app users
alter table public.email_movements enable row level security;

revoke all on public.email_movements from anon;

drop policy if exists email_movements_read on public.email_movements;
create policy email_movements_read on public.email_movements for select to authenticated
  using (public.has_role('viewer'));

-- 4. Allow the outlook-flow heartbeat agent
alter table public.agent_heartbeats
  drop constraint if exists agent_heartbeats_agent_check,
  add constraint agent_heartbeats_agent_check check (agent in ('vortex','traceplus','outlook-flow'));

-- 5. Per-delta-row upsert: item + lifecycle + movement in one call.
-- "Left the Inbox = taken care of": when an email is seen outside the Inbox for the first
-- time (or moves Inbox -> elsewhere), it auto-resolves and resolved_at is stamped.
-- p_status NULL = never touch the app-owned workflow status otherwise.
create or replace function public.apply_email_delta(
  p_id              text,
  p_received_at     timestamptz,
  p_subject         text,
  p_from_address    text,
  p_category        text,
  p_status          text,
  p_resolved_at     timestamptz,
  p_assigned_to     text,
  p_contract_number text,
  p_current_folder  text,
  p_source_agent    text default 'vortex'
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_old_folder text;
  v_moved_at   timestamptz := now();
  v_exit       boolean;  -- True when this call takes the email out of the Inbox
begin
  select current_folder into v_old_folder from public.email_items where id = p_id;

  if v_old_folder is null then
    v_exit := p_current_folder <> 'Inbox';
  else
    v_exit := v_old_folder = 'Inbox' and p_current_folder <> 'Inbox';
  end if;

  insert into public.email_items (
    id, received_at, subject, from_address, category, status, resolved_at, assigned_to,
    contract_number, current_folder, archived_at, last_folder_change_at, source_agent
  ) values (
    p_id, p_received_at, p_subject, p_from_address, p_category,
    case when v_exit then 'RESOLVED' else coalesce(nullif(p_status, ''), 'OPEN') end,
    case when v_exit then coalesce(p_resolved_at, v_moved_at) else p_resolved_at end,
    p_assigned_to, p_contract_number,
    p_current_folder,
    case when p_current_folder = 'Archive' then v_moved_at else null end,
    case when v_old_folder is distinct from p_current_folder then v_moved_at else null end,
    coalesce(p_source_agent, 'vortex')
  )
  on conflict (id) do update set
    received_at           = excluded.received_at,
    subject               = excluded.subject,
    from_address          = excluded.from_address,
    category              = excluded.category,
    status                = case when v_exit then 'RESOLVED' else coalesce(nullif(p_status, ''), public.email_items.status) end,
    resolved_at           = case when v_exit then coalesce(public.email_items.resolved_at, v_moved_at)
                                 else coalesce(excluded.resolved_at, public.email_items.resolved_at) end,
    assigned_to           = coalesce(excluded.assigned_to, public.email_items.assigned_to),
    contract_number       = coalesce(excluded.contract_number, public.email_items.contract_number),
    current_folder        = excluded.current_folder,
    archived_at           = coalesce(public.email_items.archived_at, excluded.archived_at),
    last_folder_change_at = coalesce(excluded.last_folder_change_at, public.email_items.last_folder_change_at),
    source_agent          = excluded.source_agent;

  if v_old_folder is not null and v_old_folder is distinct from p_current_folder then
    insert into public.email_movements (message_id, from_folder, to_folder, moved_at, source_agent)
    values (p_id, v_old_folder, p_current_folder, v_moved_at, coalesce(p_source_agent, 'vortex'))
    on conflict do nothing;
  end if;
end $$;

revoke execute on function public.apply_email_delta(text, timestamptz, text, text, text, text, timestamptz, text, text, text, text) from anon;
