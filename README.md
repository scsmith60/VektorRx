# VektorRx — Pharma Pricing & Contracts Command Center

Login-required command center for the Pricing & Contracts Load team. Vite + React + TypeScript + Tailwind, Supabase (Auth + Postgres + RLS), deployed on Vercel.

> **EDI roles:** **845 is the incoming feed for BOTH contract pricing AND rostering** (eligible customers/members, DEA/HIN, customer-level effective/expiration dates, NDC pricing + contract cost basis). **844 is outbound chargeback/claim context only** and is never treated as a roster feed.

## Run it

```bash
npm install
npm run dev          # http://localhost:5173  (demo mode if Supabase is not configured)
npm run typecheck && npm run lint && npm run build
```

**Demo mode** (no Supabase env vars, `npm run dev` or `VITE_ALLOW_DEMO_AUTH=true`): realistic seeded 845 data, localStorage persistence for quiets / rules / staging, demo logins (password `vektorrx`): `admin@`, `manager@`, `analyst@`, `viewer@vektorrx.demo`.
A deployment with Supabase configured can never fall back to demo auth.

## Connect Supabase

1. Create a Supabase project. **Auth → Providers → Email: disable "Allow new users to sign up"** (invite-only) and create users from the dashboard.
2. Run the migrations in `supabase/migrations/` in order (SQL editor or `supabase db push`): `0001` schema, `0002` email lifecycle, `0003` upsert-safe exception trigger, `0004` Command Center sync schedule + cleared-exception tracking (auto vs manual load), `0005` scheduled rescan of unmatched NDCs / customers (Admin > Sync schedule), `0006` full-refresh cadence (nightly or weekly on Sundays).
3. Copy `.env.example` → `.env.local`, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (anon key only).
4. Sign in with the **first** user — it bootstraps as `admin`. Every later user is created `viewer` + **inactive** until an admin approves them in **Admin → User access**.

### Roles (enforced by RLS + triggers, UI only hides buttons)

| Role | Can |
| --- | --- |
| viewer | read dashboards |
| analyst | + quiet / restore lines, stage contracts, Query Center, read audit log |
| manager | + create/edit quiet rules, request EDI→SAP sync |
| admin | + approve users, change roles |

`quieted_by`, `quieted_at`, `staged_by`, `staged_at`, `created_by` are stamped **server-side from the JWT**; end users can only change quiet/staging columns on those tables, and every quiet/restore is written to `exception_audit`.

## Feeding data: Vortex & TracePlus agents

Agents write with the **service-role key, server-side only** (bypasses RLS — never put it in a `VITE_*` var or the browser). Upsert into:

| Table | Key | What the agent writes |
| --- | --- | --- |
| `edi845_daily_stats` | `day, manufacturer, kind` | per-day received/loaded/failed/pending/auto_loaded for `PRICING` and `ROSTER` 845 lines |
| `edi845_exceptions` | `id` | one row per 845 exception line (`category` `PRICING_845`/`ROSTERING_845`, `reason_code`, pricing/roster context). A DB trigger auto-quiets rows matching an enabled quiet rule |
| `edi_sap_comparison` | `id` | 845 vs SAP row + `issues[]` (`PRICE_DELTA`, `UOM_MISMATCH`, `DATE_OVERLAP`, `MISSING_DEA_HIN`, `MISSING_IN_SAP`, `ROSTER_STATUS_DIFF`) |
| `unloaded_contracts` | `contract_number` | contracts seen in 845 / email / portal but not posted in SAP (do not overwrite `staging_*` columns on upsert) |
| `email_items` | `id` | inbox items with `status` `OPEN`/`IN_PROGRESS`/`RESOLVED` |
| `agent_heartbeats` | `agent` | upsert `{agent:'vortex'|'traceplus', last_seen:now(), status:'OK'|'ERROR', message}` after each run → drives the LIVE / STALE / ERROR indicator |
| `sync_requests` | `id` | the **Sync EDI → SAP** button inserts `REQUESTED`; Vortex polls, runs, then sets `DONE`/`FAILED` |

```ts
// agent side (Node) — service role, never in the browser
const sb = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
await sb.from('edi845_exceptions').upsert(rows, { onConflict: 'id', ignoreDuplicates: false })
await sb.from('agent_heartbeats').upsert({ agent: 'vortex', last_seen: new Date().toISOString(), status: 'OK' })
```

When upserting `edi845_exceptions`, send only the source columns — **omit the `is_quieted`/`quiet_*` columns** so a re-run does not un-quiet analyst decisions.

## Admin user creation (like Vortex / TracePlus)

**Admin → Create user** lets an admin create a VektorRx account directly (email, name, role, optional temporary password). The browser can't do this with the anon key, so it calls the `create-user` Edge Function, which runs with the service-role key server-side, verifies the caller is an active admin, creates the Auth user, and sets the profile role/access. The service-role key never reaches the browser.

Deploy the function once (from the project root, with the Supabase CLI linked to your project):

```bash
supabase link --project-ref qvvygzkvzsjdufuhwhow   # or your project ref
supabase functions deploy create-user
```

No extra secrets are needed — `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are injected into Edge Functions automatically. Until it's deployed, **Create user** shows a friendly "not deployed yet" message; role changes and approve/revoke for existing users keep working via RLS.

If you set a password, share it via a secure channel. If you leave it blank, one is generated and shown to the admin **once** after creation.

## Getting Outlook data (Microsoft 365 / Graph)

VektorRx's **Inbox** numbers come from the `email_items` table — the same fact-table pattern Vortex/TracePlus use for EDI. Outlook feeds it via **Microsoft Graph** (API for Microsoft 365 / Exchange Online), implemented in your **server-side ingestion agent** (never in the browser):

```
Shared mailbox (Outlook) ──Graph──▶ agent (client-credentials token)
                                     ──service_role upsert──▶ email_items (+ heartbeats)
                                     VektorRx reads via RLS (anon key + user JWT)
```

**Setup (once — give this to whoever runs Vortex/TracePlus, no new agent needed):**
1. Azure Portal → **App registrations → New registration** (e.g. `VektorRx-Outlook-Ingest`). Note **Tenant ID** + **Client ID**. (Only if the agents don't already have a Graph app — most tenants allow user app registration; no IT change request.)
2. **API permissions → Microsoft Graph → Application permissions → `Mail.Read.All`** (application scope, not delegated — the agent reads mailboxes as itself, no user sign-in at runtime) → **Grant admin consent**.
3. **Certificates & secrets → New client secret** → store in the agent's env: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`. Server-side only — **never** `VITE_`, never `.env.local`, never the browser bundle.
4. Decide the mailbox(es): usually a shared mailbox (e.g. `pricing-contracts@yourcompany.com`). One delta loop per mailbox.
5. **Window: YTD** (Jan 1 → now) to match the EDI YTD views and the contract year. Backfill is cheap at inbox scale. Rolling 12 months is a one-line change (`receivedDateTime >= now-12mo`) if you ever want true year-over-year comparisons.

**Agent task spec (paste-ready — runs alongside the existing EDI loop):**

```
Out of scope for this task: do NOT build a new agent, do NOT touch the EDI/SAP loops.
Add one polling loop to the existing email-side agent (whichever of Vortex/TracePlus already
handles mailboxes; call it AGENT from here). Supabase URL + service_role key already configured.

CONFIG (env, server-side only):
  AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET   # Azure app from step 1-3
  MAILBOX                                                  # shared mailbox UPN
  WINDOW = YTD on startup, then delta forever

1. TOKEN: POST https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/token
     grant_type=client_credentials, scope=https://graph.microsoft.com/.default
   Cache the token and refresh at ~half its expiry.

2. FOLDER MAP (once, cache in memory + file): GET /users/${MAILBOX}/mailFolders
   Map parentFolderId -> displayName. Seed with well-known: inbox->Inbox, archive->Archive,
   junkemail->Junk Email, deleteditems->Deleted Items, sentitems->Sent Items, drafts->Drafts.

3. INITIAL SYNC (once): GET /users/${MAILBOX}/messages?$expand=parentFolder
     &$select=id,subject,from,receivedDateTime,lastModifiedDateTime,parentFolderId,bodyPreview
     &$filter=receivedDateTime ge ${Jan 1 this year}
   Page through @odata.nextLink (top 100) until the last page, then save @odata.deltaLink
   to the agent's own state file (e.g. ./outlook-delta-link.txt).

4. DELTA LOOP (every 2-5 min): GET the saved deltaLink; page @odata.nextLink to the end;
   save the new @odata.deltaLink. For each delta row:
     folder = folderMap[row.parentFolderId]   # or 'Deleted Items' if row.deletedDateTime
     call rpc('apply_email_delta', {
       p_id: row.id, p_received_at: row.receivedDateTime, p_subject: row.subject,
       p_from_address: row.from.emailAddress.address, p_category: classify(row),   # same heuristic as mapGraphMessage in src/services/outlook.ts
       p_status: null,            # NEVER touch workflow status; the app owns it
       p_resolved_at: null, p_assigned_to: null,
       p_contract_number: row.subject.match(/[A-Z]{2,4}-\d{4}-\d{3,4}/)?.[0] ?? null,
       p_current_folder: folder, p_source_agent: 'vortex'  # or 'traceplus', whichever agent you are
     })
   The RPC detects folder changes server-side: it stamps archived_at on first Archive sighting
   and appends an email_movements row (message_id, from, to, moved_at). Re-posting unchanged
   state is a no-op — safe to retry the whole page.

5. HEARTBEAT every poll: upsert agent_heartbeats { agent: '<your agent name>', last_seen: now,
   status: 'OK' } so the Command Center sync dot stays LIVE.

NOTES:
- Workflow status (OPEN / IN_PROGRESS / RESOLVED) is set in the VektorRx app, never by mail
  movement. archived_at drives "received -> archived" metrics independently.
- "Left the Inbox = taken care of" (apply_email_delta): the moment an email is seen outside
  the Inbox (or first sighted outside it, e.g. a backfill or a folder poll of Archive/Junk),
  the database auto-resolves it and stamps resolved_at. The app marks IN_PROGRESS / OPEN
  manually on top of that.
- If the deltaLink expires or is lost, re-run step 3 — the RPC is idempotent, no cleanup needed.
```

**Alternatives, same destination (`email_items`):**
- **Graph webhooks** (real-time): create a subscription to `users/{mailbox}/messages` so the agent wakes on arrival instead of polling every few minutes.

Demo mode already exercises the Inbox UI end-to-end (seeded `email_items`); wiring Graph only changes how rows arrive, not the dashboard.

### No-code alternative: Power Automate → outlook-sync Edge Function (no Azure app at all)

If Azure app registration is blocked in your tenant, this path needs no Azure app, no admin consent, and **no password ever leaves Microsoft** — the flow is signed in as you, in the built-in Outlook connector.

```
You (Outlook 365 connector, signed in as you)
  ── every 5 min ──▶ Power Automate personal flow ──HTTP──▶ supabase/functions/outlook-sync
                                                                       │  apply_email_delta (DB detects folder moves)
                                                                       ▼
                                                              email_items + email_movements
```

**One-time setup (all on your side, no IT):**
1. Deploy the function and generate a secret: `supabase functions deploy outlook-sync && supabase secrets set OUTLOOK_SYNC_SECRET=$(openssl rand -hex 16)` (Dashboard > Edge Functions > Secrets works too).
2. At [flow.microsoft.com](https://flow.microsoft.com): **My flows → New → Recurrence** (every 5 min).
3. **Add an Outlook 365 action** "Get emails" (folder: Inbox, Top: 50). Sign in with your own work account at Microsoft — that's the only credential involved, and it never leaves Microsoft.
4. **Add an HTTP action** POST to `https://<project-ref>.supabase.co/functions/v1/outlook-sync`, header `x-sync-secret: <the secret from step 1>`, body `{ "folder": "Inbox", "messages": <raw Get-emails output> }` — no field mapping needed: the function accepts the raw email list (Graph-shaped or plain objects). In Flow, switch the Body to the expression `@body('Get_emails')` for the messages value.
5. Duplicate steps 3–4 for each folder you track (**Archive**, **Junk Email**, any custom folders like "To Process") — only the `folder` string changes.
6. Save & enable. That's it.

The flow stays deliberately "dumb": it just reports *message X is in folder Y right now*. `apply_email_delta` (migration 0002) figures out the rest — folder-change detection, `archived_at` stamping, and the movement trail. Re-posting the same state is a no-op, misses are harmless, and app-set workflow status is never clobbered (the function passes `p_status: null`). The Command Center sync dot goes LIVE via the `outlook-flow` heartbeat.

**Deletions and unpolled folders are handled by a sweep** (migration 0029): the flow can only report messages that exist in a polled folder, so a deleted (or moved-to-unpolled) message would otherwise stay OPEN forever. After each Inbox batch, `outlook-sync` resolves any Inbox item it did not see that is older than 24h (the age gate guards against the "Get emails" Top-50 cap making a still-present item look missing). The sweep count shows up in the function's response and the `outlook-flow` heartbeat. Still worth adding any folders you file into to the poll (step 5) — those moves get exact timestamps instead of "Deleted Items".

**Higher-fidelity alternative (still no IT):** a ~60-line Node script on your laptop using MSAL (`PublicClientApplication`, account "me") — you sign in once at Microsoft, and the script runs true `messages/delta` syncs with exact move timestamps. See `src/services/outlook.ts` for the delta contract. Better for catching moves inside a 5-minute window; the Flow above is easier and covers 95% of the lifecycle picture.

## Deploy on Vercel

Import the repo → framework preset **Vite** (`vercel.json` already sets build, output and SPA rewrites). Add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to Production and Preview. In Supabase **Auth → URL configuration**, add the Vercel domain(s).

## Code map

```
src/types/index.ts               Domain interfaces (EmailSummaryMetric, Edi845LoadStats, UnloadedContractRecord,
                                 EdiVsSapComparisonRow, Edi845ExceptionLine, PeriodHighlight, ...)
src/data/mockVektorRxData.ts     Seeded pharma 845 dataset (NDCs, DEA/HIN, GPO contracts, SAP statuses)
src/services/vektorRxApi.ts      fetchDashboardSnapshot, quietExceptionLines, unquietExceptionLines,
                                 stageUnloadedContract, syncEdiToSap (+ rules, query, users)
src/services/sources.ts          DataSource interface — implement to plug in REST/GraphQL/SAP middleware
src/services/supabaseSource.ts   Supabase implementation      src/services/demoSource.ts  mock + localStorage
src/services/aggregate.ts        KPI / weekly / YTD math (shared by every source)
src/lib/quiet.ts                 quiet rule matching, expiry, deterministic rule application
src/components/                  CommandBar, KpiStrip, HighlightsPanel, ReconciliationView, UnloadedContracts,
                                 ExceptionWorkbench (+ QuietDialogs, QuietRulesPanel), QueryCenter, AdminPanel
supabase/migrations/             schema, RLS, roles, audit triggers
supabase/functions/create-user/  admin-only user-creation Edge Function (service role, server-side)
src/services/outlook.ts          Outlook/Graph ingestion contract + mapping stub (server-side agent implements it)
```

## Workbench keyboard triage

`j`/`k` move · `x`/Space select · `a` all · `Shift+click` range · `q` quiet · `u` restore · `n` rule from line · `1-4` queues · `/` search · `?` help.

## Notes

- Dashboard math runs client-side over paged fact rows (1,000/page). If volume grows beyond what a browser should aggregate, replace `load()` in `supabaseSource.ts` with Postgres views / RPCs returning pre-aggregated rows — the UI and `DataSource` contract don't change.
- Quiet **expiry** is evaluated at read time (a lapsed quiet returns the line to the active queue).
- Query Center is structured (table / filters / order / limit) over an allow-list of tables; RLS decides the rows.
