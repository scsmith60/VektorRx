import { useState } from 'react'
import { Database, Download, Loader2, Play, Plus, X } from 'lucide-react'
import type { QueryFilter, QueryOperator, QueryRequest, QueryResult } from '../types'
import { runQuery, queryColumns } from '../services/vektorRxApi'
import { QUERY_LIMITS, QUERY_TABLES, type QueryTable } from '../services/sources'
import { downloadCsv } from '../lib/format'
import { Badge, EmptyState, SectionHeader } from './ui'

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

export function QueryCenter({ mode }: { mode: 'SUPABASE' | 'DEMO' }) {
  const [table, setTable] = useState<QueryTable>('edi845_exceptions')
  const [filters, setFilters] = useState<QueryFilter[]>([])
  const [orderBy, setOrderBy] = useState('')
  const [ascending, setAscending] = useState(false)
  const [limit, setLimit] = useState<number>(100)
  const [result, setResult] = useState<QueryResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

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

  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="Query Center"
        subtitle="Structured, read-only queries against the VektorRx Supabase tables. Row Level Security decides what you can see."
        actions={<Badge tone={mode === 'SUPABASE' ? 'emerald' : 'violet'}>{mode === 'SUPABASE' ? 'Live Supabase' : 'Demo dataset'}</Badge>}
      />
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
    </section>
  )
}
