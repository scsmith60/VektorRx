-- 0038: Optional 340B ID on MIRA roster staging / archive.
-- Mira often has no EDI party type; send id_340b when known. Vektor matches
-- dim_Customer.[340Bid] first, then HIN, then DEA.

alter table public.mira_staging_roster_lines
  add column if not exists id_340b text;

alter table public.mira_processed_roster_lines
  add column if not exists id_340b text;

comment on column public.mira_staging_roster_lines.id_340b is
  'Optional 340B ID (e.g. DSH…). Matched to dw.dim_Customer.[340Bid] before HIN/DEA.';

comment on column public.mira_processed_roster_lines.id_340b is
  'Optional 340B ID archived from staging.';
