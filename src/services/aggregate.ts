/**
 * Pure aggregation functions. Both the demo data source and the Supabase data source feed raw
 * fact rows (emails, daily 845 stats) through these, so the dashboard math lives in one place.
 */
import type {
  Edi845DailyStat,
  Edi845LineStats,
  Edi845LoadStats,
  EmailAgingBucket,
  EmailCategory,
  EmailItem,
  EmailSummaryMetric,
  HighlightCallout,
  ManufacturerVolume,
  PeriodHighlight,
  SeriesPoint,
  Timeframe,
} from '../types'
import { HOUR_MS, addDays, isoDay, startOfDay, startOfWeek, startOfYear, windowStart } from '../lib/dates'

export const EMAIL_SLA_HOURS = 24

const EMAIL_CATEGORIES: EmailCategory[] = [
  'EDI_845_DROP',
  'CONTRACT_AMENDMENT',
  'ROSTER_REQUEST',
  'PRICING_INQUIRY',
  'PORTAL_NOTICE',
]

export function buildEmailSummary(emails: EmailItem[], timeframe: Timeframe, now: Date): EmailSummaryMetric {
  const start = windowStart(timeframe, now).getTime()
  const inScope = emails.filter((e) => new Date(e.receivedAt).getTime() >= start)
  const resolved = inScope.filter((e) => e.status === 'RESOLVED').length
  const openItems = inScope
    .filter((e) => e.status !== 'RESOLVED')
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
  const ageH = (e: EmailItem) => (now.getTime() - new Date(e.receivedAt).getTime()) / HOUR_MS
  const buckets: EmailAgingBucket[] = [
    { label: '< 4h', count: openItems.filter((e) => ageH(e) < 4).length, breachesSla: false },
    { label: '4-24h', count: openItems.filter((e) => ageH(e) >= 4 && ageH(e) < 24).length, breachesSla: false },
    { label: '1-3d', count: openItems.filter((e) => ageH(e) >= 24 && ageH(e) < 72).length, breachesSla: true },
    { label: '> 3d', count: openItems.filter((e) => ageH(e) >= 72).length, breachesSla: true },
  ]
  return {
    received: inScope.length,
    resolved,
    open: inScope.filter((e) => e.status === 'OPEN').length,
    inProgress: inScope.filter((e) => e.status === 'IN_PROGRESS').length,
    resolutionRate: inScope.length ? resolved / inScope.length : 0,
    slaHours: EMAIL_SLA_HOURS,
    slaBreaches: openItems.filter((e) => ageH(e) >= EMAIL_SLA_HOURS).length,
    aging: buckets,
    byCategory: EMAIL_CATEGORIES.map((category) => {
      const rows = inScope.filter((e) => e.category === category)
      return { category, received: rows.length, resolved: rows.filter((e) => e.status === 'RESOLVED').length }
    }),
    openItems,
    // Folder lifecycle: hidden work outside the Inbox, received->archived pace, folder hygiene.
    stuckByFolder: (() => {
      const by = new Map<string, number>()
      for (const e of openItems) if (e.currentFolder !== 'Inbox') by.set(e.currentFolder, (by.get(e.currentFolder) ?? 0) + 1)
      return [...by.entries()].map(([folder, count]) => ({ folder, count })).sort((a, b) => b.count - a.count)
    })(),
    // archivedAt = first time seen outside Inbox (any folder), not Archive-only.
    avgReceivedToArchivedHours: (() => {
      const deltas = inScope
        .filter((e): e is EmailItem & { archivedAt: string } => Boolean(e.archivedAt))
        .map((e) => (new Date(e.archivedAt).getTime() - new Date(e.receivedAt).getTime()) / HOUR_MS)
      return deltas.length ? deltas.reduce((n, d) => n + d, 0) / deltas.length : null
    })(),
    // Still marked RESOLVED but sitting in Inbox — true folder hygiene issue.
    resolvedUnarchived: inScope.filter((e) => e.status === 'RESOLVED' && e.currentFolder === 'Inbox').length,
    avgTimeToResolveHours: (() => {
      const deltas = inScope
        .filter((e): e is EmailItem & { resolvedAt: string } => e.status === 'RESOLVED' && Boolean(e.resolvedAt))
        .map((e) => (new Date(e.resolvedAt).getTime() - new Date(e.receivedAt).getTime()) / HOUR_MS)
      return deltas.length ? deltas.reduce((n, d) => n + d, 0) / deltas.length : null
    })(),
    avgTimeInFolderHours: (() => {
      const deltas = inScope
        .filter((e): e is EmailItem & { lastFolderChangeAt: string } => Boolean(e.lastFolderChangeAt))
        .map((e) => (now.getTime() - new Date(e.lastFolderChangeAt).getTime()) / HOUR_MS)
      return deltas.length ? deltas.reduce((n, d) => n + d, 0) / deltas.length : null
    })(),
  }
}

function emptyLine(): Edi845LineStats {
  return { received: 0, loaded: 0, failed: 0, pending: 0, autoLoaded: 0, loadRate: 0 }
}

function sumStats(rows: Edi845DailyStat[]): Edi845LineStats {
  const s = emptyLine()
  for (const r of rows) {
    s.received += r.received
    s.loaded += r.loaded
    s.failed += r.failed
    s.pending += r.pending
    s.autoLoaded += r.autoLoaded
  }
  s.loadRate = s.received ? s.loaded / s.received : 0
  return s
}

export function buildEdiStats(stats: Edi845DailyStat[], timeframe: Timeframe, now: Date): Edi845LoadStats {
  const startDay = isoDay(windowStart(timeframe, now))
  const scoped = stats.filter((r) => r.day >= startDay)
  const pricingLines = sumStats(scoped.filter((r) => r.kind === 'PRICING'))
  const rosterLines = sumStats(scoped.filter((r) => r.kind === 'ROSTER'))
  const totalReceived = pricingLines.received + rosterLines.received
  const totalLoaded = pricingLines.loaded + rosterLines.loaded
  return {
    pricingLines,
    rosterLines,
    totalReceived,
    totalLoaded,
    totalFailed: pricingLines.failed + rosterLines.failed,
    totalPending: pricingLines.pending + rosterLines.pending,
    loadRate: totalReceived ? totalLoaded / totalReceived : 0,
    autoLoadRate: totalLoaded ? (pricingLines.autoLoaded + rosterLines.autoLoaded) / totalLoaded : 0,
  }
}

function toPoint(label: string, key: string, rows: Edi845DailyStat[]): SeriesPoint {
  const p = rows.filter((r) => r.kind === 'PRICING')
  const o = rows.filter((r) => r.kind === 'ROSTER')
  const sum = (arr: Edi845DailyStat[], f: (r: Edi845DailyStat) => number) => arr.reduce((s, r) => s + f(r), 0)
  const received = sum(rows, (r) => r.received)
  const failed = sum(rows, (r) => r.failed)
  return {
    label,
    key,
    pricingReceived: sum(p, (r) => r.received),
    pricingLoaded: sum(p, (r) => r.loaded),
    rosterReceived: sum(o, (r) => r.received),
    rosterLoaded: sum(o, (r) => r.loaded),
    received,
    loaded: sum(rows, (r) => r.loaded),
    failed,
    autoLoaded: sum(rows, (r) => r.autoLoaded),
    exceptionRate: received ? failed / received : 0,
  }
}

function topManufacturers(rows: Edi845DailyStat[]): ManufacturerVolume[] {
  const map = new Map<string, ManufacturerVolume>()
  for (const r of rows) {
    const cur = map.get(r.manufacturer) ?? { manufacturer: r.manufacturer, gpo: r.gpo, lines: 0, loaded: 0, loadRate: 0 }
    cur.lines += r.received
    cur.loaded += r.loaded
    map.set(r.manufacturer, cur)
  }
  return [...map.values()]
    .map((m) => ({ ...m, loadRate: m.lines ? m.loaded / m.lines : 0 }))
    .sort((a, b) => b.lines - a.lines)
}

const pct = (n: number, digits = 1) => `${(n * 100).toFixed(digits)}%`
const num = (n: number) => n.toLocaleString('en-US')

function buildCallouts(
  series: SeriesPoint[],
  mfrs: ManufacturerVolume[],
  autoLoadRate: number,
  reduction: number,
  basis: string,
  unitWord: string,
): HighlightCallout[] {
  const callouts: HighlightCallout[] = []
  const active = series.filter((p) => p.received > 0)
  if (!active.length) return callouts
  const peak = active.reduce((a, b) => (b.loaded > a.loaded ? b : a))
  callouts.push({
    tone: 'win',
    title: `Peak load: ${num(peak.loaded)} lines on ${peak.label}`,
    detail: `Highest ${unitWord} throughput with ${pct(peak.received ? peak.loaded / peak.received : 0)} loaded.`,
  })
  if (Math.abs(reduction) < 0.5) {
    callouts.push({
      tone: 'win',
      title: `Exception rate steady ${basis}`,
      detail: `${pct(autoLoadRate)} of loaded lines posted to SAP with no manual touch.`,
    })
  } else if (reduction > 0) {
    callouts.push({
      tone: 'win',
      title: `Exception rate down ${reduction.toFixed(1)}% ${basis}`,
      detail: `${pct(autoLoadRate)} of loaded lines posted to SAP with no manual touch.`,
    })
  } else {
    callouts.push({
      tone: 'bottleneck',
      title: `Exception rate up ${Math.abs(reduction).toFixed(1)}% ${basis}`,
      detail: 'Review the top exception reason codes in the workbench for new noise or true data issues.',
    })
  }
  // High-volume manufacturers only (at least 25% of the leader). Best/worst used to be
  // independently sorted — when one mfr dominated the week, it became BOTH "loads cleanest"
  // and "load bottleneck" at the same rate (e.g. Amgen 89.7% / 89.7%).
  const bigMfrs = mfrs.filter((m) => m.lines >= (mfrs[0]?.lines ?? 0) * 0.25)
  const best = [...bigMfrs].sort((a, b) => b.loadRate - a.loadRate || b.lines - a.lines)[0]
  const unloaded = (m: ManufacturerVolume) => m.lines - m.loaded
  const bottleneckPool = mfrs.filter(
    (m) =>
      m.lines > 0 &&
      unloaded(m) > 0 &&
      (!best || m.manufacturer !== best.manufacturer) &&
      // Must be meaningfully worse than the cleanest win (or weak in absolute terms).
      (best ? m.loadRate < best.loadRate - 0.02 : true) &&
      (m.loadRate < 0.9 || unloaded(m) >= Math.max(50, (best?.lines ?? 0) * 0.05)),
  )
  const worst = [...bottleneckPool].sort(
    (a, b) => unloaded(b) - unloaded(a) || a.loadRate - b.loadRate,
  )[0]
  if (best) {
    callouts.push({
      tone: 'win',
      title: `${best.manufacturer} loads cleanest at ${pct(best.loadRate)}`,
      detail: `${num(best.lines)} lines via ${best.gpo}.`,
    })
  }
  if (worst) {
    callouts.push({
      tone: 'bottleneck',
      title: `${worst.manufacturer} is the load bottleneck (${pct(worst.loadRate)})`,
      detail: `${num(unloaded(worst))} lines not loaded across ${num(worst.lines)} received (${worst.gpo}).`,
    })
  }
  const worstDay = active.reduce((a, b) => (b.failed > a.failed ? b : a))
  callouts.push({
    tone: 'bottleneck',
    title: `Most failed lines: ${num(worstDay.failed)} on ${worstDay.label}`,
    detail: `Exception rate ${pct(worstDay.exceptionRate)} - check that period's 845 batches for systemic causes.`,
  })
  return callouts
}

function reductionPct(before: number, after: number): number {
  return before > 0 ? ((before - after) / before) * 100 : 0
}

export function buildWeeklyHighlight(stats: Edi845DailyStat[], now: Date): PeriodHighlight {
  const weekStart = startOfWeek(now)
  const series: SeriesPoint[] = []
  for (let d = new Date(weekStart); d <= startOfDay(now); d = addDays(d, 1)) {
    const day = isoDay(d)
    series.push(
      toPoint(d.toLocaleDateString('en-US', { weekday: 'short' }), day, stats.filter((r) => r.day === day)),
    )
  }
  const weekRows = stats.filter((r) => r.day >= isoDay(weekStart))
  const prevStart = addDays(weekStart, -7)
  const prevRows = stats.filter((r) => r.day >= isoDay(prevStart) && r.day < isoDay(weekStart))
  const prevPrevStart = addDays(prevStart, -7)
  const prevPrevRows = stats.filter((r) => r.day >= isoDay(prevPrevStart) && r.day < isoDay(prevStart))
  const cur = sumStats(weekRows)
  // Like-for-like trend: compare the last FULL Mon-Sun week vs the prior full week.
  // The current week (Mon-Today) is partial and is never used for the % demo.
  const completeCur = sumStats(prevRows)
  const completePrev = sumStats(prevPrevRows)
  const completeCurRate = completeCur.received ? completeCur.failed / completeCur.received : 0
  const completePrevRate = completePrev.received ? completePrev.failed / completePrev.received : 0
  const reduction = reductionPct(completePrevRate, completeCurRate)
  const basis = 'last full week vs prior week'
  const mfrs = topManufacturers(weekRows)
  const autoLoadRate = cur.loaded ? cur.autoLoaded / cur.loaded : 0
  const peak = series.length ? series.reduce((a, b) => (b.loaded > a.loaded ? b : a)) : undefined
  return {
    period: 'WEEKLY',
    title: 'Weekly Highlights',
    rangeLabel: `${weekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} - ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
    granularity: 'DAY',
    series,
    totalReceived: cur.received,
    totalLoaded: cur.loaded,
    loadRate: cur.loadRate,
    autoLoadRate,
    peakLabel: peak?.label ?? '-',
    peakLoaded: peak?.loaded ?? 0,
    exceptionReductionPct: reduction,
    exceptionReductionBasis: basis,
    topManufacturers: mfrs.slice(0, 8),
    callouts: buildCallouts(series, mfrs, autoLoadRate, reduction, basis, 'daily'),
  }
}

export function buildYtdHighlight(stats: Edi845DailyStat[], now: Date): PeriodHighlight {
  const yearStart = startOfYear(now)
  const series: SeriesPoint[] = []
  for (let m = 0; m <= now.getMonth(); m++) {
    const key = `${now.getFullYear()}-${String(m + 1).padStart(2, '0')}`
    series.push(
      toPoint(
        new Date(now.getFullYear(), m, 1).toLocaleDateString('en-US', { month: 'short' }),
        key,
        stats.filter((r) => r.day.startsWith(key)),
      ),
    )
  }
  const ytdRows = stats.filter((r) => r.day >= isoDay(yearStart))
  const cur = sumStats(ytdRows)
  // Like-for-like trend: compare only COMPLETE calendar months.
  // The current month is partial (e.g. Dec 1-2) and must never be compared to a full month
  // — that was the "77% better (because it is only 2 days in)" bug. We compare first complete
  // month vs last complete month, both full 28-31 days.
  const completeSeries = now.getMonth() > 0 ? series.slice(0, -1) : []
  const activeComplete = completeSeries.filter((p) => p.received > 0)
  const first = activeComplete[0]
  const last = activeComplete[activeComplete.length - 1]
  const reduction = first && last && first !== last ? reductionPct(first.exceptionRate, last.exceptionRate) : 0
  const basis = first && last && first !== last ? `${first.label} → ${last.label} (full months)` : 'YTD'
  const mfrs = topManufacturers(ytdRows)
  const autoLoadRate = cur.loaded ? cur.autoLoaded / cur.loaded : 0
  const peak = series.length ? series.reduce((a, b) => (b.loaded > a.loaded ? b : a)) : undefined
  return {
    period: 'YTD',
    title: 'Year-to-Date Highlights',
    rangeLabel: `Jan 1 - ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`,
    granularity: 'MONTH',
    series,
    totalReceived: cur.received,
    totalLoaded: cur.loaded,
    loadRate: cur.loadRate,
    autoLoadRate,
    peakLabel: peak?.label ?? '-',
    peakLoaded: peak?.loaded ?? 0,
    exceptionReductionPct: reduction,
    exceptionReductionBasis: basis,
    topManufacturers: mfrs.slice(0, 8),
    callouts: buildCallouts(series, mfrs, autoLoadRate, reduction, basis, 'monthly'),
  }
}