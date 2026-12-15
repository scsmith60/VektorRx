-- Soft-dump status for Mira dupe twins / already-unloaded parks.
-- These must not light Manual "staging failed" or get 5m requeued.

alter table public.mira_staging_batches
  drop constraint if exists mira_staging_batches_status_check;

alter table public.mira_staging_batches
  add constraint mira_staging_batches_status_check
  check (status in ('pending', 'processing', 'error', 'skipped'));

drop index if exists mira_staging_batches_pending_idx;

create index if not exists mira_staging_batches_pending_idx
  on public.mira_staging_batches (status, received_at)
  where status in ('pending', 'error');

-- Dump legacy terminal "errors" that were never real agent failures.
update public.mira_staging_batches
set status = 'skipped',
    updated_at = now()
where status = 'error'
  and (
    error_message ~* '^mira-(dedupe|park|awaiting-sap)'
    or error_message ~* 'superseded by newer pending batch'
    or error_message ~* 'stop reprocessing'
    or error_message ~* 'contract not in (fabric|sap)'
  );
