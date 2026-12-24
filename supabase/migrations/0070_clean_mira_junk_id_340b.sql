-- One-time cleanup: clear LLM placeholder junk ("customerName", "null", etc.) from MIRA 340B ID columns.
-- Real HRSA 340B / OPAIS IDs always contain at least one digit and no whitespace.

update public.mira_processed_roster_lines
set id_340b = null
where id_340b is not null
  and (id_340b !~ '[0-9]' or id_340b ~ '\s');

update public.mira_staging_roster_lines
set id_340b = null
where id_340b is not null
  and (id_340b !~ '[0-9]' or id_340b ~ '\s');
