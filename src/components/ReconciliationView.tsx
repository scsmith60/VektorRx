import { useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import type { ComparisonIssue, ComparisonKind, EdiVsSapComparisonRow } from '../types'
import { comparisonHaystack, downloadCsv, fmtMoney, fmtSigned, matchesQuery } from '../lib/format'
import { ISSUE_LABELS } from '../lib/labels'
import { formatDate } from '../lib/dates'
import { Badge, EmptyState, Segmented, SectionHeader } from './ui'
import { cx } from './uiUtils'

const ISSUE_TONE: Record<ComparisonIssue, 'rose' | 'amber' | 'violet'> = {
  PRICE_DELTA: 'amber',
  UOM_MISMATCH: 'violet',
  DATE_OVERLAP: 'amber',
  MISSING_DEA_HIN: 'rose',
  MISSING_IN_SAP: 'rose',
  ROSTER_STATUS_DIFF: 'violet',
}

const dates = (from?: string, to?: string) => (from && to ? `${formatDate(from)} \u2192 ${formatDate(to)}` : '-')

function Cell({ bad, children, mono }: { bad?: boolean; children: React.ReactNode; mono?: boolean }) {
  return <td className={cx('td', mono && 'font-mono', bad && 'bg-amber-500/10 text-amber-200')}>{children}</td>
}

export function ReconciliationView({ rows, query }: { rows: EdiVsSapComparisonRow[]; query: string }) {
  const [kind, setKind] = useState<ComparisonKind>('PRICING')
  const [issuesOnly, setIssuesOnly] = useState(true)
  const [issueFilter, setIssueFilter] = useState<ComparisonIssue | null>(null)

  const ofKind = useMemo(() => rows.filter((r) => r.kind === kind), [rows, kind])
  const counts = useMemo(() => {
    const m = new Map<ComparisonIssue, number>()
    for (const r of ofKind) for (const i of r.issues) m.set(i, (m.get(i) ?? 0) + 1)
    return m
  }, [ofKind])
  const visible = useMemo(
    () =>
      ofKind.filter(
        (r) =>
          (!issuesOnly || r.issues.length > 0) &&
          (!issueFilter || r.issues.includes(issueFilter)) &&
          matchesQuery(comparisonHaystack(r), query),
      ),
    [ofKind, issuesOnly, issueFilter, query],
  )

  const exportCsv = () =>
    downloadCsv(
      `vektorrx-845-vs-sap-${kind.toLowerCase()}.csv`,
      ['contractNumber', 'manufacturer', 'ndc', 'customerName', 'deaNumber', 'hin', 'ediPrice', 'sapPrice', 'priceDelta', 'priceDeltaPct', 'ediUom', 'sapUom', 'ediEffective', 'ediExpiration', 'sapEffective', 'sapExpiration', 'ediRosterStatus', 'sapRosterStatus', 'issues'],
      visible.map((r) => ({ ...r, issues: r.issues.join('|') })),
    )

  const kindIssues = (kind === 'PRICING'
    ? ['PRICE_DELTA', 'UOM_MISMATCH', 'DATE_OVERLAP', 'MISSING_IN_SAP']
    : ['MISSING_DEA_HIN', 'ROSTER_STATUS_DIFF', 'DATE_OVERLAP', 'MISSING_IN_SAP']) as ComparisonIssue[]

  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="EDI 845 vs. SAP Reconciliation"
        subtitle="Incoming 845 pricing & roster eligibility compared with what is active in SAP condition / roster tables"
        actions={
          <>
            <Segmented
              label="Feed kind"
              value={kind}
              onChange={(k) => {
                setKind(k)
                setIssueFilter(null)
              }}
              options={[
                { value: 'PRICING', label: '845 Pricing' },
                { value: 'ROSTER', label: '845 Roster' },
              ]}
            />
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
              <input type="checkbox" className="accent-cyan-400" checked={issuesOnly} onChange={(e) => setIssuesOnly(e.target.checked)} /> Deltas only
            </label>
            <button className="btn" onClick={exportCsv} disabled={!visible.length}>
              <Download size={13} /> CSV
            </button>
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-1.5 border-b border-obsidian-700/70 px-4 py-2">
        <button className={cx('chip cursor-pointer ring-1', !issueFilter ? 'bg-vx-500/20 text-vx-300 ring-vx-500/40' : 'bg-obsidian-700 text-slate-400 ring-obsidian-500')} onClick={() => setIssueFilter(null)}>
          All ({ofKind.length})
        </button>
        {kindIssues.map((i) => (
          <button
            key={i}
            onClick={() => setIssueFilter(issueFilter === i ? null : i)}
            className={cx('chip cursor-pointer ring-1', issueFilter === i ? 'bg-vx-500/20 text-vx-300 ring-vx-500/40' : 'bg-obsidian-700 text-slate-400 ring-obsidian-500 hover:text-slate-100')}
          >
            {ISSUE_LABELS[i]} ({counts.get(i) ?? 0})
          </button>
        ))}
      </div>

      <div className="max-h-[62vh] overflow-auto">
        {visible.length === 0 ? (
          <EmptyState title="Nothing to reconcile" hint="No rows match the current timeframe, search or issue filters." />
        ) : kind === 'PRICING' ? (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="th">Contract</th>
                <th className="th">NDC / Item</th>
                <th className="th border-l border-obsidian-500 text-right">845 Price</th>
                <th className="th text-right">SAP Price</th>
                <th className="th text-right">&Delta; $</th>
                <th className="th text-right">&Delta; %</th>
                <th className="th border-l border-obsidian-500">845 UOM</th>
                <th className="th">SAP UOM</th>
                <th className="th border-l border-obsidian-500">845 Dates</th>
                <th className="th">SAP Dates</th>
                <th className="th">SAP Cond.</th>
                <th className="th">Issues</th>
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, 300).map((r) => (
                <tr key={r.id} className="hover:bg-obsidian-700/50">
                  <td className="td">
                    <div className="font-mono text-slate-100">{r.contractNumber}</div>
                    <div className="text-[10.5px] text-slate-500">{r.manufacturer} &middot; {r.gpo}</div>
                  </td>
                  <td className="td">
                    <div className="font-mono text-vx-300">{r.ndc}</div>
                    <div className="max-w-[210px] truncate text-[10.5px] text-slate-500">{r.itemDescription}</div>
                  </td>
                  <td className="td border-l border-obsidian-600 text-right font-mono">{fmtMoney(r.ediPrice)}</td>
                  <Cell mono bad={r.issues.includes('PRICE_DELTA')}>
                    <span className="block text-right">{fmtMoney(r.sapPrice)}</span>
                  </Cell>
                  <td className={cx('td text-right font-mono', r.priceDelta ? (r.priceDelta > 0 ? 'text-rose-300' : 'text-emerald-300') : 'text-slate-500')}>
                    {r.priceDelta === undefined ? '-' : fmtSigned(r.priceDelta)}
                  </td>
                  <td className={cx('td text-right font-mono', r.priceDeltaPct && Math.abs(r.priceDeltaPct) >= 0.5 ? 'text-amber-300' : 'text-slate-500')}>
                    {r.priceDeltaPct === undefined ? '-' : `${fmtSigned(r.priceDeltaPct)}%`}
                  </td>
                  <td className="td border-l border-obsidian-600">{r.ediUom}</td>
                  <Cell bad={r.issues.includes('UOM_MISMATCH')}>{r.sapUom ?? '-'}</Cell>
                  <td className="td border-l border-obsidian-600 text-slate-400">{dates(r.ediEffective, r.ediExpiration)}</td>
                  <Cell bad={r.issues.includes('DATE_OVERLAP')}>{dates(r.sapEffective, r.sapExpiration)}</Cell>
                  <td className="td">
                    <Badge tone={r.sapConditionStatus === 'ACTIVE' ? 'emerald' : r.sapConditionStatus === 'INACTIVE' ? 'slate' : 'rose'}>{r.sapConditionStatus.replace('_', ' ')}</Badge>
                  </td>
                  <td className="td">
                    <div className="flex gap-1">
                      {r.issues.length ? r.issues.map((i) => <Badge key={i} tone={ISSUE_TONE[i]}>{ISSUE_LABELS[i]}</Badge>) : <Badge tone="emerald">Match</Badge>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="th">Contract</th>
                <th className="th">Customer / Member</th>
                <th className="th">DEA</th>
                <th className="th">HIN</th>
                <th className="th border-l border-obsidian-500">845 Roster</th>
                <th className="th">SAP Roster</th>
                <th className="th border-l border-obsidian-500">845 Dates</th>
                <th className="th">SAP Dates</th>
                <th className="th">Issues</th>
              </tr>
            </thead>
            <tbody>
              {visible.slice(0, 300).map((r) => (
                <tr key={r.id} className="hover:bg-obsidian-700/50">
                  <td className="td">
                    <div className="font-mono text-slate-100">{r.contractNumber}</div>
                    <div className="text-[10.5px] text-slate-500">{r.manufacturer} &middot; {r.gpo}</div>
                  </td>
                  <td className="td">{r.customerName}</td>
                  <Cell mono bad={!r.deaNumber}>
                    {r.deaNumber ?? <span className="text-rose-300">MISSING</span>}
                  </Cell>
                  <Cell mono bad={!r.hin}>
                    {r.hin ?? <span className="text-rose-300">MISSING</span>}
                  </Cell>
                  <td className="td border-l border-obsidian-600">
                    <Badge tone={r.ediRosterStatus === 'ADD' ? 'cyan' : r.ediRosterStatus === 'DROP' ? 'rose' : 'emerald'}>{r.ediRosterStatus}</Badge>
                  </td>
                  <Cell bad={r.issues.includes('ROSTER_STATUS_DIFF')}>
                    <Badge tone={r.sapRosterStatus === 'ACTIVE' ? 'emerald' : 'slate'}>{r.sapRosterStatus}</Badge>
                  </Cell>
                  <td className="td border-l border-obsidian-600 text-slate-400">{dates(r.ediEffective, r.ediExpiration)}</td>
                  <Cell bad={r.issues.includes('DATE_OVERLAP')}>{dates(r.sapEffective, r.sapExpiration)}</Cell>
                  <td className="td">
                    <div className="flex gap-1">
                      {r.issues.length ? r.issues.map((i) => <Badge key={i} tone={ISSUE_TONE[i]}>{ISSUE_LABELS[i]}</Badge>) : <Badge tone="emerald">Match</Badge>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="border-t border-obsidian-700/70 px-4 py-1.5 text-[11px] text-slate-500">
        Showing {Math.min(visible.length, 300)} of {visible.length} rows
      </div>
    </section>
  )
}
