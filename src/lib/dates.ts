import type { Timeframe } from '../types'

export const DAY_MS = 86_400_000
export const HOUR_MS = 3_600_000

export function startOfDay(d: Date): Date {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

/** Monday-based week start. */
export function startOfWeek(d: Date): Date {
  const x = startOfDay(d)
  const dow = (x.getDay() + 6) % 7
  x.setDate(x.getDate() - dow)
  return x
}

export function startOfYear(d: Date): Date {
  return new Date(d.getFullYear(), 0, 1)
}

export function addDays(d: Date, days: number): Date {
  const x = new Date(d)
  x.setDate(x.getDate() + days)
  return x
}

/** Local YYYY-MM-DD. */
export function isoDay(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

export function parseDay(day: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** Open 845 exceptions stay on the workbench only when the line was received inside this window. */
export const EXCEPTION_RECEIVED_DAYS = 30

export function exceptionWindowStart(timeframe: Timeframe, now: Date = new Date()): Date {
  const receivedSince = new Date(now.getTime() - EXCEPTION_RECEIVED_DAYS * DAY_MS)
  const timeframeStart = windowStart(timeframe, now)
  return timeframeStart.getTime() > receivedSince.getTime() ? timeframeStart : receivedSince
}

export function windowStart(timeframe: Timeframe, now: Date = new Date()): Date {
  switch (timeframe) {
    case 'TODAY':
      return startOfDay(now)
    case 'WEEK':
      return startOfWeek(now)
    case 'YTD':
      return startOfYear(now)
  }
}

export function inWindow(iso: string, timeframe: Timeframe, now: Date = new Date()): boolean {
  const t = new Date(iso).getTime()
  return t >= windowStart(timeframe, now).getTime() && t <= now.getTime() + DAY_MS * 400
}

export function timeframeLabel(timeframe: Timeframe): string {
  return timeframe === 'TODAY' ? 'Today' : timeframe === 'WEEK' ? 'This Week' : 'YTD'
}

export function formatDate(iso?: string): string {
  if (!iso) return '-'
  const d = iso.length === 10 ? parseDay(iso) : new Date(iso)
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '-'
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function relativeTime(iso?: string, now: number = Date.now()): string {
  if (!iso) return 'never'
  const diff = Math.max(0, now - new Date(iso).getTime())
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}
