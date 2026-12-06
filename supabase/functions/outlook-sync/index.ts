// =====================================================================================
// VektorRx - outlook-sync Edge Function (NO-IT email ingestion endpoint)
//
// Why this exists: tracking mailbox folder lifecycle (received -> archived, stuck in Junk,
// etc.) normally needs an Azure AD app registration + admin consent (IT ticket). This
// function removes both: a **Power Automate personal flow** (built by the user, using the
// built-in Outlook 365 connector signed in as themselves) polls their folders and POSTs
// batches here. No password ever leaves Microsoft; the flow holds no Supabase keys.
//
// Deploys with:  supabase functions deploy outlook-sync
// Requires:      supabase secrets set OUTLOOK_SYNC_SECRET=<random string>
//                (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are injected automatically.)
//
// Power Automate shape (4 calls per poll, one per folder you care about):
//   Recurrence (every 5 min)
//     -> Outlook 365: Get emails (folder: Inbox, Top: 50)
//     -> HTTP POST outlook-sync  { folder: "Inbox", messages: [...] }
//     -> same pairs for Archive / Junk Email / your custom folders
// The function calls apply_email_delta per message: the DB detects folder changes,
// stamps archived_at, and appends email_movements rows. The flow stays "dumb" - it only
// reports "message X is in folder Y right now"; re-posting the same state is a no-op.
//
// After an Inbox batch, the function also sweeps: any item still OPEN + in the Inbox that
// was NOT in the batch is resolved as "left the inbox" (migration 0029). The flow can never
// report deletions or moves to unpolled folders, so without the sweep those rows stay OPEN
// forever. The 4h age gate keeps brand-new mail safe from the flow's Top-50 cap false
// positive (a message past the cap looks identical to a deleted one).
//
// Body: { folder: string, messages: [{ id, subject, from?, receivedDateTime, lastModifiedDateTime? }] }
// Auth: header `x-sync-secret: <OUTLOOK_SYNC_SECRET>` (a generated secret, NOT a password).
// =====================================================================================
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sync-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const CATEGORIES = ['EDI_845_DROP', 'CONTRACT_AMENDMENT', 'ROSTER_REQUEST', 'PRICING_INQUIRY', 'PORTAL_NOTICE'] as const

/** Sweep guard rail (migration 0029): only Inbox items older than this are auto-resolved when missing from a batch. */
const SWEEP_MIN_AGE_HOURS = 4

/**
 * Snapshot guard: the sweep only makes sense when the POST carries (most of) the Inbox.
 * An arrival-triggered flow posts just the one new email — sweeping off that would resolve
 * the entire real Inbox. Batches below this size skip the sweep entirely.
 */
const SWEEP_MIN_BATCH = 10

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

function classify(subject: string): string {
  const s = subject.toLowerCase()
  if (/\b845\b/.test(s)) return 'EDI_845_DROP'
  if (/amendment|extension|price protection/.test(s)) return 'CONTRACT_AMENDMENT'
  if (/roster|member|dea|hin|340b/.test(s)) return 'ROSTER_REQUEST'
  if (/wac|chargeback|contract price|pricing/.test(s)) return 'PRICING_INQUIRY'
  return 'PORTAL_NOTICE'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const secret = Deno.env.get('OUTLOOK_SYNC_SECRET')
  if (!secret) return json({ error: 'Server misconfigured: OUTLOOK_SYNC_SECRET is not set.' }, 500)
  if (req.headers.get('x-sync-secret') !== secret) return json({ error: 'Unauthorized.' }, 401)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !serviceKey) return json({ error: 'Server misconfigured: missing Supabase env.' }, 500)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400)
  }
  const folder = String(body.folder ?? 'Inbox').trim() || 'Inbox'
  // The Get emails (V3) step returns the raw Graph envelope {"value": [...]} for shared
  // mailboxes; accept both that and a bare array.
  const rawMessages = Array.isArray(body.messages)
    ? body.messages
    : Array.isArray((body.messages as { value?: unknown } | undefined)?.value)
      ? ((body.messages as { value: unknown[] }).value)
      : []
  const messages = rawMessages
  if (!messages.length) return json({ synced: 0, folder })

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  let synced = 0
  const errors: string[] = []
  const batchIds: string[] = []
  for (const raw of messages.slice(0, 200)) {
    const m = raw as Record<string, unknown>
    // Tolerant of both shapes: a Graph-shaped message (Flow's raw Get-emails output)
    // or a plain { id, subject, from, receivedDateTime } object. Zero field mapping in the Flow.
    const id = String(m.id ?? m.Id ?? '').trim()
    const subject = String(m.subject ?? m.Subject ?? '(no subject)')
    const receivedAt = String(m.receivedDateTime ?? m.received ?? new Date().toISOString())
    const from = typeof m.from === 'string'
      ? m.from
      : (m.from as { emailAddress?: { address?: string } } | undefined)?.emailAddress?.address ?? 'unknown'
    if (!id || Number.isNaN(Date.parse(receivedAt))) {
      errors.push(`skipped: ${id || '(no id)'}`)
      continue
    }
    // Reported present in this folder's snapshot - never sweep these.
    batchIds.push(id)
    const contractMatch = subject.toUpperCase().match(/[A-Z]{2,4}-\d{4}-\d{3,4}/)
    const { error } = await admin.rpc('apply_email_delta', {
      p_id: id,
      p_received_at: receivedAt,
      p_subject: subject,
      p_from_address: from,
      p_category: classify(subject),
      p_status: null,
      p_resolved_at: null,
      p_assigned_to: null,
      p_contract_number: contractMatch ? contractMatch[0] : null,
      p_current_folder: folder,
      p_source_agent: 'manual',
    })
    if (error) errors.push(`${id}: ${error.message}`)
    else synced++
  }

  // Inbox batch applied: resolve anything OPEN + still in the Inbox that this batch did not
  // see (deleted, or moved to a folder the flow doesn't poll). Only for snapshot-sized
  // batches (see SWEEP_MIN_BATCH) — never for single-message arrival posts.
  let swept: number | null = null
  if (folder === 'Inbox' && messages.length >= SWEEP_MIN_BATCH) {
    const { data, error: sweepError } = await admin.rpc('sweep_missing_inbox', {
      p_seen_ids: batchIds,
      p_min_age_hours: SWEEP_MIN_AGE_HOURS,
    })
    if (sweepError) errors.push(`sweep: ${sweepError.message}`)
    else swept = typeof data === 'number' ? data : 0
  }

  await admin.from('agent_heartbeats').upsert({
    agent: 'outlook-flow',
    last_seen: new Date().toISOString(),
    status: errors.length ? 'ERROR' : 'OK',
    message: `${synced} message(s) synced from ${folder}${swept !== null && swept > 0 ? `; ${swept} swept (left Inbox)` : ''}${errors.length ? `; ${errors.length} error(s)` : ''}`,
  })

  return json({ synced, folder, swept, errors: errors.slice(0, 20) }, errors.length === synced ? 207 : 200)
})
