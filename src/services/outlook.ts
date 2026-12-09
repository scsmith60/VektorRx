/**
 * Outlook (Microsoft 365) inbox ingestion — design + stub.
 *
 * Three ways to feed it, all ending at public.email_items + public.email_movements:
 *
 *   A. SERVER AGENT (IT-assisted): Azure AD app + Mail.Read.All (admin consent)
 *      Shared mailbox --[Graph]--> agent (client credentials) --[service_role]--> facts
 *   B. NO-IT FLOW (recommended): Power Automate personal flow (Outlook 365 connector,
 *      signed in as YOU) --[HTTP + x-sync-secret]--> supabase/functions/outlook-sync
 *      which calls apply_email_delta per message. No Azure registration, no password
 *      ever leaves Microsoft. See README > "No-IT path".
 *      Because the flow only reports messages that exist in a polled folder, deletions and
 *      moves to unpolled folders are invisible to it; after each Inbox batch the function
 *      sweeps (migration 0029) and resolves OPEN inbox items it did not see, older than
 *      the 4h guard rail.
 *   C. NO-IT SCRIPT: ~60-line local Node script, MSAL public client, sign in at Microsoft
 *      once, then true messages/delta syncs. Highest fidelity (exact move timestamps).
 *
 * VektorRx reads both tables via RLS (anon key + user JWT). Secrets NEVER reach the browser.
 *
 * ---------------------------------------------------------------- THE INGENIOUS PART
 * Don't poll folders. Use **delta queries** for the whole lifecycle in one feed:
 *
 *   1. Initial sync (once per mailbox):
 *        GET /users/{mailbox}/messages?$expand=parentFolder
 *            &$select=id,subject,from,receivedDateTime,lastModifiedDateTime,parentFolderId,categories,isRead
 *   2. Ongoing (persist the link!):
 *        GET /users/{mailbox}/messages/delta   -> follow @odata.nextLink until done, then
 *        store @odata.deltaLink and poll it. Every change comes back as a delta row:
 *        read / flag / MOVE / delete — with no per-folder scanning.
 *   3. Folder names: resolve parentFolderId through a cached map from
 *        GET /users/{mailbox}/mailFolders   (well-known: Inbox, Drafts, Sent Items, Archive,
 *        Deleted Items, Junk Email + any custom folders like "To Process").
 *      (parentFolder displayName is also present on the initial-sync expand.)
 *
 * Each delta row gives you everything the dashboard needs:
 *   receivedDateTime    immutable "time received"
 *   lastModifiedDateTime bumps on ANY change; when it moves AND the folder changed,
 *                       the message was moved at that timestamp -> one email_movements row
 *   parentFolderId      -> "where it physically is right now"
 *
 * Metrics that fall out of this (aggregate.ts):
 *   received -> left Inbox              avg time to clear the inbox (any filed folder)
 *   open + folder != Inbox              stuck / hidden work (Junk, To Process, etc.)
 *   resolved + still in Inbox           folder hygiene
 *   time since last folder change       "sitting untouched for N days"
 *
 * This module is intentionally a STUB: implement `fetchOutlookMessages()` inside your
 * ingestion agent (Node/Python, server-side), not in this browser bundle. It is kept here
 * so the mapping contract (Graph message -> EmailItem) lives next to the UI types.
 */
import type { EmailCategory, EmailItem, EmailMovement } from '../types'

/** Raw shape of a Microsoft Graph `message` resource (subset VektorRx uses). */
export interface GraphMessage {
  id: string
  subject?: string | null
  from?: { emailAddress?: { address?: string } } | null
  receivedDateTime?: string
  lastModifiedDateTime?: string
  /** Set on delta rows when the message was deleted from every folder. */
  deletedDateTime?: string
  /** Graph mailFolder id; resolve via the cached mailFolders map (or $expand=parentFolder). */
  parentFolderId?: string
  /** Present on the initial-sync expand; name it here to learn the folder map. */
  parentFolder?: { displayName?: string } | null
  bodyPreview?: string
  categories?: string[] | null
  isRead?: boolean
}

/** Well-known Graph mailFolder ids -> displayName (the cache seed; refresh from /mailFolders). */
export const WELL_KNOWN_FOLDERS: Record<string, string> = {
  inbox: 'Inbox',
  drafts: 'Drafts',
  sentitems: 'Sent Items',
  archive: 'Archive',
  deleteditems: 'Deleted Items',
  junkemail: 'Junk Email',
  calendar: 'Calendar',
  contacts: 'Contacts',
}

/** Contract the ingestion agent must fulfil. Throws until wired with Azure app credentials. */
export async function fetchOutlookMessages(_mailbox: string, _sinceIso: string): Promise<EmailItem[]> {
  void _mailbox
  void _sinceIso
  throw new Error(
    'Outlook ingestion is not configured. Register an Azure AD app, implement this in your server-side agent with client credentials (Mail.Read.All + delta queries), and upsert into email_items / email_movements. See README > Getting Outlook data.',
  )
}

/**
 * Totally optional, free alternative: classify by subject keywords (same heuristic the mock uses).
 * Production agents usually set `category` explicitly from the mailbox folder/subject.
 */
export function classifyEmail(m: GraphMessage): EmailCategory {
  const s = `${m.subject ?? ''} ${m.bodyPreview ?? ''}`.toLowerCase()
  if (/\b845\b/.test(s)) return 'EDI_845_DROP'
  if (/amendment|extension|price protection/.test(s)) return 'CONTRACT_AMENDMENT'
  if (/roster|member|dea|hin|340b/.test(s)) return 'ROSTER_REQUEST'
  if (/wac|chargeback|contract price|pricing/.test(s)) return 'PRICING_INQUIRY'
  return 'PORTAL_NOTICE'
}

/** Resolve a Graph parentFolderId to a displayName via the agent's cached folder map. */
export function folderName(m: GraphMessage, folderMap: Record<string, string>): string {
  return (
    m.parentFolder?.displayName ??
    (m.parentFolderId ? folderMap[m.parentFolderId] : undefined) ??
    'Inbox'
  )
}

/**
 * Graph message -> VektorRx EmailItem (what the agent upserts, service-role, into email_items).
 * Folder fields come from the CURRENT delta row; the movement trail is derived separately.
 */
export function mapGraphMessage(m: GraphMessage, folderMap: Record<string, string> = {}): EmailItem {
  const folder = folderName(m, folderMap)
  const changedAt = m.lastModifiedDateTime ?? m.receivedDateTime ?? new Date().toISOString()
  return {
    id: m.id,
    receivedAt: m.receivedDateTime ?? new Date().toISOString(),
    subject: m.subject ?? '(no subject)',
    fromAddress: m.from?.emailAddress?.address ?? 'unknown',
    category: classifyEmail(m),
    status: 'OPEN',
    currentFolder: folder,
    // Any non-Inbox folder counts as cleared (team files to manufacturer / GPO folders).
    archivedAt: folder !== 'Inbox' ? changedAt : undefined,
    lastFolderChangeAt: changedAt,
  }
}

/**
 * Delta row -> the movement it represents, or null when nothing folder-relevant happened.
 * The agent compares against its last-known folder for the message; a folder change with a
 * newer lastModifiedDateTime becomes one email_movements row (message_id, from, to, moved_at).
 */
export function mapGraphDelta(
  m: GraphMessage,
  previousFolder: string | undefined,
  folderMap: Record<string, string> = {},
): EmailMovement | null {
  const toFolder = folderName(m, folderMap)
  if (previousFolder === undefined || toFolder === previousFolder) return null
  return {
    messageId: m.id,
    fromFolder: previousFolder,
    toFolder,
    movedAt: m.lastModifiedDateTime ?? new Date().toISOString(),
  }
}
