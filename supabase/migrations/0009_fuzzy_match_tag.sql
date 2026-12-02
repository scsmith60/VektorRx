-- 0009: "Possible match" tag for unmatched roster lines whose party NAME matches a SAP
-- customer but whose HIN / DEA number does not (wrong-licensee suspect). Idempotent;
-- safe to re-run. Run in the Supabase Dashboard SQL Editor (after 0008).
--
-- The agent writes fuzzy_match=true (raised to MEDIUM severity) when the roster recon's
-- fuzzy name lookup hits; see vektorrx_845_roster_exceptions_query.sql.

alter table public.edi845_exceptions add column if not exists fuzzy_match boolean not null default false;
alter table public.edi845_exceptions add column if not exists fuzzy_match_reason text;
alter table public.edi845_exceptions add column if not exists fuzzy_sap_name text;

create index if not exists edi845_exceptions_fuzzy_match_idx
  on public.edi845_exceptions (fuzzy_match)
  where fuzzy_match;
