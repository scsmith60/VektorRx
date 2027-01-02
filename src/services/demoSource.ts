/**
 * In-browser demo data source: seeded mock data + localStorage persistence.
 * Mirrors the Supabase schema (snake_case columns) so the Query Center behaves identically.
 */
import type {
  AppUser,
  CreateUserInput,
  CreatedUserResult,
  Edi845ExceptionLine,
  EdiLookupParams,
  EdiLookupResult,
  ExpiryBucket,
  ExpiryDetailRow,
  ExpiryKind,
  ManagedUser,
  PriceConversionRule,
  QueryFilter,
  QueryRequest,
  QueryResult,
  QuietedExpiryContract,
  QuietedExpiryRosterLine,
  QuietRule,
  IgnoreCategory,
  StagingAction,
  StagingStatus,
  SyncSchedule,
  SyncStatus,
} from '../types'
import { isUnmatchedReason } from '../lib/exceptionQueue'
import { DEFAULT_SCHEDULE } from '../lib/schedule'
import { getMockDataset } from '../data/mockVektorRxData'
import { applyQuietRules, normalizeQuiet, withQuiet, withoutQuiet } from '../lib/quiet'
import { DAY_MS } from '../lib/dates'
import { DUPLICATE_PRICE_CONVERSION } from '../lib/priceConversion'
import { demoStore } from './storage'
import { DEMO_USERS, generateTempPassword, getAllDemoUsers } from './demoUsers'
import { assertQueryTable, type DataSource, type RawData } from './sources'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export { DEMO_USERS }

const toSnake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

function snakeRow(o: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [toSnake(k), v]))
}

/** Demo staging/audit overlays keyed by manufacturer + contract (same split as the live table). */
const demoStagingKey = (manufacturer: string | undefined, contractNumber: string) => `${manufacturer ?? ''}\u0000${contractNumber}`

function currentRules(): QuietRule[] {
  return demoStore.rules.get() ?? getMockDataset().quietRules
}

function currentPriceConversions(): PriceConversionRule[] {
  const saved = demoStore.priceConversions.get()
  if (saved) return saved
  const at = new Date(Date.now() - DAY_MS).toISOString()
  return [
    ['BENEFIX', '5 products · 19 variances cleared'],
    ['XYNTHA', '9 products · 43 variances cleared'],
  ].map(([productName, recheckNote]) => ({
    id: `PC-${productName}`,
    productName,
    strengthUnit: 'IU',
    tolerance: 0,
    note: 'Pfizer sends the vial price on the 845; SAP holds the price per IU.',
    enabled: true,
    createdBy: 'system',
    createdAt: at,
    recheckedAt: at,
    recheckNote,
  }))
}

/** Mirrors the price_conversion_rules_guard trigger: a changed or re-enabled rule waits for the next sync. */
function saveDemoPriceConversion(next: PriceConversionRule): PriceConversionRule {
  const rules = currentPriceConversions()
  if (rules.some((r) => r.id !== next.id && r.productName === next.productName && (r.contractNumber ?? '') === (next.contractNumber ?? ''))) {
    throw new Error(DUPLICATE_PRICE_CONVERSION)
  }
  const prev = rules.find((r) => r.id === next.id)
  const stale =
    prev &&
    ((next.enabled && !prev.enabled) ||
      prev.productName !== next.productName ||
      prev.strengthUnit !== next.strengthUnit ||
      (prev.contractNumber ?? '') !== (next.contractNumber ?? '') ||
      prev.tolerance !== next.tolerance)
  const rule = stale ? { ...next, recheckedAt: undefined, recheckNote: undefined } : next
  const all = prev ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule]
  demoStore.priceConversions.set(all.sort((a, b) => a.productName.localeCompare(b.productName)))
  return rule
}

function findDemoPriceConversion(id: string): PriceConversionRule {
  const rule = currentPriceConversions().find((r) => r.id === id)
  if (!rule) throw new Error('That rule no longer exists.')
  return rule
}

function resolveExceptions(now: Date): { lines: Edi845ExceptionLine[]; rules: QuietRule[] } {
  const base = getMockDataset().exceptions
  const overrides = demoStore.quietOverrides.get()
  const rules = currentRules()
  const withOverrides = base.map((l) => {
    if (!(l.id in overrides)) return l
    const o = overrides[l.id]
    return o ? withQuiet(l, o) : withoutQuiet(l)
  })
  const { lines, matchCounts } = applyQuietRules(withOverrides, rules, new Set(Object.keys(overrides)), now)
  const normalized = lines.map((l) => normalizeQuiet(l, now))
  const counted = rules.map((r) => ({
    ...r,
    matchCount: normalized.filter((l) => l.quietRuleId === r.id).length || matchCounts[r.id] || 0,
  }))
  return { lines: normalized, rules: counted }
}

function syncStatus(): SyncStatus {
  const last = demoStore.lastSync.get() ?? new Date(Date.now() - 4 * 60_000).toISOString()
  return { state: 'DEMO', lastSyncAt: last, source: 'mock', message: 'Demo data - connect Supabase to go live' }
}

export const demoSource: DataSource = {
  mode: 'DEMO',

  async load(_since, now): Promise<RawData> {
    await sleep(180)
    const ds = getMockDataset()
    const { lines, rules } = resolveExceptions(now)
    const staging = demoStore.staging.get()
    return {
      emails: ds.emails,
      emailMovements: ds.emailMovements,
      dailyStats: ds.dailyStats,
      exceptions: lines,
      unloadedContracts: ds.unloadedContracts.map((c) => {
        const s = staging[demoStagingKey(c.manufacturer, c.contractNumber)]
        return s
          ? { ...c, stagingStatus: s.status, stagedBy: s.by, stagedAt: s.at, ignoreReason: s.ignoreReason, ignoreCategory: s.ignoreCategory, stagingReason: s.stagingReason, ignoredLineCount: s.ignoredLineCount }
          : c
      }),
      comparison: ds.comparison,
      quietRules: rules,
      sync: syncStatus(),
      expiry: {
        contracts: [
          { days: -30, contracts: 3, lines: 3 },
          { days: 30, contracts: 4, lines: 4 },
          { days: 60, contracts: 7, lines: 7 },
          { days: 90, contracts: 8, lines: 8 },
        ],
        tradeOrgs: [
          { days: -30, contracts: 2, lines: 5 },
          { days: 30, contracts: 3, lines: 8 },
          { days: 60, contracts: 6, lines: 14 },
          { days: 90, contracts: 6, lines: 17 },
        ],
        pricing: [
          { days: -30, contracts: 2, lines: 42 },
          { days: 30, contracts: 6, lines: 214 },
          { days: 60, contracts: 8, lines: 317 },
          { days: 90, contracts: 9, lines: 371 },
        ],
        roster: [
          { days: -30, contracts: 2, lines: 185 },
          { days: 30, contracts: 5, lines: 1240 },
          { days: 60, contracts: 7, lines: 1865 },
          { days: 90, contracts: 9, lines: 2283 },
        ],
        updatedAt: new Date(Date.now() - 35 * 60_000).toISOString(),
      },
    }
  },

  async quiet(ids, draft, actor) {
    const o = demoStore.quietOverrides.get()
    const at = new Date().toISOString()
    for (const id of ids) o[id] = { reason: draft.reason, by: actor.fullName, at, expiresAt: draft.expiresAt }
    demoStore.quietOverrides.set(o)
  },

  async unquiet(ids) {
    const o = demoStore.quietOverrides.get()
    for (const id of ids) o[id] = null
    demoStore.quietOverrides.set(o)
  },

  async createRule(draft, actor) {
    const rules = [...currentRules()]
    const rule: QuietRule = {
      id: `QR-${String(rules.length + 1).padStart(3, '0')}-${Date.now().toString(36)}`,
      ...draft,
      enabled: true,
      createdBy: actor.fullName,
      createdAt: new Date().toISOString(),
      matchCount: 0,
    }
    const before = resolveExceptions(new Date()).lines.filter((l) => l.isQuieted).length
    rules.push(rule)
    demoStore.rules.set(rules)
    const after = resolveExceptions(new Date()).lines.filter((l) => l.isQuieted).length
    return { rule, matched: Math.max(0, after - before) }
  },

  async setRuleEnabled(id, enabled) {
    demoStore.rules.set(currentRules().map((r) => (r.id === id ? { ...r, enabled } : r)))
  },

  async deleteRule(id) {
    demoStore.rules.set(currentRules().filter((r) => r.id !== id))
    // Lines the rule had quieted return to the active queue (explicit restore keeps audit simple in demo).
    const o = demoStore.quietOverrides.get()
    for (const l of resolveExceptions(new Date()).lines) if (l.quietRuleId === id) o[l.id] = null
    demoStore.quietOverrides.set(o)
  },

  async listPriceConversionRules() {
    return currentPriceConversions()
  },

  async savePriceConversionRule(draft, actor, id) {
    const base = id
      ? findDemoPriceConversion(id)
      : { id: `PC-${Date.now().toString(36)}`, enabled: true, createdBy: actor.fullName, createdAt: new Date().toISOString() }
    return saveDemoPriceConversion({ ...base, ...draft })
  },

  async setPriceConversionRuleEnabled(id, enabled) {
    return saveDemoPriceConversion({ ...findDemoPriceConversion(id), enabled })
  },

  async deletePriceConversionRule(id) {
    demoStore.priceConversions.set(currentPriceConversions().filter((r) => r.id !== id))
  },

  async stage(contractNumber, action: StagingAction, actor, reason?: string, manufacturer?: string, ignoreCategory?: IgnoreCategory) {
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
    if (action !== 'STAGE_FOR_LOAD' && action !== 'UNSTAGE' && !trimmed) throw new Error('A reason is required for this action.')
    const key = demoStagingKey(manufacturer, contractNumber)
    const s = demoStore.staging.get()
    const existing = getMockDataset().unloadedContracts.find((c) => c.contractNumber === contractNumber && (!manufacturer || c.manufacturer === manufacturer))
    const fromStatus = s[key]?.status ?? existing?.stagingStatus ?? ('NOT_STAGED' as StagingStatus)
    const at = new Date().toISOString()
    s[key] = {
      status,
      by: actor.fullName,
      at,
      ignoreReason: action === 'IGNORE' ? trimmed : undefined,
      ignoreCategory: action === 'IGNORE' ? ignoreCategory : undefined,
      stagingReason: action === 'STAGE_FOR_LOAD' ? undefined : status === 'NOT_STAGED' ? undefined : trimmed,
      ignoredLineCount: action === 'IGNORE' ? existing?.lineCount : undefined,
    }
    demoStore.staging.set(s)
    // Cascade (demo): ignoring a contract quiets its open exception lines too.
    if (action === 'IGNORE') {
      const o = demoStore.quietOverrides.get()
      for (const l of resolveExceptions(new Date()).lines) {
        if (l.contractNumber !== contractNumber || l.isQuieted) continue
        if (manufacturer && l.manufacturer !== manufacturer) continue
        o[l.id] = { reason: `Contract ignored: ${trimmed}`, by: actor.fullName, at }
      }
      demoStore.quietOverrides.set(o)
    }
    // Full audit trail (demo): every click is logged with who/when/why; Stage logs with no reason.
    const audit = demoStore.stagingAudit.get()
    audit[key] = [
      { contractNumber, fromStatus, toStatus: status, action, actor: actor.fullName || actor.email, at, reason: action === 'STAGE_FOR_LOAD' ? undefined : trimmed },
      ...(audit[key] ?? []),
    ]
    demoStore.stagingAudit.set(audit)
  },

  async listStagingAudit(contractNumber: string, manufacturer?: string) {
    await sleep(120)
    return demoStore.stagingAudit.get()[demoStagingKey(manufacturer, contractNumber)] ?? []
  },

  async sync() {
    await sleep(1400)
    demoStore.lastSync.set(new Date().toISOString())
    return syncStatus()
  },

  async requestFull() {
    await sleep(1400)
    demoStore.lastSync.set(new Date().toISOString())
    return syncStatus()
  },

  async requestRescan() {
    await sleep(600)
    return syncStatus()
  },

  async requestMiraRecheck() {
    await sleep(600)
    return syncStatus()
  },

  async releaseSync(actor) {
    await sleep(300)
    return { ...syncStatus(), state: 'DEMO' as const, message: `Released by ${actor.email}` }
  },

  async getSchedule(): Promise<SyncSchedule> {
    await sleep(60)
    // Merge over the defaults so a schedule saved before the rescan settings existed still loads.
    return { ...DEFAULT_SCHEDULE, ...(demoStore.schedule.get() ?? {}) }
  },

  async saveSchedule(schedule, actor): Promise<SyncSchedule> {
    await sleep(200)
    const saved: SyncSchedule = { ...schedule, updatedBy: actor.email, updatedAt: new Date().toISOString() }
    demoStore.schedule.set(saved)
    return saved
  },

  async listReasonCounts(
    category: 'PRICING_845' | 'ROSTERING_845',
    since: Date,
  ): Promise<Record<string, number> | null> {
    const sinceMs = since.getTime()
    const { lines } = resolveExceptions(new Date())
    const out: Record<string, number> = {}
    for (const l of lines) {
      if (l.category !== category || l.isQuieted) continue
      if (new Date(l.receivedAt).getTime() < sinceMs) continue
      out[l.reasonCode] = (out[l.reasonCode] ?? 0) + 1
    }
    return out
  },

  async countUnloadedRosterLines(since: Date, contractNumbers: string[]): Promise<number> {
    if (contractNumbers.length === 0) return 0
    const sinceMs = since.getTime()
    const wanted = new Set(contractNumbers)
    const { lines } = resolveExceptions(new Date())
    return lines.filter(
      (line) =>
        line.category === 'ROSTERING_845' &&
        line.reasonCode === 'CUSTOMER_NOT_ON_CONTRACT' &&
        !line.isQuieted &&
        new Date(line.receivedAt).getTime() >= sinceMs &&
        wanted.has(line.contractNumber),
    ).length
  },

  async listExceptions(req): Promise<{ rows: Edi845ExceptionLine[]; next: { receivedAt: string; id: string } | null }> {
    await sleep(40)
    const sinceMs = req.since.getTime()
    const term = req.query?.trim().toLowerCase() ?? ''
    const { lines } = resolveExceptions(new Date())
    let rows = lines
      .filter((line) => new Date(line.receivedAt).getTime() >= sinceMs)
      .filter((line) => {
        if (req.view === 'QUIETED') return line.isQuieted
        if (req.view === 'CONTRACT_HEADER') {
          return (line.reasonCode === 'ROSTER_CONTRACT_DATES' || line.reasonCode === 'PRICE_CONTRACT_DATES') && (req.showQuieted || !line.isQuieted)
        }
        if (!(req.showQuieted || !line.isQuieted)) return false
        if (req.view === 'UNMATCHED_IDS') return line.category === 'ROSTERING_845' && isUnmatchedReason(line.reasonCode)
        if (req.view === 'ROSTERING_845') return line.category === 'ROSTERING_845' && !isUnmatchedReason(line.reasonCode)
        return line.category === req.view
      })
      .filter((line) => !req.reasonCode || line.reasonCode === req.reasonCode)
      .filter((line) => !req.contractNumbers || req.contractNumbers.includes(line.contractNumber))
      .filter((line) => !term || [line.contractNumber, line.ndc, line.manufacturer, line.customerName, line.customerAccount, line.tradeOrg, line.deaNumber, line.hin, line.id340b, line.batchId, line.reasonCode, line.itemDescription].filter(Boolean).join(' ').toLowerCase().includes(term))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || b.id.localeCompare(a.id))
    if (req.cursor) {
      rows = rows.filter((line) => line.receivedAt < req.cursor!.receivedAt || (line.receivedAt === req.cursor!.receivedAt && line.id < req.cursor!.id))
    }
    const page = rows.slice(0, req.limit)
    const last = page[page.length - 1]
    return { rows: page, next: page.length === req.limit && last ? { receivedAt: last.receivedAt, id: last.id } : null }
  },

  async searchExceptions(query, since): Promise<Edi845ExceptionLine[]> {
    await sleep(40)
    const term = query.trim().toLowerCase()
    if (!term) return []
    const sinceMs = since.getTime()
    const { lines } = resolveExceptions(new Date())
    return lines
      .filter((line) => new Date(line.receivedAt).getTime() >= sinceMs)
      .filter((line) =>
        [line.contractNumber, line.ndc, line.manufacturer, line.customerName, line.customerAccount, line.tradeOrg, line.deaNumber, line.hin, line.id340b, line.batchId, line.reasonCode, line.itemDescription]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(term),
      )
      .slice(0, 500)
  },

  async query(req: QueryRequest): Promise<QueryResult> {
    assertQueryTable(req.table)
    await sleep(120)
    const t0 = performance.now()
    const rows = demoTableRows(req.table)
    let out = rows.filter((r) => req.filters.every((f) => matchFilter(r, f)))
    if (req.orderBy) {
      const col = req.orderBy
      out = [...out].sort((a, b) => compare(a[col], b[col]) * (req.ascending ? 1 : -1))
    }
    out = out.slice(0, req.limit)
    return {
      columns: out.length ? Object.keys(out[0]) : demoColumns(req.table),
      rows: out,
      rowCount: out.length,
      elapsedMs: Math.round(performance.now() - t0),
      mode: 'DEMO',
    }
  },

  async liveEdiLookup(params: EdiLookupParams): Promise<EdiLookupResult> {
    await sleep(300)
    const parse = (v?: string) => (v ?? '').split(/[\s,;|]+/).map((s) => s.trim()).filter(Boolean).map((s) => s.toLowerCase())
    const contracts = parse(params.contract)
    const ndcs = parse(params.ndc).map((n) => n.replaceAll('-', ''))
    const partyCodes = parse(params.partyCode)
    const customerTerms = (params.customerName ?? '').trim().toLowerCase() || null
    const addressTerm = (params.address ?? '').trim().toLowerCase() || null
    const manufacturerTerm = (params.manufacturer ?? '').trim().toLowerCase() || null
    const lines = resolveExceptions(new Date()).lines
      .filter((l) => {
        if (params.kind === 'PRICING' && l.category !== 'PRICING_845') return false
        if (params.kind === 'ROSTER' && l.category !== 'ROSTERING_845') return false
        const hayContract = l.contractNumber.toLowerCase()
        const hayNdc = (l.ndc ?? '').replaceAll('-', '').toLowerCase()
        const hayParty = `${l.hin ?? ''} ${l.deaNumber ?? ''}`.toLowerCase()
        const hayCustomer = (l.customerName ?? '').toLowerCase()
        const hayMfr = l.manufacturer.toLowerCase()
        // (Name OR HIN/DEA OR Address) AND (Contract1 OR Contract2) AND (NDC1 OR NDC2) AND Manufacturer
        const hits: boolean[] = []
        if (partyCodes.length) hits.push(partyCodes.some((t) => hayParty.includes(t)))
        if (customerTerms) hits.push(hayCustomer.includes(customerTerms))
        if (addressTerm) hits.push(hayCustomer.includes(addressTerm))
        if (contracts.length && !contracts.some((t) => hayContract.includes(t))) return false
        if (ndcs.length && !ndcs.some((t) => hayNdc.includes(t))) return false
        if (manufacturerTerm && !hayMfr.includes(manufacturerTerm)) return false
        return hits.length ? hits.some(Boolean) : true
      })
    const demoDir = params.sortDir === 'asc' ? 1 : -1
    const demoKey = (l: (typeof lines)[number]): string => {
      switch (params.sortBy) {
        case 'type': return l.category === 'PRICING_845' ? 'PRICING' : 'ROSTER'
        case 'sap': return 'NO'
        case 'contract': return `${l.contractNumber} ${l.manufacturer}`.toLowerCase()
        case 'customer': return `${l.customerName ?? ''} ${l.hin ?? l.deaNumber ?? ''}`.toLowerCase()
        case 'sapMatch': return (l.customerName ?? '').toLowerCase()
        case 'ndc': return l.ndc ?? ''
        case 'effective': return l.effectiveDate ?? ''
        case 'received': return l.receivedAt ?? ''
        default: return l.receivedAt ?? ''
      }
    }
    lines.sort((a, b) => {
      const av = demoKey(a)
      const bv = demoKey(b)
      const c = av < bv ? -1 : av > bv ? 1 : 0
      if (c !== 0) return c * demoDir
      return a.receivedAt < b.receivedAt ? 1 : a.receivedAt > b.receivedAt ? -1 : 0
    })
    const demoLimited = lines.slice(0, params.limit)
    const demoPartyExact = (code: string | null) => !!code && partyCodes.some((t) => code.toLowerCase().trim() === t)
    const demoPartyFuzzy = (code: string | null) => !!code && !demoPartyExact(code) && partyCodes.some((t) => code!.toLowerCase().includes(t))
    return {
      rows: demoLimited.map((l) => ({
        kind: l.category === 'PRICING_845' ? 'PRICING' : 'ROSTER',
        createdAt: l.receivedAt,
        contractNumber: l.contractNumber,
        manufacturer: l.manufacturer,
        gpo: l.gpo,
        effectiveDate: l.effectiveDate,
        expirationDate: l.expirationDate,
        ndc: l.ndc ?? null,
        productDescription: l.itemDescription ?? null,
        ediPrice: l.ediPrice ?? null,
        sapPrice: l.sapPrice ?? null,
        partyCode: l.hin ?? l.deaNumber ?? null,
        partyCodeType: l.hin ? '21' : l.deaNumber ? '11' : null,
        partyName: l.customerName ?? null,
        address: null,
        sapCustomerName: l.customerName ?? null,
        sapCustomerAccount: l.customerAccount ?? null,
        sapEligible: 'NO',
        sourceFile: l.batchId,
        matchedOn: (() => {
          const code = l.hin ?? l.deaNumber ?? null
          const m: string[] = []
          if (contracts.some((t) => l.contractNumber.toLowerCase().includes(t))) m.push('Contract')
          if (demoPartyExact(code)) m.push('Code =')
          else if (demoPartyFuzzy(code)) m.push('Code ~')
          if (customerTerms && (l.customerName ?? '').toLowerCase().includes(customerTerms)) m.push('Name')
          if (ndcs.some((t) => (l.ndc ?? '').replaceAll('-', '').toLowerCase().includes(t))) m.push('NDC')
          if (manufacturerTerm && l.manufacturer.toLowerCase().includes(manufacturerTerm)) m.push('Mfr')
          return m
        })(),
        missedOn: (() => {
          const code = l.hin ?? l.deaNumber ?? null
          const m: string[] = []
          if (contracts.length && !contracts.some((t) => l.contractNumber.toLowerCase().includes(t))) m.push('Contract')
          if (customerTerms && !(l.customerName ?? '').toLowerCase().includes(customerTerms)) m.push('Name')
          if (ndcs.length && !ndcs.some((t) => (l.ndc ?? '').replaceAll('-', '').toLowerCase().includes(t))) m.push('NDC')
          if (manufacturerTerm && !l.manufacturer.toLowerCase().includes(manufacturerTerm)) m.push('Mfr')
          void code
          return m
        })(),
        partyMatch: (() => {
          const code = l.hin ?? l.deaNumber ?? null
          if (demoPartyExact(code)) return 'EXACT' as const
          if (demoPartyFuzzy(code)) return 'FUZZY' as const
          return partyCodes.length ? ('DIFFERENT' as const) : ('NONE' as const)
        })(),
      })),
      rowCount: demoLimited.length,
      elapsedMs: 300,
    }
  },

  async listExpiryDetails(kind: ExpiryKind, bucket: ExpiryBucket): Promise<ExpiryDetailRow[]> {
    await sleep(150)
    const today = new Date()
    const base = new Date(today)
    base.setDate(base.getDate() + (bucket === -30 ? -7 : bucket === 30 ? 10 : bucket === 60 ? 45 : 75))
    const endDate = base.toISOString().slice(0, 10)
    const make = (i: number, extra: Partial<ExpiryDetailRow>): ExpiryDetailRow => ({
      kind,
      bucket,
      contractNumber: `WH110${String(i).padStart(3, '0')}`,
      tradeOrg: kind === 'TRADE_ORG' ? `700${String(i).padStart(4, '0')}` : null,
      tradeOrgName: kind === 'TRADE_ORG' ? `Demo Trade Org ${i}` : null,
      customerAccount: kind === 'ROSTER' ? `0001${String(i).padStart(6, '0')}` : null,
      customerName: kind === 'ROSTER' ? `Demo Customer ${i}` : null,
      ndc: kind === 'PRICING' ? `12345-678-${String(i % 90 + 10)}` : null,
      productDescription: kind === 'PRICING' ? `Demo product name ${i}` : null,
      productNumber: kind === 'PRICING' ? `${1000000 + i}` : null,
      manufacturer: `Demo Mfr ${i % 5}`,
      gpoName: `Demo GPO ${i % 3}`,
      agreementName: `Agreement WH110${String(i).padStart(3, '0')} demo`,
      endDate,
      contractEndDate: kind === 'TRADE_ORG' ? new Date(base.getTime() + 120 * 86_400_000).toISOString().slice(0, 10) : null,
      ...extra,
    })
    const counts: Record<ExpiryKind, Record<number, number>> = {
      CONTRACTS: { [-30]: 3, 30: 4, 60: 7, 90: 8 },
      TRADE_ORG: { [-30]: 5, 30: 8, 60: 14, 90: 17 },
      PRICING: { [-30]: 42, 30: 214, 60: 317, 90: 371 },
      ROSTER: { [-30]: 185, 30: 1240, 60: 1865, 90: 2283 },
    }
    const n = counts[kind][bucket] ?? 0
    const rows: ExpiryDetailRow[] = []
    const cap = Math.min(n, 250)
    for (let i = 1; i <= cap; i++) rows.push(make(i, {}))
    return rows
  },

  async listQuietedExpiryContracts(): Promise<QuietedExpiryContract[]> {
    const raw = localStorage.getItem('vektorrx_demo_quieted_expiry')
    return raw ? (JSON.parse(raw) as QuietedExpiryContract[]) : []
  },

  async quietExpiryContract(contractNumber: string, reason: string, actor): Promise<QuietedExpiryContract> {
    const list = await this.listQuietedExpiryContracts()
    const item: QuietedExpiryContract = {
      contractNumber: contractNumber.trim(),
      reason: reason.trim() || 'Not renewing',
      quietedBy: actor.email || actor.fullName,
      quietedAt: new Date().toISOString(),
    }
    const next = [item, ...list.filter((x) => x.contractNumber !== item.contractNumber)]
    localStorage.setItem('vektorrx_demo_quieted_expiry', JSON.stringify(next))
    return item
  },

  async unquietExpiryContract(contractNumber: string): Promise<void> {
    const list = await this.listQuietedExpiryContracts()
    localStorage.setItem('vektorrx_demo_quieted_expiry', JSON.stringify(list.filter((x) => x.contractNumber !== contractNumber.trim())))
  },

  async listQuietedExpiryRosterLines(): Promise<QuietedExpiryRosterLine[]> {
    const raw = localStorage.getItem('vektorrx_demo_quieted_expiry_roster')
    return raw ? (JSON.parse(raw) as QuietedExpiryRosterLine[]) : []
  },

  async quietExpiryRosterLine(contractNumber: string, customerAccount: string, reason: string, actor): Promise<QuietedExpiryRosterLine> {
    const list = await this.listQuietedExpiryRosterLines()
    const item: QuietedExpiryRosterLine = {
      contractNumber: contractNumber.trim(),
      customerAccount: customerAccount.trim(),
      reason: reason.trim() || 'Not renewing',
      quietedBy: actor.email || actor.fullName,
      quietedAt: new Date().toISOString(),
    }
    const next = [item, ...list.filter((x) => !(x.contractNumber === item.contractNumber && x.customerAccount === item.customerAccount))]
    localStorage.setItem('vektorrx_demo_quieted_expiry_roster', JSON.stringify(next))
    return item
  },

  async unquietExpiryRosterLine(contractNumber: string, customerAccount: string): Promise<void> {
    const list = await this.listQuietedExpiryRosterLines()
    localStorage.setItem(
      'vektorrx_demo_quieted_expiry_roster',
      JSON.stringify(list.filter((x) => !(x.contractNumber === contractNumber.trim() && x.customerAccount === customerAccount.trim()))),
    )
  },

  async listUsers(): Promise<ManagedUser[]> {
    return getAllDemoUsers()
      .map((u) => ({
        id: u.id,
        email: u.email,
        fullName: u.fullName,
        role: u.role,
        isActive: u.isActive,
        createdAt: u.createdAt ?? new Date(Date.now() - 90 * DAY_MS).toISOString(),
      }))
      .sort((a, b) => a.email.localeCompare(b.email))
  },

  async updateUserAccess(id: string, patch: { role?: AppUser['role']; isActive?: boolean }) {
    const created = demoStore.createdUsers.get()
    const target = created.find((u) => u.id === id)
    if (target) {
      demoStore.createdUsers.set(created.map((u) => (u.id === id ? { ...u, ...(patch.role ? { role: patch.role } : {}), ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}) } : u)))
      return
    }
    if (DEMO_USERS.some((u) => u.id === id)) {
      const o = demoStore.userOverrides.get()
      o[id] = { ...(o[id] ?? {}), ...patch }
      demoStore.userOverrides.set(o)
      return
    }
    throw new Error(`User ${id} not found.`)
  },

  async createUser(input: CreateUserInput, actor: AppUser): Promise<CreatedUserResult> {
    if (actor.role !== 'admin') throw new Error('Only admins can create users.')
    const email = input.email.trim().toLowerCase()
    if (!email) throw new Error('Email is required.')
    if (getAllDemoUsers().some((u) => u.email.toLowerCase() === email)) throw new Error(`A user with email ${email} already exists.`)
    const password = input.password?.trim() ? input.password.trim() : generateTempPassword()
    if (password.length < 8) throw new Error('Password must be at least 8 characters.')
    const now = new Date().toISOString()
    const user = {
      id: `demo-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`,
      email,
      fullName: input.fullName.trim() || email,
      role: input.role,
      password,
      isActive: input.isActive ?? true,
      createdAt: now,
    }
    demoStore.createdUsers.set([...demoStore.createdUsers.get(), user])
    return {
      user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role, isActive: user.isActive, createdAt: now },
      temporaryPassword: input.password ? undefined : password,
    }
  },
}

function demoTableRows(table: string): Record<string, unknown>[] {
  const ds = getMockDataset()
  const { lines, rules } = resolveExceptions(new Date())
  switch (table) {
    case 'edi845_exceptions':
      return lines.map((l) => ({
        ...snakeRow(l),
        fuzzy_match: l.fuzzyMatch ?? false,
        fuzzy_match_reason: l.fuzzyMatchReason ?? null,
        fuzzy_sap_name: l.fuzzySapName ?? null,
        sap_product_number: l.sapProductNumber ?? null,
      }))
    case 'edi_sap_comparison':
      return ds.comparison.map(snakeRow)
    case 'unloaded_contracts':
      return ds.unloadedContracts.map(snakeRow)
    case 'edi845_daily_stats':
      return ds.dailyStats.map(snakeRow)
    case 'email_items':
      return ds.emails.map(snakeRow)
    case 'quiet_rules':
      return rules.map(snakeRow)
    case 'exception_audit':
      return lines
        .filter((l) => l.quietedAt)
        .map((l) => ({
          exception_id: l.id,
          action: 'QUIET',
          reason: l.quietReason,
          actor: l.quietedBy,
          at: l.quietedAt,
        }))
    case 'agent_heartbeats':
      return [
        { agent: 'vortex', last_seen: new Date().toISOString(), status: 'OK', message: 'demo' },
        { agent: 'traceplus', last_seen: new Date().toISOString(), status: 'OK', message: 'demo' },
      ]
    default:
      return []
  }
}

const columnCache = new Map<string, string[]>()
export function demoColumns(table: string): string[] {
  const hit = columnCache.get(table)
  if (hit) return hit
  const rows = demoTableRows(table)
  const cols = [...new Set(rows.slice(0, 2000).flatMap((r) => Object.keys(r)))]
  columnCache.set(table, cols)
  return cols
}

function compare(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0
  if (a == null) return -1
  if (b == null) return 1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b))
}

function matchFilter(row: Record<string, unknown>, f: QueryFilter): boolean {
  const v = row[f.column]
  switch (f.operator) {
    case 'is_null':
      return v == null || v === ''
    case 'not_null':
      return !(v == null || v === '')
    case 'ilike':
      return String(v ?? '').toLowerCase().includes(f.value.toLowerCase())
    case 'eq':
      return String(v ?? '').toLowerCase() === f.value.toLowerCase()
    case 'neq':
      return String(v ?? '').toLowerCase() !== f.value.toLowerCase()
    default: {
      if (v == null) return false
      const numeric = typeof v === 'number' && f.value.trim() !== '' && !Number.isNaN(Number(f.value))
      const c = numeric ? (v as number) - Number(f.value) : String(v).localeCompare(f.value)
      if (f.operator === 'gt') return c > 0
      if (f.operator === 'gte') return c >= 0
      if (f.operator === 'lt') return c < 0
      return c <= 0
    }
  }
}
