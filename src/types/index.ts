/**
 * VektorRx domain model.
 *
 * IMPORTANT - EDI roles:
 *  - EDI 845 is the INCOMING feed for BOTH contract pricing AND rostering
 *    (eligible customer/member lists, DEA/HIN mappings, customer-level effective/expiration
 *    dates, item/NDC pricing and wholesale/contract cost basis).
 *  - EDI 844 is OUTGOING chargeback/claim context only. It is never used as a roster feed.
 */

export type Timeframe = 'TODAY' | 'WEEK' | 'YTD'

export type AppRole = 'admin' | 'manager' | 'analyst' | 'viewer'

export interface AppUser {
  id: string
  email: string
  fullName: string
  role: AppRole
}

export type IngestSource = 'vortex' | 'traceplus' | 'manual' | 'mock'

/* ------------------------------------------------------------------ */
/* Inbox / email                                                       */
/* ------------------------------------------------------------------ */

export type EmailCategory =
  | 'EDI_845_DROP'
  | 'CONTRACT_AMENDMENT'
  | 'ROSTER_REQUEST'
  | 'PRICING_INQUIRY'
  | 'PORTAL_NOTICE'

export type EmailStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED'

export interface EmailItem {
  id: string
  receivedAt: string
  subject: string
  fromAddress: string
  category: EmailCategory
  status: EmailStatus
  resolvedAt?: string
  assignedTo?: string
  contractNumber?: string
  /** Mailbox folder the message physically sits in right now (Graph parentFolder displayName). */
  currentFolder: string
  /** First time the message was seen outside the Inbox (any filed folder). */
  archivedAt?: string
  /** When the message last changed folders (drives "time in current folder"). */
  lastFolderChangeAt?: string
}

/** One folder change from the Graph delta feed — the received -> archived trail. */
export interface EmailMovement {
  messageId: string
  fromFolder?: string
  toFolder: string
  movedAt: string
}

export interface EmailAgingBucket {
  label: '< 4h' | '4-24h' | '1-3d' | '> 3d'
  count: number
  /** True when the bucket is past the 24h SLA. */
  breachesSla: boolean
}

export interface EmailSummaryMetric {
  received: number
  resolved: number
  open: number
  inProgress: number
  resolutionRate: number
  slaHours: number
  slaBreaches: number
  aging: EmailAgingBucket[]
  byCategory: { category: EmailCategory; received: number; resolved: number }[]
  /** Open + in-progress items inside the window, oldest first (drill-down). */
  openItems: EmailItem[]
  /* Folder lifecycle (Graph delta feed) */
  /** Open items sitting outside the Inbox, grouped by folder — hidden work. */
  stuckByFolder: { folder: string; count: number }[]
  /** Avg received -> left-Inbox for items filed out of Inbox (null when none). */
  avgReceivedToArchivedHours: number | null
  /** Resolved but still in the Inbox folder — folder hygiene. */
  resolvedUnarchived: number
  /** Avg received -> resolved ("left the Inbox") in hours (null when none resolved). */
  avgTimeToResolveHours: number | null
  /** Avg hours an item spends sitting in its current folder before the next move. */
  avgTimeInFolderHours: number | null
}

/* ------------------------------------------------------------------ */
/* EDI 845 load stats                                                  */
/* ------------------------------------------------------------------ */

export interface Edi845LineStats {
  received: number
  loaded: number
  failed: number
  pending: number
  /** Loaded without any human touch. */
  autoLoaded: number
  /** loaded / received (0..1). */
  loadRate: number
}

export interface Edi845LoadStats {
  pricingLines: Edi845LineStats
  rosterLines: Edi845LineStats
  totalReceived: number
  totalLoaded: number
  totalFailed: number
  totalPending: number
  loadRate: number
  autoLoadRate: number
}

/* ------------------------------------------------------------------ */
/* Contracts not loaded                                                */
/* ------------------------------------------------------------------ */

export type ContractSource = 'EDI_845' | 'EMAIL' | 'PORTAL' | 'MIRA'
export type SapPostingStatus = 'MISSING' | 'UNPOSTED' | 'PARTIAL'
export type StagingStatus = 'NOT_STAGED' | 'STAGED' | 'ON_HOLD' | 'INFO_REQUESTED' | 'IGNORED'
export type StagingAction = 'STAGE_FOR_LOAD' | 'UNSTAGE' | 'HOLD' | 'REQUEST_INFO' | 'IGNORE' | 'REACTIVATE'
/**
 * Why a contract was ignored (migration 0052). It decides what can bring the contract back:
 * GPO / OTHER: only SAP loading it or Reactivate. PRODUCT: also SAP carrying a product on it.
 * CUSTOMER: also SAP having one of its customers.
 */
export type IgnoreCategory = 'GPO' | 'PRODUCT' | 'CUSTOMER' | 'MFG_RETRACTED' | 'OTHER'

export interface UnloadedContractRecord {
  contractNumber: string
  manufacturer: string
  gpo: string
  effectiveDate: string
  expirationDate: string
  lineCount: number
  pricingLineCount: number
  rosterLineCount: number
  source: ContractSource
  detectedAt: string
  sapStatus: SapPostingStatus
  stagingStatus: StagingStatus
  stagedBy?: string
  stagedAt?: string
  ignoreReason?: string
  /** Why it was ignored (migration 0052). Null on ignores made before the type existed (treated as GPO). */
  ignoreCategory?: IgnoreCategory | null
  /** Current reason for ON_HOLD / INFO_REQUESTED / IGNORED (migration 0023). */
  stagingReason?: string
  ignoredLineCount?: number
  suggestedAction: string
}

/** One immutable audit row for a staging change (migration 0023). Stage is audited with no reason. */
export interface StagingAuditRecord {
  contractNumber: string
  fromStatus?: StagingStatus
  toStatus: StagingStatus
  action: StagingAction | string
  actor: string
  at: string
  reason?: string
}

/* ------------------------------------------------------------------ */
/* EDI 845 vs SAP reconciliation                                       */
/* ------------------------------------------------------------------ */

export type ComparisonKind = 'PRICING' | 'ROSTER'

export type ComparisonIssue =
  | 'PRICE_DELTA'
  | 'UOM_MISMATCH'
  | 'DATE_OVERLAP'
  | 'MISSING_DEA_HIN'
  | 'MISSING_IN_SAP'
  | 'ROSTER_STATUS_DIFF'

export type RosterStatus = 'ACTIVE' | 'ADD' | 'DROP' | 'NONE'

export interface EdiVsSapComparisonRow {
  id: string
  kind: ComparisonKind
  contractNumber: string
  manufacturer: string
  gpo: string
  ndc?: string
  itemDescription?: string
  deaNumber?: string
  hin?: string
  customerName?: string
  ediReceivedAt: string

  ediPrice?: number
  sapPrice?: number
  priceDelta?: number
  priceDeltaPct?: number
  ediUom?: string
  sapUom?: string

  ediEffective: string
  ediExpiration: string
  sapEffective?: string
  sapExpiration?: string

  ediRosterStatus?: RosterStatus
  sapRosterStatus?: RosterStatus
  sapConditionStatus: 'ACTIVE' | 'INACTIVE' | 'NOT_FOUND' | 'BLOCKED'

  issues: ComparisonIssue[]
}

/* ------------------------------------------------------------------ */
/* EDI 845 exception workbench                                         */
/* ------------------------------------------------------------------ */

export type ExceptionCategory = 'PRICING_845' | 'ROSTERING_845'

export type PricingExceptionCode =
  | 'PRICE_VARIANCE'
  | 'INVALID_NDC'
  | 'UOM_MISMATCH'
  | 'FUTURE_EFFECTIVE'
  | 'EXPIRED_EFFECTIVE'
  | 'DUPLICATE_LINE'
  /** SAP/Vistex recon: NDC is on the 845 but not on the chargeback contract. */
  | 'PRODUCT_NOT_ON_CONTRACT'
  /** SAP/Vistex recon: product effective/expiration dates differ from SAP. */
  | 'PRODUCT_DATE_MISMATCH'
  /** SAP status 40 (discontinued) but still loaded on Vistex with ProductValidTo > today. */
  | 'DISCONTINUED_STILL_LOADED'
  /** Contract control # not present in Vistex chargeback (EDI or MIRA manual). */
  | 'CONTRACT_NOT_LOADED'
  /** SAP/Vistex recon: group contract dates differ from SAP. */
  | 'PRICE_CONTRACT_DATES'

export type RosterExceptionCode =
  | 'UNMATCHED_DEA'
  | 'UNMATCHED_HIN'
  /** Non-HIN/DEA/PI party type (91/SL/...) that resolves to no customer - incorrect licensure sent. */
  | 'UNMATCHED_PARTY_TYPE'
  /** Party type PI — code not found on dim_Customer.[340Bid]. */
  | 'UNMATCHED_340B_ID'
  | 'INACTIVE_CUSTOMER'
  | 'ROSTER_DATE_CONFLICT'
  | 'MEMBER_DROPPED'
  | 'MEMBER_ADDED'
  /** SAP/Vistex recon: customer exists in SAP but is not on the chargeback contract. */
  | 'CUSTOMER_NOT_ON_CONTRACT'
  /** SAP/Vistex recon: group contract dates differ from SAP. */
  | 'ROSTER_CONTRACT_DATES'
  /** Matched in SAP while Vistex GPO unknown — may scrub after Apexus/HRSA/PHS load. */
  | 'UNKNOWN_GPO_AFFILIATION'
  /** Closed ('*') SAP account that is still an active member of the chargeback contract. */
  | 'INACTIVE_ON_CONTRACT'

export type ExceptionCode = PricingExceptionCode | RosterExceptionCode
export type Severity = 'HIGH' | 'MEDIUM' | 'LOW'

/** Fields a quiet-rule condition can test. Each maps to a column on edi845_exceptions (and Edi845ExceptionLine). */
export type RuleField =
  | 'category'
  | 'reason_code'
  | 'severity'
  | 'contract_number'
  | 'manufacturer'
  | 'gpo'
  | 'ndc'
  | 'item_description'
  | 'customer_name'
  | 'customer_account'
  | 'dea_number'
  | 'hin'
  | 'id_340b'
  | 'uom'
  | 'batch_id'

export type RuleOp = 'eq' | 'ne' | 'contains' | 'not_contains' | 'starts_with' | 'ends_with' | 'is_empty' | 'not_empty'

export interface QuietRuleCondition {
  field: RuleField
  op: RuleOp
  /** Unused for is_empty / not_empty. */
  value?: string
}

export interface Edi845ExceptionLine {
  id: string
  category: ExceptionCategory
  reasonCode: ExceptionCode
  reasonLabel: string
  severity: Severity
  contractNumber: string
  manufacturer: string
  gpo: string
  /** 845 interchange / batch control number. */
  batchId: string
  receivedAt: string
  effectiveDate: string
  expirationDate: string
  /** SAP / Vistex date compared with the incoming effective date. */
  sapEffectiveDate?: string
  /** SAP / Vistex date compared with the incoming expiration date. */
  sapExpirationDate?: string
  /** Which pair was compared: contract, customer, or product. */
  dateScope?: 'contract' | 'customer' | 'product'

  // pricing context
  ndc?: string
  itemDescription?: string
  /** SAP chargeback contract product number (when the contract row exists). */
  sapProductNumber?: string
  ediPrice?: number
  sapPrice?: number
  uom?: string

  // roster context
  deaNumber?: string
  hin?: string
  /** 340B ID (EDI PI / Mira id_340b). */
  id340b?: string
  customerName?: string
  customerAccount?: string
  /** Vistex trade org # (leading zeros trimmed). Roster lines only. */
  tradeOrg?: string

  /** Party name matches a SAP customer but the HIN / DEA number does not (wrong-licensee suspect). */
  fuzzyMatch?: boolean
  /** e.g. NAME_MATCH | ADDRESS_MATCH | NAME_AND_ADDRESS_MATCH. */
  fuzzyMatchReason?: string
  /** SAP customer name the party name matched (number differs). */
  fuzzySapName?: string

  /** vortex = EDI 845 agent; mira = digitized manual file. */
  sourceAgent?: 'vortex' | 'mira' | 'traceplus' | 'manual'

  // quiet state (TracePulse-style)
  isQuieted: boolean
  quietReason?: string
  quietedBy?: string
  quietedAt?: string
  /** After this timestamp the quiet lapses and the line returns to the active queue. */
  quietExpiresAt?: string
  quietRuleId?: string
}

export interface QuietRule {
  id: string
  name: string
  /** Legacy single-field criteria (still enforced AND-style, for older rules). New rules prefer `conditions`. */
  reasonCode?: ExceptionCode
  category?: ExceptionCategory
  manufacturer?: string
  ndc?: string
  /** General conditions (migration 0028). A rule needs at least one criterion across both shapes. All must match. */
  conditions?: QuietRuleCondition[]
  reason: string
  /** Days the quiet remains in force once applied; undefined = until restored. */
  expiresInDays?: number
  enabled: boolean
  createdBy: string
  createdAt: string
  matchCount: number
}

export interface QuietDraft {
  reason: string
  expiresAt?: string
}

export interface QuietRuleDraft {
  name: string
  reasonCode?: ExceptionCode
  category?: ExceptionCategory
  manufacturer?: string
  ndc?: string
  conditions?: QuietRuleCondition[]
  reason: string
  expiresInDays?: number
}

/** Fields of a price conversion rule that a manager edits (migration 0082). */
export interface PriceConversionRuleDraft {
  /** Matches the start of a word in the SAP product description. */
  productName: string
  /** The EDI price is divided by the number before this unit, e.g. 2000 in "2000 IU". */
  strengthUnit: string
  /** undefined = every contract. */
  contractNumber?: string
  /** Largest allowed difference in dollars after conversion. */
  tolerance: number
  note: string
}

export interface PriceConversionRule extends PriceConversionRuleDraft {
  id: string
  enabled: boolean
  createdBy: string
  createdAt: string
  /** Set by the sync agent once existing open lines were rechecked. */
  recheckedAt?: string
  recheckNote?: string
}

/* ------------------------------------------------------------------ */
/* Highlights                                                          */
/* ------------------------------------------------------------------ */

export interface SeriesPoint {
  /** Display label (day name, date, or month). */
  label: string
  /** ISO start of the bucket. */
  key: string
  pricingReceived: number
  pricingLoaded: number
  rosterReceived: number
  rosterLoaded: number
  received: number
  loaded: number
  failed: number
  autoLoaded: number
  /** failed / received (0..1) - exception rate for the trend line. */
  exceptionRate: number
}

export interface ManufacturerVolume {
  manufacturer: string
  gpo: string
  lines: number
  loaded: number
  loadRate: number
}

export interface HighlightCallout {
  tone: 'win' | 'bottleneck'
  title: string
  detail: string
}

export interface PeriodHighlight {
  period: 'WEEKLY' | 'YTD'
  title: string
  rangeLabel: string
  granularity: 'DAY' | 'WEEK' | 'MONTH'
  series: SeriesPoint[]
  totalReceived: number
  totalLoaded: number
  loadRate: number
  autoLoadRate: number
  peakLabel: string
  peakLoaded: number
  /** Percentage-point change in exception rate: second half vs first half of the period. */
  exceptionReductionPct: number
  /** Human label for the comparison baseline, e.g. "vs. last week". */
  exceptionReductionBasis: string
  topManufacturers: ManufacturerVolume[]
  callouts: HighlightCallout[]
}

/* ------------------------------------------------------------------ */
/* Snapshot & sync                                                     */
/* ------------------------------------------------------------------ */

/**
 * LIVE    agent heartbeat is fresh and the last scheduled refresh is on time
 * SYNCING agent is refreshing right now
 * STALE   agent is alive but data is older than the schedule says it should be
 * OFFLINE no heartbeat from the EDI agent (laptop off / agent stopped / VPN down)
 * ERROR   the agent reported a failed refresh
 */
export type SyncState = 'LIVE' | 'SYNCING' | 'STALE' | 'OFFLINE' | 'ERROR' | 'DEMO'

/** One row from mira_staging_batches for Manual staging visibility. */
export interface MiraStagingBatchRow {
  id: string
  kind: string
  contractNumber: string
  manufacturer?: string
  status: string
  lineCount: number
  sourceFilename?: string
  errorMessage?: string
  updatedAt?: string
}

/** MIRA manual staging inbox on Supabase (agent polls → exceptions / archive). */
export interface MiraStagingHealth {
  pending: number
  processing: number
  error: number
  /** Soft dumps (dupe / already-unloaded) — not counted as staging failed. */
  skipped: number
  /** Newest real error_message among error batches, if any. */
  latestError?: string
  /** Recent pending / processing / error / skipped for Admin visibility. */
  recent: MiraStagingBatchRow[]
}

export interface SyncStatus {
  state: SyncState
  /** When data was last refreshed successfully. */
  lastSyncAt?: string
  /** When the EDI agent last reported in (can be newer than lastSyncAt). */
  lastHeartbeatAt?: string
  source: IngestSource
  message?: string
  /** Manual email loads waiting in / failing in mira_staging_batches. */
  miraStaging?: MiraStagingHealth
}

/** How often the Vortex agent refreshes EDI 845 data. Set in the Command Center, read by the agent. */
export type SyncFrequency = 'every_15m' | 'every_30m' | 'hourly' | 'every_2h' | 'every_4h' | 'every_6h' | 'every_12h' | 'daily' | 'weekdays'

export interface SyncSchedule {
  enabled: boolean
  frequency: SyncFrequency
  /** "HH:mm" - run time for daily / weekdays, anchor for interval frequencies. */
  timeLocal: string
  timezone: string
  /** Days covered by each scheduled (rolling) refresh. */
  lookbackDays: number
  /** Full pass (back to Jan 1 of last year) - nightly or weekly. */
  fullEnabled: boolean
  fullFrequency: 'nightly' | 'weekly'
  fullTimeLocal: string
  /**
   * Rescan of exceptions that were only waiting for SAP master data: when a product / customer shows up in SAP,
   * lines that were "unknown NDC" / "unmatched customer" are re-checked against contracts. Same time zone as above.
   */
  rescanEnabled: boolean
  rescanFrequency: SyncFrequency
  rescanTimeLocal: string
  /** Periodic recheck of open, non-quieted MIRA manual pricing exceptions against Vistex (migration 0068). */
  miraRecheckEnabled: boolean
  miraRecheckHours: number
  /** Written by the agent. */
  lastRunAt?: string
  lastRunMode?: string
  lastRunMessage?: string
  lastRescanAt?: string
  lastRescanMessage?: string
  /** Set by "Run full now"; cleared by the agent after it runs the FULL pass (migration 0015). */
  fullRequestedAt?: string
  fullRequestedBy?: string
  /** False when the database has no rescan columns yet (migration 0005 not run) - the agent will not rescan. */
  rescanReady?: boolean
  /** False when the database has no MIRA recheck columns yet (migration 0068 not run). */
  miraRecheckReady?: boolean
  updatedBy?: string
  updatedAt?: string
}

export type ExpiryBucket = -30 | 30 | 60 | 90

/** SAP chargeback agreements ending in a band (-30 = expired 1–30d ago; 30/60/90 = upcoming). */
export interface ExpiryWindow {
  days: ExpiryBucket
  contracts: number
  lines: number
}

/** Overview "Expiring" tile: unique contracts, 7xxxxx trade orgs, price lines, and roster lines. */
export interface ExpirySummary {
  pricing: ExpiryWindow[]
  roster: ExpiryWindow[]
  contracts?: ExpiryWindow[]
  tradeOrgs?: ExpiryWindow[]
  /** When the agent last counted them. */
  updatedAt?: string
}

export type ExpiryKind = 'PRICING' | 'ROSTER' | 'CONTRACTS' | 'TRADE_ORG'

export interface ExpiryDetailRow {
  kind: ExpiryKind
  bucket: ExpiryBucket
  contractNumber: string | null
  tradeOrg: string | null
  tradeOrgName: string | null
  customerAccount: string | null
  customerName: string | null
  ndc: string | null
  productDescription: string | null
  productNumber: string | null
  manufacturer: string | null
  gpoName: string | null
  agreementName: string | null
  /** Trade-org band: TradOrgValidTo. Other bands: the date that placed the row in the band. */
  endDate: string | null
  /** Contract header end (ContractValidToDate). Filled on trade-org rows. */
  contractEndDate: string | null
}

export interface QuietedExpiryContract {
  contractNumber: string
  reason: string
  quietedBy: string
  quietedAt: string
}

export interface QuietedExpiryRosterLine {
  contractNumber: string
  customerAccount: string
  reason: string
  quietedBy: string
  quietedAt: string
}

export interface DashboardSnapshot {
  timeframe: Timeframe
  generatedAt: string
  mode: 'SUPABASE' | 'DEMO'
  sync: SyncStatus
  email: EmailSummaryMetric
  emailMovements: EmailMovement[]
  edi845: Edi845LoadStats
  unloadedContracts: UnloadedContractRecord[]
  comparison: EdiVsSapComparisonRow[]
  exceptions: Edi845ExceptionLine[]
  /** Exact server-side counts when exceptions are capped for fast dashboard loads. */
  exceptionCounts?: { pricing: number; roster: number; quieted: number }
  quietRules: QuietRule[]
  /** Undefined until the agent has written the first expiry counts (migration 0010 + agent update). */
  expiry?: ExpirySummary
  weekly: PeriodHighlight
  ytd: PeriodHighlight
}

/* ------------------------------------------------------------------ */
/* Raw fact rows (what the Vortex / TracePlus agents write)            */
/* ------------------------------------------------------------------ */

/** One row per day x manufacturer x 845 feed kind. */
export interface Edi845DailyStat {
  day: string // YYYY-MM-DD
  manufacturer: string
  gpo: string
  kind: ComparisonKind
  received: number
  loaded: number
  failed: number
  pending: number
  autoLoaded: number
}

/* ------------------------------------------------------------------ */
/* Query center                                                        */
/* ------------------------------------------------------------------ */

export type QueryOperator = 'eq' | 'neq' | 'ilike' | 'gt' | 'gte' | 'lt' | 'lte' | 'is_null' | 'not_null'

export interface QueryFilter {
  column: string
  operator: QueryOperator
  value: string
}

export interface QueryRequest {
  table: string
  filters: QueryFilter[]
  orderBy?: string
  ascending: boolean
  limit: number
}

export interface QueryResult {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
  elapsedMs: number
  mode: 'SUPABASE' | 'DEMO'
}

export type EdiLookupSort = 'type' | 'sap' | 'contract' | 'customer' | 'sapMatch' | 'ndc' | 'effective' | 'received'

export interface EdiLookupParams {
  kind: 'ALL' | 'PRICING' | 'ROSTER'
  contract?: string
  ndc?: string
  partyCode?: string
  customerName?: string
  address?: string
  manufacturer?: string
  sinceDays: number
  limit: number
  sortBy?: EdiLookupSort
  sortDir?: 'asc' | 'desc'
}

export interface EdiLookupRow {
  kind: 'PRICING' | 'ROSTER'
  createdAt: string
  contractNumber: string
  manufacturer: string
  gpo: string
  effectiveDate: string
  expirationDate: string
  ndc: string | null
  productDescription: string | null
  ediPrice: number | null
  sapPrice: number | null
  partyCode: string | null
  partyCodeType: string | null
  partyName: string | null
  address: string | null
  sapCustomerName: string | null
  sapCustomerAccount: string | null
  sapEligible: 'YES' | 'NO'
  sourceFile: string | null
  /** Which search fields this row matched (OR mode): 'Contract' | 'Code =' | 'Code ~' | 'Name' | 'Address' | 'NDC' | 'Mfr'. */
  matchedOn?: string[]
  /** Fields that were searched but did NOT match this row (e.g. ['Name'] when code matched via OR but name ≠ searched name). Code misses are covered by partyMatch. */
  missedOn?: string[]
  /** EXACT = ELIGIBLEPARTYCODE equals a searched HIN/DEA; FUZZY = contains it; DIFFERENT = returned via other field but code ≠ searched license. */
  partyMatch?: 'EXACT' | 'FUZZY' | 'DIFFERENT' | 'NONE'
}

export interface EdiLookupResult {
  rows: EdiLookupRow[]
  rowCount: number
  elapsedMs: number
}

export interface ManagedUser {
  id: string
  email: string
  fullName: string
  role: AppRole
  isActive: boolean
  createdAt: string
}

export interface CreateUserInput {
  email: string
  fullName: string
  role: AppRole
  /** Omit to auto-generate a temporary password (returned once, never stored). */
  password?: string
  /** Defaults to true for admin-created accounts. */
  isActive?: boolean
}

export interface CreatedUserResult {
  user: ManagedUser
  /** Present when the caller let the system generate the temporary password. */
  temporaryPassword?: string
}
