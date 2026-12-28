import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Check, Clock, Download, Eye, EyeOff, HelpCircle, Loader2, PauseCircle, RotateCcw, Search, X } from 'lucide-react'
import type { IgnoreCategory, StagingAction, StagingAuditRecord, StagingStatus, UnloadedContractRecord } from '../types'
import { contractHaystack, downloadCsv, fmtInt, matchesQuery } from '../lib/format'
import { formatDate, formatDateTime, relativeTime } from '../lib/dates'
import { listStagingAudit } from '../services/vektorRxApi'
import { Badge, EmptyState, Modal, SectionHeader } from './ui'
import type { Tone } from './uiUtils'

const STATUS_TONE: Record<StagingStatus, Tone> = {
  NOT_STAGED: 'amber',
  STAGED: 'emerald',
  ON_HOLD: 'slate',
  INFO_REQUESTED: 'violet',
  IGNORED: 'slate',
}

const STATUS_LABEL: Record<StagingStatus, string> = {
  NOT_STAGED: 'Not staged',
  STAGED: 'Staged for load',
  ON_HOLD: 'On hold',
  INFO_REQUESTED: 'Info requested',
  IGNORED: 'Ignored',
}

const SOURCE_LABEL = { EDI_845: 'EDI 845', EMAIL: 'Email drop', PORTAL: 'GPO portal', MIRA: 'MIRA manual' } as const

const IGNORE_PRESETS = [
  "We don't deal with this GPO",
  'Not our customer / territory',
  'Products not carried',
  'Contract superseded / duplicate',
  'Do not load per manufacturer',
] as const

/** Why an ignore happens. The type decides what can bring the contract back (migration 0052). */
const IGNORE_TYPES: { value: IgnoreCategory; label: string; hint: string }[] = [
  {
    value: 'GPO',
    label: "We don't work with this GPO",
    hint: 'Stays ignored until SAP loads the contract or someone clicks Reactivate.',
  },
  {
    value: 'PRODUCT',
    label: 'Products not carried',
    hint: 'Stays ignored until SAP carries one of its products, SAP loads the contract, or someone clicks Reactivate.',
  },
  {
    value: 'CUSTOMER',
    label: 'Customer not ours',
    hint: 'Stays ignored until SAP has one of its customers, SAP loads the contract, or someone clicks Reactivate.',
  },
  {
    value: 'MFG_RETRACTED',
    label: 'MFG retraction (disregard this send)',
    hint: 'Parks this send, but automatically reopens the contract into the queue if a new 845 or MIRA send arrives.',
  },
  {
    value: 'OTHER',
    label: 'Other',
    hint: 'Stays ignored until SAP loads the contract or someone clicks Reactivate.',
  },
]

const IGNORE_TYPE_LABEL: Record<IgnoreCategory, string> = {
  GPO: 'GPO',
  PRODUCT: 'Products not carried',
  CUSTOMER: 'Customer not ours',
  MFG_RETRACTED: 'MFG retraction',
  OTHER: 'Other',
}

/** Every staging action except Stage requires a reason (migration 0023). Stage is audited with no reason. */
type ReasonAction = Exclude<StagingAction, 'STAGE_FOR_LOAD' | 'UNSTAGE'>

const REASON_META: Record<
  ReasonAction,
  { title: string; question: string; placeholder: string; presets: readonly string[]; submitLabel: string; note?: string }
> = {
  HOLD: {
    title: 'Put contract on hold',
    question: 'Why are we holding this contract?',
    placeholder: 'e.g. Waiting on SAP / manufacturer confirmation before loading…',
    presets: ['Waiting on manufacturer confirmation', 'Waiting on SAP follow-up', 'Pricing under review', 'Duplicate under review'],
    submitLabel: 'Put on hold',
  },
  REQUEST_INFO: {
    title: 'Request info',
    question: 'What info do we need from the manufacturer / GPO?',
    placeholder: 'e.g. Need correct contract number and load instructions…',
    presets: ['Need contract number confirmed', 'Need pricing / UOM details', 'Need GPO confirmation', 'Need effective dates'],
    submitLabel: 'Request info',
  },
  IGNORE: {
    title: 'Ignore contract',
    question: 'Note (optional)',
    placeholder: 'e.g. GPO confirmed they are not renewing this contract…',
    presets: IGNORE_PRESETS,
    submitLabel: 'Ignore contract',
    note: 'New 845 lines on this contract stay quiet while it is ignored. The type above decides what brings it back. Reactivate always works, and if SAP loads the contract it clears automatically.',
  },
  REACTIVATE: {
    title: 'Reactivate contract',
    question: 'Why are we reactivating this contract?',
    placeholder: 'e.g. GPO confirmed participation — loading now…',
    presets: ['New lines arrived — recheck', 'GPO / manufacturer confirmed', 'Ready to load into SAP'],
    submitLabel: 'Reactivate',
  },
}

const ACTION_LABEL: Record<string, string> = {
  STAGE_FOR_LOAD: 'Staged',
  UNSTAGE: 'Unstaged',
  HOLD: 'On hold',
  REQUEST_INFO: 'Info requested',
  IGNORE: 'Ignored',
  REACTIVATE: 'Reactivated',
  AUTO_LOADED: 'Closed — loaded in SAP',
}

type SortKey = 'contract' | 'mfr' | 'effective' | 'lines' | 'source' | 'sap' | 'detected' | 'staging' | 'action'

const SAP_ORDER = { MISSING: 0, PARTIAL: 1 } as Record<string, number>

function sortValue(c: UnloadedContractRecord, key: SortKey): string | number {
  const date = (v: string | null | undefined) => (v ? Date.parse(v) || 0 : 0)
  switch (key) {
    case 'contract':
      return c.contractNumber.toLowerCase()
    case 'mfr':
      return `${c.manufacturer ?? ''} ${c.gpo ?? ''}`.toLowerCase()
    case 'effective':
      return date(c.effectiveDate)
    case 'lines':
      return c.lineCount
    case 'source':
      return SOURCE_LABEL[c.source].toLowerCase()
    case 'sap':
      return SAP_ORDER[c.sapStatus] ?? 2
    case 'detected':
      return date(c.detectedAt)
    case 'staging':
      return STATUS_LABEL[c.stagingStatus].toLowerCase()
    case 'action':
      return (c.suggestedAction ?? '').toLowerCase()
  }
}

interface Props {
  contracts: UnloadedContractRecord[]
  canStage: boolean
  onStage: (contractNumber: string, action: StagingAction, reason?: string, manufacturer?: string, ignoreCategory?: IgnoreCategory) => void
}

function rowKey(c: UnloadedContractRecord): string {
  return `${c.contractNumber}\0${c.manufacturer}`
}

export function UnloadedContracts({ contracts, canStage, onStage }: Props) {
  const [query, setQuery] = useState('')
  const [showIgnored, setShowIgnored] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [reasonTarget, setReasonTarget] = useState<{ contracts: UnloadedContractRecord[]; action: ReasonAction } | null>(null)
  const [reason, setReason] = useState('')
  const [ignoreType, setIgnoreType] = useState<IgnoreCategory | ''>('')
  const [historyTarget, setHistoryTarget] = useState<UnloadedContractRecord | null>(null)
  const [history, setHistory] = useState<StagingAuditRecord[] | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)

  useEffect(() => {
    if (!historyTarget) return
    let cancelled = false
    setHistory(null)
    setHistoryError(null)
    listStagingAudit(historyTarget.contractNumber, historyTarget.manufacturer)
      .then((r) => {
        if (!cancelled) setHistory(r)
      })
      .catch((e) => {
        if (!cancelled) setHistoryError(e instanceof Error ? e.message : 'Could not load audit history')
      })
    return () => {
      cancelled = true
    }
  }, [historyTarget])

  const matched = useMemo(() => contracts.filter((c) => matchesQuery(contractHaystack(c), query)), [contracts, query])
  const activeRows = useMemo(() => matched.filter((c) => c.stagingStatus !== 'IGNORED'), [matched])
  const ignoredRows = useMemo(() => matched.filter((c) => c.stagingStatus === 'IGNORED'), [matched])
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' } | null>(null)
  const baseRows = showIgnored ? ignoredRows : activeRows
  const rows = useMemo(() => {
    if (!sort) return baseRows
    const m = sort.dir === 'asc' ? 1 : -1
    return [...baseRows].sort((a, b) => {
      const x = sortValue(a, sort.key)
      const y = sortValue(b, sort.key)
      const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
      return r * m || a.contractNumber.localeCompare(b.contractNumber, undefined, { numeric: true })
    })
  }, [baseRows, sort])

  // Drop selections that left the visible set (tab / search / ignore).
  useEffect(() => {
    const visible = new Set(rows.map(rowKey))
    setSelected((prev) => {
      let changed = false
      const next = new Set<string>()
      for (const k of prev) {
        if (visible.has(k)) next.add(k)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [rows])

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s?.key === key ? (s.dir === 'asc' ? { key, dir: 'desc' } : null) : { key, dir: 'asc' }))
  const SortTh = ({ k, label, className }: { k: SortKey; label: string; className?: string }) => {
    const active = sort?.key === k
    return (
      <th className={`th ${className ?? ''}`}>
        <button
          type="button"
          onClick={() => toggleSort(k)}
          className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-vx-300 ${className?.includes('text-right') ? 'flex-row-reverse' : ''}`}
          title={`Sort by ${label}`}
        >
          {label}
          <span className="text-[9px] text-vx-400">{active ? (sort?.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
        </button>
      </th>
    )
  }
  const changedIgnoredCount = useMemo(
    () => ignoredRows.filter((c) => c.ignoredLineCount !== undefined && c.lineCount > c.ignoredLineCount).length,
    [ignoredRows],
  )

  const selectedRows = useMemo(() => rows.filter((c) => selected.has(rowKey(c))), [rows, selected])
  const allSelected = rows.length > 0 && rows.every((c) => selected.has(rowKey(c)))
  const toggleRow = (c: UnloadedContractRecord) => {
    const k = rowKey(c)
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(k)) n.delete(k)
      else n.add(k)
      return n
    })
  }
  const toggleAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected(new Set(rows.map(rowKey)))
  }

  const exportCsv = () =>
    downloadCsv(
      showIgnored ? 'vektorrx-contracts-ignored.csv' : 'vektorrx-contracts-not-loaded.csv',
      [
        'contractNumber',
        'manufacturer',
        'gpo',
        'effectiveDate',
        'expirationDate',
        'lineCount',
        'pricingLineCount',
        'rosterLineCount',
        'source',
        'sapStatus',
        'detectedAt',
        'stagingStatus',
        'stagedBy',
        'stagedAt',
        'stagingReason',
        'ignoreReason',
        'ignoredLineCount',
        'suggestedAction',
      ],
      rows as unknown as Record<string, unknown>[],
    )

  const openReason = (contracts: UnloadedContractRecord[], action: ReasonAction) => {
    if (!contracts.length) return
    setReasonTarget({ contracts, action })
    setReason(contracts.length === 1 ? contracts[0].stagingReason ?? contracts[0].ignoreReason ?? '' : '')
    setIgnoreType(action === 'IGNORE' && contracts.length === 1 && contracts[0].ignoreCategory ? contracts[0].ignoreCategory : '')
  }

  const submitReason = (e: FormEvent) => {
    e.preventDefault()
    if (!reasonTarget) return
    const isIgnore = reasonTarget.action === 'IGNORE'
    if (isIgnore && !ignoreType) return
    // Ignore: the type is the reason. An optional note is added to it; with no note the type label is the reason.
    const trimmed = isIgnore ? reason.trim() || IGNORE_TYPE_LABEL[ignoreType as IgnoreCategory] : reason.trim()
    if (!trimmed) return
    for (const c of reasonTarget.contracts) {
      onStage(c.contractNumber, reasonTarget.action, trimmed, c.manufacturer, reasonTarget.action === 'IGNORE' && ignoreType ? ignoreType : undefined)
    }
    setReasonTarget(null)
    setReason('')
    setIgnoreType('')
    setSelected(new Set())
  }

  const bulkLines = selectedRows.reduce((n, c) => n + c.lineCount, 0)

  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="Contracts Not Loaded"
        subtitle={
          showIgnored
            ? 'Ignored contracts stay suppressed across future 845 syncs. Reactivate anytime — or recheck when new lines arrive.'
            : 'Present in incoming 845 feeds (or email / portal drops) but missing or unposted in SAP'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                className="input !pl-8 !pr-7"
                placeholder="Search contracts…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), e.currentTarget.blur())}
                aria-label="Search contracts"
              />
              {query && (
                <button className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-100" onClick={() => setQuery('')} aria-label="Clear search">
                  <X size={13} />
                </button>
              )}
            </div>
            {ignoredRows.length > 0 && (
              <button
                type="button"
                className="btn !py-1"
                onClick={() => setShowIgnored((v) => !v)}
                title={showIgnored ? 'Return to active unloaded contracts' : 'View ignored contracts to recheck or reactivate'}
              >
                {showIgnored ? <Eye size={12} /> : <EyeOff size={12} />}
                {showIgnored ? `Active (${activeRows.length})` : `Ignored (${ignoredRows.length})`}
                {!showIgnored && changedIgnoredCount > 0 && <Badge tone="amber">{changedIgnoredCount} changed</Badge>}
              </button>
            )}
            <button className="btn" onClick={exportCsv} disabled={!rows.length} title="Export visible rows to CSV">
              <Download size={13} /> CSV
            </button>
            <Badge tone={showIgnored ? 'slate' : 'amber'}>
              {fmtInt(rows.reduce((n, c) => n + c.lineCount, 0))} {showIgnored ? 'lines ignored' : 'lines pending'}
            </Badge>
          </div>
        }
      />

      {selectedRows.length > 0 && canStage && (
        <div className="flex flex-wrap items-center gap-2 border-b border-obsidian-700/70 bg-vx-500/5 px-4 py-2 text-xs">
          <span className="text-slate-300">
            <b className="text-slate-100">{selectedRows.length}</b> selected
            <span className="text-slate-500"> · {fmtInt(bulkLines)} lines</span>
          </span>
          {showIgnored ? (
            <button
              type="button"
              className="btn btn-primary !py-1"
              onClick={() => openReason(selectedRows, 'REACTIVATE')}
              title="Reactivate all selected contracts with one reason"
            >
              <RotateCcw size={12} /> Reactivate {selectedRows.length}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary !py-1"
              onClick={() => openReason(selectedRows, 'IGNORE')}
              title="Ignore all selected contracts with one reason (suppresses on future syncs)"
            >
              <EyeOff size={12} /> Ignore {selectedRows.length}
            </button>
          )}
          <button type="button" className="btn !py-1" onClick={() => setSelected(new Set())}>
            Clear
          </button>
        </div>
      )}

      <div className="max-h-[62vh] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState
            title={showIgnored ? 'No ignored contracts' : 'No unloaded contracts'}
            hint={
              showIgnored
                ? 'Contracts you ignore will stay here until you reactivate them or they are loaded into SAP.'
                : 'Every active contract in the selected timeframe is posted to SAP.'
            }
          />
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="th w-8">
                  <input
                    type="checkbox"
                    className="accent-cyan-400"
                    checked={allSelected}
                    onChange={toggleAll}
                    aria-label="Select all visible contracts"
                  />
                </th>
                <SortTh k="contract" label="Contract #" />
                <SortTh k="mfr" label="Manufacturer / GPO" />
                <SortTh k="effective" label="Effective" />
                <SortTh k="lines" label="Lines" className="text-right" />
                <SortTh k="source" label="Source" />
                <SortTh k="sap" label="SAP status" />
                <SortTh k="detected" label="Detected" />
                <SortTh k="staging" label="Staging" />
                <SortTh k="action" label="Staging action" />
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const isIgnored = c.stagingStatus === 'IGNORED'
                const newLines = isIgnored && c.ignoredLineCount !== undefined && c.lineCount > c.ignoredLineCount ? c.lineCount - c.ignoredLineCount : 0
                const isSel = selected.has(rowKey(c))
                return (
                  <tr
                    key={`${c.manufacturer}|${c.contractNumber}`}
                    className={`hover:bg-obsidian-700/50 ${isSel ? 'bg-vx-500/10' : ''}`}
                  >
                    <td className="td" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="accent-cyan-400"
                        checked={isSel}
                        onChange={() => toggleRow(c)}
                        aria-label={`Select ${c.contractNumber}`}
                      />
                    </td>
                    <td className="td font-mono font-medium text-slate-100">{c.contractNumber}</td>
                    <td className="td">
                      <div>{c.manufacturer}</div>
                      <div className="text-[10.5px] text-slate-500">{c.gpo}</div>
                    </td>
                    <td className="td">
                      <div>{formatDate(c.effectiveDate)}</div>
                      <div className="text-[10.5px] text-slate-500">to {formatDate(c.expirationDate)}</div>
                    </td>
                    <td className="td text-right font-mono">
                      <div className="text-slate-100">{fmtInt(c.lineCount)}</div>
                      <div className="text-[10.5px] text-slate-500">
                        {fmtInt(c.pricingLineCount)} px / {fmtInt(c.rosterLineCount)} rstr
                      </div>
                      {newLines > 0 && (
                        <div className="mt-0.5">
                          <Badge tone="amber" title={`Had ${fmtInt(c.ignoredLineCount ?? 0)} lines when ignored — new 845 lines arrived`}>
                            +{fmtInt(newLines)} new
                          </Badge>
                        </div>
                      )}
                    </td>
                    <td className="td text-slate-400">{SOURCE_LABEL[c.source]}</td>
                    <td className="td">
                      <Badge tone={c.sapStatus === 'MISSING' ? 'rose' : c.sapStatus === 'PARTIAL' ? 'amber' : 'violet'}>{c.sapStatus}</Badge>
                    </td>
                    <td className="td text-slate-500" title={formatDateTime(c.detectedAt)}>
                      {relativeTime(c.detectedAt)}
                    </td>
                    <td className="td">
                      <Badge tone={STATUS_TONE[c.stagingStatus]}>{STATUS_LABEL[c.stagingStatus]}</Badge>
                      {c.stagingStatus === 'IGNORED' && (
                        <div className="mt-1 text-[10px] uppercase tracking-wide text-slate-500">
                          {c.ignoreCategory ? IGNORE_TYPE_LABEL[c.ignoreCategory] : 'Type not set (GPO rule)'}
                        </div>
                      )}
                      {(c.stagingReason ?? c.ignoreReason) && c.stagingStatus !== 'NOT_STAGED' && (
                        <div className="mt-1 max-w-[220px] text-[11px] text-slate-300" title={c.stagingReason ?? c.ignoreReason}>
                          “{c.stagingReason ?? c.ignoreReason}”
                        </div>
                      )}
                      {c.stagedBy && (
                        <div className="mt-0.5 text-[10.5px] text-slate-500" title={formatDateTime(c.stagedAt)}>
                          {c.stagedBy} &middot; {relativeTime(c.stagedAt)}
                        </div>
                      )}
                    </td>
                    <td className="td">
                      <div className="flex items-start gap-1.5">
                        <div className="min-w-0 flex-1">
                          {isIgnored ? (
                            <div className="flex items-center gap-1">
                              <button
                                className="btn btn-primary !px-2 !py-1"
                                disabled={!canStage}
                                onClick={() => openReason([c], 'REACTIVATE')}
                                title="Return this contract to the active unloaded queue (reason required, audited)"
                              >
                                <RotateCcw size={12} /> Reactivate
                              </button>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center gap-1">
                                <button
                                  className="btn btn-primary !px-2 !py-1"
                                  disabled={!canStage || c.stagingStatus === 'STAGED'}
                                  onClick={() => onStage(c.contractNumber, 'STAGE_FOR_LOAD', undefined, c.manufacturer)}
                                  title={c.suggestedAction}
                                >
                                  <Check size={12} /> Stage
                                </button>
                                {c.stagingStatus === 'STAGED' && (
                                  <button
                                    className="btn !px-2 !py-1"
                                    disabled={!canStage}
                                    onClick={() => onStage(c.contractNumber, 'UNSTAGE', undefined, c.manufacturer)}
                                    title="Unstage — return to Not staged (one click, audited)"
                                  >
                                    <RotateCcw size={12} /> Unstage
                                  </button>
                                )}
                                <button
                                  className="btn !px-2 !py-1"
                                  disabled={!canStage || c.stagingStatus === 'ON_HOLD'}
                                  onClick={() => openReason([c], 'HOLD')}
                                  title="Hold - do not load yet (reason required, audited)"
                                >
                                  <PauseCircle size={12} />
                                </button>
                                <button
                                  className="btn !px-2 !py-1"
                                  disabled={!canStage || c.stagingStatus === 'INFO_REQUESTED'}
                                  onClick={() => openReason([c], 'REQUEST_INFO')}
                                  title="Request info from manufacturer / GPO (reason required, audited)"
                                >
                                  <HelpCircle size={12} />
                                </button>
                                <button
                                  className="btn !px-2 !py-1"
                                  disabled={!canStage}
                                  onClick={() => openReason([c], 'IGNORE')}
                                  title="Ignore contract — suppresses it on future 845 syncs (reason required, audited)"
                                >
                                  <EyeOff size={12} />
                                </button>
                              </div>
                              <div className="mt-1 max-w-[260px] truncate text-[10.5px] text-slate-500" title={c.suggestedAction}>
                                {c.suggestedAction}
                              </div>
                            </>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn shrink-0 !px-1.5 !py-1"
                          onClick={() => setHistoryTarget(c)}
                          title="Audit trail — who moved this contract, when, and why"
                          aria-label={`Audit history for ${c.contractNumber}`}
                        >
                          <Clock size={12} />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {reasonTarget && (
        <Modal
          title={
            reasonTarget.contracts.length === 1
              ? `${REASON_META[reasonTarget.action].title} — ${reasonTarget.contracts[0].contractNumber}`
              : `${REASON_META[reasonTarget.action].title} — ${reasonTarget.contracts.length} contracts`
          }
          onClose={() => setReasonTarget(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setReasonTarget(null)}>
                Cancel
              </button>
              <button
                type="submit"
                form="staging-reason-form"
                className="btn btn-primary"
                disabled={(reasonTarget.action !== 'IGNORE' && !reason.trim()) || (reasonTarget.action === 'IGNORE' && !ignoreType)}
              >
                {reasonTarget.action === 'HOLD' ? <PauseCircle size={13} /> : reasonTarget.action === 'REQUEST_INFO' ? <HelpCircle size={13} /> : reasonTarget.action === 'REACTIVATE' ? <RotateCcw size={13} /> : <EyeOff size={13} />}
                {reasonTarget.contracts.length > 1
                  ? `${REASON_META[reasonTarget.action].submitLabel} (${reasonTarget.contracts.length})`
                  : REASON_META[reasonTarget.action].submitLabel}
              </button>
            </>
          }
        >
          <form id="staging-reason-form" onSubmit={submitReason} className="space-y-3 text-xs">
            <div className="rounded-md border border-obsidian-600 bg-obsidian-850 px-3 py-2 text-slate-300">
              {reasonTarget.contracts.length === 1 ? (
                <>
                  <div className="font-semibold text-slate-100">
                    {reasonTarget.contracts[0].manufacturer}
                    {reasonTarget.contracts[0].gpo ? ` · ${reasonTarget.contracts[0].gpo}` : ''}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {fmtInt(reasonTarget.contracts[0].lineCount)} lines ({fmtInt(reasonTarget.contracts[0].pricingLineCount)} px /{' '}
                    {fmtInt(reasonTarget.contracts[0].rosterLineCount)} rstr) &middot; {formatDate(reasonTarget.contracts[0].effectiveDate)} to{' '}
                    {formatDate(reasonTarget.contracts[0].expirationDate)}
                  </div>
                </>
              ) : (
                <>
                  <div className="font-semibold text-slate-100">
                    {reasonTarget.contracts.length} contracts · {fmtInt(reasonTarget.contracts.reduce((n, c) => n + c.lineCount, 0))} lines
                  </div>
                  <div className="mt-1.5 max-h-28 overflow-auto font-mono text-[11px] text-slate-400">
                    {reasonTarget.contracts.map((c) => (
                      <div key={rowKey(c)}>
                        {c.contractNumber}
                        <span className="text-slate-500"> · {c.manufacturer}</span>
                      </div>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-500">One reason applies to every selected contract (each is audited separately).</p>
                </>
              )}
            </div>

            {reasonTarget.action === 'IGNORE' && (
              <div className="space-y-1.5">
                <span className="panel-title">Ignore type</span>
                <div className="grid gap-1.5">
                  {IGNORE_TYPES.map((t) => (
                    <label
                      key={t.value}
                      className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2 transition ${
                        ignoreType === t.value ? 'border-vx-500/70 bg-obsidian-800' : 'border-obsidian-500 bg-obsidian-850 hover:border-vx-500/40'
                      }`}
                    >
                      <input
                        type="radio"
                        name="ignore-type"
                        value={t.value}
                        checked={ignoreType === t.value}
                        onChange={() => setIgnoreType(t.value)}
                        className="mt-0.5"
                      />
                      <span>
                        <span className="block font-semibold text-slate-100">{t.label}</span>
                        <span className="block text-[11px] text-slate-500">{t.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <span className="panel-title">Quick reasons</span>
              <div className="flex flex-wrap gap-1.5">
                {(reasonTarget.action === 'IGNORE' ? (['Verified as loaded'] as const) : REASON_META[reasonTarget.action].presets).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setReason(p)}
                    className="rounded-md border border-obsidian-500 bg-obsidian-800 px-2 py-1 text-[11px] text-slate-300 transition hover:border-vx-500/60 hover:text-vx-300"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="panel-title">{REASON_META[reasonTarget.action].question}</span>
              <textarea
                className="input min-h-[76px] resize-y"
                required={reasonTarget.action !== 'IGNORE'}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={REASON_META[reasonTarget.action].placeholder}
              />
            </label>

            <p className="text-[11px] leading-relaxed text-slate-500">
              {REASON_META[reasonTarget.action].note ?? 'Your login email and this reason are written to the audit trail for this contract.'}
            </p>
          </form>
        </Modal>
      )}

      {historyTarget && (
        <Modal title={`Audit history — ${historyTarget.contractNumber}`} onClose={() => setHistoryTarget(null)} wide>
          {historyError && (
            <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {historyError}
            </div>
          )}
          {history == null && !historyError && (
            <div className="flex items-center gap-2 py-8 text-sm text-slate-400">
              <Loader2 size={14} className="animate-spin" /> Loading audit history…
            </div>
          )}
          {history != null && history.length === 0 && (
            <div className="py-8 text-center text-sm text-slate-500">
              No staging changes recorded yet. The audit trail starts with the first Stage / Hold / Request info / Ignore / Reactivate click (migration 0023).
            </div>
          )}
          {history != null && history.length > 0 && (
            <div className="max-h-[50vh] overflow-auto rounded border border-obsidian-600">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className="th">When</th>
                    <th className="th">Who</th>
                    <th className="th">Action</th>
                    <th className="th">Move</th>
                    <th className="th">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h, i) => (
                    <tr key={i} className="hover:bg-obsidian-700/50">
                      <td className="td whitespace-nowrap text-slate-400" title={h.at}>{formatDateTime(h.at)}</td>
                      <td className="td text-slate-200">{h.actor}</td>
                      <td className="td"><Badge tone={h.action === 'IGNORE' ? 'slate' : h.action === 'STAGE_FOR_LOAD' ? 'emerald' : 'violet'}>{ACTION_LABEL[h.action] ?? h.action}</Badge></td>
                      <td className="td font-mono text-[11px] text-slate-400">
                        {h.fromStatus ? STATUS_LABEL[h.fromStatus] : '—'} → {STATUS_LABEL[h.toStatus] ?? h.toStatus}
                      </td>
                      <td className="td max-w-[280px] text-slate-300">{h.reason ? `“${h.reason}”` : <span className="text-slate-500">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Modal>
      )}
    </section>
  )
}
