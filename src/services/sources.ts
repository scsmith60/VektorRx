import type {
  AppRole,
  AppUser,
  CreateUserInput,
  CreatedUserResult,
  Edi845DailyStat,
  Edi845ExceptionLine,
  EdiLookupParams,
  EdiLookupResult,
  EdiVsSapComparisonRow,
  EmailItem,
  EmailMovement,
  ExpiryBucket,
  ExpiryDetailRow,
  ExpiryKind,
  ExpirySummary,
  ManagedUser,
  ExceptionCode,
  PriceConversionRule,
  PriceConversionRuleDraft,
  QueryRequest,
  QueryResult,
  QuietDraft,
  QuietedExpiryContract,
  QuietedExpiryRosterLine,
  QuietRule,
  QuietRuleDraft,
  IgnoreCategory,
  StagingAction,
  StagingAuditRecord,
  SyncSchedule,
  SyncStatus,
  UnloadedContractRecord,
} from '../types'

/** Everything a source must hand back before aggregation. */
export interface RawData {
  emails: EmailItem[]
  emailMovements: EmailMovement[]
  dailyStats: Edi845DailyStat[]
  exceptions: Edi845ExceptionLine[]
  unloadedContracts: UnloadedContractRecord[]
  comparison: EdiVsSapComparisonRow[]
  exceptionCounts?: { pricing: number; roster: number; quieted: number }
  quietRules: QuietRule[]
  sync: SyncStatus
  expiry?: ExpirySummary
}

export interface ExceptionPageRequest {
  since: Date
  view: 'CONTRACT_HEADER' | 'PRICING_845' | 'ROSTERING_845' | 'UNMATCHED_IDS' | 'QUIETED'
  query?: string
  reasonCode?: ExceptionCode
  /** When set, only lines whose contract number is in this list (roster: contract not loaded). */
  contractNumbers?: string[]
  showQuieted?: boolean
  cursor?: { receivedAt: string; id: string }
  limit: number
}

export interface ExceptionPage {
  rows: Edi845ExceptionLine[]
  next: { receivedAt: string; id: string } | null
}

/**
 * Contract implemented by the Supabase source (production) and the in-browser demo source.
 * Wire a different backend (REST/GraphQL/SAP middleware) by implementing this interface.
 */
export interface DataSource {
  mode: 'SUPABASE' | 'DEMO'
  load(since: Date, now: Date, exceptionSince?: Date): Promise<RawData>
  /** Open exception rows received since `since`, looked up in the database rather than the loaded page. */
  searchExceptions(query: string, since: Date): Promise<Edi845ExceptionLine[]>
  /** One page of the workbench queue. `next` is the cursor for the following page. */
  listExceptions(req: ExceptionPageRequest): Promise<ExceptionPage>
  /** Open (non-quieted) exception totals grouped by reason_code for the active timeframe. Null when RPC not installed yet. */
  listReasonCounts(category: 'PRICING_845' | 'ROSTERING_845', since: Date): Promise<Record<string, number> | null>
  /** Open customer-not-on-contract rows whose contract is still on Contracts Not Loaded. */
  countUnloadedRosterLines(since: Date, contractNumbers: string[]): Promise<number>
  quiet(ids: string[], draft: QuietDraft, actor: AppUser): Promise<void>
  unquiet(ids: string[], actor: AppUser): Promise<void>
  createRule(draft: QuietRuleDraft, actor: AppUser): Promise<{ rule: QuietRule; matched: number }>
  setRuleEnabled(id: string, enabled: boolean): Promise<void>
  deleteRule(id: string): Promise<void>
  /** Null when migration 0082 is not installed yet. */
  listPriceConversionRules(): Promise<PriceConversionRule[] | null>
  /** Creates a rule, or updates the one with this id. */
  savePriceConversionRule(draft: PriceConversionRuleDraft, actor: AppUser, id?: string): Promise<PriceConversionRule>
  setPriceConversionRuleEnabled(id: string, enabled: boolean): Promise<PriceConversionRule>
  deletePriceConversionRule(id: string): Promise<void>
  /** Keyed by manufacturer + contract number (migration 0024): same number, different manufacturer = different row. */
  stage(contractNumber: string, action: StagingAction, actor: AppUser, reason?: string, manufacturer?: string, ignoreCategory?: IgnoreCategory): Promise<void>
  /** Full who/when/why history for one contract's staging changes (migration 0023). */
  listStagingAudit(contractNumber: string, manufacturer?: string): Promise<StagingAuditRecord[]>
  sync(actor: AppUser): Promise<SyncStatus>
  /** Kill a hung sync / scheduled scan so the agent discards it. Manager+. */
  releaseSync(actor: AppUser): Promise<SyncStatus>
  /** Queue a one-off FULL pass (Jan 1 of last year). Admin-only. */
  requestFull(actor: AppUser): Promise<SyncStatus>
  requestRescan(actor: AppUser): Promise<SyncStatus>
  requestMiraRecheck(actor: AppUser): Promise<SyncStatus>
  /** The agent refresh schedule shown in the Command Center (Schedule tab). */
  getSchedule(): Promise<SyncSchedule>
  /** Manager+. The agent picks the change up on its next poll. */
  saveSchedule(schedule: SyncSchedule, actor: AppUser): Promise<SyncSchedule>
  query(req: QueryRequest): Promise<QueryResult>
  /** Live search across ALL EDI 845 lines (including clean/loaded) via the VPN agent (migration 0017). */
  liveEdiLookup(params: EdiLookupParams, actor: AppUser): Promise<EdiLookupResult>
  /** Detail rows behind an Expiring tile box (migration 0019). */
  listExpiryDetails(kind: ExpiryKind, bucket: ExpiryBucket): Promise<ExpiryDetailRow[]>
  /** Contracts quieted from the Expiring / Expired drill-down (not renewing). */
  listQuietedExpiryContracts(): Promise<QuietedExpiryContract[]>
  quietExpiryContract(contractNumber: string, reason: string, actor: AppUser): Promise<QuietedExpiryContract>
  unquietExpiryContract(contractNumber: string): Promise<void>
  /** Individual roster lines (contract + customer) quieted from the Roster expiry drill-down. */
  listQuietedExpiryRosterLines(): Promise<QuietedExpiryRosterLine[]>
  quietExpiryRosterLine(contractNumber: string, customerAccount: string, reason: string, actor: AppUser): Promise<QuietedExpiryRosterLine>
  unquietExpiryRosterLine(contractNumber: string, customerAccount: string): Promise<void>
  listUsers(): Promise<ManagedUser[]>
  updateUserAccess(id: string, patch: { role?: AppRole; isActive?: boolean }): Promise<void>
  /** Admin-only. In Supabase mode this runs server-side via the create-user Edge Function. */
  createUser(input: CreateUserInput, actor: AppUser): Promise<CreatedUserResult>
}

/** Tables exposed in the Query Center (allow-list; RLS still decides what rows come back). */
export const QUERY_TABLES = [
  'edi845_exceptions',
  'edi_sap_comparison',
  'unloaded_contracts',
  'edi845_daily_stats',
  'email_items',
  'quiet_rules',
  'exception_audit',
  'unloaded_contract_audit',
  'agent_heartbeats',
] as const

export type QueryTable = (typeof QUERY_TABLES)[number]

export function assertQueryTable(t: string): asserts t is QueryTable {
  if (!(QUERY_TABLES as readonly string[]).includes(t)) throw new Error(`Table "${t}" is not queryable.`)
}

export const QUERY_LIMITS = [50, 100, 250, 500, 1000] as const
