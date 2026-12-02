import type { ReactNode } from 'react'
import { AlertTriangle, ChevronRight, FileWarning, GitCompareArrows, Inbox, Layers, VolumeX } from 'lucide-react'
import type { ComparisonIssue, DashboardSnapshot } from '../types'
import type { MainTab } from '../services/storage'
import { fmtInt, fmtPct } from '../lib/format'

function fmtHours(h: number): string {
  return h < 1 ? `${Math.max(1, Math.round(h * 60))}m` : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`
}
import { ISSUE_LABELS } from '../lib/labels'
import { Badge, ProgressBar } from './ui'
import { cx } from './uiUtils'

function Card({
  icon,
  title,
  onClick,
  children,
  accent = 'cyan',
}: {
  icon: ReactNode
  title: string
  onClick?: () => void
  children: ReactNode
  accent?: 'cyan' | 'amber' | 'violet' | 'rose'
}) {
  const ring = { cyan: 'hover:border-vx-500/60', amber: 'hover:border-amber-500/50', violet: 'hover:border-violet-500/50', rose: 'hover:border-rose-500/50' }[accent]
  return (
    <section className={cx('panel flex flex-col gap-2.5 p-3.5 transition', ring)}>
      <button type="button" onClick={onClick} className="flex items-center justify-between text-left" disabled={!onClick}>
        <span className="flex items-center gap-2 panel-title">
          <span className="text-vx-400">{icon}</span>
          {title}
        </span>
        {onClick && <ChevronRight size={14} className="text-slate-500" />}
      </button>
      {children}
    </section>
  )
}

function Big({ value, sub }: { value: string; sub?: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="font-mono text-2xl font-semibold tracking-tight text-slate-100">{value}</span>
      {sub && <span className="text-[11px] text-slate-500">{sub}</span>}
    </div>
  )
}

function Line({ label, received, loaded, failed, pending }: { label: string; received: number; loaded: number; failed: number; pending: number }) {
  const rate = received ? loaded / received : 0
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-medium text-slate-300">{label}</span>
        <span className="font-mono text-slate-400">
          <span className="text-slate-100">{fmtInt(loaded)}</span> / {fmtInt(received)} <span className="text-vx-300">({fmtPct(rate)})</span>
        </span>
      </div>
      <ProgressBar value={rate} tone={rate >= 0.95 ? 'emerald' : rate >= 0.9 ? 'cyan' : 'amber'} />
      <div className="flex gap-3 text-[10.5px] text-slate-500">
        <span>
          <span className="text-rose-300">{fmtInt(failed)}</span> rejected
        </span>
        <span>
          <span className="text-amber-300">{fmtInt(pending)}</span> pending
        </span>
      </div>
    </div>
  )
}

interface Props {
  snapshot: DashboardSnapshot
  activeCounts: { pricing: number; roster: number; quieted: number }
  onNavigate: (t: MainTab) => void
  onOpenEmails: () => void
}

export function KpiStrip({ snapshot: s, activeCounts, onNavigate, onOpenEmails }: Props) {
  const { email, edi845 } = s
  const issueCounts = new Map<ComparisonIssue, number>()
  for (const r of s.comparison) for (const i of r.issues) issueCounts.set(i, (issueCounts.get(i) ?? 0) + 1)
  const rowsWithIssues = s.comparison.filter((r) => r.issues.length).length
  const unstaged = s.unloadedContracts.filter((c) => c.stagingStatus === 'NOT_STAGED')
  const unloadedLines = s.unloadedContracts.reduce((n, c) => n + c.lineCount, 0)

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
      <Card icon={<Inbox size={14} />} title="Inbox / Emails" onClick={onOpenEmails}>
        <Big value={`${fmtInt(email.resolved)} / ${fmtInt(email.received)}`} sub="taken care of" />
        <ProgressBar value={email.resolutionRate} tone={email.resolutionRate >= 0.9 ? 'emerald' : 'cyan'} />
        <div className="flex flex-wrap gap-1.5">
          <Badge tone="slate">{fmtInt(email.open)} open</Badge>
          <Badge tone="cyan">{fmtInt(email.inProgress)} in progress</Badge>
          <Badge tone={email.slaBreaches ? 'rose' : 'emerald'} title={`Open longer than the ${email.slaHours}h SLA`}>
            {fmtInt(email.slaBreaches)} SLA breach
          </Badge>
        </div>
        <div className="flex flex-wrap gap-1.5" title="Open items outside the Inbox - hidden work">
          {email.stuckByFolder.map((s) => (
            <Badge key={s.folder} tone="rose">
              {fmtInt(s.count)} stuck in {s.folder}
            </Badge>
          ))}
          {email.avgReceivedToArchivedHours !== null && (
            <Badge tone="slate" title="Avg time from received to first seen in Archive">
              avg to archive {fmtHours(email.avgReceivedToArchivedHours)}
            </Badge>
          )}
          {email.avgTimeToResolveHours !== null && (
            <Badge tone="cyan" title="Avg time from received until the email left the Inbox (resolved)">
              avg to handle {fmtHours(email.avgTimeToResolveHours)}
            </Badge>
          )}
          {email.resolvedUnarchived > 0 && (
            <Badge tone="amber" title="Resolved but never moved out of the Inbox">
              {fmtInt(email.resolvedUnarchived)} never archived
            </Badge>
          )}
        </div>
        <div className="grid grid-cols-4 gap-1">
          {email.aging.map((b) => (
            <div key={b.label} className={cx('rounded border px-1 py-1 text-center', b.breachesSla && b.count ? 'border-rose-500/40 bg-rose-500/5' : 'border-obsidian-600 bg-obsidian-850')}>
              <div className="font-mono text-sm text-slate-100">{b.count}</div>
              <div className="text-[9.5px] text-slate-500">{b.label}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card icon={<Layers size={14} />} title="EDI 845 Lines" onClick={() => onNavigate('highlights')}>
        <Big value={`${fmtInt(edi845.totalLoaded)} / ${fmtInt(edi845.totalReceived)}`} sub={`loaded to SAP \u00b7 ${fmtPct(edi845.loadRate)}`} />
        <Line label="845 Pricing lines" {...edi845.pricingLines} />
        <Line label="845 Roster lines" {...edi845.rosterLines} />
        <div className="text-[10.5px] text-slate-500">
          Auto-load rate <span className="font-mono text-vx-300">{fmtPct(edi845.autoLoadRate)}</span>
        </div>
      </Card>

      <Card icon={<FileWarning size={14} />} title="Contracts Not Loaded" accent="amber" onClick={() => onNavigate('contracts')}>
        <Big value={fmtInt(s.unloadedContracts.length)} sub={`${fmtInt(unloadedLines)} lines awaiting SAP`} />
        <div className="flex gap-1.5">
          <Badge tone="amber">{unstaged.length} not staged</Badge>
          <Badge tone="emerald">{s.unloadedContracts.filter((c) => c.stagingStatus === 'STAGED').length} staged</Badge>
        </div>
        <ul className="space-y-1">
          {s.unloadedContracts.slice(0, 3).map((c) => (
            <li key={c.contractNumber} className="flex items-center justify-between text-[11px]">
              <span className="font-mono text-slate-200">{c.contractNumber}</span>
              <span className="truncate pl-2 text-slate-500">
                {c.manufacturer} &middot; {c.lineCount} ln
              </span>
            </li>
          ))}
          {!s.unloadedContracts.length && <li className="text-[11px] text-slate-500">All contracts posted.</li>}
        </ul>
      </Card>

      <Card icon={<GitCompareArrows size={14} />} title="845 vs SAP Reconciliation" accent="violet" onClick={() => onNavigate('reconciliation')}>
        <Big value={fmtInt(rowsWithIssues)} sub={`of ${fmtInt(s.comparison.length)} compared have deltas`} />
        <div className="flex flex-wrap gap-1.5">
          {[...issueCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([issue, count]) => (
              <Badge key={issue} tone={issue === 'MISSING_IN_SAP' || issue === 'MISSING_DEA_HIN' ? 'rose' : 'violet'}>
                {count} {ISSUE_LABELS[issue]}
              </Badge>
            ))}
          {!issueCounts.size && <Badge tone="emerald">Fully reconciled</Badge>}
        </div>
      </Card>

      <Card icon={<VolumeX size={14} />} title="845 Exceptions" accent="rose" onClick={() => onNavigate('exceptions')}>
        <Big value={fmtInt(activeCounts.pricing + activeCounts.roster)} sub="active" />
        <div className="grid grid-cols-2 gap-1.5">
          <div className="rounded border border-obsidian-600 bg-obsidian-850 p-1.5">
            <div className="font-mono text-base text-slate-100">{fmtInt(activeCounts.pricing)}</div>
            <div className="text-[10px] text-slate-500">Pricing 845</div>
          </div>
          <div className="rounded border border-obsidian-600 bg-obsidian-850 p-1.5">
            <div className="font-mono text-base text-slate-100">{fmtInt(activeCounts.roster)}</div>
            <div className="text-[10px] text-slate-500">Rostering 845</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <AlertTriangle size={12} className="text-slate-500" /> {fmtInt(activeCounts.quieted)} quieted (excluded from active)
        </div>
      </Card>
    </div>
  )
}
