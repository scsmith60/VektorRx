-- 0029: server-side sweep for the Power Automate email feed.
--
-- The outlook-sync Edge Function polls per-folder lists (Inbox, Archive, ...). It only ever
-- *sees* messages that exist in a polled folder right now. A message that is deleted (or moved
-- to a folder the flow doesn't poll) simply vanishes from the feed, so apply_email_delta's
-- "left the Inbox = taken care of" rule never fires for it and the row stays OPEN forever.
--
-- This sweep closes that gap: after an Inbox batch is applied, the Edge Function passes the
-- batch's message IDs in and anything we still consider OPEN + still in the Inbox that was NOT
-- seen gets marked RESOLVED (as Deleted Items, the most common way a message disappears) with
-- a movement row so the timeline stays intact.
--
-- p_min_age_hours is the guard rail for the flow's Top-N cap: a message still sitting in the
-- Inbox but pushed past the cap is invisible to the batch too. Anything received recently
-- could be that case, so only items that have been around longer than the threshold sweep.

create or replace function public.sweep_missing_inbox(p_seen_ids text[], p_min_age_hours integer default 24)
returns integer language plpgsql security definer set search_path = public as $$
declare
  swept_ids text[];
begin
  with swept as (
    update public.email_items e
    set status                = 'RESOLVED',
        resolved_at           = coalesce(e.resolved_at, now()),
        current_folder        = 'Deleted Items',
        last_folder_change_at = now()
    where e.status in ('OPEN', 'IN_PROGRESS')
      and e.current_folder = 'Inbox'
      and e.received_at <= now() - make_interval(hours => p_min_age_hours)
      and not (e.id = any (coalesce(p_seen_ids, '{}'::text[])))
    returning e.id
  )
  select array_agg(id) into swept_ids from swept;

  if swept_ids is not null then
    insert into public.email_movements (message_id, from_folder, to_folder, moved_at, source_agent)
    select unnest(swept_ids), 'Inbox', 'Deleted Items', now(), 'manual'
    on conflict do nothing;
  end if;

  return coalesce(array_length(swept_ids, 1), 0);
end $$;

revoke execute on function public.sweep_missing_inbox(text[], integer) from anon;
-- Service-role only (the outlook-sync Edge Function calls it) -- no authenticated grant.
