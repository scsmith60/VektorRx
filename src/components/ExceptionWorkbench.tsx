import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, BellOff, Bell, Download, Keyboard, Search, VolumeX, X } from 'lucide-react'
import type { Edi845ExceptionLine, ExceptionCategory, ExceptionCode, QuietDraft, QuietRule, QuietRuleDraft, Timeframe } from '../types'
import { countWorkbenchUnloadedRosterLines, listWorkbenchExceptions, listWorkbenchReasonCounts } from '../services/vektorRxApi'
import { EXCEPTION_RECEIVED_DAYS } from '../lib/dates'
import type { Permissions } from '../auth/roles'
import { isUnmatchedReason, reasonCountsForView, splitRosterReasonCounts } from '../lib/exceptionQueue'
import { CATEGORY_LABELS, EXCEPTION_CODES, SEVERITY_RANK } from '../lib/labels'
import { downloadCsv, fmtMoney } from '../lib/format'
import { formatDate, formatDateTime, relativeTime } from '../lib/dates'
import { Badge, EmptyState, Modal, SectionHeader } from './ui'
import { cx, severityTone } from './uiUtils'
import { QuietDialog, RuleDialog } from './QuietDialogs'
import { QuietRulesPanel } from './QuietRulesPanel'
import { PriceConversionPanel } from './PriceConversionPanel'
import { withQuiet, withoutQuiet, type QuietState } from '../lib/quiet'

type View = 'CONTRACT_HEADER' | 'PRICING_845' | 'ROSTERING_845' | 'UNMATCHED_IDS' | 'QUIETED' | 'RULES'
type SortKey =
  | 'severity'
  | 'reason'
  | 'contract'
  | 'manufacturer'
  | 'ndc'
  | 'ediPrice'
  | 'sapPrice'
  | 'variance'
  | 'uom'
  | 'customer'
  | 'tradeOrg'
  | 'dea'
  | 'hin'
  | 'id340b'
  | 'line'
  | 'quietReason'
  | 'quietedBy'
  | 'quietedAt'
  | 'quietExpires'
  | 'source'
  | 'effective'
  | 'expiration'
  | 'sapEffective'
  | 'sapExpiration'
  | 'dateDiff'
  | 'batch'
  | 'received'
const PAGE_SIZE = 200

interface Props {
  exceptions: Edi845ExceptionLine[]
  /** Contract numbers still on Contracts Not Loaded. Roster lines for these are open because SAP has no contract to match. */
  unloadedContractNumbers?: string[]
  timeframe: Timeframe
  totalCounts?: { pricing: number; roster: number; unmatched?: number; quieted: number }
  rules: QuietRule[]
  showQuieted: boolean
  perms: Permissions
  /** Handlers resolve true on success (they surface their own error toasts). */
  onQuiet: (ids: string[], draft: QuietDraft, rule?: QuietRuleDraft) => Promise<boolean>
  onUnquiet: (ids: string[]) => Promise<boolean>
  onCreateRule: (draft: QuietRuleDraft) => Promise<boolean>
  onToggleRule: (id: string, enabled: boolean) => Promise<boolean>
  onDeleteRule: (rule: QuietRule) => Promise<boolean>
  /** Quiet/restore results applied to loaded rows in place, so the list keeps its scroll position. */
  quietPatch?: QuietPatch | null
  /** Bumped when quiet rules change; reloads the list from the first page. */
  reloadToken?: number
}

export interface QuietPatch {
  seq: number
  ids: string[]
  /** null = restored to the active queue. */
  quiet: QuietState | null
}

function contractKeys(n: string): string[] {
  const t = n.trim()
  if (!t) return []
  const stripped = t.replace(/^0+/, '') || t
  return stripped === t ? [t] : [t, stripped]
}

function contractKeySet(newlineJoined: string): Set<string> {
  const keys = new Set<string>()
  for (const n of newlineJoined.split('\n')) for (const k of contractKeys(n)) keys.add(k)
  return keys
}

function cents(n: number): number {
  return Math.round(n * 100) / 100
}

function priceVar(l: Edi845ExceptionLine): number | null {
  if (l.ediPrice == null || l.sapPrice == null || l.sapPrice === 0) return null
  const sap = cents(l.sapPrice)
  if (sap === 0) return null
  return ((cents(l.ediPrice) - sap) / sap) * 100
}

function compareBy(key: SortKey, a: Edi845ExceptionLine, b: Edi845ExceptionLine): number {
  const str = (x?: string | null) => (x ?? '').toLowerCase()
  const num = (x?: number | null) => (x == null || Number.isNaN(x) ? Number.NEGATIVE_INFINITY : x)
  switch (key) {
    case 'severity':
      return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    case 'reason':
      return a.reasonLabel.localeCompare(b.reasonLabel) || a.reasonCode.localeCompare(b.reasonCode)
    case 'contract':
      return a.contractNumber.localeCompare(b.contractNumber)
    case 'manufacturer':
      return a.manufacturer.localeCompare(b.manufacturer) || str(a.gpo).localeCompare(str(b.gpo))
    case 'ndc':
      return str(a.ndc).localeCompare(str(b.ndc)) || str(a.itemDescription).localeCompare(str(b.itemDescription))
    case 'ediPrice':
      return num(a.ediPrice) - num(b.ediPrice)
    case 'sapPrice':
      return num(a.sapPrice) - num(b.sapPrice)
    case 'variance':
      return num(priceVar(a)) - num(priceVar(b))
    case 'uom':
      return str(a.uom).localeCompare(str(b.uom))
    case 'customer':
      return str(a.customerName).localeCompare(str(b.customerName)) || str(a.customerAccount).localeCompare(str(b.customerAccount))
    case 'tradeOrg':
      return str(a.tradeOrg).localeCompare(str(b.tradeOrg))
    case 'dea':
      return str(a.deaNumber).localeCompare(str(b.deaNumber))
    case 'hin':
      return str(a.hin).localeCompare(str(b.hin))
    case 'id340b':
      return str(a.id340b).localeCompare(str(b.id340b))
    case 'line':
      return str(a.ndc).localeCompare(str(b.ndc)) || str(a.customerName).localeCompare(str(b.customerName)) || a.id.localeCompare(b.id)
    case 'quietReason':
      return str(a.quietReason).localeCompare(str(b.quietReason))
    case 'quietedBy':
      return str(a.quietedBy).localeCompare(str(b.quietedBy))
    case 'quietedAt':
      return str(a.quietedAt).localeCompare(str(b.quietedAt))
    case 'quietExpires':
      return str(a.quietExpiresAt).localeCompare(str(b.quietExpiresAt))
    case 'source':
      return sourceLabel(a).localeCompare(sourceLabel(b))
    case 'effective':
      return a.effectiveDate.localeCompare(b.effectiveDate)
    case 'expiration':
      return a.expirationDate.localeCompare(b.expirationDate)
    case 'sapEffective':
      return str(a.sapEffectiveDate).localeCompare(str(b.sapEffectiveDate))
    case 'sapExpiration':
      return str(a.sapExpirationDate).localeCompare(str(b.sapExpirationDate))
    case 'dateDiff':
      return dateDiffLabel(a).localeCompare(dateDiffLabel(b))
    case 'batch':
      return a.batchId.localeCompare(b.batchId)
    case 'received':
      return a.receivedAt.localeCompare(b.receivedAt)
  }
}

function sourceLabel(line: Edi845ExceptionLine): string {
  if (line.sourceAgent === 'mira') return 'Mira manual'
  if (line.sourceAgent === 'traceplus') return 'TracePlus'
  if (line.sourceAgent === 'manual') return 'Manual'
  return '845'
}

const EXPORT_SHARED = ['id', 'reasonCode', 'reasonLabel', 'severity', 'contractNumber', 'manufacturer', 'gpo', 'sourceAgent'] as const
const EXPORT_DATES = ['dateScope', 'effectiveDate', 'expirationDate', 'sapEffectiveDate', 'sapExpirationDate', 'differs', 'batchId', 'receivedAt'] as const
const EXPORT_QUIET = ['isQuieted', 'quietReason', 'quietedBy', 'quietedAt', 'quietExpiresAt'] as const
const EXPORT_PRICING = ['ndc', 'itemDescription', 'sapProductNumber', 'ediPrice', 'sapPrice', 'uom'] as const
const EXPORT_ROSTER = ['customerName', 'customerAccount', 'tradeOrg', 'deaNumber', 'hin', 'id340b', 'fuzzyMatch', 'fuzzyMatchReason', 'fuzzySapName'] as const

/** Columns that belong to the open tab. Customer fields stay off the contract-header and pricing exports. */
function exportColumns(view: View, includeQuiet: boolean): string[] {
  const quiet = includeQuiet ? [...EXPORT_QUIET] : []
  if (view === 'CONTRACT_HEADER') return [...EXPORT_SHARED, ...EXPORT_DATES, ...quiet]
  if (view === 'PRICING_845') return [...EXPORT_SHARED, ...EXPORT_PRICING, ...EXPORT_DATES, ...quiet]
  if (view === 'ROSTERING_845' || view === 'UNMATCHED_IDS') return [...EXPORT_SHARED, ...EXPORT_ROSTER, ...EXPORT_DATES, ...quiet]
  return [...EXPORT_SHARED, 'category', ...EXPORT_PRICING, ...EXPORT_ROSTER, ...EXPORT_DATES, ...quiet]
}

/** Header date mismatches are one contract fact. Older syncs stored one row per roster line. */
function collapseContractHeaderRows(rows: Edi845ExceptionLine[]): Edi845ExceptionLine[] {
  const seen = new Set<string>()
  const out: Edi845ExceptionLine[] = []
  for (const row of rows) {
    const key = [
      row.reasonCode,
      row.contractNumber,
      row.manufacturer,
      row.effectiveDate,
      row.expirationDate,
      row.sapEffectiveDate ?? '',
      row.sapExpirationDate ?? '',
    ].join('|')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }
  return out
}

function dateDiffLabel(line: Edi845ExceptionLine): string {
  const scope = line.dateScope === 'contract' ? 'Contract' : line.dateScope === 'customer' ? 'Customer' : line.dateScope === 'product' ? 'Product' : ''
  if (!line.dateScope && !line.sapEffectiveDate && !line.sapExpirationDate) return 'SAP date not saved yet'
  const parts: string[] = []
  if ((line.sapEffectiveDate ?? '') !== line.effectiveDate) parts.push('effective')
  if ((line.sapExpirationDate ?? '') !== line.expirationDate) parts.push('expiration')
  const differs = parts.length ? `${parts.join(' and ')} differs` : 'dates match'
  return scope ? `${scope}: ${differs}` : differs
}

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

export function ExceptionWorkbench(p: Props) {
  const { exceptions, unloadedContractNumbers = [], rules, showQuieted, perms, timeframe } = p
  const [view, setView] = useState<View>('PRICING_845')
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [rows, setRows] = useState<Edi845ExceptionLine[]>([])
  const [cursor, setCursor] = useState<{ receivedAt: string; id: string } | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const pageRequest = useRef(0)
  const listRef = useRef<HTMLDivElement | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [focusId, setFocusId] = useState<string | null>(null)
  const [codeFilter, setCodeFilter] = useState<ExceptionCode | null>(null)
  const [unloadedOnly, setUnloadedOnly] = useState(false)
  const [unloadedCount, setUnloadedCount] = useState<number | null>(null)
  // The parent rebuilds this array on every render; key memos off its contents so the list doesn't reload.
  const unloadedSig = unloadedContractNumbers.join('\n')
  const unloadedKeys = useMemo(() => contractKeySet(unloadedSig), [unloadedSig])
  const unloadedQueryNumbers = useMemo(() => [...unloadedKeys], [unloadedKeys])
  const contractNotLoaded = useCallback(
    (contractNumber: string) => contractKeys(contractNumber).some((k) => unloadedKeys.has(k)),
    [unloadedKeys],
  )
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'severity', dir: 'asc' })
  const [quietTargets, setQuietTargets] = useState<Edi845ExceptionLine[] | null>(null)
  const [ruleSeed, setRuleSeed] = useState<Partial<QuietRuleDraft> | null>(null)
  const [ruleToDelete, setRuleToDelete] = useState<QuietRule | null>(null)
  const [busy, setBusy] = useState(false)
  const [showKeys, setShowKeys] = useState(false)
  const lastClicked = useRef<string | null>(null)
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>())

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [query])

  const unloadedFilterOn = view === 'ROSTERING_845' && unloadedOnly
  // Only a change in the not-loaded set while that filter is on should reload the list.
  const unloadedFilterSig = unloadedFilterOn ? unloadedSig : ''

  const loadPage = useCallback(
    async (reset: boolean, nextCursor: { receivedAt: string; id: string } | null) => {
      if (view === 'RULES') return
      const id = reset ? ++pageRequest.current : pageRequest.current
      setLoadingMore(true)
      if (reset) setLoadError(null)
      try {
        const req = {
          view,
          query: debouncedQuery,
          reasonCode: codeFilter ?? (unloadedFilterOn ? 'CUSTOMER_NOT_ON_CONTRACT' : undefined),
          // Contract not loaded is its own filter. A reason chip must not keep that contract list,
          // or date conflicts and the other roster reasons come back empty.
          contractNumbers: unloadedFilterOn && !codeFilter ? [...contractKeySet(unloadedFilterSig)] : undefined,
          showQuieted,
          cursor: reset ? undefined : nextCursor ?? undefined,
          limit: PAGE_SIZE,
        } as const
        // These queries take milliseconds normally; timeouts happen while the sync agent saturates the database.
        const delaysMs = [1000, 2000, 4000]
        let page: Awaited<ReturnType<typeof listWorkbenchExceptions>>
        for (let attempt = 0; ; attempt += 1) {
          try {
            page = await listWorkbenchExceptions(timeframe, req)
            break
          } catch (err) {
            const timedOut = /timeout|timed out/i.test(err instanceof Error ? err.message : String(err))
            if (!timedOut || attempt >= delaysMs.length || id !== pageRequest.current) throw err
            await new Promise((r) => window.setTimeout(r, delaysMs[attempt]))
            if (id !== pageRequest.current) return
          }
        }
        if (id !== pageRequest.current) return
        setRows((current) => {
          if (reset) return page.rows
          const seen = new Set(current.map((line) => line.id))
          return [...current, ...page.rows.filter((line) => !seen.has(line.id))]
        })
        setCursor(page.next)
        setHasMore(Boolean(page.next))
      } catch (err) {
        if (id !== pageRequest.current) return
        setLoadError(err instanceof Error ? err.message : 'Could not load exceptions')
        if (reset) setRows([])
      } finally {
        if (id === pageRequest.current) setLoadingMore(false)
      }
    },
    [view, debouncedQuery, codeFilter, unloadedFilterOn, unloadedFilterSig, showQuieted, timeframe],
  )

  const reloadToken = p.reloadToken ?? 0
  useEffect(() => {
    setRows([])
    setCursor(null)
    setHasMore(false)
    if (view === 'RULES') return
    void loadPage(true, null)
  }, [loadPage, view, reloadToken])

  const quietPatch = p.quietPatch
  const [appliedPatchSeq, setAppliedPatchSeq] = useState(quietPatch?.seq ?? 0)
  if (quietPatch && quietPatch.seq !== appliedPatchSeq) {
    setAppliedPatchSeq(quietPatch.seq)
    const ids = new Set(quietPatch.ids)
    const q = quietPatch.quiet
    setRows((cur) => cur.map((l) => (ids.has(l.id) ? (q ? withQuiet(l, q) : withoutQuiet(l)) : l)))
  }

  const searched = rows
  const [rosterReasonCounts, setRosterReasonCounts] = useState<Record<string, number> | null>(null)
  const counts = useMemo(() => {
    const all = exceptions
    const pricing = p.totalCounts?.pricing ?? all.filter((l) => l.category === 'PRICING_845' && !l.isQuieted).length
    const quieted = p.totalCounts?.quieted ?? all.filter((l) => l.isQuieted).length
    if (rosterReasonCounts) {
      const split = splitRosterReasonCounts(rosterReasonCounts)
      return { pricing, roster: split.roster, unmatched: split.unmatched, quieted }
    }
    if (p.totalCounts) return { pricing, roster: undefined, unmatched: undefined, quieted }
    const openRoster = all.filter((l) => l.category === 'ROSTERING_845' && !l.isQuieted)
    return {
      pricing,
      roster: openRoster.filter((l) => !isUnmatchedReason(l.reasonCode)).length,
      unmatched: openRoster.filter((l) => isUnmatchedReason(l.reasonCode)).length,
      quieted,
    }
  }, [exceptions, p.totalCounts, rosterReasonCounts])
  const queueBase = useMemo(() => {
    if (view === 'QUIETED') return searched.filter((l) => l.isQuieted)
    if (view === 'RULES') return []
    if (view === 'CONTRACT_HEADER') {
      return searched.filter(
        (l) => (l.reasonCode === 'ROSTER_CONTRACT_DATES' || l.reasonCode === 'PRICE_CONTRACT_DATES') && (showQuieted || !l.isQuieted),
      )
    }
    if (view === 'UNMATCHED_IDS') {
      return searched.filter((l) => l.category === 'ROSTERING_845' && isUnmatchedReason(l.reasonCode) && (showQuieted || !l.isQuieted))
    }
    if (view === 'ROSTERING_845') {
      return searched.filter((l) => l.category === 'ROSTERING_845' && !isUnmatchedReason(l.reasonCode) && (showQuieted || !l.isQuieted))
    }
    return searched.filter((l) => l.category === view && (showQuieted || !l.isQuieted))
  }, [searched, view, showQuieted])

  const [serverReasonCounts, setServerReasonCounts] = useState<Record<string, number> | null>(null)
  const [serverCountsFailed, setServerCountsFailed] = useState(false)
  const [contractHeaderCount, setContractHeaderCount] = useState<number | undefined>(undefined)

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      listWorkbenchReasonCounts(timeframe, 'ROSTERING_845'),
      listWorkbenchReasonCounts(timeframe, 'PRICING_845'),
    ])
      .then(([rosterRes, pricingRes]) => {
        if (cancelled) return
        if (rosterRes) setRosterReasonCounts(rosterRes)
        if (!rosterRes && !pricingRes) return
        setContractHeaderCount((rosterRes?.ROSTER_CONTRACT_DATES ?? 0) + (pricingRes?.PRICE_CONTRACT_DATES ?? 0))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [timeframe, p.totalCounts])

  useEffect(() => {
    const reasonView = view === 'PRICING_845' || view === 'ROSTERING_845' || view === 'UNMATCHED_IDS'
    if (!reasonView || debouncedQuery || showQuieted) {
      setServerReasonCounts(null)
      setServerCountsFailed(false)
      return
    }
    let cancelled = false
    const category = view === 'PRICING_845' ? 'PRICING_845' : 'ROSTERING_845'
    void listWorkbenchReasonCounts(timeframe, category)
      .then((res) => {
        if (cancelled) return
        const scoped = res && view !== 'PRICING_845' ? reasonCountsForView(view, res) : res
        setServerReasonCounts(scoped)
        setServerCountsFailed(res === null)
        if (res && category === 'ROSTERING_845') setRosterReasonCounts(res)
      })
      .catch(() => {
        if (cancelled) return
        setServerReasonCounts(null)
        setServerCountsFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [view, timeframe, debouncedQuery, showQuieted, p.totalCounts])

  useEffect(() => {
    if (view !== 'ROSTERING_845' || unloadedQueryNumbers.length === 0 || debouncedQuery || showQuieted) {
      setUnloadedCount(null)
      return
    }
    let cancelled = false
    void countWorkbenchUnloadedRosterLines(timeframe, unloadedQueryNumbers)
      .then((n) => {
        if (!cancelled) setUnloadedCount(n)
      })
      .catch(() => {
        if (!cancelled) setUnloadedCount(null)
      })
    return () => {
      cancelled = true
    }
  }, [view, timeframe, unloadedQueryNumbers, debouncedQuery, showQuieted, reloadToken])

  const codeCounts = useMemo(() => {
    if (serverReasonCounts) {
      return (Object.entries(serverReasonCounts) as [ExceptionCode, number][]).sort((a, b) => b[1] - a[1])
    }
    const m = new Map<ExceptionCode, number>()
    for (const l of queueBase) m.set(l.reasonCode, (m.get(l.reasonCode) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [queueBase, serverReasonCounts])

  const unloadedPillCount = useMemo(() => {
    if (unloadedCount !== null) return unloadedCount
    if (!debouncedQuery && !showQuieted) return null
    return queueBase.filter((l) => l.reasonCode === 'CUSTOMER_NOT_ON_CONTRACT' && contractNotLoaded(l.contractNumber)).length
  }, [unloadedCount, debouncedQuery, showQuieted, queueBase, contractNotLoaded])

  const allChipCount = useMemo(() => {
    if (serverReasonCounts) {
      return Object.values(serverReasonCounts).reduce((sum, n) => sum + n, 0)
    }
    return queueBase.length
  }, [queueBase.length, serverReasonCounts])

  const visible = useMemo(() => {
    const rows = codeFilter ? queueBase.filter((l) => l.reasonCode === codeFilter) : queueBase
    const dir = sort.dir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => compareBy(sort.key, a, b) * dir || b.receivedAt.localeCompare(a.receivedAt))
  }, [queueBase, codeFilter, sort])

  const shown = visible
  // Selection only ever refers to rows that still exist in the current view.
  const selLines = useMemo(() => visible.filter((l) => selected.has(l.id)), [visible, selected])
  const focusLine = shown.find((l) => l.id === focusId) ?? null
  const manufacturers = useMemo(() => [...new Set(exceptions.map((l) => l.manufacturer))].sort(), [exceptions])

  const changeView = (v: View) => {
    setView(v)
    setSelected(new Set())
    setFocusId(null)
    setCodeFilter(null)
    setUnloadedOnly(false)
  }

  const toggle = useCallback((id: string, on?: boolean) => {
    setSelected((s) => {
      const n = new Set(s)
      const next = on ?? !n.has(id)
      if (next) n.add(id)
      else n.delete(id)
      return n
    })
  }, [])

  const onCheck = (id: string, shift: boolean) => {
    if (shift && lastClicked.current) {
      const a = shown.findIndex((l) => l.id === lastClicked.current)
      const b = shown.findIndex((l) => l.id === id)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelected((s) => {
          const n = new Set(s)
          for (let i = lo; i <= hi; i++) n.add(shown[i].id)
          return n
        })
        lastClicked.current = id
        return
      }
    }
    toggle(id)
    lastClicked.current = id
  }

  const allSelected = shown.length > 0 && shown.every((l) => selected.has(l.id))

  /** Lines an action should apply to: the selection, else the focused row. */
  const actionable = useCallback(
    (want: 'quiet' | 'restore'): Edi845ExceptionLine[] => {
      const base = selLines.length ? selLines : focusLine ? [focusLine] : []
      return base.filter((l) => (want === 'quiet' ? !l.isQuieted : l.isQuieted))
    },
    [selLines, focusLine],
  )
  const toQuiet = actionable('quiet')
  const toRestore = actionable('restore')

  const openQuiet = useCallback(() => {
    if (!perms.canQuiet) return
    const t = actionable('quiet')
    if (t.length) setQuietTargets(t)
  }, [perms.canQuiet, actionable])

  const restore = useCallback(async () => {
    if (!perms.canQuiet) return
    const t = actionable('restore')
    if (!t.length) return
    setBusy(true)
    try {
      if (await p.onUnquiet(t.map((l) => l.id))) setSelected(new Set())
    } finally {
      setBusy(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [perms.canQuiet, actionable, p.onUnquiet])

  // Keyboard triage
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      if (quietTargets || ruleSeed || ruleToDelete) return
      if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return
      const idx = focusId ? shown.findIndex((l) => l.id === focusId) : -1
      const move = (d: number) => {
        if (!shown.length) return
        const n = Math.max(0, Math.min(shown.length - 1, (idx < 0 ? (d > 0 ? -1 : shown.length) : idx) + d))
        setFocusId(shown[n].id)
        if (e.shiftKey) toggle(shown[n].id, true)
      }
      switch (e.key) {
        case 'j':
        case 'J':
        case 'ArrowDown':
          e.preventDefault()
          move(1)
          break
        case 'k':
        case 'K':
        case 'ArrowUp':
          e.preventDefault()
          move(-1)
          break
        case 'x':
        case ' ':
          if (focusId) {
            e.preventDefault()
            toggle(focusId)
          }
          break
        case 'a':
          e.preventDefault()
          setSelected(allSelected ? new Set() : new Set(shown.map((l) => l.id)))
          break
        case 'q':
          e.preventDefault()
          openQuiet()
          break
        case 'u':
          e.preventDefault()
          void restore()
          break
        case 'n':
          if (focusLine && perms.canManageRules) {
            e.preventDefault()
            setRuleSeed({ reasonCode: focusLine.reasonCode, manufacturer: focusLine.manufacturer, reason: focusLine.quietReason ?? '' })
          }
          break
        case 'Escape':
          setSelected(new Set())
          break
        case '1':
          changeView('CONTRACT_HEADER')
          break
        case '2':
          changeView('PRICING_845')
          break
        case '3':
          changeView('ROSTERING_845')
          break
        case '4':
          changeView('UNMATCHED_IDS')
          break
        case '5':
          changeView('QUIETED')
          break
        case '6':
          changeView('RULES')
          break
        case '?':
          setShowKeys((v) => !v)
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, focusId, allSelected, quietTargets, ruleSeed, ruleToDelete, openQuiet, restore, focusLine, perms.canManageRules, toggle])

  useEffect(() => {
    const container = listRef.current
    const row = focusId ? rowRefs.current.get(focusId) : null
    if (!container || !row) return
    // Vertical-only scroll: scrollIntoView() snaps horizontal scrollLeft back to 0 on wide tables.
    const cRect = container.getBoundingClientRect()
    const rRect = row.getBoundingClientRect()
    if (rRect.top < cRect.top + 36) container.scrollTop -= cRect.top + 36 - rRect.top
    else if (rRect.bottom > cRect.bottom) container.scrollTop += rRect.bottom - cRect.bottom
  }, [focusId])

  const sortHeader = (key: SortKey, label: string, className = '') => (
    <th className={cx('th cursor-pointer select-none hover:text-slate-100', className)} onClick={() => setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <span className="inline-flex items-center gap-0.5">
        {label}
        {sort.key === key && (sort.dir === 'asc' ? <ArrowUp size={10} /> : <ArrowDown size={10} />)}
      </span>
    </th>
  )

  const exportCsv = async () => {
    if (view === 'RULES' || exporting) return
    setExporting(true)
    try {
      const all: Edi845ExceptionLine[] = []
      let next: { receivedAt: string; id: string } | null = null
      do {
        const page = await listWorkbenchExceptions(timeframe, {
          view,
          query: debouncedQuery,
          reasonCode: codeFilter ?? (view === 'ROSTERING_845' && unloadedOnly ? 'CUSTOMER_NOT_ON_CONTRACT' : undefined),
          contractNumbers: view === 'ROSTERING_845' && unloadedOnly && !codeFilter ? unloadedQueryNumbers : undefined,
          showQuieted,
          cursor: next ?? undefined,
          limit: 1000,
        })
        all.push(...page.rows)
        next = page.next
      } while (next)
      const dir = sort.dir === 'asc' ? 1 : -1
      const ordered = [...all].sort((a, b) => compareBy(sort.key, a, b) * dir || b.receivedAt.localeCompare(a.receivedAt))
      const exportRows = view === 'CONTRACT_HEADER' ? collapseContractHeaderRows(ordered) : ordered
      downloadCsv(
        `vektorrx-845-${view.toLowerCase()}.csv`,
        exportColumns(view, showQuieted),
        exportRows.map((row) => ({ ...row, differs: dateDiffLabel(row) })) as unknown as Record<string, unknown>[],
      )
    } finally {
      setExporting(false)
    }
  }

  const confirmQuiet = async (draft: QuietDraft, rule?: QuietRuleDraft) => {
    if (!quietTargets) return
    setBusy(true)
    try {
      const ok = await p.onQuiet(
        quietTargets.map((l) => l.id),
        draft,
        rule,
      )
      if (ok) {
        setQuietTargets(null)
        setSelected(new Set())
      }
    } finally {
      setBusy(false)
    }
  }

  const tabBtn = (v: View, label: string, count: number | undefined, key: string) => (
    <button key={v} className={cx('tab', view === v && 'tab-active')} onClick={() => changeView(v)}>
      {label}
      {count !== undefined && (
        <span className={cx('ml-1.5 rounded-full px-1.5 py-px font-mono text-[10px]', view === v ? 'bg-vx-500/25 text-vx-300' : 'bg-obsidian-600 text-slate-400')}>{count}</span>
      )}
      <span className="kbd ml-1.5 opacity-60">{key}</span>
    </button>
  )

  const ruleDisabledMsg = !perms.canQuiet ? 'Your role is read-only' : undefined
  const rosterColumns = view === 'ROSTERING_845' || view === 'UNMATCHED_IDS'
  const isQueue = view === 'PRICING_845' || rosterColumns || view === 'CONTRACT_HEADER'

  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="EDI 845 Exception Workbench"
        subtitle="Pricing & rostering load exceptions from incoming EDI 845 - quiet the noise, work the rest"
        actions={
          <>
            <button className="btn" onClick={() => setShowKeys(true)} title="Keyboard shortcuts (?)">
              <Keyboard size={13} /> Shortcuts
            </button>
            {view !== 'RULES' && (
              <button className="btn" onClick={() => void exportCsv()} disabled={exporting || (!visible.length && !hasMore)}>
                <Download size={13} /> {exporting ? 'Exporting…' : 'CSV'}
              </button>
            )}
          </>
        }
      />
      <div className="flex flex-wrap items-center border-b border-obsidian-600/70 px-2">
        {tabBtn('CONTRACT_HEADER', 'Contract Header Exceptions', contractHeaderCount, '1')}
        {tabBtn('PRICING_845', 'Pricing 845 Exceptions', counts.pricing, '2')}
        {tabBtn('ROSTERING_845', 'Rostering 845 Exceptions', counts.roster, '3')}
        {tabBtn('UNMATCHED_IDS', 'Unmatched identifiers', counts.unmatched, '4')}
        {tabBtn('QUIETED', 'Quieted Lines', counts.quieted, '5')}
        {tabBtn('RULES', 'Rules', undefined, '6')}
        {view !== 'RULES' && (
        <div className="relative ml-auto w-80 py-1.5">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            className="input !pl-8 !pr-7"
            placeholder="Search contract, customer #, NDC, manufacturer…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), e.currentTarget.blur())}
            aria-label="Search exceptions"
          />
          {query && (
            <button className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-100" onClick={() => setQuery('')} aria-label="Clear search">
              <X size={13} />
            </button>
          )}
        </div>
        )}
        <span className="px-2 text-[11px] text-slate-500">
          Received in the last {EXCEPTION_RECEIVED_DAYS} days
          {loadingMore ? ' — loading' : ''}
          {` — showing ${shown.length.toLocaleString()}`}
          {hasMore ? ', scroll for the rest' : ''}
        </span>
      </div>

      {view === 'RULES' ? (
        <>
          <QuietRulesPanel rules={rules} canManage={perms.canManageRules} onNew={() => setRuleSeed({})} onToggle={(id, en) => void p.onToggleRule(id, en)} onDelete={setRuleToDelete} />
          <PriceConversionPanel canManage={perms.canManageRules} />
        </>
      ) : (
        <>
          {/* reason-code chips */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-obsidian-700/70 px-4 py-2">
            <button className={cx('chip cursor-pointer ring-1', !codeFilter && !unloadedOnly ? 'bg-vx-500/20 text-vx-300 ring-vx-500/40' : 'bg-obsidian-700 text-slate-400 ring-obsidian-500')} onClick={() => { setCodeFilter(null); setUnloadedOnly(false) }}>
              All ({allChipCount.toLocaleString()})
            </button>
            {view === 'ROSTERING_845' && unloadedKeys.size > 0 && (
              <button
                className={cx(
                  'chip cursor-pointer ring-1',
                  unloadedOnly ? 'bg-amber-500/20 text-amber-200 ring-amber-500/40' : 'bg-obsidian-700 text-slate-400 ring-obsidian-500 hover:text-slate-100',
                )}
                onClick={() => {
                  setCodeFilter(null)
                  setUnloadedOnly((on) => !on)
                }}
                title="Roster lines whose contract is still on Contracts Not Loaded"
              >
                Contract not loaded{unloadedPillCount !== null ? ` (${unloadedPillCount.toLocaleString()})` : ''}
              </button>
            )}
            {codeCounts.map(([code, n]) => (
              <button
                key={code}
                onClick={() => {
                  setUnloadedOnly(false)
                  setCodeFilter(codeFilter === code ? null : code)
                }}
                className={cx('chip cursor-pointer ring-1', codeFilter === code ? 'bg-vx-500/20 text-vx-300 ring-vx-500/40' : 'bg-obsidian-700 text-slate-400 ring-obsidian-500 hover:text-slate-100')}
                title={EXCEPTION_CODES[code].label}
              >
                {code} ({n})
              </button>
            ))}
            {serverCountsFailed && (view === 'PRICING_845' || rosterColumns) && (
              <span className="ml-1 text-[11px] text-amber-300" title="The database did not return open-line totals. Counts shown are only the rows on this page.">
                ⚠ Totals unavailable (showing loaded rows only). Apply migration 0056 or check the database.
              </span>
            )}
          </div>

          {/* action bar */}
          <div className={cx('flex flex-wrap items-center gap-2 border-b border-obsidian-700/70 px-4 py-2', selLines.length ? 'bg-vx-500/5' : '')}>
            <span className="text-xs text-slate-400">
              {selLines.length ? (
                <>
                  <b className="text-slate-100">{selLines.length}</b> selected
                </>
              ) : focusLine ? (
                <>
                  Focused: <span className="font-mono text-slate-200">{focusLine.id}</span>
                </>
              ) : (
                'Click a row or use j / k to triage'
              )}
            </span>
            {isQueue && (
              <button className="btn btn-primary" onClick={openQuiet} disabled={!perms.canQuiet || busy || !toQuiet.length} title={ruleDisabledMsg ?? 'Quiet (q)'}>
                <BellOff size={13} /> Quiet {toQuiet.length > 1 ? `${toQuiet.length} lines` : ''} <span className="kbd">q</span>
              </button>
            )}
            {(view === 'QUIETED' || showQuieted) && (
              <button className="btn" onClick={() => void restore()} disabled={!perms.canQuiet || busy || !toRestore.length} title={ruleDisabledMsg ?? 'Unquiet / restore (u)'}>
                <Bell size={13} /> Unquiet / Restore {toRestore.length > 1 ? `${toRestore.length}` : ''} <span className="kbd">u</span>
              </button>
            )}
            {perms.canManageRules && focusLine && (
              <button className="btn" onClick={() => setRuleSeed({ reasonCode: focusLine.reasonCode, manufacturer: focusLine.manufacturer, ndc: focusLine.ndc })} title="Create a quiet rule from the focused line (n)">
                <VolumeX size={13} /> Rule from line <span className="kbd">n</span>
              </button>
            )}
            {selLines.length > 0 && (
              <button className="btn btn-ghost" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            )}
            {!perms.canQuiet && <Badge tone="amber">Read-only role</Badge>}
          </div>

          <div
            ref={listRef}
            className="max-h-[56vh] overflow-auto"
            onScroll={(e) => {
              const el = e.currentTarget
              if (!hasMore || loadingMore) return
              if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) void loadPage(false, cursor)
            }}
          >
            {shown.length === 0 && loadingMore ? (
              <EmptyState title="Loading exceptions…" hint="Reading the open lines for this tab." />
            ) : shown.length === 0 ? (
              <EmptyState
                title={loadError ? 'Could not load exceptions' : view === 'QUIETED' ? 'No quieted lines' : 'No active exceptions'}
                hint={loadError ?? (view === 'QUIETED' ? 'Lines you quiet appear here with who / when / why, and can be restored in one click.' : 'Nothing received in the last 30 days matches this search and these filters - or the queue is clear.')}
              />
            ) : (
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className="th w-8">
                      <input type="checkbox" className="accent-cyan-400" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(shown.map((l) => l.id)))} aria-label="Select all" />
                    </th>
                    {sortHeader('severity', 'Sev')}
                    {sortHeader('reason', 'Reason')}
                    {sortHeader('contract', 'Contract')}
                    {sortHeader('manufacturer', 'Mfr / GPO')}
                    {view === 'PRICING_845' && (
                      <>
                        {sortHeader('ndc', 'NDC / Item')}
                        {sortHeader('ediPrice', '845 Price', 'text-right')}
                        {sortHeader('sapPrice', 'SAP Price', 'text-right')}
                        {sortHeader('variance', 'Var', 'text-right')}
                        {sortHeader('uom', 'UOM')}
                      </>
                    )}
                    {rosterColumns && (
                      <>
                        {sortHeader('customer', 'Customer')}
                        {sortHeader('tradeOrg', 'Trade org #')}
                        {sortHeader('dea', 'DEA')}
                        {sortHeader('hin', 'HIN')}
                        {sortHeader('id340b', '340B ID')}
                      </>
                    )}
                    {view === 'QUIETED' && (
                      <>
                        {sortHeader('line', 'Line')}
                        {sortHeader('quietReason', 'Quiet reason')}
                        {sortHeader('quietedBy', 'Quieted by')}
                        {sortHeader('quietedAt', 'Quieted at')}
                        {sortHeader('quietExpires', 'Expires')}
                      </>
                    )}
                    {sortHeader('source', 'Source')}
                    {sortHeader('effective', 'Incoming effective')}
                    {sortHeader('expiration', 'Incoming expiration')}
                    {sortHeader('sapEffective', 'SAP effective')}
                    {sortHeader('sapExpiration', 'SAP expiration')}
                    {sortHeader('dateDiff', 'Differs')}
                    {sortHeader('batch', 'Batch')}
                    {sortHeader('received', 'Received')}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((l) => {
                    const isSel = selected.has(l.id)
                    const isFocus = focusId === l.id
                    const variance = priceVar(l) ?? undefined
                    return (
                      <tr
                        key={l.id}
                        ref={(el) => {
                          if (el) rowRefs.current.set(l.id, el)
                          else rowRefs.current.delete(l.id)
                        }}
                        onClick={() => setFocusId(l.id)}
                        aria-selected={isSel}
                        className={cx(
                          'cursor-default border-l-2 transition-colors',
                          isFocus ? 'border-l-vx-400 bg-vx-500/10' : 'border-l-transparent hover:bg-obsidian-700/50',
                          isSel && 'bg-vx-500/15',
                          l.isQuieted && view !== 'QUIETED' && 'opacity-55',
                        )}
                      >
                        <td className="td" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            className="accent-cyan-400"
                            checked={isSel}
                            onChange={() => undefined}
                            onClick={(e) => onCheck(l.id, e.shiftKey)}
                            aria-label={`Select ${l.id}`}
                          />
                        </td>
                        <td className="td">
                          <Badge tone={severityTone(l.severity)}>{l.severity}</Badge>
                        </td>
                        <td className="td !whitespace-normal max-w-[22rem] min-w-[14rem] align-top">
                          <div className="flex flex-col gap-1">
                            <div className="font-medium leading-snug text-slate-100" title={l.reasonLabel}>
                              {/* MIRA fuzzy appends prose after an em dash; badges carry that signal — keep the cell short. */}
                              {l.sourceAgent === 'mira' && l.fuzzyMatch && l.reasonLabel.includes(' — ')
                                ? l.reasonLabel.slice(0, l.reasonLabel.indexOf(' — '))
                                : l.reasonLabel}
                            </div>
                            {(l.sourceAgent === 'mira' || l.fuzzyMatch) && (
                              <div className="flex flex-wrap items-center gap-1">
                                {l.sourceAgent === 'mira' && (
                                  <Badge tone="violet" title="Digitized manual file via MIRA (not EDI 845)">
                                    Manual
                                  </Badge>
                                )}
                                {l.fuzzyMatch && l.sourceAgent === 'mira' ? (
                                  <>
                                    <Badge
                                      tone="amber"
                                      title={`HIN/DEA does not match SAP${l.fuzzySapName ? ` “${l.fuzzySapName}”` : ''} — row linked by name/address`}
                                    >
                                      ≠ license
                                    </Badge>
                                    {(l.fuzzyMatchReason === 'NAME_MATCH' || l.fuzzyMatchReason === 'NAME_AND_ADDRESS_MATCH') && (
                                      <Badge tone="cyan" title={l.fuzzySapName ? `Name matches SAP “${l.fuzzySapName}”` : 'Name matches SAP customer'}>
                                        name match
                                      </Badge>
                                    )}
                                    {(l.fuzzyMatchReason === 'ADDRESS_MATCH' || l.fuzzyMatchReason === 'NAME_AND_ADDRESS_MATCH') && (
                                      <Badge tone="cyan" title={l.fuzzySapName ? `Address matches SAP “${l.fuzzySapName}”` : 'Street + ZIP match SAP'}>
                                        addr match
                                      </Badge>
                                    )}
                                  </>
                                ) : (
                                  l.fuzzyMatch && (
                                    <Badge
                                      tone="amber"
                                      title={`Possible match: ${
                                        l.fuzzyMatchReason === 'NAME_AND_ADDRESS_MATCH'
                                          ? 'name & street address match'
                                          : l.fuzzyMatchReason === 'ADDRESS_MATCH'
                                            ? 'street address matches'
                                            : 'name matches'
                                      } SAP${l.fuzzySapName ? ` “${l.fuzzySapName}”` : ''} but HIN / DEA differs`}
                                    >
                                      {l.fuzzyMatchReason === 'ADDRESS_MATCH'
                                        ? 'Possible addr match'
                                        : l.fuzzyMatchReason === 'NAME_AND_ADDRESS_MATCH'
                                          ? 'Possible name + addr'
                                          : 'Possible name match'}
                                    </Badge>
                                  )
                                )}
                              </div>
                            )}
                            {l.category === 'ROSTERING_845' && l.reasonCode === 'CUSTOMER_NOT_ON_CONTRACT' && contractNotLoaded(l.contractNumber) && (
                              <div>
                                <Badge
                                  tone="amber"
                                  title={`Contract ${l.contractNumber} is not loaded in SAP, so this roster line is open until that contract is posted.`}
                                >
                                  Contract not loaded
                                </Badge>
                              </div>
                            )}
                            <div className="font-mono text-[10px] text-slate-500">
                              {l.reasonCode}
                              {l.sourceAgent === 'mira' && <span className="ml-1.5 text-violet-300/80">mira</span>}
                              {l.isQuieted && view !== 'QUIETED' && (
                                <span className="ml-1.5 text-violet-300" title={`${l.quietReason} - ${l.quietedBy}`}>
                                  <VolumeX size={10} className="mr-0.5 inline" />
                                  quieted
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="td font-mono text-slate-100">{l.contractNumber}</td>
                        <td className="td">
                          <div>{l.manufacturer}</div>
                          <div className="text-[10.5px] text-slate-500">{l.gpo}</div>
                        </td>
                        {view === 'PRICING_845' && (
                          <>
                            <td className="td">
                              <div
                                className={cx(
                                  'font-mono',
                                  l.reasonCode === 'INVALID_NDC' || l.reasonCode === 'DISCONTINUED_STILL_LOADED'
                                    ? 'text-rose-300'
                                    : 'text-emerald-300',
                                )}
                                title={
                                  l.reasonCode === 'INVALID_NDC'
                                    ? 'NDC not in SAP product master / discontinued (auto-quieted until rescan finds an active material)'
                                    : l.reasonCode === 'DISCONTINUED_STILL_LOADED'
                                      ? 'Discontinued in SAP but still loaded on Vistex contract'
                                      : 'NDC found in SAP product master'
                                }
                              >
                                {l.ndc || '(blank)'}
                              </div>
                              <div className="max-w-[220px] truncate text-[10.5px] text-slate-500">
                                {l.sapProductNumber ? (
                                  <>
                                    SAP # <span className="font-mono text-slate-300">{l.sapProductNumber.replace(/^0+/, '') || l.sapProductNumber}</span>
                                    {l.itemDescription ? <> · {l.itemDescription}</> : null}
                                  </>
                                ) : (
                                  l.itemDescription
                                )}
                              </div>
                            </td>
                            <td className="td text-right font-mono">{fmtMoney(l.ediPrice)}</td>
                            <td className="td text-right font-mono text-slate-400">{fmtMoney(l.sapPrice)}</td>
                            <td className={cx('td text-right font-mono', variance !== undefined && Math.abs(variance) >= 0.5 ? (variance > 0 ? 'text-rose-300' : 'text-emerald-300') : 'text-slate-500')}>
                              {variance === undefined ? '-' : `${variance > 0 ? '+' : ''}${variance.toFixed(1)}%`}
                            </td>
                            <td className={cx('td', l.reasonCode === 'UOM_MISMATCH' && 'text-amber-300')}>{l.uom}</td>
                          </>
                        )}
                        {rosterColumns && (
                          <>
                            <td className="td">
                              <div>{l.customerName}</div>
                              <div className={cx('font-mono text-[10.5px]', l.reasonCode === 'INACTIVE_CUSTOMER' ? 'text-amber-300' : 'text-slate-500')}>{l.customerAccount}</div>
                            </td>
                            <td
                              className="td font-mono text-slate-300"
                              title={l.tradeOrg && !/^7\d{3,}$/.test(l.tradeOrg.replace(/^0+/, '')) ? `Ignored non-TradeOrg value: ${l.tradeOrg}` : undefined}
                            >
                              {l.tradeOrg && /^7\d{3,}$/.test(l.tradeOrg.replace(/^0+/, '')) ? l.tradeOrg.replace(/^0+/, '') : '—'}
                            </td>
                            <td className={cx('td font-mono', l.reasonCode === 'UNMATCHED_DEA' && 'text-rose-300')}>{l.deaNumber}</td>
                            <td className={cx('td font-mono', l.reasonCode === 'UNMATCHED_HIN' && 'text-rose-300')}>{l.hin}</td>
                            <td className={cx('td font-mono', l.reasonCode === 'UNMATCHED_340B_ID' && 'text-rose-300')}>{l.id340b}</td>
                          </>
                        )}
                        {view === 'QUIETED' && (
                          <>
                            <td className="td">
                              <div className="text-[10.5px] text-slate-500">{CATEGORY_LABELS[l.category as ExceptionCategory]}</div>
                              <div className="max-w-[200px] truncate text-slate-300">{l.category === 'PRICING_845' ? `${l.ndc || '(blank)'} ${l.itemDescription ?? ''}` : `${l.customerName ?? ''}`}</div>
                            </td>
                            <td className="td max-w-[220px] truncate text-slate-200" title={l.quietReason}>
                              {l.quietReason}
                            </td>
                            <td className="td">
                              {l.quietRuleId ? <Badge tone="violet">{l.quietedBy}</Badge> : <span className="text-slate-200">{l.quietedBy}</span>}
                            </td>
                            <td className="td text-slate-400" title={formatDateTime(l.quietedAt)}>
                              {relativeTime(l.quietedAt)}
                            </td>
                            <td className="td text-slate-400">{l.quietExpiresAt ? formatDate(l.quietExpiresAt) : 'Until restored'}</td>
                          </>
                        )}
                        <td className="td">
                          <Badge tone={l.sourceAgent === 'mira' ? 'violet' : 'cyan'} title={l.sourceAgent === 'mira' ? 'Digitized manual file via MIRA' : 'EDI 845'}>
                            {sourceLabel(l)}
                          </Badge>
                        </td>
                        <td className={cx('td text-slate-300', l.sapEffectiveDate && l.sapEffectiveDate !== l.effectiveDate && 'text-amber-300')}>
                          {formatDate(l.effectiveDate)}
                        </td>
                        <td className={cx('td text-slate-300', l.sapExpirationDate && l.sapExpirationDate !== l.expirationDate && 'text-amber-300')}>
                          {formatDate(l.expirationDate)}
                        </td>
                        <td className={cx('td', l.sapEffectiveDate && l.sapEffectiveDate !== l.effectiveDate ? 'text-amber-300' : 'text-slate-400')}>
                          {l.sapEffectiveDate ? formatDate(l.sapEffectiveDate) : '—'}
                        </td>
                        <td className={cx('td', l.sapExpirationDate && l.sapExpirationDate !== l.expirationDate ? 'text-amber-300' : 'text-slate-400')}>
                          {l.sapExpirationDate ? formatDate(l.sapExpirationDate) : '—'}
                        </td>
                        <td className="td max-w-[11rem] text-[11px] text-slate-300" title={dateDiffLabel(l)}>
                          {dateDiffLabel(l)}
                        </td>
                        <td className="td font-mono text-[11px] text-slate-500">{l.batchId}</td>
                        <td className="td text-slate-500" title={formatDateTime(l.receivedAt)}>
                          {relativeTime(l.receivedAt)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-obsidian-700/70 px-4 py-1.5 text-[11px] text-slate-500">
            <span>
              Showing {shown.length.toLocaleString()}
              {hasMore ? ' — scroll to load more' : ''}
              {loadingMore ? ' — loading' : ''}
            </span>
            <span className="hidden md:inline">
              <span className="kbd">j</span> <span className="kbd">k</span> move &middot; <span className="kbd">x</span> select &middot; <span className="kbd">a</span> all &middot; <span className="kbd">q</span> quiet &middot; <span className="kbd">u</span> restore &middot; <span className="kbd">?</span> help
            </span>
          </div>
        </>
      )}

      {quietTargets && <QuietDialog lines={quietTargets} canManageRules={perms.canManageRules} onClose={() => setQuietTargets(null)} onConfirm={(d, r) => void confirmQuiet(d, r)} />}
      {ruleSeed && (
        <RuleDialog
          initial={ruleSeed}
          exceptions={exceptions}
          manufacturers={manufacturers}
          onClose={() => setRuleSeed(null)}
          onSave={(draft) => {
            void p.onCreateRule(draft).then((ok) => ok && setRuleSeed(null))
          }}
        />
      )}
      {ruleToDelete && (
        <Modal
          title="Delete quiet rule?"
          onClose={() => setRuleToDelete(null)}
          footer={
            <>
              <button className="btn" onClick={() => setRuleToDelete(null)}>
                Cancel
              </button>
              <button
                className="btn btn-danger"
                onClick={() => {
                  const r = ruleToDelete
                  setRuleToDelete(null)
                  void p.onDeleteRule(r)
                }}
              >
                Delete rule
              </button>
            </>
          }
        >
          <p className="text-xs text-slate-300">
            <b className="text-slate-100">{ruleToDelete.name}</b> will stop quieting new lines, and the <b className="text-slate-100">{ruleToDelete.matchCount}</b> line(s) it quieted return to the active queue.
          </p>
        </Modal>
      )}
      {showKeys && (
        <Modal title="Keyboard triage" onClose={() => setShowKeys(false)}>
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
            {[
              ['j / k  or  \u2193 / \u2191', 'Move focus down / up (hold Shift to extend selection)'],
              ['x  or  Space', 'Toggle selection of the focused line'],
              ['a', 'Select / deselect all visible lines'],
              ['q', 'Quiet selected (or focused) lines'],
              ['u', 'Unquiet / restore selected (or focused) lines'],
              ['n', 'New quiet rule from the focused line (managers+)'],
              ['1 2 3 4 5 6', 'Header / Pricing / Rostering / Unmatched / Quieted / Rules'],
              ['Esc', 'Clear selection'],
              ['/', 'Focus global search'],
              ['Shift + click', 'Range-select checkboxes'],
            ].map(([k, d]) => (
              <div key={k} className="contents">
                <span className="kbd w-fit">{k}</span>
                <span className="text-slate-300">{d}</span>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </section>
  )
}
