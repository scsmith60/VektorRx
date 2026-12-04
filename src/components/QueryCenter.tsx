import { useState, type FormEvent } from 'react'
import { Database, Download, Loader2, Play, Plus, Search, X } from 'lucide-react'
import type { AppUser, EdiLookupParams, EdiLookupResult, EdiLookupRow, EdiLookupSort, QueryFilter, QueryOperator, QueryRequest, QueryResult } from '../types'
import { runLiveEdiLookup, runQuery, queryColumns } from '../services/vektorRxApi'
import { QUERY_LIMITS, QUERY_TABLES, type QueryTable } from '../services/sources'
import { downloadCsv, fmtMoney } from '../lib/format'
import { Badge, EmptyState, SectionHeader, Segmented } from './ui'

const OPERATORS: { value: QueryOperator; label: string; needsValue: boolean }[] = [
  { value: 'eq', label: '=', needsValue: true },
  { value: 'neq', label: '\u2260', needsValue: true },
  { value: 'ilike', label: 'contains', needsValue: true },
  { value: 'gt', label: '>', needsValue: true },
  { value: 'gte', label: '\u2265', needsValue: true },
  { value: 'lt', label: '<', needsValue: true },
  { value: 'lte', label: '\u2264', needsValue: true },
  { value: 'is_null', label: 'is empty', needsValue: false },
  { value: 'not_null', label: 'is not empty', needsValue: false },
]

const PRESETS: { label: string; req: Omit<QueryRequest, 'limit'> & { limit?: number } }[] = [
  {
    label: 'Open HIGH-severity 845 exceptions',
    req: { table: 'edi845_exceptions', filters: [{ column: 'is_quieted', operator: 'eq', value: 'false' }, { column: 'severity', operator: 'eq', value: 'HIGH' }], orderBy: 'received_at', ascending: false },
  },
  {
    label: 'Possible name matches (fuzzy)',
    req: { table: 'edi845_exceptions', filters: [{ column: 'is_quieted', operator: 'eq', value: 'false' }, { column: 'fuzzy_match', operator: 'eq', value: 'true' }], orderBy: 'received_at', ascending: false },
  },
  {
    label: 'Quieted lines (audit view)',
    req: { table: 'edi845_exceptions', filters: [{ column: 'is_quieted', operator: 'eq', value: 'true' }], orderBy: 'quieted_at', ascending: false },
  },
  {
    label: 'Quiet / restore audit trail',
    req: { table: 'exception_audit', filters: [], orderBy: 'at', ascending: false },
  },
  {
    label: 'Contracts not yet staged',
    req: { table: 'unloaded_contracts', filters: [{ column: 'staging_status', operator: 'eq', value: 'NOT_STAGED' }], orderBy: 'line_count', ascending: false },
  },
  {
    label: 'SAP condition not active',
    req: { table: 'edi_sap_comparison', filters: [{ column: 'sap_condition_status', operator: 'neq', value: 'ACTIVE' }], orderBy: 'edi_received_at', ascending: false },
  },
  {
    label: 'Unresolved emails (oldest first)',
    req: { table: 'email_items', filters: [{ column: 'status', operator: 'neq', value: 'RESOLVED' }], orderBy: 'received_at', ascending: true },
  },
  {
    label: 'Agent heartbeats (Vortex / TracePlus)',
    req: { table: 'agent_heartbeats', filters: [], ascending: false },
  },
]

function renderCell(v: unknown): string {
  if (v == null || v === '') return '\u2014'
  if (typeof v === 'object') return JSON.stringify(v)
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return String(v)
}

/** Count comma / whitespace-separated terms for identifier fields (Contract #, HIN/DEA, NDC). Mirrors agent-side parseTerms. */
function countTerms(v: string): number {
  return v.split(/[\s,;|]+/).map((s) => s.trim()).filter(Boolean).length
}

/** True when the line's to-date (expirationDate, YYYY-MM-DD) is before today — contract no longer active. */
function isExpiredRow(r: { expirationDate?: string | null }): boolean {
  const exp = (r.expirationDate ?? '').slice(0, 10)
  if (!exp) return false
  const today = new Date().toISOString().slice(0, 10)
  return exp < today
}

/** Client-side sort key for a live row (instant header toggle on the returned TOP-N batch). */
function sortKey(r: EdiLookupRow, key: EdiLookupSort): string {
  switch (key) {
    case 'type': return r.kind
    case 'sap': return r.sapEligible
    case 'contract': return `${r.contractNumber} ${r.manufacturer}`.toLowerCase()
    case 'customer': return `${r.partyName ?? ''} ${r.partyCode ?? ''}`.toLowerCase()
    case 'sapMatch': return `${r.sapCustomerName ?? ''} ${r.sapCustomerAccount ?? ''}`.toLowerCase()
    case 'ndc': return r.ndc ?? ''
    case 'effective': return r.effectiveDate ?? ''
    case 'received': return r.createdAt ?? ''
    default: return ''
  }
}

function sortRows(rows: EdiLookupRow[], key: EdiLookupSort, dir: 'asc' | 'desc'): EdiLookupRow[] {
  const mult = dir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const av = sortKey(a, key)
    const bv = sortKey(b, key)
    const c = av < bv ? -1 : av > bv ? 1 : 0
    if (c !== 0) return c * mult
    return (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)
  })
}

export function QueryCenter({ mode, actor }: { mode: 'SUPABASE' | 'DEMO'; actor: AppUser }) {
  const [pane, setPane] = useState<'tables' | 'live'>('live')
  const [table, setTable] = useState<QueryTable>('edi845_exceptions')
  const [filters, setFilters] = useState<QueryFilter[]>([])
  const [orderBy, setOrderBy] = useState('')
  const [ascending, setAscending] = useState(false)
  const [limit, setLimit] = useState<number>(100)
  const [result, setResult] = useState<QueryResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  // Live EDI 845 lookup state (all lines — loaded + exceptions + SAP eligibility via VPN agent)
  const [liveKind, setLiveKind] = useState<EdiLookupParams['kind']>('ALL')
  const [liveContract, setLiveContract] = useState('')
  const [liveCustomer, setLiveCustomer] = useState('')
  const [liveAddress, setLiveAddress] = useState('')
  const [livePartyCode, setLivePartyCode] = useState('')
  const [liveNdc, setLiveNdc] = useState('')
  const [liveManufacturer, setLiveManufacturer] = useState('')
  const [liveDays, setLiveDays] = useState(365)
  const [liveLimit, setLiveLimit] = useState(100)
  const [liveRunning, setLiveRunning] = useState(false)
  const [liveError, setLiveError] = useState<string | null>(null)
  const [liveResult, setLiveResult] = useState<EdiLookupResult | null>(null)
  const [hideExpired, setHideExpired] = useState(false)
  const [liveSort, setLiveSort] = useState<{ key: EdiLookupSort; dir: 'asc' | 'desc' }>({ key: 'received', dir: 'desc' })

  const toggleSort = (key: EdiLookupSort) => {
    setLiveSort((s) => {
      if (s.key === key) return { key, dir: s.dir === 'asc' ? 'desc' : 'asc' }
      return { key, dir: key === 'received' || key === 'effective' ? 'desc' : 'asc' }
    })
  }

  const SortHead = ({ sortKey: k, label, className }: { sortKey: EdiLookupSort; label: string; className?: string }) => {
    const active = liveSort.key === k
    return (
      <th className={`th ${className ?? ''}`}>
        <button
          type="button"
          onClick={() => toggleSort(k)}
          className="inline-flex items-center gap-1 font-semibold uppercase tracking-wide hover:text-vx-300"
          title={`Sort by ${label} ${active && liveSort.dir === 'asc' ? '(desc)' : '(asc/desc)'}`}
        >
          {label}
          <span className="text-[9px] text-vx-400">{active ? (liveSort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
        </button>
      </th>
    )
  }

  const columns = queryColumns(table)

  const run = async (override?: QueryRequest) => {
    setRunning(true)
    setError(null)
    try {
      setResult(await runQuery(override ?? { table, filters: filters.filter((f) => f.column), orderBy: orderBy || undefined, ascending, limit }))
    } catch (e) {
      setResult(null)
      setError(e instanceof Error ? e.message : 'Query failed')
    } finally {
      setRunning(false)
    }
  }

  const runLive = async (e?: FormEvent) => {
    e?.preventDefault()
    const hasFilter = [liveContract, liveCustomer, liveAddress, livePartyCode, liveNdc, liveManufacturer].some((v) => v.trim())
    if (!hasFilter) {
      setLiveError('Enter at least one search filter (Contract #, Customer Name, Address/ZIP, HIN/DEA, NDC, or Manufacturer).')
      return
    }
    setLiveRunning(true)
    setLiveError(null)
    try {
      const res = await runLiveEdiLookup(
        {
          kind: liveKind,
          contract: liveContract.trim() || undefined,
          customerName: liveCustomer.trim() || undefined,
          address: liveAddress.trim() || undefined,
          partyCode: livePartyCode.trim() || undefined,
          ndc: liveNdc.trim() || undefined,
          manufacturer: liveManufacturer.trim() || undefined,
          sinceDays: liveDays,
          limit: liveLimit,
          sortBy: liveSort.key,
          sortDir: liveSort.dir,
        },
        actor,
      )
      setLiveResult(res)
    } catch (err) {
      setLiveResult(null)
      setLiveError(err instanceof Error ? err.message : 'Live lookup failed')
    } finally {
      setLiveRunning(false)
    }
  }

  const applyPreset = (i: number) => {
    const p = PRESETS[i].req
    setTable(p.table as QueryTable)
    setFilters(p.filters)
    setOrderBy(p.orderBy ?? '')
    setAscending(p.ascending)
    const req: QueryRequest = { ...p, limit: p.limit ?? limit }
    void run(req)
  }

  const updateFilter = (i: number, patch: Partial<QueryFilter>) => setFilters((fs) => fs.map((f, idx) => (idx === i ? { ...f, ...patch } : f)))

  const liveCsvCols = [
    'kind',
    'createdAt',
    'contractNumber',
    'manufacturer',
    'gpo',
    'sapEligible',
    'partyName',
    'partyCode',
    'partyCodeType',
    'address',
    'sapCustomerName',
    'sapCustomerAccount',
    'ndc',
    'productDescription',
    'ediPrice',
    'sapPrice',
    'effectiveDate',
    'expirationDate',
    'sourceFile',
    'matchedOn',
    'missedOn',
    'partyMatch',
  ]

  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="Query Center"
        subtitle={
          pane === 'live'
            ? 'Search ALL incoming EDI 845 lines directly in Fabric (loaded + exceptions, addresses, and live SAP eligibility) via the VPN agent.'
            : 'Structured, read-only queries against the VektorRx Supabase tables. Row Level Security decides what you can see.'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              value={pane}
              onChange={setPane}
              label="Query source"
              options={[
                { value: 'live', label: 'Live EDI 845 (all lines)' },
                { value: 'tables', label: 'Supabase tables' },
              ]}
            />
            <Badge tone={mode === 'SUPABASE' ? 'emerald' : 'violet'}>{mode === 'SUPABASE' ? 'Live Supabase' : 'Demo dataset'}</Badge>
          </div>
        }
      />

      {pane === 'live' ? (
        <>
          <form onSubmit={(e) => void runLive(e)} className="space-y-3 border-b border-obsidian-700/70 p-4">
            <div className="grid gap-3 md:grid-cols-3 lg:grid-cols-6">
              <label className="space-y-1">
                <span className="flex items-center justify-between">
                  <span className="panel-title">Contract # <span className="text-slate-500">(AND)</span></span>
                  {countTerms(liveContract) > 1 && <Badge tone="cyan">{countTerms(liveContract)} values</Badge>}
                </span>
                <input
                  className="input font-mono"
                  value={liveContract}
                  onChange={(e) => setLiveContract(e.target.value)}
                  placeholder="e.g. WH11035, WH11036"
                  title="Contract # narrows results (AND): only lines on one of these contracts are kept — comma-separated values OR inside (this contract or that contract)."
                />
              </label>
              <label className="space-y-1">
                <span className="panel-title">Customer name</span>
                <input className="input" value={liveCustomer} onChange={(e) => setLiveCustomer(e.target.value)} placeholder="e.g. Mercy, Mayo…" />
              </label>
              <label className="space-y-1">
                <span className="panel-title">Address / City / ZIP</span>
                <input className="input" value={liveAddress} onChange={(e) => setLiveAddress(e.target.value)} placeholder="e.g. 100 Main, 60601" />
              </label>
              <label className="space-y-1">
                <span className="flex items-center justify-between">
                  <span className="panel-title">HIN / DEA</span>
                  {countTerms(livePartyCode) > 1 && <Badge tone="cyan">{countTerms(livePartyCode)} values</Badge>}
                </span>
                <input
                  className="input font-mono"
                  value={livePartyCode}
                  onChange={(e) => setLivePartyCode(e.target.value)}
                  placeholder="e.g. HFL6RT700, MW095198"
                  title="Paste one or more HIN/DEA numbers separated by commas, spaces, or newlines — matches any of them (OR)."
                />
                {countTerms(livePartyCode) > 1 && (
                  <span className="block text-[10.5px] text-slate-500">Searching for any of {countTerms(livePartyCode)} HIN/DEA values.</span>
                )}
              </label>
              <label className="space-y-1">
                <span className="flex items-center justify-between">
                  <span className="panel-title">NDC <span className="text-slate-500">(AND)</span></span>
                  {countTerms(liveNdc) > 1 && <Badge tone="cyan">{countTerms(liveNdc)} values</Badge>}
                </span>
                <input
                  className="input font-mono"
                  value={liveNdc}
                  onChange={(e) => setLiveNdc(e.target.value)}
                  placeholder="e.g. 12345-678-90, 12345-678-91"
                  title="NDC narrows results (AND): only lines with one of these NDCs are kept — comma-separated NDCs OR inside (this NDC or that NDC)."
                />
              </label>
              <label className="space-y-1">
                <span className="panel-title">Manufacturer <span className="text-slate-500">(AND)</span></span>
                <input
                  className="input"
                  value={liveManufacturer}
                  onChange={(e) => setLiveManufacturer(e.target.value)}
                  placeholder="e.g. Genentech"
                  title="Manufacturer narrows results (AND): only lines from this maker are kept, while the other boxes still OR together."
                />
              </label>
            </div>

            <p className="text-[11px] text-slate-500">
              Tip: <span className="text-slate-300">Name / HIN-DEA / Address use OR</span> — a line is returned if <span className="text-slate-300">any</span> of those matches
              (e.g. Name <span className="font-mono text-slate-400">Local Infusion</span> <span className="text-slate-300">OR</span> HIN/DEA <span className="font-mono text-slate-400">K8NM45AF1</span>).
              <span className="text-slate-300"> Contract #, NDC, and Manufacturer are AND</span> — they narrow the results; comma-separated values OR inside
              (this <span className="text-slate-300">contract / NDC</span> or that <span className="text-slate-300">contract / NDC</span>).
              <span className="text-slate-300"> HIN/DEA</span> also accepts multiple values separated by commas
              (e.g. <span className="font-mono text-slate-400">HFL6RT700, MW095198</span>) — any of them counts.
              When a Name/Address hit returns but the code is not the searched license, the row is tagged <span className="font-mono text-slate-200">≠ license</span> below SAP.
            </p>

            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1">
                <span className="panel-title">Line type</span>
                <select className="input w-32" value={liveKind} onChange={(e) => setLiveKind(e.target.value as EdiLookupParams['kind'])}>
                  <option value="ALL">All (845)</option>
                  <option value="ROSTER">Roster only</option>
                  <option value="PRICING">Pricing only</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="panel-title">Lookback</span>
                <select className="input w-32" value={liveDays} onChange={(e) => setLiveDays(Number(e.target.value))}>
                  <option value={90}>Last 90 days</option>
                  <option value={365}>Last 1 year</option>
                  <option value={730}>Last 2 years</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="panel-title">Limit</span>
                <select className="input w-24" value={liveLimit} onChange={(e) => setLiveLimit(Number(e.target.value))}>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                  <option value={250}>250</option>
                </select>
              </label>
              <button type="submit" className="btn btn-primary" disabled={liveRunning}>
                {liveRunning ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                {liveRunning ? 'Searching Fabric via VPN…' : 'Search all EDI 845'}
              </button>
              {liveResult && (
                <button
                  type="button"
                  className="btn"
                  disabled={!liveResult.rows.length}
                  onClick={() =>
                    downloadCsv(
                      'vektorrx-live-edi845.csv',
                      liveCsvCols,
                      sortRows(
                        liveResult.rows.filter((r) => !hideExpired || !isExpiredRow(r)),
                        liveSort.key,
                        liveSort.dir,
                      ) as unknown as Record<string, unknown>[],
                    )
                  }
                >
                  <Download size={13} /> CSV
                </button>
              )}
              <span className="text-[11px] text-slate-500">Queries dbo.EDI_845 + SAP eligibility live (~5–15s while agent.bat is online).</span>
            </div>
          </form>

          {liveError && (
            <div role="alert" className="m-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {liveError}
            </div>
          )}

          {liveResult ? (
            <>
              <div className="flex flex-wrap items-center gap-3 border-b border-obsidian-700/70 px-4 py-1.5 text-[11px] text-slate-500">
                <span className="flex items-center gap-1.5">
                  <Database size={12} /> {liveResult.rowCount} line{liveResult.rowCount === 1 ? '' : 's'} returned &middot; {(liveResult.elapsedMs / 1000).toFixed(1)}s
                  {liveResult.rows.some(isExpiredRow) && (
                    <>
                      {' '}
                      &middot; <span className="text-rose-300">{liveResult.rows.filter(isExpiredRow).length} expired (to-date &lt; today)</span>
                    </>
                  )}
                  {hideExpired && (
                    <>
                      {' '}
                      &middot; showing {liveResult.rows.filter((r) => !isExpiredRow(r)).length} active
                    </>
                  )}
                </span>
                <label className="ml-auto flex items-center gap-1.5 text-slate-300" title="Hide lines whose to-date (expiration) is before today — contract no longer active.">
                  <input type="checkbox" className="accent-cyan-400" checked={hideExpired} onChange={(e) => setHideExpired(e.target.checked)} /> Hide expired
                </label>
              </div>
              <div className="max-h-[54vh] overflow-auto">
                {liveResult.rows.filter((r) => !hideExpired || !isExpiredRow(r)).length === 0 ? (
                  <EmptyState
                    title={liveResult.rows.length ? 'All returned lines are expired' : 'No matching EDI 845 lines'}
                    hint={
                      liveResult.rows.length
                        ? 'Uncheck "Hide expired" to see history, or broaden the filters / lookback.'
                        : 'Try broadening one of the filters or increasing the lookback window.'
                    }
                  />
                ) : (
                  <table className="w-full border-collapse">
                    <thead>
                      <tr>
                        <SortHead sortKey="type" label="Type" />
                        <SortHead sortKey="sap" label="SAP" />
                        <SortHead sortKey="contract" label="Contract / Mfr" />
                        <SortHead sortKey="customer" label="Customer / Address (EDI)" />
                        <SortHead sortKey="sapMatch" label="SAP Match" />
                        <SortHead sortKey="ndc" label="NDC / Price" />
                        <SortHead sortKey="effective" label="Effective" />
                        <SortHead sortKey="received" label="Received" />
                      </tr>
                    </thead>
                    <tbody>
                      {sortRows(
                        liveResult.rows.filter((r) => !hideExpired || !isExpiredRow(r)),
                        liveSort.key,
                        liveSort.dir,
                      ).map((r, i) => (
                        <tr key={i} className={`hover:bg-obsidian-700/50 ${isExpiredRow(r) ? 'opacity-55' : ''}`}>
                          <td className="td">
                            <Badge tone={r.kind === 'PRICING' ? 'cyan' : 'violet'}>{r.kind}</Badge>
                          </td>
                          <td className="td">
                            <div className="space-y-1">
                              <Badge tone={r.sapEligible === 'YES' ? 'emerald' : 'rose'}>{r.sapEligible === 'YES' ? 'On contract' : 'Not on contract'}</Badge>
                              {isExpiredRow(r) && (
                                <div>
                                  <Badge tone="rose" title="To-date (expiration) is before today — contract no longer active.">Expired</Badge>
                                </div>
                              )}
                              {r.partyMatch === 'EXACT' && (
                                <div>
                                  <Badge tone="emerald" title="ELIGIBLEPARTYCODE equals a searched HIN/DEA exactly (=)">= license</Badge>
                                </div>
                              )}
                              {r.partyMatch === 'FUZZY' && (
                                <div>
                                  <Badge tone="cyan" title="HIN/DEA contains a searched value but is not an exact match (~)">~ fuzzy code</Badge>
                                </div>
                              )}
                              {r.partyMatch === 'DIFFERENT' && (
                                <div>
                                  <Badge tone="amber" title="Returned because name/address/contract matched, but ELIGIBLEPARTYCODE does not equal the searched HIN/DEA (≠)">≠ license</Badge>
                                </div>
                              )}
                              {!!r.missedOn?.length && (
                                <div className="flex flex-wrap gap-1">
                                  {r.missedOn.map((f) => (
                                    <Badge key={f} tone="slate" title={`Searched ${f} but this row's ${f.toLowerCase()} does not match (≠) — row was returned via another field (OR).`}>
                                      ≠ {f.toLowerCase()}
                                    </Badge>
                                  ))}
                                </div>
                              )}
                              {!!r.matchedOn?.length && (
                                <div className="text-[10px] leading-tight text-slate-500" title={`Matched: ${r.matchedOn.join(', ')}`}>
                                  Matched: {r.matchedOn.join(' · ')}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="td">
                            <div className="font-mono font-medium text-slate-100">{r.contractNumber}</div>
                            <div className="text-[10.5px] text-slate-400">
                              {r.manufacturer}
                              {r.gpo ? ` · ${r.gpo}` : ''}
                            </div>
                          </td>
                          <td className="td max-w-[260px]">
                            {r.partyName ? <div className="truncate text-slate-200" title={r.partyName}>{r.partyName}</div> : <div className="text-slate-500">—</div>}
                            {r.partyCode && (
                              <div className="font-mono text-[10.5px] text-vx-300">
                                {r.partyCodeType === '21' ? 'HIN' : r.partyCodeType === '11' ? 'DEA' : r.partyCodeType || 'ID'}: {r.partyCode}
                              </div>
                            )}
                            {r.address && (
                              <div className="truncate text-[10.5px] text-slate-500" title={r.address}>
                                {r.address}
                              </div>
                            )}
                          </td>
                          <td className="td max-w-[200px]">
                            {r.sapCustomerName ? (
                              <>
                                <div className="truncate text-slate-200" title={r.sapCustomerName}>{r.sapCustomerName}</div>
                                <div className="font-mono text-[10.5px] text-slate-500">{r.sapCustomerAccount ?? ''}</div>
                              </>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="td font-mono text-[11px]">
                            {r.ndc ? (
                              <>
                                <div className="text-slate-100">{r.ndc}</div>
                                <div className="text-[10.5px] text-slate-400">
                                  EDI {r.ediPrice != null ? fmtMoney(r.ediPrice) : '—'} / SAP {r.sapPrice != null ? fmtMoney(r.sapPrice) : '—'}
                                </div>
                              </>
                            ) : (
                              <span className="text-slate-500">—</span>
                            )}
                          </td>
                          <td className="td font-mono text-[11px] text-slate-300">
                            <div>{r.effectiveDate || '—'}</div>
                            <div className="text-[10.5px] text-slate-500">to {r.expirationDate || '—'}</div>
                          </td>
                          <td className="td font-mono text-[11px] text-slate-400">{r.createdAt?.slice(0, 10) || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          ) : (
            !liveError && (
              <EmptyState
                title="Search all EDI 845 lines (loaded + exceptions)"
                hint="Enter a Contract #, Customer Name, Address/ZIP, HIN/DEA, or NDC above to check what came in on EDI 845 and whether it's active on the SAP contract."
              />
            )
          )}
        </>
      ) : (
        <>
          <div className="space-y-3 border-b border-obsidian-700/70 p-4">
            <div className="flex flex-wrap gap-1.5">
              <span className="panel-title mr-1 self-center">Quick queries</span>
              {PRESETS.map((p, i) => (
                <button key={p.label} className="btn !py-1" onClick={() => applyPreset(i)}>
                  {p.label}
                </button>
              ))}
            </div>

            <div className="grid gap-3 md:grid-cols-[220px_1fr]">
              <label className="space-y-1">
                <span className="panel-title">Table</span>
                <select
                  className="input font-mono"
                  value={table}
                  onChange={(e) => {
                    setTable(e.target.value as QueryTable)
                    setFilters([])
                    setOrderBy('')
                    setResult(null)
                  }}
                >
                  {QUERY_TABLES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="panel-title">Filters (all must match)</span>
                  <button className="btn !py-0.5" onClick={() => setFilters((f) => [...f, { column: columns[0] ?? '', operator: 'eq', value: '' }])}>
                    <Plus size={12} /> Add filter
                  </button>
                </div>
                {filters.length === 0 && <div className="text-[11px] text-slate-500">No filters - returns the first {limit} rows.</div>}
                {filters.map((f, i) => {
                  const op = OPERATORS.find((o) => o.value === f.operator)
                  return (
                    <div key={i} className="grid grid-cols-[1fr_130px_1fr_28px] gap-1.5">
                      <select className="input font-mono" value={f.column} onChange={(e) => updateFilter(i, { column: e.target.value })} aria-label="Filter column">
                        {columns.map((c) => (
                          <option key={c}>{c}</option>
                        ))}
                      </select>
                      <select className="input" value={f.operator} onChange={(e) => updateFilter(i, { operator: e.target.value as QueryOperator })} aria-label="Filter operator">
                        {OPERATORS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <input className="input" value={f.value} disabled={!op?.needsValue} placeholder={op?.needsValue ? 'value' : ''} onChange={(e) => updateFilter(i, { value: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && void run()} aria-label="Filter value" />
                      <button className="btn btn-ghost !p-1" onClick={() => setFilters((fs) => fs.filter((_, idx) => idx !== i))} aria-label="Remove filter">
                        <X size={13} />
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <label className="space-y-1">
                <span className="panel-title">Order by</span>
                <select className="input w-48 font-mono" value={orderBy} onChange={(e) => setOrderBy(e.target.value)}>
                  <option value="">(default)</option>
                  {columns.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1.5 pb-1.5 text-xs text-slate-300">
                <input type="checkbox" className="accent-cyan-400" checked={ascending} onChange={(e) => setAscending(e.target.checked)} /> Ascending
              </label>
              <label className="space-y-1">
                <span className="panel-title">Limit</span>
                <select className="input w-24" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                  {QUERY_LIMITS.map((l) => (
                    <option key={l}>{l}</option>
                  ))}
                </select>
              </label>
              <button className="btn btn-primary" onClick={() => void run()} disabled={running}>
                {running ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} Run query
              </button>
              {result && (
                <button className="btn" onClick={() => downloadCsv(`vektorrx-${table}.csv`, result.columns, result.rows)} disabled={!result.rows.length}>
                  <Download size={13} /> CSV
                </button>
              )}
            </div>
          </div>

          {error && (
            <div role="alert" className="m-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
          {result ? (
            <>
              <div className="flex items-center gap-3 border-b border-obsidian-700/70 px-4 py-1.5 text-[11px] text-slate-500">
                <Database size={12} /> {result.rowCount} row{result.rowCount === 1 ? '' : 's'} &middot; {result.elapsedMs} ms
              </div>
              <div className="max-h-[48vh] overflow-auto">
                {result.rows.length === 0 ? (
                  <EmptyState title="No rows" hint="No rows matched - or Row Level Security hides them from your role." />
                ) : (
                  <table className="w-full border-collapse">
                    <thead>
                      <tr>
                        {result.columns.map((c) => (
                          <th key={c} className="th font-mono normal-case">
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.slice(0, 500).map((r, i) => (
                        <tr key={i} className="hover:bg-obsidian-700/50">
                          {result.columns.map((c) => (
                            <td key={c} className="td max-w-[280px] truncate font-mono text-[11px]" title={renderCell(r[c])}>
                              {renderCell(r[c])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          ) : (
            !error && <EmptyState title="Run a query" hint="Pick a quick query or build your own filters, then press Run." />
          )}
        </>
      )}
    </section>
  )
}
