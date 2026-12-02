import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { CheckCircle2, TrendingDown, TrendingUp, TriangleAlert } from 'lucide-react'
import type { PeriodHighlight } from '../types'
import { fmtInt, fmtPct } from '../lib/format'
import { Badge, ProgressBar } from './ui'
import { cx } from './uiUtils'

const fmtAxis = (v: number) => (v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(v))
const AXIS = { fontSize: 11, fill: 'var(--chart-axis-fill)' }
const TOOLTIP = {
  contentStyle: {
    background: 'var(--chart-tooltip-bg)',
    border: '1px solid var(--chart-tooltip-border)',
    borderRadius: 8,
    fontSize: 12,
    color: 'var(--chart-tooltip-fg)',
  },
  labelStyle: { color: 'var(--chart-tooltip-label)', fontWeight: 600 },
  cursor: { fill: 'var(--chart-cursor)' },
}
const GRID = 'var(--chart-grid)'
const AXIS_LINE = 'var(--chart-axis)'

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'good' | 'bad' }) {
  return (
    <div className="rounded-md border border-obsidian-600 bg-obsidian-850 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
      <div className={cx('font-mono text-lg font-semibold', tone === 'good' ? 'text-emerald-300' : tone === 'bad' ? 'text-rose-300' : 'text-slate-100')}>{value}</div>
      {sub && <div className="text-[10.5px] text-slate-500">{sub}</div>}
    </div>
  )
}

export function PeriodPanel({ data, compact = false }: { data: PeriodHighlight; compact?: boolean }) {
  const flat = Math.abs(data.exceptionReductionPct) < 0.05
  const down = data.exceptionReductionPct >= 0
  const chartData = data.series.map((p) => ({
    ...p,
    exceptionPct: Math.round(p.exceptionRate * 1000) / 10,
  }))
  const mfrData = data.topManufacturers.map((m) => ({ ...m, notLoaded: m.lines - m.loaded }))
  const wins = data.callouts.filter((c) => c.tone === 'win')
  const bottlenecks = data.callouts.filter((c) => c.tone === 'bottleneck')

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-obsidian-600/70 px-4 py-2.5">
        <div>
          <h2 className="text-[13px] font-semibold text-slate-100">{data.title}</h2>
          <div className="text-[11px] text-slate-500">{data.rangeLabel}</div>
        </div>
        <Badge tone={flat ? 'slate' : down ? 'emerald' : 'rose'}>
          {down ? <TrendingDown size={11} /> : <TrendingUp size={11} />}{' '}
          {flat ? 'Exceptions flat' : `Exceptions ${down ? 'down' : 'up'} ${Math.abs(data.exceptionReductionPct).toFixed(1)}%`} {data.exceptionReductionBasis}
        </Badge>
      </div>

      <div className="space-y-4 p-4">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
          <Stat label="845 lines received" value={fmtInt(data.totalReceived)} />
          <Stat label="Loaded to SAP" value={fmtInt(data.totalLoaded)} sub={`${fmtPct(data.loadRate)} load rate`} />
          <Stat label="Auto-load rate" value={fmtPct(data.autoLoadRate)} sub="never hit the exception list" tone="good" />
          <Stat label="Peak load" value={fmtInt(data.peakLoaded)} sub={`on ${data.peakLabel}`} />
          <Stat label="Exception trend" value={`${down ? '-' : '+'}${Math.abs(data.exceptionReductionPct).toFixed(1)}%`} sub={data.exceptionReductionBasis} tone={flat ? undefined : down ? 'good' : 'bad'} />
        </div>

        <div>
          <div className="panel-title mb-2">845 lines received vs. loaded &middot; exception rate</div>
          <div className={compact ? 'h-52' : 'h-72'}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: AXIS_LINE }} />
                <YAxis yAxisId="l" tick={AXIS} tickLine={false} axisLine={false} tickFormatter={fmtAxis} />
                <YAxis yAxisId="r" orientation="right" tick={AXIS} tickLine={false} axisLine={false} unit="%" domain={[0, 'auto']} />
                <Tooltip {...TOOLTIP} />
                <Legend wrapperStyle={{ fontSize: 11, color: 'var(--chart-axis-fill)' }} />
                <Bar yAxisId="l" dataKey="received" name="Received" fill={AXIS_LINE} radius={[3, 3, 0, 0]} />
                <Bar yAxisId="l" dataKey="loaded" name="Loaded to SAP" fill="#14b8de" radius={[3, 3, 0, 0]} />
                <Line yAxisId="r" type="monotone" dataKey="exceptionPct" name="Exception rate %" stroke="#fbbf24" strokeWidth={2} dot={{ r: 2.5, fill: '#fbbf24' }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {!compact && (
          <div className="grid gap-4 xl:grid-cols-2">
            <div>
              <div className="panel-title mb-2">Pricing vs. roster lines loaded</div>
              <div className="h-52">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
                    <CartesianGrid stroke={GRID} strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: AXIS_LINE }} />
                    <YAxis tick={AXIS} tickLine={false} axisLine={false} />
                    <Tooltip {...TOOLTIP} />
                    <Legend wrapperStyle={{ fontSize: 11, color: 'var(--chart-axis-fill)' }} />
                    <Bar dataKey="pricingLoaded" name="845 Pricing" stackId="a" fill="#14b8de" />
                    <Bar dataKey="rosterLoaded" name="845 Roster" stackId="a" fill="#8b5cf6" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div>
              <div className="panel-title mb-2">Top manufacturers / GPOs by 845 line volume</div>
              <div className="space-y-1.5">
                {mfrData.map((m) => (
                  <div key={m.manufacturer} className="grid grid-cols-[130px_1fr_90px] items-center gap-2 text-[11px]">
                    <div className="truncate">
                      <span className="text-slate-200">{m.manufacturer}</span>
                      <span className="block text-[9.5px] text-slate-500">{m.gpo}</span>
                    </div>
                    <ProgressBar value={m.lines / (mfrData[0]?.lines || 1)} tone={m.loadRate >= 0.85 ? 'cyan' : m.loadRate >= 0.75 ? 'amber' : 'rose'} />
                    <div className="text-right font-mono text-slate-400">
                      {fmtInt(m.lines)} <span className="text-vx-300">{fmtPct(m.loadRate, 0)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-2">
          <div className="space-y-1.5 rounded-md border border-emerald-500/25 bg-emerald-500/5 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              <CheckCircle2 size={13} /> Biggest wins
            </div>
            {wins.map((c) => (
              <div key={c.title}>
                <div className="text-xs font-medium text-slate-100">{c.title}</div>
                <div className="text-[11px] text-slate-500">{c.detail}</div>
              </div>
            ))}
            {!wins.length && <div className="text-[11px] text-slate-500">No data in range yet.</div>}
          </div>
          <div className="space-y-1.5 rounded-md border border-amber-500/25 bg-amber-500/5 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
              <TriangleAlert size={13} /> Bottlenecks
            </div>
            {bottlenecks.map((c) => (
              <div key={c.title}>
                <div className="text-xs font-medium text-slate-100">{c.title}</div>
                <div className="text-[11px] text-slate-500">{c.detail}</div>
              </div>
            ))}
            {!bottlenecks.length && <div className="text-[11px] text-slate-500">No bottlenecks flagged.</div>}
          </div>
        </div>
      </div>
    </section>
  )
}

export function HighlightsPanel({ weekly, ytd, compact = false }: { weekly: PeriodHighlight; ytd: PeriodHighlight; compact?: boolean }) {
  return (
    <div className={cx('grid gap-4', compact ? 'xl:grid-cols-2' : 'grid-cols-1 2xl:grid-cols-2')}>
      <PeriodPanel data={weekly} compact={compact} />
      <PeriodPanel data={ytd} compact={compact} />
    </div>
  )
}
