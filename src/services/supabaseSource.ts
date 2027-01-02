/**
 * Supabase data source. Reads facts written by the Vortex / TracePlus agents (service-role key,
 * server-side) and performs analyst mutations under the signed-in user's JWT, so Row Level
 * Security and the audit triggers in supabase/migrations apply to every write.
 */
import type {
  AppRole,
  ComparisonIssue,
  CreateUserInput,
  CreatedUserResult,
  Edi845DailyStat,
  Edi845ExceptionLine,
  EdiLookupParams,
  EdiLookupResult,
  EdiLookupRow,
  EdiVsSapComparisonRow,
  EmailItem,
  EmailMovement,
  ExceptionCategory,
  ExceptionCode,
  ExpiryBucket,
  ExpiryDetailRow,
  ExpiryKind,
  ManagedUser,
  PriceConversionRule,
  QueryRequest,
  QueryResult,
  QuietedExpiryContract,
  QuietedExpiryRosterLine,
  QuietRule,
  QuietRuleCondition,
  IgnoreCategory,
  Severity,
  StagingAction,
  StagingAuditRecord,
  StagingStatus,
  SyncFrequency,
  SyncSchedule,
  SyncStatus,
  UnloadedContractRecord,
} from '../types'
import { DEFAULT_SCHEDULE } from '../lib/schedule'
import { evaluateSync } from '../lib/syncHealth'
import { buildExpirySummary } from '../lib/expiry'
import { sapCustomerAccount } from '../lib/format'
import { UNMATCHED_REASON_CODES, UNMATCHED_REASON_IN } from '../lib/exceptionQueue'
import { deriveConditions } from '../lib/quiet'
import { DUPLICATE_PRICE_CONVERSION } from '../lib/priceConversion'
import { isoDay } from '../lib/dates'
import { requireSupabase } from '../lib/supabase'
import { assertQueryTable, type DataSource, type RawData } from './sources'

type Row = Record<string, unknown>

const PAGE = 1000
const s = (v: unknown): string => (v == null ? '' : String(v))
const os = (v: unknown): string | undefined => (v == null || v === '' ? undefined : String(v))
const n = (v: unknown): number => (v == null ? 0 : Number(v))
const on = (v: unknown): number | undefined => (v == null ? undefined : Number(v))
const iso = (v: unknown): string => (v ? new Date(String(v)).toISOString() : '')
const oiso = (v: unknown): string | undefined => (v ? new Date(String(v)).toISOString() : undefined)

function fail(error: { message: string } | null): void {
  if (error) throw new Error(error.message)
}

/** Next contract value after every number that starts with this digit prefix. */
function prefixEnd(prefix: string): string {
  const chars = [...prefix]
  for (let i = chars.length - 1; i >= 0; i--) {
    if (chars[i] < '9') {
      chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1)
      return chars.slice(0, i + 1).join('')
    }
  }
  return `${prefix}:`
}

/**
 * Digit searches match a contract, customer-account, or trade org prefix.
 * Range bounds can use a btree; a leading-wildcard LIKE cannot.
 * Customer accounts are stored without leading zeros (1xxxxxxx) and sometimes still padded.
 * Trade org numbers are stored with leading zeros trimmed.
 */
function digitPrefixFilter(term: string): string | null {
  const digits = term.replace(/\s+/g, '')
  if (!/^\d{4,12}$/.test(digits)) return null
  const prefixes = digits.startsWith('0')
    ? [digits]
    : [...new Set([digits, digits.padStart(10, '0')])]
  const columns = ['contract_number', 'customer_account']
  const ranges = columns.flatMap((column) =>
    prefixes.map((prefix) => `and(${column}.gte.${prefix},${column}.lt.${prefixEnd(prefix)})`),
  )
  const tradeOrg = digits.replace(/^0+/, '') || digits
  if (/^\d{4,12}$/.test(tradeOrg)) {
    ranges.push(`and(trade_org.gte.${tradeOrg},trade_org.lt.${prefixEnd(tradeOrg)})`)
  }
  return ranges.join(',')
}

const EXCEPTION_TEXT_COLUMNS = [
  'contract_number',
  'ndc',
  'manufacturer',
  'customer_name',
  'customer_account',
  'trade_org',
  'dea_number',
  'hin',
  'id_340b',
  'batch_id',
  'reason_code',
  'item_description',
]

/** PostgREST `or` filter for the exception workbench search box. */
function exceptionSearchFilter(term: string): string {
  const prefix = digitPrefixFilter(term)
  if (prefix) return prefix
  const pattern = `%${term.replace(/[%_\\]/g, '\\$&')}%`
  const quoted = `"${pattern.replace(/"/g, '\\"')}"`
  return EXCEPTION_TEXT_COLUMNS.map((column) => `${column}.ilike.${quoted}`).join(',')
}

/** PostgREST caps responses (default 1000 rows) - page through with stable ordering. */
async function fetchAll(
  build: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
): Promise<Row[]> {
  const out: Row[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1)
    fail(error)
    out.push(...(data ?? []))
    if (!data || data.length < PAGE) break
  }
  return out
}

const mapEmail = (r: Row): EmailItem => ({
  id: s(r.id),
  receivedAt: iso(r.received_at),
  subject: s(r.subject),
  fromAddress: s(r.from_address),
  category: s(r.category) as EmailItem['category'],
  status: s(r.status) as EmailItem['status'],
  resolvedAt: oiso(r.resolved_at),
  assignedTo: os(r.assigned_to),
  contractNumber: os(r.contract_number),
  currentFolder: s(r.current_folder) || 'Inbox',
  archivedAt: oiso(r.archived_at),
  lastFolderChangeAt: oiso(r.last_folder_change_at),
})

const mapMovement = (r: Row): EmailMovement => ({
  messageId: s(r.message_id),
  fromFolder: os(r.from_folder),
  toFolder: s(r.to_folder),
  movedAt: iso(r.moved_at),
})

const mapStat = (r: Row): Edi845DailyStat => ({
  day: s(r.day).slice(0, 10),
  manufacturer: s(r.manufacturer),
  gpo: s(r.gpo),
  kind: s(r.kind) as Edi845DailyStat['kind'],
  received: n(r.received),
  loaded: n(r.loaded),
  failed: n(r.failed),
  pending: n(r.pending),
  autoLoaded: n(r.auto_loaded),
})

const mapException = (r: Row): Edi845ExceptionLine => ({
  id: s(r.id),
  category: s(r.category) as ExceptionCategory,
  reasonCode: s(r.reason_code) as ExceptionCode,
  reasonLabel: s(r.reason_label),
  severity: s(r.severity) as Severity,
  contractNumber: s(r.contract_number),
  manufacturer: s(r.manufacturer),
  gpo: s(r.gpo),
  batchId: s(r.batch_id),
  receivedAt: iso(r.received_at),
  effectiveDate: s(r.effective_date).slice(0, 10),
  expirationDate: s(r.expiration_date).slice(0, 10),
  sapEffectiveDate: os(r.sap_effective)?.slice(0, 10),
  sapExpirationDate: os(r.sap_expiration)?.slice(0, 10),
  dateScope: r.date_scope === 'contract' || r.date_scope === 'customer' || r.date_scope === 'product' ? r.date_scope : undefined,
  ndc: os(r.ndc),
  itemDescription: os(r.item_description),
  sapProductNumber: os(r.sap_product_number),
  ediPrice: on(r.edi_price),
  sapPrice: on(r.sap_price),
  uom: os(r.uom),
  deaNumber: os(r.dea_number),
  hin: os(r.hin),
  id340b: os(r.id_340b),
  customerName: os(r.customer_name),
  customerAccount: sapCustomerAccount(os(r.customer_account)),
  tradeOrg: os(r.trade_org),
  fuzzyMatch: Boolean(r.fuzzy_match),
  fuzzyMatchReason: os(r.fuzzy_match_reason),
  fuzzySapName: os(r.fuzzy_sap_name),
  sourceAgent: (() => {
    const a = os(r.source_agent)
    return a === 'mira' || a === 'vortex' || a === 'traceplus' || a === 'manual' ? a : 'vortex'
  })(),
  isQuieted: Boolean(r.is_quieted),
  quietReason: os(r.quiet_reason),
  quietedBy: os(r.quieted_by),
  quietedAt: oiso(r.quieted_at),
  quietExpiresAt: oiso(r.quiet_expires_at),
  quietRuleId: os(r.quiet_rule_id),
})

const mapUnloaded = (r: Row): UnloadedContractRecord => ({
  contractNumber: s(r.contract_number),
  manufacturer: s(r.manufacturer),
  gpo: s(r.gpo),
  effectiveDate: s(r.effective_date).slice(0, 10),
  expirationDate: s(r.expiration_date).slice(0, 10),
  lineCount: n(r.line_count),
  pricingLineCount: n(r.pricing_line_count),
  rosterLineCount: n(r.roster_line_count),
  source: s(r.source) as UnloadedContractRecord['source'],
  detectedAt: iso(r.detected_at),
  sapStatus: s(r.sap_status) as UnloadedContractRecord['sapStatus'],
  stagingStatus: s(r.staging_status) as StagingStatus,
  stagedBy: os(r.staged_by),
  stagedAt: oiso(r.staged_at),
  ignoreReason: os(r.ignore_reason),
  ignoreCategory: (['GPO', 'PRODUCT', 'CUSTOMER', 'MFG_RETRACTED', 'OTHER'] as const).find((c) => c === r.ignore_category) ?? null,
  stagingReason: os(r.staging_reason),
  ignoredLineCount: on(r.ignored_line_count),
  suggestedAction: s(r.suggested_action),
})

const mapComparison = (r: Row): EdiVsSapComparisonRow => {
  const ediPrice = on(r.edi_price)
  const sapPrice = on(r.sap_price)
  const hasBoth = ediPrice !== undefined && sapPrice !== undefined && sapPrice !== 0
  return {
    id: s(r.id),
    kind: s(r.kind) as EdiVsSapComparisonRow['kind'],
    contractNumber: s(r.contract_number),
    manufacturer: s(r.manufacturer),
    gpo: s(r.gpo),
    ndc: os(r.ndc),
    itemDescription: os(r.item_description),
    deaNumber: os(r.dea_number),
    hin: os(r.hin),
    customerName: os(r.customer_name),
    ediReceivedAt: iso(r.edi_received_at),
    ediPrice,
    sapPrice,
    priceDelta: hasBoth ? Math.round((ediPrice - sapPrice) * 100) / 100 : undefined,
    priceDeltaPct: hasBoth ? Math.round(((ediPrice - sapPrice) / sapPrice) * 10000) / 100 : undefined,
    ediUom: os(r.edi_uom),
    sapUom: os(r.sap_uom),
    ediEffective: s(r.edi_effective).slice(0, 10),
    ediExpiration: s(r.edi_expiration).slice(0, 10),
    sapEffective: os(r.sap_effective)?.slice(0, 10),
    sapExpiration: os(r.sap_expiration)?.slice(0, 10),
    ediRosterStatus: os(r.edi_roster_status) as EdiVsSapComparisonRow['ediRosterStatus'],
    sapRosterStatus: os(r.sap_roster_status) as EdiVsSapComparisonRow['sapRosterStatus'],
    sapConditionStatus: (os(r.sap_condition_status) ?? 'ACTIVE') as EdiVsSapComparisonRow['sapConditionStatus'],
    issues: ((r.issues as string[] | null) ?? []) as ComparisonIssue[],
  }
}

const mapPriceConversion = (r: Row): PriceConversionRule => ({
  id: s(r.id),
  productName: s(r.product_name),
  strengthUnit: s(r.strength_unit),
  contractNumber: os(r.contract_number),
  tolerance: n(r.tolerance),
  note: s(r.note),
  enabled: r.enabled === true,
  createdBy: s(r.created_by),
  createdAt: iso(r.created_at),
  recheckedAt: oiso(r.rechecked_at),
  recheckNote: os(r.recheck_note),
})

async function writePriceConversion(values: Row, id?: string): Promise<PriceConversionRule> {
  const table = requireSupabase().from('price_conversion_rules')
  const { data, error } = await (id ? table.update(values).eq('id', id) : table.insert(values)).select('*').maybeSingle()
  if (error?.code === '23505') throw new Error(DUPLICATE_PRICE_CONVERSION)
  fail(error)
  if (!data) throw new Error('That rule was not saved. It may have been deleted, or your role cannot manage rules.')
  return mapPriceConversion(data as Row)
}

const mapRule = (r: Row): QuietRule => ({
  id: s(r.id),
  name: s(r.name),
  reasonCode: os(r.reason_code) as ExceptionCode | undefined,
  category: os(r.category) as ExceptionCategory | undefined,
  manufacturer: os(r.manufacturer),
  ndc: os(r.ndc),
  conditions: Array.isArray(r.conditions)
    ? (r.conditions as QuietRuleCondition[]).filter((c) => c && typeof c.field === 'string' && typeof c.op === 'string')
    : undefined,
  reason: s(r.reason),
  expiresInDays: on(r.expires_in_days),
  enabled: Boolean(r.enabled),
  createdBy: s(r.created_by),
  createdAt: iso(r.created_at),
  matchCount: 0,
})

const mapSchedule = (r: Row): SyncSchedule => ({
  enabled: r.enabled !== false,
  frequency: (s(r.frequency) || DEFAULT_SCHEDULE.frequency) as SyncFrequency,
  timeLocal: s(r.time_local) || DEFAULT_SCHEDULE.timeLocal,
  timezone: s(r.timezone) || DEFAULT_SCHEDULE.timezone,
  lookbackDays: n(r.lookback_days) || DEFAULT_SCHEDULE.lookbackDays,
  fullEnabled: r.full_enabled !== false,
  fullFrequency: s(r.full_frequency) === 'weekly' ? 'weekly' : 'nightly',
  fullTimeLocal: s(r.full_time_local) || DEFAULT_SCHEDULE.fullTimeLocal,
  // Before migration 0005 these columns do not exist: show the defaults, the agent just will not run a rescan.
  rescanEnabled: r.rescan_enabled === undefined ? DEFAULT_SCHEDULE.rescanEnabled : r.rescan_enabled !== false,
  rescanFrequency: (s(r.rescan_frequency) || DEFAULT_SCHEDULE.rescanFrequency) as SyncFrequency,
  rescanTimeLocal: s(r.rescan_time_local) || DEFAULT_SCHEDULE.rescanTimeLocal,
  miraRecheckEnabled: r.mira_recheck_enabled === undefined ? DEFAULT_SCHEDULE.miraRecheckEnabled : r.mira_recheck_enabled !== false,
  miraRecheckHours: n(r.mira_recheck_hours) || DEFAULT_SCHEDULE.miraRecheckHours,
  lastRunAt: oiso(r.last_run_at),
  lastRunMode: os(r.last_run_mode),
  lastRunMessage: os(r.last_run_message),
  lastRescanAt: oiso(r.last_rescan_at),
  lastRescanMessage: os(r.last_rescan_message),
  fullRequestedAt: oiso(r.full_requested_at),
  fullRequestedBy: os(r.full_requested_by),
  rescanReady: r.rescan_enabled !== undefined,
  miraRecheckReady: r.mira_recheck_enabled !== undefined,
  updatedBy: os(r.updated_by),
  updatedAt: oiso(r.updated_at),
})

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

/**
 * Health of the EDI 845 pipeline only. Heartbeats from other writers (e.g. the 'outlook-flow' email feed)
 * are deliberately ignored here - they say nothing about whether the Vortex agent is alive.
 */
/** Soft dumps — dupe twins / already in Not Loaded. Must not light "staging failed". */
function isTerminalMiraStagingMessage(message: string | null | undefined): boolean {
  const m = (message ?? '').trim()
  if (!m) return false
  return (
    /^mira-(dedupe|park|awaiting-sap)\b/i.test(m) ||
    /contract not in (fabric|sap)/i.test(m) ||
    /stop reprocessing/i.test(m) ||
    /superseded by newer pending batch/i.test(m)
  )
}

async function loadMiraStagingHealth(): Promise<SyncStatus['miraStaging']> {
  const sb = requireSupabase()
  const { data, error } = await sb
    .from('mira_staging_batches')
    .select(
      'id,kind,contract_number,manufacturer,status,error_message,line_count,source_filename,updated_at',
    )
    .in('status', ['pending', 'processing', 'error', 'skipped'])
    .order('updated_at', { ascending: false })
    .limit(200)
  // Table missing / RLS — treat as empty so EDI sync health still loads.
  if (error) return undefined
  const rows = (data ?? []) as Row[]
  let pending = 0
  let processing = 0
  let errorCount = 0
  let skipped = 0
  let latestError: string | undefined
  const recent: NonNullable<SyncStatus['miraStaging']>['recent'] = []
  for (const r of rows) {
    const st = s(r.status)
    const msg = os(r.error_message)
    // Legacy agents wrote parks/dupes as status=error — treat as skipped for the chip.
    const soft = st === 'skipped' || (st === 'error' && isTerminalMiraStagingMessage(msg))
    if (st === 'pending') pending += 1
    else if (st === 'processing') processing += 1
    else if (soft) skipped += 1
    else if (st === 'error') {
      errorCount += 1
      if (!latestError && msg) latestError = msg
    }
    if (recent.length < 40) {
      recent.push({
        id: s(r.id),
        kind: s(r.kind),
        contractNumber: s(r.contract_number),
        manufacturer: os(r.manufacturer),
        status: soft && st === 'error' ? 'skipped' : st,
        lineCount: Number(r.line_count ?? 0) || 0,
        sourceFilename: os(r.source_filename),
        errorMessage: msg,
        updatedAt: os(r.updated_at),
      })
    }
  }
  if (pending + processing + errorCount + skipped === 0) {
    return { pending: 0, processing: 0, error: 0, skipped: 0, recent: [] }
  }
  return { pending, processing, error: errorCount, skipped, latestError, recent }
}

async function loadSync(): Promise<SyncStatus> {
  const sb = requireSupabase()
  const [hb, pending, sched, miraStaging] = await Promise.all([
    sb.from('agent_heartbeats').select('agent,last_seen,status,message').eq('agent', 'vortex').maybeSingle(),
    sb.from('sync_requests').select('id', { count: 'exact', head: true }).in('status', ['REQUESTED', 'RUNNING']),
    sb.from('agent_schedule').select('*').eq('id', 1).maybeSingle(),
    loadMiraStagingHealth(),
  ])
  fail(hb.error)
  const h = hb.data as Row | null
  // A missing schedule table (migration 0004 not run) just disables the stale-data check.
  const sc = sched.error ? null : (sched.data as Row | null)
  const status = evaluateSync({
    heartbeat: h ? { lastSeen: iso(h.last_seen), status: s(h.status), message: os(h.message) } : null,
    schedule: sc
      ? {
          enabled: sc.enabled !== false,
          frequency: (s(sc.frequency) || 'every_30m') as SyncFrequency,
          lastRunAt: oiso(sc.last_run_at),
          killRequestedAt: oiso(sc.kill_requested_at),
          killRequestedBy: os(sc.kill_requested_by),
        }
      : null,
    pendingRequests: pending.count ?? 0,
  })
  return miraStaging ? { ...status, miraStaging } : status
}

export const supabaseSource: DataSource = {
  mode: 'SUPABASE',

  async load(since, _now, exceptionSince): Promise<RawData> {
    const sb = requireSupabase()
    const sinceIso = since.toISOString()
    const exceptionSinceIso = (exceptionSince ?? since).toISOString()
    const today = isoDay(new Date())
    const yearStart = isoDay(new Date(new Date().getFullYear(), 0, 1))
    // Never fetchAll on edi845_exceptions (600k+ rows): pull at most 1,000 HIGH/MEDIUM + 1,000 newest rows
    // ordered by received_at desc (indexed), plus exact KPI counts via RPC (migration 0011).
    const [emails, movements, stats, priorityRes, recentRes, countsRes, unloaded, comparison, rules, sync, expiryRes] = await Promise.all([
      fetchAll((a, b) => sb.from('email_items').select('*').gte('received_at', sinceIso).order('id').range(a, b)),
      fetchAll((a, b) => sb.from('email_movements').select('*').gte('moved_at', sinceIso).order('moved_at').range(a, b)),
      fetchAll((a, b) =>
        sb
          .from('edi845_daily_stats')
          .select('*')
          .gte('day', yearStart)
          .order('day')
          .order('manufacturer')
          .order('kind')
          .range(a, b),
      ),
      sb
        .from('edi845_exceptions')
        .select('*')
        .is('resolved_at', null)
        .in('severity', ['HIGH', 'MEDIUM'])
        .gte('received_at', exceptionSinceIso)
        .order('received_at', { ascending: false })
        .limit(1000),
      sb
        .from('edi845_exceptions')
        .select('*')
        .is('resolved_at', null)
        .gte('received_at', exceptionSinceIso)
        .order('received_at', { ascending: false })
        .limit(1000),
      sb.rpc('vektorrx_exception_counts', { p_since: exceptionSinceIso, p_today: today }),
      // Open worklist: always load all currently-missing contracts regardless of Today/Week/YTD so nothing vanishes at midnight.
      fetchAll((a, b) => sb.from('unloaded_contracts').select('*').order('contract_number').range(a, b)),
      fetchAll((a, b) => sb.from('edi_sap_comparison').select('*').gte('edi_received_at', sinceIso).order('id').range(a, b)),
      fetchAll((a, b) => sb.from('quiet_rules').select('*').order('created_at').range(a, b)),
      loadSync(),
      sb.rpc('vektorrx_expiry_summary').then((r) =>
        r.error && /vektorrx_expiry_summary|does not exist|schema cache/i.test(r.error.message)
          ? sb.from('contract_expiry_summary').select('kind,bucket,contracts,lines,updated_at')
          : r,
      ),
    ])
    // recentRes uses the existing received_at index; priorityRes/countsRes degrade gracefully before migration 0011.
    fail(recentRes.error)
    const byId = new Map<string, Row>()
    for (const r of (priorityRes.error ? [] : (priorityRes.data ?? [])) as Row[]) byId.set(s(r.id), r)
    for (const r of (recentRes.data ?? []) as Row[]) if (!byId.has(s(r.id))) byId.set(s(r.id), r)
    const exc = [...byId.values()].map(mapException).sort((x, y) => y.receivedAt.localeCompare(x.receivedAt))
    const rawCounts = !countsRes.error && countsRes.data && typeof countsRes.data === 'object' ? (countsRes.data as Row) : null
    const exceptionCounts = rawCounts
      ? { pricing: n(rawCounts.pricing), roster: n(rawCounts.roster), quieted: n(rawCounts.quieted) }
      : undefined
    const expiry = expiryRes.error ? undefined : buildExpirySummary((expiryRes.data ?? []) as Row[])
    return {
      emails: emails.map(mapEmail),
      emailMovements: movements.map(mapMovement),
      dailyStats: stats.map(mapStat),
      exceptions: exc,
      exceptionCounts,
      unloadedContracts: unloaded.map(mapUnloaded).sort((x, y) => y.detectedAt.localeCompare(x.detectedAt)),
      comparison: comparison.map(mapComparison).sort((x, y) => y.ediReceivedAt.localeCompare(x.ediReceivedAt)),
      quietRules: rules.map(mapRule).map((r) => ({ ...r, matchCount: exc.filter((l) => l.quietRuleId === r.id).length })),
      sync,
      expiry,
    }
  },

  async quiet(ids, draft) {
    const sb = requireSupabase()
    // quieted_by / quieted_at are stamped server-side by trigger from the caller's JWT (cannot be spoofed).
    for (const part of chunk(ids, 100)) {
      const { error } = await sb
        .from('edi845_exceptions')
        .update({ is_quieted: true, quiet_reason: draft.reason, quiet_expires_at: draft.expiresAt ?? null, quiet_rule_id: null })
        .in('id', part)
      fail(error)
    }
  },

  async unquiet(ids) {
    const sb = requireSupabase()
    for (const part of chunk(ids, 100)) {
      const { error } = await sb
        .from('edi845_exceptions')
        .update({ is_quieted: false, quiet_reason: null, quiet_expires_at: null, quiet_rule_id: null })
        .in('id', part)
      fail(error)
    }
  },

  async createRule(draft, actor) {
    const sb = requireSupabase()
    // General conditions (0028) are the primary shape; legacy fields are written too for the
    // one-click "also auto-quiet future" path so the server trigger ANDs both.
    const conditions = deriveConditions(draft)
    const { data, error } = await sb
      .from('quiet_rules')
      .insert({
        name: draft.name,
        reason_code: draft.reasonCode ?? null,
        category: draft.category ?? null,
        manufacturer: draft.manufacturer ?? null,
        ndc: draft.ndc ?? null,
        conditions,
        reason: draft.reason,
        expires_in_days: draft.expiresInDays ?? null,
        enabled: true,
        created_by: actor.email,
      })
      .select('*')
      .single()
    fail(error)
    const rule = mapRule(data as Row)
    // Back-apply to existing active lines. New lines are quieted by the DB trigger on insert.
    // The RPC evaluates arbitrary conditions server-side (migration 0028); fall back to the
    // legacy filtered update for fixed-field rules when the RPC is not deployed yet.
    const rpc = await sb.rpc('apply_quiet_rule', { p_rule_id: rule.id })
    if (!rpc.error) {
      return { rule, matched: typeof rpc.data === 'number' ? rpc.data : 0 }
    }
    let q = sb
      .from('edi845_exceptions')
      .update(
        {
          is_quieted: true,
          quiet_reason: draft.reason,
          quiet_rule_id: rule.id,
          quiet_expires_at: draft.expiresInDays ? new Date(Date.now() + draft.expiresInDays * 86_400_000).toISOString() : null,
        },
        { count: 'exact' },
      )
      .eq('is_quieted', false)
    if (draft.reasonCode) q = q.eq('reason_code', draft.reasonCode)
    if (draft.category) q = q.eq('category', draft.category)
    if (draft.manufacturer) q = q.eq('manufacturer', draft.manufacturer)
    if (draft.ndc) q = q.eq('ndc', draft.ndc)
    const res = await q
    fail(res.error)
    return { rule, matched: res.count ?? 0 }
  },

  async setRuleEnabled(id, enabled) {
    const { error } = await requireSupabase().from('quiet_rules').update({ enabled }).eq('id', id)
    fail(error)
  },

  async deleteRule(id) {
    const sb = requireSupabase()
    // Lines the rule quieted return to the active queue (FK would otherwise just null the rule id).
    const restore = await sb
      .from('edi845_exceptions')
      .update({ is_quieted: false, quiet_reason: null, quiet_expires_at: null, quiet_rule_id: null })
      .eq('quiet_rule_id', id)
    fail(restore.error)
    const { error } = await sb.from('quiet_rules').delete().eq('id', id)
    fail(error)
  },

  async listPriceConversionRules() {
    const { data, error } = await requireSupabase().from('price_conversion_rules').select('*').order('product_name').order('created_at')
    if (error && (error.code === 'PGRST205' || error.code === '42P01')) return null
    fail(error)
    return ((data ?? []) as Row[]).map(mapPriceConversion)
  },

  savePriceConversionRule(draft, actor, id) {
    return writePriceConversion(
      {
        product_name: draft.productName,
        strength_unit: draft.strengthUnit,
        contract_number: draft.contractNumber ?? null,
        tolerance: draft.tolerance,
        note: draft.note,
        ...(id ? {} : { created_by: actor.email }),
      },
      id,
    )
  },

  setPriceConversionRuleEnabled(id, enabled) {
    return writePriceConversion({ enabled }, id)
  },

  async deletePriceConversionRule(id) {
    const { data, error } = await requireSupabase().from('price_conversion_rules').delete().eq('id', id).select('id')
    fail(error)
    if (!data?.length) throw new Error('That rule was not deleted. It may already be gone, or your role cannot manage rules.')
  },

  async stage(contractNumber, action: StagingAction, _actor, reason?: string, manufacturer?: string, ignoreCategory?: IgnoreCategory) {
    const status: StagingStatus =
      action === 'STAGE_FOR_LOAD'
        ? 'STAGED'
        : action === 'HOLD'
          ? 'ON_HOLD'
          : action === 'REQUEST_INFO'
            ? 'INFO_REQUESTED'
            : action === 'IGNORE'
              ? 'IGNORED'
              : 'NOT_STAGED'
    const trimmed = reason?.trim() ?? ''
    // Reason is required for everything except Stage / Unstage (enforced again server-side by migration 0023).
    if (action !== 'STAGE_FOR_LOAD' && action !== 'UNSTAGE' && !trimmed) throw new Error('A reason is required for this action.')
    if (action === 'IGNORE' && !ignoreCategory) throw new Error('Choose why this contract is being ignored.')
    const patch: Record<string, unknown> = { staging_status: status }
    if (action === 'IGNORE') {
      patch.ignore_reason = trimmed
      patch.staging_reason = trimmed
      patch.ignore_category = ignoreCategory
    } else if (action === 'HOLD' || action === 'REQUEST_INFO' || action === 'REACTIVATE') {
      // REACTIVATE: the trigger captures staging_reason into the audit row, then clears it from the contract row.
      patch.staging_reason = trimmed
      patch.ignore_reason = null
      patch.ignore_category = null
    } else {
      patch.staging_reason = null
      patch.ignore_reason = null
      patch.ignore_category = null
    }
    let q = requireSupabase().from('unloaded_contracts').update(patch).eq('contract_number', contractNumber)
    // Same contract number under another manufacturer is a different row (migration 0024) — never update both.
    if (manufacturer) q = q.eq('manufacturer', manufacturer)
    const { error } = await q
    if (error && /staging_reason|unloaded_contract_audit/i.test(error.message)) {
      throw new Error('Staging audit trail needs migration 0023_contract_staging_audit.sql. Run it in the Supabase SQL Editor.')
    }
    if (error && /ignore_category/i.test(error.message)) {
      throw new Error('Ignore types need migration 0052_ignore_type_reopen_rules.sql. Run it in the Supabase SQL Editor.')
    }
    if (error && /ignore_reason|IGNORED/i.test(error.message)) {
      throw new Error('Ignoring contracts needs migration 0016_contract_ignore.sql. Run it in the Supabase SQL Editor.')
    }
    fail(error)
    // Cascade: quiet open price & roster exception lines for this contract in 1,000-row chunks via RPC
    // (migration 0025), so even a contract with tens of thousands of historical lines never hits the 8s timeout.
    if (action === 'IGNORE') {
      const sb = requireSupabase()
      for (let i = 0; i < 200; i += 1) {
        const { data, error: rpcError } = await sb.rpc('quiet_ignored_contract_exceptions', {
          p_contract: contractNumber,
          p_manufacturer: manufacturer ?? null,
          p_reason: trimmed,
        })
        if (rpcError) {
          if (/quiet_ignored_contract_exceptions|could not find|does not exist/i.test(rpcError.message)) break
          fail(rpcError)
        }
        if (Number(data ?? 0) < 1000) break
      }
    }
    // Reactivate releases the lines the ignore quieted (migration 0051); other quiets stay.
    if (action === 'REACTIVATE') {
      const sb = requireSupabase()
      for (let i = 0; i < 200; i += 1) {
        const { data, error: rpcError } = await sb.rpc('unquiet_reactivated_contract_exceptions', {
          p_contract: contractNumber,
          p_manufacturer: manufacturer ?? null,
        })
        if (rpcError) {
          if (/unquiet_reactivated_contract_exceptions|could not find|does not exist/i.test(rpcError.message)) break
          fail(rpcError)
        }
        if (Number(data ?? 0) < 1000) break
      }
    }
  },

  async listStagingAudit(contractNumber: string, manufacturer?: string) {
    const { data, error } = await requireSupabase()
      .from('unloaded_contract_audit')
      .select('contract_number,manufacturer,from_status,to_status,action,actor,reason,at')
      .eq('contract_number', contractNumber)
      .order('at', { ascending: false })
      .limit(500)
    if (error) {
      if (/unloaded_contract_audit|does not exist|schema cache/i.test(error.message)) {
        throw new Error('Staging audit trail needs migration 0023_contract_staging_audit.sql. Run it in the Supabase SQL Editor.')
      }
      fail(error)
      return []
    }
    // Rows written before migration 0024 have no manufacturer; keep them in this contract's history.
    return ((data ?? []) as Row[])
      .filter((r) => !manufacturer || !os(r.manufacturer) || os(r.manufacturer) === manufacturer)
      .map(
        (r): StagingAuditRecord => ({
          contractNumber: s(r.contract_number),
          fromStatus: (os(r.from_status) ?? undefined) as StagingAuditRecord['fromStatus'],
          toStatus: s(r.to_status) as StagingAuditRecord['toStatus'],
          action: s(r.action),
          actor: s(r.actor),
          at: iso(r.at),
          reason: os(r.reason),
        }),
      )
  },

  async sync(actor) {
    const sb = requireSupabase()
    // The Vortex agent polls sync_requests, pulls fresh 845 / SAP state, writes facts, then marks the request DONE.
    const { error } = await sb.from('sync_requests').insert({ requested_by: actor.email, status: 'REQUESTED' })
    fail(error)
    return loadSync()
  },

  async requestFull(actor) {
    const sb = requireSupabase()
    const now = new Date().toISOString()
    // The Vortex agent polls full_requested_at and runs a FULL pass once, then clears the flag (0015).
    const { error } = await sb
      .from('agent_schedule')
      .update({ full_requested_at: now, full_requested_by: actor.email })
      .eq('id', 1)
    if (error && /full_requested/.test(error.message)) {
      throw new Error('Run full now needs migration 0015_full_manual.sql. Run it in the Supabase SQL Editor.')
    }
    fail(error)
    return loadSync()
  },

  async requestRescan(actor) {
    const sb = requireSupabase()
    const now = new Date().toISOString()
    // The Vortex agent polls rescan_requested_at and runs a RESCAN once, then clears the flag (0060).
    const { error } = await sb
      .from('agent_schedule')
      .update({ rescan_requested_at: now, rescan_requested_by: actor.email })
      .eq('id', 1)
    if (error && /rescan_requested/.test(error.message)) {
      throw new Error('Rescan now needs migration 0060_rescan_manual.sql. Run it in the Supabase SQL Editor.')
    }
    fail(error)
    return loadSync()
  },

  async requestMiraRecheck(actor) {
    const sb = requireSupabase()
    const now = new Date().toISOString()
    const { error } = await sb
      .from('agent_schedule')
      .update({ mira_recheck_requested_at: now, mira_recheck_requested_by: actor.email })
      .eq('id', 1)
    if (error && /mira_recheck_requested/.test(error.message)) {
      throw new Error('Recheck now needs migration 0068_mira_manual_recheck_schedule.sql. Run it in the Supabase SQL Editor.')
    }
    fail(error)
    return loadSync()
  },

  async releaseSync(actor) {
    const sb = requireSupabase()
    const now = new Date().toISOString()
    const msg = `Released by ${actor.email}`
    // 1) Flag the running scan: the agent polls this and discards in-flight results (0007).
    const { error: killErr } = await sb
      .from('agent_schedule')
      .update({ kill_requested_at: now, kill_requested_by: actor.email })
      .eq('id', 1)
    // 2) Cancel queued / running manual requests so the queue unlocks immediately.
    const { error: reqErr } = await sb
      .from('sync_requests')
      .update({ status: 'FAILED', message: msg, completed_at: now })
      .in('status', ['REQUESTED', 'RUNNING'])
    if (killErr && /kill_requested/.test(killErr.message)) {
      throw new Error('Release job needs migration 0007_kill_requested.sql. Run it in the Supabase SQL Editor.')
    }
    fail(killErr)
    fail(reqErr)
    const status = await loadSync()
    return { ...status, message: msg }
  },

  async getSchedule() {
    const { data, error } = await requireSupabase().from('agent_schedule').select('*').eq('id', 1).maybeSingle()
    if (error) {
      throw new Error(
        /agent_schedule/.test(error.message)
          ? 'The schedule table is missing. Run migration 0004_sync_schedule_and_resolution.sql in the Supabase SQL Editor.'
          : error.message,
      )
    }
    return data ? mapSchedule(data as Row) : { ...DEFAULT_SCHEDULE }
  },

  async saveSchedule(schedule) {
    const { data, error } = await requireSupabase()
      .from('agent_schedule')
      .update({
        enabled: schedule.enabled,
        frequency: schedule.frequency,
        time_local: schedule.timeLocal,
        timezone: schedule.timezone,
        lookback_days: schedule.lookbackDays,
        full_enabled: schedule.fullEnabled,
        full_frequency: schedule.fullFrequency,
        full_time_local: schedule.fullTimeLocal,
        // Left out until migration 0005 has added the columns, so the other settings still save.
        ...(schedule.rescanReady === false
          ? {}
          : {
              rescan_enabled: schedule.rescanEnabled,
              rescan_frequency: schedule.rescanFrequency,
              rescan_time_local: schedule.rescanTimeLocal,
            }),
        ...(schedule.miraRecheckReady === false
          ? {}
          : {
              mira_recheck_enabled: schedule.miraRecheckEnabled,
              mira_recheck_hours: schedule.miraRecheckHours,
            }),
      })
      .eq('id', 1)
      .select('*')
      .single()
    if (error && /rescan_/.test(error.message)) {
      throw new Error('The rescan settings need migration 0005_rescan_schedule.sql. Run it in the Supabase SQL Editor, then save again.')
    }
    fail(error)
    return mapSchedule(data as Row)
  },

  async listReasonCounts(
    category: 'PRICING_845' | 'ROSTERING_845',
    since: Date,
  ): Promise<Record<string, number> | null> {
    const sb = requireSupabase()
    const { data, error } = await sb.rpc('vektorrx_reason_counts', {
      p_category: category,
      p_since: since.toISOString(),
    })
    if (error) {
      if (/vektorrx_reason_counts|schema cache|does not exist/i.test(error.message)) return null
      return null
    }
    const raw = (data ?? {}) as Record<string, unknown>
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(raw)) {
      const n = Number(v)
      if (Number.isFinite(n) && n > 0) out[k] = n
    }
    return out
  },

  async countUnloadedRosterLines(since: Date, contractNumbers: string[]): Promise<number> {
    if (contractNumbers.length === 0) return 0
    const sb = requireSupabase()
    const { count, error } = await sb
      .from('edi845_exceptions')
      .select('id', { count: 'exact', head: true })
      .is('resolved_at', null)
      .eq('is_quieted', false)
      .eq('category', 'ROSTERING_845')
      .eq('reason_code', 'CUSTOMER_NOT_ON_CONTRACT')
      .gte('received_at', since.toISOString())
      .in('contract_number', contractNumbers)
    fail(error)
    return count ?? 0
  },

  async listExceptions(req): Promise<{ rows: Edi845ExceptionLine[]; next: { receivedAt: string; id: string } | null }> {
    const sb = requireSupabase()
    let q = sb
      .from('edi845_exceptions')
      .select('*')
      .is('resolved_at', null)
      .gte('received_at', req.since.toISOString())
      .order('received_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(req.limit)
    if (req.view === 'QUIETED') q = q.eq('is_quieted', true)
    else if (req.view === 'CONTRACT_HEADER') {
      // category leads edi845_exceptions_open_unquieted_reason_idx. Without it Postgres
      // reads every open row in the window and can hit the statement timeout.
      q = q.in('category', ['ROSTERING_845', 'PRICING_845']).in('reason_code', ['ROSTER_CONTRACT_DATES', 'PRICE_CONTRACT_DATES'])
      if (!req.showQuieted) q = q.eq('is_quieted', false)
    } else if (req.view === 'UNMATCHED_IDS') {
      q = q.eq('category', 'ROSTERING_845').in('reason_code', [...UNMATCHED_REASON_CODES])
      if (!req.showQuieted) q = q.eq('is_quieted', false)
    } else if (req.view === 'ROSTERING_845') {
      q = q.eq('category', 'ROSTERING_845').not('reason_code', 'in', UNMATCHED_REASON_IN)
      if (!req.showQuieted) q = q.eq('is_quieted', false)
    } else {
      q = q.eq('category', req.view)
      if (!req.showQuieted) q = q.eq('is_quieted', false)
    }
    if (req.reasonCode) q = q.eq('reason_code', req.reasonCode)
    if (req.contractNumbers) {
      if (req.contractNumbers.length === 0) return { rows: [], next: null }
      q = q.in('contract_number', req.contractNumbers)
    }
    const term = req.query?.trim() ?? ''
    if (term) q = q.or(exceptionSearchFilter(term))
    if (req.cursor) {
      const at = `"${req.cursor.receivedAt}"`
      const id = `"${req.cursor.id.replace(/"/g, '')}"`
      q = q.or(`received_at.lt.${at},and(received_at.eq.${at},id.lt.${id})`)
    }
    const { data, error } = await q
    fail(error)
    const rows = ((data ?? []) as Row[]).map(mapException)
    const last = rows[rows.length - 1]
    return {
      rows,
      next: rows.length === req.limit && last ? { receivedAt: last.receivedAt, id: last.id } : null,
    }
  },

  async searchExceptions(query, since): Promise<Edi845ExceptionLine[]> {
    const term = query.trim()
    if (!term) return []
    const sb = requireSupabase()
    let q = sb
      .from('edi845_exceptions')
      .select('*')
      .is('resolved_at', null)
      .gte('received_at', since.toISOString())
      .order('received_at', { ascending: false })
      .limit(500)
    q = q.or(exceptionSearchFilter(term))
    const { data, error } = await q
    fail(error)
    return ((data ?? []) as Row[]).map(mapException)
  },

  async query(req: QueryRequest): Promise<QueryResult> {
    assertQueryTable(req.table)
    const sb = requireSupabase()
    const t0 = performance.now()
    let q = sb.from(req.table).select('*')
    for (const f of req.filters) {
      if (!f.column) continue
      switch (f.operator) {
        case 'eq':
          q = q.eq(f.column, f.value)
          break
        case 'neq':
          q = q.neq(f.column, f.value)
          break
        case 'ilike':
          q = q.ilike(f.column, `%${f.value}%`)
          break
        case 'gt':
          q = q.gt(f.column, f.value)
          break
        case 'gte':
          q = q.gte(f.column, f.value)
          break
        case 'lt':
          q = q.lt(f.column, f.value)
          break
        case 'lte':
          q = q.lte(f.column, f.value)
          break
        case 'is_null':
          q = q.is(f.column, null)
          break
        case 'not_null':
          q = q.not(f.column, 'is', null)
          break
      }
    }
    if (req.orderBy) q = q.order(req.orderBy, { ascending: req.ascending })
    const { data, error } = await q.limit(req.limit)
    fail(error)
    const rows = (data ?? []) as Row[]
    return {
      columns: rows.length ? Object.keys(rows[0]) : [],
      rows,
      rowCount: rows.length,
      elapsedMs: Math.round(performance.now() - t0),
      mode: 'SUPABASE',
    }
  },

  async liveEdiLookup(params: EdiLookupParams, actor): Promise<EdiLookupResult> {
    const sb = requireSupabase()
    const t0 = performance.now()
    const { data: inserted, error: insErr } = await sb
      .from('edi_lookup_requests')
      .insert({ requested_by: actor.email, params, status: 'REQUESTED' })
      .select('id')
      .single()
    if (insErr && /edi_lookup_requests|does not exist|schema cache/i.test(insErr.message)) {
      throw new Error('Live EDI 845 lookup needs migration 0017_live_edi_lookup.sql. Run it in the Supabase SQL Editor.')
    }
    fail(insErr)
    const id = s((inserted as Row).id)
    const deadline = Date.now() + 90_000
    let lastStatus = 'REQUESTED'
    while (Date.now() < deadline) {
      await new Promise((r) => window.setTimeout(r, 1500))
      const { data, error } = await sb
        .from('edi_lookup_requests')
        .select('status,row_count,results,error')
        .eq('id', id)
        .single()
      fail(error)
      const row = data as Row
      lastStatus = s(row.status)
      if (lastStatus === 'DONE') {
        const rows = (Array.isArray(row.results) ? row.results : []) as EdiLookupRow[]
        return { rows, rowCount: rows.length, elapsedMs: Math.round(performance.now() - t0) }
      }
      if (lastStatus === 'FAILED') {
        throw new Error(s(row.error) || 'Live EDI 845 lookup failed on the VPN agent')
      }
    }
    throw new Error(
      lastStatus === 'REQUESTED'
        ? 'Timed out waiting for the VPN agent to pick up the lookup (is agent.bat running on the VPN laptop?)'
        : 'Timed out waiting for Fabric to finish the lookup — try narrowing the search or date window',
    )
  },

  async listExpiryDetails(kind: ExpiryKind, bucket: ExpiryBucket): Promise<ExpiryDetailRow[]> {
    // Supabase caps a single response at 1,000 rows, so page through until the band is fully loaded.
    const PAGE = 1000
    const MAX_ROWS = 20000
    const all: Row[] = []
    for (let from = 0; from < MAX_ROWS; from += PAGE) {
      const { data, error } = await requireSupabase()
        .from('contract_expiry_details')
        .select('kind,bucket,contract_number,trade_org,trade_org_name,customer_account,customer_name,ndc,product_description,product_number,manufacturer,gpo_name,agreement_name,end_date,contract_end_date')
        .eq('kind', kind)
        .eq('bucket', bucket)
        .order('end_date', { ascending: true })
        .order('contract_number', { ascending: true })
        .order('trade_org', { ascending: true })
        .order('customer_account', { ascending: true })
        .order('ndc', { ascending: true })
        .order('product_number', { ascending: true })
        .range(from, from + PAGE - 1)
      if (error) {
        if (/contract_expiry_details|does not exist|schema cache/i.test(error.message)) {
          throw new Error('Expiry drill-down needs migrations 0019 through 0022 (contract_expiry_details). Run any missing ones in the Supabase SQL Editor.')
        }
        fail(error)
        return []
      }
      const batch = (data ?? []) as Row[]
      all.push(...batch)
      if (batch.length < PAGE) break
    }
    return all.map((r) => ({
      kind: kind as ExpiryKind,
      bucket,
      contractNumber: r.contract_number ? s(r.contract_number) : null,
      tradeOrg: r.trade_org ? s(r.trade_org) : null,
      tradeOrgName: r.trade_org_name ? s(r.trade_org_name) : null,
      customerAccount: r.customer_account ? s(r.customer_account) : null,
      customerName: r.customer_name ? s(r.customer_name) : null,
      ndc: r.ndc ? s(r.ndc) : null,
      productDescription: r.product_description ? s(r.product_description) : null,
      productNumber: r.product_number ? s(r.product_number) : null,
      manufacturer: r.manufacturer ? s(r.manufacturer) : null,
      gpoName: r.gpo_name ? s(r.gpo_name) : null,
      agreementName: r.agreement_name ? s(r.agreement_name) : null,
      endDate: r.end_date ? s(r.end_date) : null,
      contractEndDate: r.contract_end_date ? s(r.contract_end_date) : null,
    }))
  },

  async listQuietedExpiryContracts(): Promise<QuietedExpiryContract[]> {
    const { data, error } = await requireSupabase()
      .from('contract_expiry_quieted')
      .select('contract_number,reason,quieted_by,quieted_at')
      .order('quieted_at', { ascending: false })
    if (error) {
      if (/contract_expiry_quieted|does not exist|schema cache/i.test(error.message)) return []
      fail(error)
      return []
    }
    return ((data ?? []) as Row[]).map((r) => ({
      contractNumber: s(r.contract_number),
      reason: s(r.reason),
      quietedBy: s(r.quieted_by),
      quietedAt: iso(r.quieted_at),
    }))
  },

  async quietExpiryContract(contractNumber: string, reason: string, actor): Promise<QuietedExpiryContract> {
    const trimmed = contractNumber.trim()
    const cleanReason = reason.trim() || 'Not renewing'
    const { data, error } = await requireSupabase()
      .from('contract_expiry_quieted')
      .upsert(
        {
          contract_number: trimmed,
          reason: cleanReason,
          quieted_by: actor.email || actor.fullName,
          quieted_at: new Date().toISOString(),
        },
        { onConflict: 'contract_number' },
      )
      .select('contract_number,reason,quieted_by,quieted_at')
      .single()
    fail(error)
    const r = data as Row
    return {
      contractNumber: s(r.contract_number),
      reason: s(r.reason),
      quietedBy: s(r.quieted_by),
      quietedAt: iso(r.quieted_at),
    }
  },

  async unquietExpiryContract(contractNumber: string): Promise<void> {
    const { error } = await requireSupabase()
      .from('contract_expiry_quieted')
      .delete()
      .eq('contract_number', contractNumber.trim())
    fail(error)
  },

  async listQuietedExpiryRosterLines(): Promise<QuietedExpiryRosterLine[]> {
    const { data, error } = await requireSupabase()
      .from('contract_expiry_quieted_roster')
      .select('contract_number,customer_account,reason,quieted_by,quieted_at')
      .order('quieted_at', { ascending: false })
    if (error) {
      if (/contract_expiry_quieted_roster|does not exist|schema cache/i.test(error.message)) return []
      fail(error)
      return []
    }
    return ((data ?? []) as Row[]).map((r) => ({
      contractNumber: s(r.contract_number),
      customerAccount: s(r.customer_account),
      reason: s(r.reason),
      quietedBy: s(r.quieted_by),
      quietedAt: iso(r.quieted_at),
    }))
  },

  async quietExpiryRosterLine(contractNumber: string, customerAccount: string, reason: string, actor): Promise<QuietedExpiryRosterLine> {
    const cn = contractNumber.trim()
    const ca = customerAccount.trim()
    const cleanReason = reason.trim() || 'Not renewing'
    const { data, error } = await requireSupabase()
      .from('contract_expiry_quieted_roster')
      .upsert(
        {
          contract_number: cn,
          customer_account: ca,
          reason: cleanReason,
          quieted_by: actor.email || actor.fullName,
          quieted_at: new Date().toISOString(),
        },
        { onConflict: 'contract_number,customer_account' },
      )
      .select('contract_number,customer_account,reason,quieted_by,quieted_at')
      .single()
    fail(error)
    const r = data as Row
    return {
      contractNumber: s(r.contract_number),
      customerAccount: s(r.customer_account),
      reason: s(r.reason),
      quietedBy: s(r.quieted_by),
      quietedAt: iso(r.quieted_at),
    }
  },

  async unquietExpiryRosterLine(contractNumber: string, customerAccount: string): Promise<void> {
    const { error } = await requireSupabase()
      .from('contract_expiry_quieted_roster')
      .delete()
      .eq('contract_number', contractNumber.trim())
      .eq('customer_account', customerAccount.trim())
    fail(error)
  },

  async listUsers(): Promise<ManagedUser[]> {
    const { data, error } = await requireSupabase()
      .from('profiles')
      .select('id,email,full_name,role,is_active,created_at')
      .order('email')
    fail(error)
    return ((data ?? []) as Row[]).map((r) => ({
      id: s(r.id),
      email: s(r.email),
      fullName: s(r.full_name) || s(r.email),
      role: s(r.role) as AppRole,
      isActive: Boolean(r.is_active),
      createdAt: iso(r.created_at),
    }))
  },

  async updateUserAccess(id, patch) {
    const update: Record<string, unknown> = {}
    if (patch.role) update.role = patch.role
    if (patch.isActive !== undefined) update.is_active = patch.isActive
    const { error } = await requireSupabase().from('profiles').update(update).eq('id', id)
    fail(error)
  },

  async createUser(input: CreateUserInput, actor): Promise<CreatedUserResult> {
    if (actor.role !== 'admin') throw new Error('Only admins can create users.')
    const sb = requireSupabase()
    const { data, error } = await sb.functions.invoke('create-user', { body: input })
    if (error) {
      // FunctionsHttpError carries the function's JSON body on .context (a Response).
      let detail = error.message
      const ctx = (error as { context?: Response }).context
      if (ctx) {
        try {
          const body = (await ctx.clone().json()) as { error?: string; message?: string }
          detail = body.error ?? body.message ?? detail
        } catch {
          /* keep the transport message */
        }
      }
      if (/Failed to send a request to the Edge Function|404|not found/i.test(detail)) {
        throw new Error(
          'User creation service is not deployed yet. Run: supabase functions deploy create-user (see README > Admin user creation).',
        )
      }
      throw new Error(detail)
    }
    const payload = data as { user?: Row; temporaryPassword?: string; error?: string } | null
    if (!payload?.user) throw new Error(payload?.error ?? 'User creation failed.')
    const r = payload.user
    return {
      user: {
        id: s(r.id),
        email: s(r.email),
        fullName: s(r.full_name) || s(r.email),
        role: s(r.role) as AppRole,
        isActive: Boolean(r.is_active ?? true),
        createdAt: iso(r.created_at) || new Date().toISOString(),
      },
      temporaryPassword: payload.temporaryPassword,
    }
  },
}
