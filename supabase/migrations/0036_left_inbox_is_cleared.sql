-- 0036: Leaving the Inbox = cleared (not only the Archive folder).
-- Team files to manufacturer / GPO folders; that already auto-resolves.
-- archived_at now means "first time seen outside Inbox", so the
-- "never archived" KPI stops flagging normal filing.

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
  v_exit       boolean;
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
    case when p_current_folder <> 'Inbox' then v_moved_at else null end,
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
    archived_at           = coalesce(
                              public.email_items.archived_at,
                              case when excluded.current_folder <> 'Inbox' then v_moved_at else null end
                            ),
    last_folder_change_at = coalesce(excluded.last_folder_change_at, public.email_items.last_folder_change_at),
    source_agent          = excluded.source_agent;

  if v_old_folder is not null and v_old_folder is distinct from p_current_folder then
    insert into public.email_movements (message_id, from_folder, to_folder, moved_at, source_agent)
    values (p_id, v_old_folder, p_current_folder, v_moved_at, coalesce(p_source_agent, 'vortex'))
    on conflict do nothing;
  end if;
end $$;

revoke execute on function public.apply_email_delta(text, timestamptz, text, text, text, text, timestamptz, text, text, text, text) from anon;

-- Backfill: already filed out of Inbox but never stamped Archive-only archived_at.
update public.email_items
set archived_at = coalesce(resolved_at, last_folder_change_at, received_at)
where archived_at is null
  and current_folder is distinct from 'Inbox';
