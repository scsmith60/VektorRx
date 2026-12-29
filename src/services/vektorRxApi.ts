/**
 * VektorRx service layer - the ONLY module UI components call for data.
 *
 * Source selection:
 *   - Supabase configured  -> Postgres via supabaseSource (RLS + audit triggers enforce security)
 *   - otherwise (dev/demo) -> mock data + localStorage via demoSource
 *
 * To plug in REST / GraphQL / SQL / SAP middleware, implement `DataSource` (see ./sources.ts)
 * and return it from `activeSource` below.
 */
import type {
  AppRole,
  AppUser,
  CreateUserInput,
  DashboardSnapshot,
  Edi845ExceptionLine,
  EdiLookupParams,
  EdiLookupResult,
  ExpiryBucket,
  ExpiryKind,
  ManagedUser,
  PriceConversionRuleDraft,
  QueryRequest,
  QueryResult,
  QuietDraft,
  QuietRule,
  QuietRuleDraft,
  IgnoreCategory,
  StagingAction,
  SyncSchedule,
  SyncStatus,
  Timeframe,
} from '../types'
import { isHm } from '../lib/schedule'
import { isSupabaseConfigured } from '../lib/supabase'
import { exceptionWindowStart, windowStart } from '../lib/dates'
import { normalizeQuiet } from '../lib/quiet'
import { normalizePriceConversion, priceConversionError } from '../lib/priceConversion'
import { buildEdiStats, buildEmailSummary, buildWeeklyHighlight, buildYtdHighlight } from './aggregate'
import { demoColumns, demoSource } from './demoSource'
import { supabaseSource } from './supabaseSource'
import type { DataSource, ExceptionPage, ExceptionPageRequest } from './sources'

export const activeSource: DataSource = isSupabaseConfigured ? supabaseSource : demoSource

export const dataMode = activeSource.mode

/** Loads and aggregates everything the dashboard needs for the chosen timeframe. */
export async function fetchDashboardSnapshot(timeframe: Timeframe): Promise<DashboardSnapshot> {
  const now = new Date()
  const since = windowStart(timeframe, now)
  const exceptionSince = exceptionWindowStart(timeframe, now)
  const raw = await activeSource.load(since, now, exceptionSince)
  const sinceMs = since.getTime()
  const exceptionSinceMs = exceptionSince.getTime()
  const exceptions = raw.exceptions
    .map((l) => normalizeQuiet(l, now))
    .filter((l) => new Date(l.receivedAt).getTime() >= exceptionSinceMs)
  return {
    timeframe,
    generatedAt: now.toISOString(),
    mode: activeSource.mode,
    sync: raw.sync,
    email: buildEmailSummary(raw.emails, timeframe, now),
    emailMovements: raw.emailMovements
      .filter((m) => new Date(m.movedAt).getTime() >= sinceMs)
      .sort((a, b) => a.movedAt.localeCompare(b.movedAt)),
    edi845: buildEdiStats(raw.dailyStats, timeframe, now),
    // Open worklist: show all contracts currently missing from SAP regardless of Today / This Week / YTD.
    unloadedContracts: raw.unloadedContracts,
    comparison: raw.comparison.filter((c) => new Date(c.ediReceivedAt).getTime() >= sinceMs),
    exceptions,
    exceptionCounts: raw.exceptionCounts,
    quietRules: raw.quietRules,
    expiry: raw.expiry,
    weekly: buildWeeklyHighlight(raw.dailyStats, now),
    ytd: buildYtdHighlight(raw.dailyStats, now),
  }
}

/** Quiet one or many exception lines (single or bulk). A reason is required. */
export async function quietExceptionLines(ids: string[], draft: QuietDraft, actor: AppUser): Promise<void> {
  if (!ids.length) return
  if (!draft.reason.trim()) throw new Error('A quiet reason is required.')
  await activeSource.quiet(ids, { ...draft, reason: draft.reason.trim() }, actor)
}

/** Restore quieted lines to the active queue. */
export async function unquietExceptionLines(ids: string[], actor: AppUser): Promise<void> {
  if (!ids.length) return
  await activeSource.unquiet(ids, actor)
}

export async function createQuietRule(draft: QuietRuleDraft, actor: AppUser): Promise<{ rule: QuietRule; matched: number }> {
  if (!draft.name.trim() || !draft.reason.trim()) throw new Error('Rule name and reason are required.')
  const hasConditions = (draft.conditions ?? []).some((c) => c.field && c.op)
  if (!hasConditions && !draft.reasonCode && !draft.category && !draft.manufacturer?.trim() && !draft.ndc?.trim()) {
    throw new Error('A rule needs at least one match condition.')
  }
  return activeSource.createRule(
    {
      ...draft,
      name: draft.name.trim(),
      reason: draft.reason.trim(),
      manufacturer: draft.manufacturer?.trim() || undefined,
      ndc: draft.ndc?.trim() || undefined,
    },
    actor,
  )
}

export const setQuietRuleEnabled = (id: string, enabled: boolean) => activeSource.setRuleEnabled(id, enabled)
export const deleteQuietRule = (id: string) => activeSource.deleteRule(id)

export const listPriceConversionRules = () => activeSource.listPriceConversionRules()
export async function savePriceConversionRule(draft: PriceConversionRuleDraft, actor: AppUser, id?: string) {
  const clean = normalizePriceConversion(draft)
  const problem = priceConversionError(clean)
  if (problem) throw new Error(problem)
  return activeSource.savePriceConversionRule(clean, actor, id)
}
export const setPriceConversionRuleEnabled = (id: string, enabled: boolean) => activeSource.setPriceConversionRuleEnabled(id, enabled)
export const deletePriceConversionRule = (id: string) => activeSource.deletePriceConversionRule(id)

/** Stage / hold / request info / ignore / reactivate a contract that is in the 845 feed but not posted in SAP. */
export const stageUnloadedContract = (
  contractNumber: string,
  action: StagingAction,
  actor: AppUser,
  reason?: string,
  manufacturer?: string,
  ignoreCategory?: IgnoreCategory,
) => activeSource.stage(contractNumber, action, actor, reason, manufacturer, ignoreCategory)

/** Full who/when/why history for one contract (migration 0023). */
export const listStagingAudit = (contractNumber: string, manufacturer?: string) => activeSource.listStagingAudit(contractNumber, manufacturer)

/** Ask the ingestion agent (Vortex) to pull fresh EDI 845 + SAP state now. */
export const syncEdiToSap = (actor: AppUser): Promise<SyncStatus> => activeSource.sync(actor)

/** Queue a one-off FULL pass (Jan 1 of last year). Admin-only. */
export const requestFull = (actor: AppUser): Promise<SyncStatus> => activeSource.requestFull(actor)
export const requestRescan = (actor: AppUser): Promise<SyncStatus> => activeSource.requestRescan(actor)
export const requestMiraRecheck = (actor: AppUser): Promise<SyncStatus> => activeSource.requestMiraRecheck(actor)

/** Kill the in-flight scan so the hung Fabric queries are discarded. Manager+. */
export const releaseSync = (actor: AppUser): Promise<SyncStatus> => activeSource.releaseSync(actor)

export const getSyncSchedule = (): Promise<SyncSchedule> => activeSource.getSchedule()

/** Manager+: save the agent refresh schedule (validated here; RLS enforces the role in Supabase). */
export async function saveSyncSchedule(schedule: SyncSchedule, actor: AppUser): Promise<SyncSchedule> {
  if (!isHm(schedule.timeLocal) || !isHm(schedule.fullTimeLocal) || !isHm(schedule.rescanTimeLocal)) throw new Error('Times must look like 02:00.')
  if (!Number.isFinite(schedule.lookbackDays) || schedule.lookbackDays < 7 || schedule.lookbackDays > 400) {
    throw new Error('Lookback must be between 7 and 400 days.')
  }
  return activeSource.saveSchedule(schedule, actor)
}

export const runQuery = (req: QueryRequest): Promise<QueryResult> => activeSource.query(req)

/** Search open 845 exceptions received in the current exception window. */
export function searchOpenExceptions(query: string, timeframe: Timeframe): Promise<Edi845ExceptionLine[]> {
  return activeSource.searchExceptions(query, exceptionWindowStart(timeframe))
}

export function listWorkbenchExceptions(
  timeframe: Timeframe,
  req: Omit<ExceptionPageRequest, 'since'>,
): Promise<ExceptionPage> {
  return activeSource.listExceptions({ ...req, since: exceptionWindowStart(timeframe) })
}
export function countWorkbenchUnloadedRosterLines(timeframe: Timeframe, contractNumbers: string[]): Promise<number> {
  return activeSource.countUnloadedRosterLines(exceptionWindowStart(timeframe), contractNumbers)
}
export function listWorkbenchReasonCounts(
  timeframe: Timeframe,
  category: 'PRICING_845' | 'ROSTERING_845',
): Promise<Record<string, number> | null> {
  return activeSource.listReasonCounts(category, exceptionWindowStart(timeframe))
}
export const runLiveEdiLookup = (params: EdiLookupParams, actor: AppUser): Promise<EdiLookupResult> =>
  activeSource.liveEdiLookup(params, actor)
export const listExpiryDetails = (kind: ExpiryKind, bucket: ExpiryBucket) =>
  activeSource.listExpiryDetails(kind, bucket)
export const listQuietedExpiryContracts = () => activeSource.listQuietedExpiryContracts()
export const quietExpiryContract = (contractNumber: string, reason: string, actor: AppUser) =>
  activeSource.quietExpiryContract(contractNumber, reason, actor)
export const unquietExpiryContract = (contractNumber: string) =>
  activeSource.unquietExpiryContract(contractNumber)
export const listQuietedExpiryRosterLines = () => activeSource.listQuietedExpiryRosterLines()
export const quietExpiryRosterLine = (contractNumber: string, customerAccount: string, reason: string, actor: AppUser) =>
  activeSource.quietExpiryRosterLine(contractNumber, customerAccount, reason, actor)
export const unquietExpiryRosterLine = (contractNumber: string, customerAccount: string) =>
  activeSource.unquietExpiryRosterLine(contractNumber, customerAccount)
export const listManagedUsers = (): Promise<ManagedUser[]> => activeSource.listUsers()
export const updateUserAccess = (id: string, patch: { role?: AppRole; isActive?: boolean }) =>
  activeSource.updateUserAccess(id, patch)

/** Column catalogue for the Query Center filter pickers (schema is identical in demo and Supabase). */
export const queryColumns = demoColumns

/** Admin-only: create a new VektorRx user (Supabase: via create-user Edge Function). */
export async function createManagedUser(input: CreateUserInput, actor: AppUser) {
  if (actor.role !== 'admin') throw new Error('Only admins can create users.')
  const email = input.email.trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.')
  if (!input.fullName.trim()) throw new Error('Full name is required.')
  if (input.password && input.password.length < 8) throw new Error('Password must be at least 8 characters.')
  return activeSource.createUser({ ...input, email, fullName: input.fullName.trim() }, actor)
}
