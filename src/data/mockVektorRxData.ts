/**
 * Realistic pharmaceutical-distribution mock data for VektorRx demo mode.
 *
 * Everything is generated deterministically (seeded PRNG) and relative to "now", so the
 * Today / This Week / YTD views always have meaningful content. Product names, NDCs, DEA
 * numbers, HINs and contract numbers are synthetic - they follow real formats but do not
 * identify real customers or contracts.
 */
import type {
  ComparisonIssue,
  ComparisonKind,
  ContractSource,
  Edi845DailyStat,
  Edi845ExceptionLine,
  EdiVsSapComparisonRow,
  EmailCategory,
  EmailItem,
  EmailMovement,
  EmailStatus,
  ExceptionCode,
  QuietRule,
  RosterStatus,
  Severity,
  SapPostingStatus,
  UnloadedContractRecord,
} from '../types'
import { DAY_MS, HOUR_MS, addDays, isoDay, startOfDay, startOfYear } from '../lib/dates'
import { EXCEPTION_CODES, EXCEPTION_CODE_LIST } from '../lib/labels'

/* ------------------------------ PRNG ------------------------------ */

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Rng = () => number
const pick = <T,>(r: Rng, arr: readonly T[]): T => arr[Math.floor(r() * arr.length)]
const int = (r: Rng, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
const round2 = (n: number) => Math.round(n * 100) / 100
function weighted<T>(r: Rng, items: readonly { v: T; w: number }[]): T {
  const total = items.reduce((s, i) => s + i.w, 0)
  let x = r() * total
  for (const i of items) {
    x -= i.w
    if (x <= 0) return i.v
  }
  return items[items.length - 1].v
}

/* --------------------------- Reference data --------------------------- */

export interface Manufacturer {
  name: string
  gpo: string
  gpoCode: string
  weight: number
}

export const MANUFACTURERS: readonly Manufacturer[] = [
  { name: 'Pfizer', gpo: 'Vizient', gpoCode: 'VZ', weight: 1.3 },
  { name: 'Merck', gpo: 'Premier', gpoCode: 'PR', weight: 1.2 },
  { name: 'AbbVie', gpo: 'HealthTrust', gpoCode: 'HT', weight: 1.1 },
  { name: 'Novo Nordisk', gpo: 'Vizient', gpoCode: 'VZ', weight: 1.0 },
  { name: 'Eli Lilly', gpo: 'Premier', gpoCode: 'PR', weight: 1.0 },
  { name: 'Amgen', gpo: 'Intalere', gpoCode: 'IN', weight: 0.8 },
  { name: 'Bristol Myers Squibb', gpo: 'MHA', gpoCode: 'MH', weight: 0.8 },
  { name: 'Teva', gpo: 'Vizient', gpoCode: 'VZ', weight: 0.7 },
  { name: 'Viatris', gpo: 'HealthTrust', gpoCode: 'HT', weight: 0.6 },
  { name: 'Sandoz', gpo: '340B Prime Vendor', gpoCode: 'PV', weight: 0.5 },
]

interface Product {
  name: string
  ndc: string
  manufacturer: string
  uom: string
  price: number
}

const PRODUCTS: readonly Product[] = [
  { name: 'Prevnar 20 0.5mL PFS', ndc: '00005-2000-10', manufacturer: 'Pfizer', uom: 'EA', price: 232.4 },
  { name: 'Ibrance 125mg Cap 21ct', ndc: '00069-0189-21', manufacturer: 'Pfizer', uom: 'EA', price: 14630.0 },
  { name: 'Genotropin 5mg Cartridge', ndc: '00013-2626-81', manufacturer: 'Pfizer', uom: 'EA', price: 412.18 },
  { name: 'Januvia 100mg Tab 30ct', ndc: '00006-0277-31', manufacturer: 'Merck', uom: 'BT', price: 548.77 },
  { name: 'Keytruda 100mg/4mL Vial', ndc: '00006-3026-02', manufacturer: 'Merck', uom: 'VL', price: 5812.5 },
  { name: 'Gardasil 9 0.5mL Syringe', ndc: '00006-4121-02', manufacturer: 'Merck', uom: 'EA', price: 281.9 },
  { name: 'Humira 40mg/0.4mL Pen 2ct', ndc: '00074-0554-02', manufacturer: 'AbbVie', uom: 'KT', price: 6194.25 },
  { name: 'Skyrizi 150mg/mL Pen', ndc: '00074-2100-01', manufacturer: 'AbbVie', uom: 'EA', price: 21890.0 },
  { name: 'Ozempic 1mg Pen 4mL', ndc: '00169-4132-12', manufacturer: 'Novo Nordisk', uom: 'EA', price: 934.14 },
  { name: 'NovoLog FlexPen 3mL 5ct', ndc: '00169-6339-10', manufacturer: 'Novo Nordisk', uom: 'BX', price: 612.3 },
  { name: 'Trulicity 1.5mg/0.5mL Pen 4ct', ndc: '00002-1434-80', manufacturer: 'Eli Lilly', uom: 'BX', price: 975.61 },
  { name: 'Humalog KwikPen 3mL 5ct', ndc: '00002-8799-59', manufacturer: 'Eli Lilly', uom: 'BX', price: 577.2 },
  { name: 'Repatha 140mg/mL SureClick 2ct', ndc: '55513-0770-02', manufacturer: 'Amgen', uom: 'KT', price: 1150.0 },
  { name: 'Prolia 60mg/mL Syringe', ndc: '55513-0710-01', manufacturer: 'Amgen', uom: 'EA', price: 1782.9 },
  { name: 'Eliquis 5mg Tab 60ct', ndc: '00003-0894-21', manufacturer: 'Bristol Myers Squibb', uom: 'BT', price: 566.4 },
  { name: 'Opdivo 100mg/10mL Vial', ndc: '00003-3772-11', manufacturer: 'Bristol Myers Squibb', uom: 'VL', price: 2750.0 },
  { name: 'Copaxone 40mg/mL Syringe 12ct', ndc: '68546-0325-12', manufacturer: 'Teva', uom: 'BX', price: 7240.0 },
  { name: 'Azilect 1mg Tab 30ct', ndc: '68546-0142-30', manufacturer: 'Teva', uom: 'BT', price: 462.8 },
  { name: 'Lipitor 40mg Tab 90ct', ndc: '59762-0341-01', manufacturer: 'Viatris', uom: 'BT', price: 318.45 },
  { name: 'EpiPen Auto-Injector 2ct', ndc: '49502-0500-02', manufacturer: 'Viatris', uom: 'PK', price: 128.9 },
  { name: 'Zarxio 300mcg/0.5mL Syringe 10ct', ndc: '61314-0304-01', manufacturer: 'Sandoz', uom: 'BX', price: 1045.0 },
  { name: 'Hyrimoz 40mg/0.4mL Pen 2ct', ndc: '61314-0205-02', manufacturer: 'Sandoz', uom: 'KT', price: 1980.0 },
]

interface Customer {
  name: string
  account: string
  dea: string
  hin: string
}

function deaNumber(r: Rng, lastNameInitial: string): string {
  const d = Array.from({ length: 6 }, () => int(r, 0, 9))
  const check = (d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5])) % 10
  const prefix = pick(r, ['A', 'B', 'F', 'G'])
  return `${prefix}${lastNameInitial}${d.join('')}${check}`
}

function hinNumber(r: Rng): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const alnum = letters + '0123456789'
  let s = ''
  for (let i = 0; i < 9; i++) s += alnum[int(r, 0, alnum.length - 1)]
  return s
}

const CUSTOMER_SEEDS: readonly { name: string; initial: string }[] = [
  { name: 'Mercy General Hospital', initial: 'M' },
  { name: 'St. Luke Regional Medical Center', initial: 'S' },
  { name: 'Riverbend Health System', initial: 'R' },
  { name: 'Northlake Community Hospital', initial: 'N' },
  { name: 'Cedar Valley Pharmacy', initial: 'C' },
  { name: 'Summit Oncology Associates', initial: 'S' },
  { name: 'Lakeshore Children\u2019s Hospital', initial: 'L' },
  { name: 'Beacon Specialty Pharmacy', initial: 'B' },
  { name: 'Harborview Medical Group', initial: 'H' },
  { name: 'Pinecrest Long Term Care', initial: 'P' },
  { name: 'Granite State Health Network', initial: 'G' },
  { name: 'Willow Creek Infusion Center', initial: 'W' },
  { name: 'Sunrise Behavioral Health', initial: 'S' },
  { name: 'Ironbridge VA Medical Center', initial: 'I' },
  { name: 'Evergreen Clinics 340B', initial: 'E' },
  { name: 'Coastal Dialysis Partners', initial: 'C' },
]

/** Relative frequency of each reason code in the generated sample. */
const CODE_WEIGHTS: Record<ExceptionCode, number> = {
  PRICE_VARIANCE: 26,
  INVALID_NDC: 12,
  UOM_MISMATCH: 14,
  FUTURE_EFFECTIVE: 20,
  EXPIRED_EFFECTIVE: 8,
  DUPLICATE_LINE: 12,
  UNMATCHED_DEA: 20,
  UNMATCHED_HIN: 16,
  UNMATCHED_PARTY_TYPE: 10,
  UNMATCHED_340B_ID: 8,
  INACTIVE_CUSTOMER: 14,
  ROSTER_DATE_CONFLICT: 12,
  MEMBER_DROPPED: 9,
  MEMBER_ADDED: 10,
  PRODUCT_NOT_ON_CONTRACT: 10,
  PRODUCT_DATE_MISMATCH: 8,
  DISCONTINUED_STILL_LOADED: 4,
  CONTRACT_NOT_LOADED: 3,
  PRICE_CONTRACT_DATES: 6,
  CUSTOMER_NOT_ON_CONTRACT: 10,
  ROSTER_CONTRACT_DATES: 6,
  UNKNOWN_GPO_AFFILIATION: 8,
  INACTIVE_ON_CONTRACT: 4,
}

const EXCEPTION_DEFS = Object.fromEntries(
  EXCEPTION_CODE_LIST.map((code) => [code, { ...EXCEPTION_CODES[code], weight: CODE_WEIGHTS[code] }]),
) as Record<ExceptionCode, { category: 'PRICING_845' | 'ROSTERING_845'; label: string; severity: Severity; weight: number }>

export const SEED_USERS = ['M. Alvarez', 'J. Okafor', 'S. Whitfield', 'P. Nguyen'] as const

/* ------------------------------ Dataset ------------------------------ */

export interface MockDataset {
  now: string
  emails: EmailItem[]
  emailMovements: EmailMovement[]
  dailyStats: Edi845DailyStat[]
  unloadedContracts: UnloadedContractRecord[]
  comparison: EdiVsSapComparisonRow[]
  exceptions: Edi845ExceptionLine[]
  quietRules: QuietRule[]
}

function contractNumber(r: Rng, m: Manufacturer, year: number): string {
  return `${m.gpoCode}-${year}-${String(int(r, 1000, 9899))}`
}

/** Folders the mock lifecycle moves messages through (Graph parentFolder names). */
const STUCK_FOLDERS = ['To Process', 'Junk Email', 'Archive']

function genEmails(now: Date): { emails: EmailItem[]; movements: EmailMovement[] } {
  const r = mulberry32(845_001)
  const out: EmailItem[] = []
  const movements: EmailMovement[] = []
  const yearStart = startOfYear(now)
  const categories: { v: EmailCategory; w: number }[] = [
    { v: 'EDI_845_DROP', w: 38 },
    { v: 'CONTRACT_AMENDMENT', w: 20 },
    { v: 'ROSTER_REQUEST', w: 18 },
    { v: 'PRICING_INQUIRY', w: 16 },
    { v: 'PORTAL_NOTICE', w: 8 },
  ]
  const subjects: Record<EmailCategory, readonly string[]> = {
    EDI_845_DROP: [
      '845 Price/Sales Catalog - {m} {c}',
      '845 Roster Update - {m} {c}',
      'Re-transmit: 845 Contract Pricing {c}',
    ],
    CONTRACT_AMENDMENT: ['Amendment #{n} to {c}', 'Contract extension - {c}', 'Price protection notice - {m}'],
    ROSTER_REQUEST: ['Add members to {c} roster', 'Remove terminated 340B sites - {c}', 'DEA/HIN update for {c}'],
    PRICING_INQUIRY: ['WAC vs contract cost question - {m}', 'Chargeback price mismatch - {c}', 'Contract price confirmation {c}'],
    PORTAL_NOTICE: ['{m} portal: new contract posted', 'GPO portal alert - {c}'],
  }
  const senders: Record<string, string> = {
    Pfizer: 'contracts@pfizer-edi.example',
    Merck: 'pricing@merck-edi.example',
    AbbVie: 'gpo.admin@abbvie-edi.example',
    'Novo Nordisk': 'contracts@novo-edi.example',
    'Eli Lilly': 'edi@lilly-contracts.example',
    Amgen: 'pricing@amgen-edi.example',
    'Bristol Myers Squibb': 'contracts@bms-edi.example',
    Teva: 'edi@teva-contracts.example',
    Viatris: 'gpo@viatris-edi.example',
    Sandoz: 'pv@sandoz-edi.example',
  }
  const assignees = SEED_USERS
  let n = 0
  for (let day = new Date(yearStart); day <= now; day = addDays(day, 1)) {
    const dow = day.getDay()
    const weekend = dow === 0 || dow === 6
    const count = weekend ? int(r, 0, 2) : int(r, 6, 13)
    const isToday = isoDay(day) === isoDay(now)
    for (let i = 0; i < count; i++) {
      const m = pick(r, MANUFACTURERS)
      const category = weighted(r, categories)
      const received = new Date(day.getTime() + int(r, 6, 17) * HOUR_MS + int(r, 0, 59) * 60_000)
      if (received.getTime() > now.getTime()) continue
      const ageH = (now.getTime() - received.getTime()) / HOUR_MS
      const resolveProb = ageH < 4 ? 0.2 : ageH < 24 ? 0.55 : ageH < 72 ? 0.85 : 0.985
      const roll = r()
      const status: EmailStatus = roll < resolveProb ? 'RESOLVED' : roll < resolveProb + (1 - resolveProb) * 0.45 ? 'IN_PROGRESS' : 'OPEN'
      const c = contractNumber(r, m, now.getFullYear())
      const subject = pick(r, subjects[category])
        .replace('{m}', m.name)
        .replace('{c}', c)
        .replace('{n}', String(int(r, 1, 4)))
      const id = `EML-${String(++n).padStart(5, '0')}`
      const resolvedAt =
        status === 'RESOLVED'
          ? new Date(Math.min(now.getTime(), received.getTime() + int(r, 20, isToday ? 120 : 2800) * 60_000))
          : undefined

      // Folder lifecycle: everything lands in the Inbox first, then the mailbox story diverges.
      //  - resolved (= left the Inbox): mostly archived shortly after; a slice goes to another
      //    folder instead (resolved but never archived - matches the app rule).
      //  - still open after a day: some get swept into another folder and go invisible ("stuck").
      let currentFolder = 'Inbox'
      let archivedAt: Date | undefined
      let lastFolderChangeAt = received
      if (resolvedAt) {
        const dest = r() < 0.8 ? 'Archive' : pick(r, ['To Process', 'Junk Email'])
        const moved = new Date(Math.min(now.getTime(), resolvedAt.getTime() + int(r, 5, 720) * 60_000))
        movements.push({ messageId: id, fromFolder: 'Inbox', toFolder: dest, movedAt: moved.toISOString() })
        currentFolder = dest
        lastFolderChangeAt = moved
        if (dest !== 'Inbox') archivedAt = moved
      } else if (ageH >= 24 && r() < 0.35) {
        const stuckIn = pick(r, STUCK_FOLDERS)
        const moved = new Date(received.getTime() + int(r, 2, Math.max(3, Math.min(48, Math.floor(ageH)))) * HOUR_MS)
        movements.push({ messageId: id, fromFolder: 'Inbox', toFolder: stuckIn, movedAt: moved.toISOString() })
        currentFolder = stuckIn
        lastFolderChangeAt = moved
        if (stuckIn !== 'Inbox') archivedAt = moved
      }

      out.push({
        id,
        receivedAt: received.toISOString(),
        subject,
        fromAddress: senders[m.name],
        category,
        status,
        resolvedAt: resolvedAt?.toISOString(),
        assignedTo: status === 'OPEN' && r() < 0.5 ? undefined : pick(r, assignees),
        contractNumber: c,
        currentFolder,
        archivedAt: archivedAt?.toISOString(),
        lastFolderChangeAt: lastFolderChangeAt.toISOString(),
      })
    }
  }
  return { emails: out, movements }
}

function genDailyStats(now: Date): Edi845DailyStat[] {
  const r = mulberry32(845_002)
  const out: Edi845DailyStat[] = []
  const yearStart = startOfYear(now)
  const totalDays = Math.max(1, Math.round((startOfDay(now).getTime() - yearStart.getTime()) / DAY_MS))
  for (let day = new Date(yearStart); day <= now; day = addDays(day, 1)) {
    const dow = day.getDay()
    const weekend = dow === 0 || dow === 6
    const dayIdx = Math.round((startOfDay(day).getTime() - yearStart.getTime()) / DAY_MS)
    const progress = dayIdx / totalDays
    const isToday = isoDay(day) === isoDay(now)
    // Mid-week peaks, Monday catch-up spike.
    const dowFactor = weekend ? 0.08 : dow === 1 ? 1.35 : dow === 3 ? 1.2 : 1
    const monthEndBoost = day.getDate() >= 27 ? 1.25 : 1
    for (const m of MANUFACTURERS) {
      for (const kind of ['PRICING', 'ROSTER'] as ComparisonKind[]) {
        const base = kind === 'PRICING' ? 95 : 42
        let received = Math.round(base * m.weight * dowFactor * monthEndBoost * (0.7 + r() * 0.7))
        if (received <= 0) continue
        if (isToday) received = Math.round(received * 0.7)
        const failRate = (kind === 'PRICING' ? 0.09 : 0.11) - progress * 0.055 + (r() - 0.5) * 0.02
        const failed = Math.max(0, Math.round(received * Math.max(0.012, failRate)))
        const recent = (now.getTime() - day.getTime()) / DAY_MS
        const pendingRate = isToday ? 0.22 : recent < 2 ? 0.04 : recent < 4 ? 0.01 : 0
        const pending = Math.round(received * pendingRate)
        const loaded = Math.max(0, received - failed - pending)
        const autoRate = 0.76 + progress * 0.17 + (r() - 0.5) * 0.03
        const autoLoaded = Math.round(loaded * Math.min(0.97, autoRate))
        out.push({
          day: isoDay(day),
          manufacturer: m.name,
          gpo: m.gpo,
          kind,
          received,
          loaded,
          failed,
          pending,
          autoLoaded,
        })
      }
    }
  }
  return out
}

function genExceptions(now: Date): Edi845ExceptionLine[] {
  const r = mulberry32(845_003)
  const customerRng = mulberry32(845_004)
  const customers: Customer[] = CUSTOMER_SEEDS.map((c, i) => ({
    name: c.name,
    account: `SAP-${100230 + i * 17}`,
    dea: deaNumber(customerRng, c.initial),
    hin: hinNumber(customerRng),
  }))
  const codes = Object.entries(EXCEPTION_DEFS).map(([code, d]) => ({ v: code as ExceptionCode, w: d.weight }))
  const out: Edi845ExceptionLine[] = []
  const total = 168
  const todayStart = startOfDay(now).getTime()
  const weekStart = addDays(startOfDay(now), -((startOfDay(now).getDay() + 6) % 7)).getTime()
  for (let i = 0; i < total; i++) {
    // 15 today, ~40 earlier this week, remainder spread over YTD (weighted to recent).
    let receivedMs: number
    if (i < 15) receivedMs = todayStart + r() * Math.max(HOUR_MS, now.getTime() - todayStart)
    else if (i < 55 && weekStart < todayStart) receivedMs = weekStart + r() * (todayStart - weekStart)
    else receivedMs = startOfYear(now).getTime() + Math.pow(r(), 0.55) * (weekStart - startOfYear(now).getTime())
    receivedMs = Math.min(receivedMs, now.getTime() - 60_000)
    const received = new Date(receivedMs)

    const code = weighted(r, codes)
    const def = EXCEPTION_DEFS[code]
    const m = pick(r, MANUFACTURERS)
    const mProducts = PRODUCTS.filter((p) => p.manufacturer === m.name)
    const product = pick(r, mProducts)
    const customer = pick(r, customers)
    const c = contractNumber(r, m, now.getFullYear())
    const effOffsetDays =
      code === 'FUTURE_EFFECTIVE' ? int(r, 20, 120) : code === 'EXPIRED_EFFECTIVE' ? -int(r, 400, 600) : -int(r, 0, 60)
    const eff = addDays(received, effOffsetDays)
    const expiry = addDays(eff, code === 'EXPIRED_EFFECTIVE' ? 365 : int(r, 365, 1095))

    const line: Edi845ExceptionLine = {
      id: `EX845-${String(10000 + i)}`,
      category: def.category,
      reasonCode: code,
      reasonLabel: def.label,
      severity: def.severity,
      contractNumber: c,
      manufacturer: m.name,
      gpo: m.gpo,
      batchId: `845-${isoDay(received).replaceAll('-', '')}-${String(int(r, 1, 48)).padStart(3, '0')}`,
      receivedAt: received.toISOString(),
      effectiveDate: isoDay(eff),
      expirationDate: isoDay(expiry),
      isQuieted: false,
    }

    if (def.category === 'PRICING_845') {
      line.ndc = product.ndc
      line.itemDescription = product.name
      line.uom = product.uom
      const sap = product.price
      line.sapPrice = sap
      if (code === 'PRICE_VARIANCE') line.ediPrice = round2(sap * (1 + (r() < 0.6 ? -1 : 1) * (0.03 + r() * 0.19)))
      else line.ediPrice = round2(sap * (1 + (r() - 0.5) * 0.004))
      if (code === 'INVALID_NDC') {
        line.ndc = pick(r, [product.ndc.slice(0, -1), product.ndc.replace(/-/g, '').slice(0, 9), '00000-0000-00', ''])
        line.sapPrice = undefined
        if (!line.ndc) line.itemDescription = '(no NDC on 845 line)'
      }
      if (code === 'UOM_MISMATCH') line.uom = product.uom === 'EA' ? 'CS' : 'EA'
    } else {
      line.customerName = customer.name
      line.customerAccount = customer.account
      line.deaNumber = customer.dea
      line.hin = customer.hin
      if (code === 'UNMATCHED_DEA') line.deaNumber = deaNumber(r, customer.name[0]).slice(0, 2) + String(int(r, 1000000, 9999999))
      if (code === 'UNMATCHED_HIN') line.hin = hinNumber(r)
      if (code === 'INACTIVE_CUSTOMER') line.customerAccount = `SAP-9${int(r, 10000, 99999)} (inactive)`
    }
    out.push(line)
  }

  // Seed a handful of already-quieted lines so the Quieted view has audit history.
  const reasonsByCode: Partial<Record<ExceptionCode, string>> = {
    FUTURE_EFFECTIVE: 'Known future effective date',
    DUPLICATE_LINE: 'Duplicate 845 re-transmission',
    INVALID_NDC: 'Non-stock NDC / out of distribution scope',
    INACTIVE_CUSTOMER: 'Awaiting customer master onboarding',
  }
  let seeded = 0
  for (const line of out) {
    const reason = reasonsByCode[line.reasonCode]
    if (!reason || seeded >= 14 || line.id.charCodeAt(line.id.length - 1) % 2 !== 0) continue
    const quietedAt = new Date(new Date(line.receivedAt).getTime() + int(r, 20, 300) * 60_000)
    if (quietedAt.getTime() > now.getTime()) continue
    line.isQuieted = true
    line.quietReason = reason
    line.quietedBy = pick(r, SEED_USERS)
    line.quietedAt = quietedAt.toISOString()
    seeded++
  }
  return out.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
}

function genComparison(now: Date): EdiVsSapComparisonRow[] {
  const r = mulberry32(845_005)
  const customerRng = mulberry32(845_004)
  const customers: Customer[] = CUSTOMER_SEEDS.map((c, i) => ({
    name: c.name,
    account: `SAP-${100230 + i * 17}`,
    dea: deaNumber(customerRng, c.initial),
    hin: hinNumber(customerRng),
  }))
  const out: EdiVsSapComparisonRow[] = []
  const todayStart = startOfDay(now).getTime()
  for (let i = 0; i < 96; i++) {
    const kind: ComparisonKind = i < 62 ? 'PRICING' : 'ROSTER'
    const m = pick(r, MANUFACTURERS)
    const product = pick(r, PRODUCTS.filter((p) => p.manufacturer === m.name))
    const customer = pick(r, customers)
    const age = i < 12 ? 0 : i < 30 ? int(r, 1, 4) : int(r, 5, 200)
    const received = new Date(Math.min(now.getTime() - 60_000, todayStart - age * DAY_MS + int(r, 7, 15) * HOUR_MS))
    const eff = addDays(received, -int(r, 0, 45))
    const exp = addDays(eff, 365 * int(r, 1, 3))
    const row: EdiVsSapComparisonRow = {
      id: `CMP-${String(2000 + i)}`,
      kind,
      contractNumber: contractNumber(r, m, now.getFullYear()),
      manufacturer: m.name,
      gpo: m.gpo,
      ediReceivedAt: received.toISOString(),
      ediEffective: isoDay(eff),
      ediExpiration: isoDay(exp),
      sapConditionStatus: 'ACTIVE',
      issues: [],
    }
    const issues: ComparisonIssue[] = []
    if (kind === 'PRICING') {
      row.ndc = product.ndc
      row.itemDescription = product.name
      row.ediUom = product.uom
      row.sapUom = product.uom
      row.ediPrice = product.price
      row.sapPrice = product.price
      row.sapEffective = isoDay(eff)
      row.sapExpiration = isoDay(exp)
      const scenario = weighted(r, [
        { v: 'clean', w: 38 },
        { v: 'price', w: 26 },
        { v: 'uom', w: 10 },
        { v: 'dates', w: 14 },
        { v: 'missing', w: 8 },
        { v: 'multi', w: 4 },
      ] as const)
      if (scenario === 'price' || scenario === 'multi') {
        row.sapPrice = round2(product.price * (1 + (r() < 0.5 ? -1 : 1) * (0.015 + r() * 0.15)))
      }
      if (scenario === 'uom' || scenario === 'multi') row.sapUom = product.uom === 'EA' ? 'CS' : 'EA'
      if (scenario === 'dates' || scenario === 'multi') {
        row.sapEffective = isoDay(addDays(eff, int(r, 3, 40)))
        row.sapExpiration = isoDay(addDays(exp, -int(r, -20, 60)))
      }
      if (scenario === 'missing') {
        row.sapPrice = undefined
        row.sapUom = undefined
        row.sapEffective = undefined
        row.sapExpiration = undefined
        row.sapConditionStatus = r() < 0.5 ? 'NOT_FOUND' : 'BLOCKED'
      }
    } else {
      row.customerName = customer.name
      row.deaNumber = customer.dea
      row.hin = customer.hin
      row.ediRosterStatus = weighted<RosterStatus>(r, [
        { v: 'ACTIVE', w: 6 },
        { v: 'ADD', w: 3 },
        { v: 'DROP', w: 2 },
      ])
      row.sapRosterStatus = row.ediRosterStatus === 'ADD' ? 'NONE' : 'ACTIVE'
      row.sapEffective = isoDay(eff)
      row.sapExpiration = isoDay(exp)
      const scenario = weighted(r, [
        { v: 'clean', w: 40 },
        { v: 'dea', w: 18 },
        { v: 'hin', w: 14 },
        { v: 'dates', w: 14 },
        { v: 'status', w: 14 },
      ] as const)
      if (scenario === 'dea') row.deaNumber = undefined
      if (scenario === 'hin') row.hin = undefined
      if (scenario === 'dates') {
        row.sapEffective = isoDay(addDays(eff, int(r, 5, 60)))
        row.sapExpiration = isoDay(addDays(exp, -int(r, 10, 120)))
      }
      if (scenario === 'status' && row.ediRosterStatus === 'ACTIVE') row.sapRosterStatus = 'NONE'
      if (row.sapRosterStatus === 'NONE') row.sapConditionStatus = 'INACTIVE'
    }

    // Derive issues from the data so the grid and the badges can never disagree.
    if (row.sapConditionStatus === 'NOT_FOUND' || row.sapConditionStatus === 'BLOCKED') issues.push('MISSING_IN_SAP')
    if (row.ediPrice !== undefined && row.sapPrice !== undefined) {
      row.priceDelta = round2(row.ediPrice - row.sapPrice)
      row.priceDeltaPct = round2(((row.ediPrice - row.sapPrice) / row.sapPrice) * 100)
      if (Math.abs(row.priceDeltaPct) >= 0.5) issues.push('PRICE_DELTA')
    }
    if (row.ediUom && row.sapUom && row.ediUom !== row.sapUom) issues.push('UOM_MISMATCH')
    if (row.sapEffective && row.sapExpiration && (row.sapEffective !== row.ediEffective || row.sapExpiration !== row.ediExpiration)) {
      issues.push('DATE_OVERLAP')
    }
    if (kind === 'ROSTER') {
      if (!row.deaNumber || !row.hin) issues.push('MISSING_DEA_HIN')
      if (row.ediRosterStatus === 'ACTIVE' && row.sapRosterStatus !== 'ACTIVE') issues.push('ROSTER_STATUS_DIFF')
    }
    row.issues = issues
    out.push(row)
  }
  return out.sort((a, b) => b.ediReceivedAt.localeCompare(a.ediReceivedAt))
}

function genUnloaded(now: Date): UnloadedContractRecord[] {
  const r = mulberry32(845_006)
  const out: UnloadedContractRecord[] = []
  const actions: Record<SapPostingStatus, string> = {
    MISSING: 'Create contract header + condition records in SAP, then load 845 pricing/roster',
    UNPOSTED: 'Release staged 845 batch to SAP posting queue',
    PARTIAL: 'Reprocess failed lines; confirm roster eligibility before re-post',
  }
  for (let i = 0; i < 14; i++) {
    const m = MANUFACTURERS[i % MANUFACTURERS.length]
    const source = weighted<ContractSource>(r, [
      { v: 'EDI_845', w: 7 },
      { v: 'EMAIL', w: 4 },
      { v: 'PORTAL', w: 3 },
    ])
    const sapStatus = weighted<SapPostingStatus>(r, [
      { v: 'MISSING', w: 5 },
      { v: 'UNPOSTED', w: 5 },
      { v: 'PARTIAL', w: 3 },
    ])
    const pricing = int(r, 8, 420)
    const roster = int(r, 0, 260)
    const detected = new Date(now.getTime() - (i < 3 ? int(r, 1, 8) * HOUR_MS : int(r, 1, 80) * DAY_MS / 2))
    const eff = addDays(detected, int(r, -10, 45))
    out.push({
      contractNumber: contractNumber(r, m, now.getFullYear()),
      manufacturer: m.name,
      gpo: m.gpo,
      effectiveDate: isoDay(eff),
      expirationDate: isoDay(addDays(eff, 365 * int(r, 1, 3))),
      lineCount: pricing + roster,
      pricingLineCount: pricing,
      rosterLineCount: roster,
      source,
      detectedAt: detected.toISOString(),
      sapStatus,
      stagingStatus: 'NOT_STAGED',
      suggestedAction: actions[sapStatus],
    })
  }
  // Make the demo's "STAGED" path visible out of the box.
  out[5].stagingStatus = 'STAGED'
  out[5].stagedBy = 'S. Whitfield'
  out[5].stagedAt = new Date(now.getTime() - 3 * HOUR_MS).toISOString()
  return out.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt))
}

function seedRules(now: Date): QuietRule[] {
  return [
    {
      id: 'QR-001',
      name: 'Future-dated Pfizer 845 lines',
      reasonCode: 'FUTURE_EFFECTIVE',
      manufacturer: 'Pfizer',
      reason: 'Known future effective date',
      expiresInDays: 30,
      enabled: true,
      createdBy: 'M. Alvarez',
      createdAt: new Date(now.getTime() - 21 * DAY_MS).toISOString(),
      matchCount: 0,
    },
    {
      id: 'QR-002',
      name: 'Duplicate re-transmissions',
      reasonCode: 'DUPLICATE_LINE',
      reason: 'Duplicate 845 re-transmission',
      enabled: true,
      createdBy: 'J. Okafor',
      createdAt: new Date(now.getTime() - 40 * DAY_MS).toISOString(),
      matchCount: 0,
    },
  ]
}

let cached: MockDataset | undefined

/** Demo only: customer-not-on-contract rows share a contract that is still not loaded, so the workbench pill has something to mark. */
function tieRosterMissesToUnloaded(exceptions: Edi845ExceptionLine[], unloaded: UnloadedContractRecord[]) {
  if (!unloaded.length) return
  let i = 0
  for (const line of exceptions) {
    if (line.reasonCode !== 'CUSTOMER_NOT_ON_CONTRACT') continue
    const contract = unloaded[i % unloaded.length]
    line.contractNumber = contract.contractNumber
    line.manufacturer = contract.manufacturer
    line.gpo = contract.gpo
    i++
  }
}

export function getMockDataset(): MockDataset {
  if (cached) return cached
  const now = new Date()
  const emailData = genEmails(now)
  const unloadedContracts = genUnloaded(now)
  const exceptions = genExceptions(now)
  tieRosterMissesToUnloaded(exceptions, unloadedContracts)
  cached = {
    now: now.toISOString(),
    emails: emailData.emails,
    emailMovements: emailData.movements,
    dailyStats: genDailyStats(now),
    unloadedContracts,
    comparison: genComparison(now),
    exceptions,
    quietRules: seedRules(now),
  }
  return cached
}
