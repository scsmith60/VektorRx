import type { SyncFrequency, SyncSchedule } from '../types'

export const DEFAULT_SCHEDULE: SyncSchedule = {
  enabled: true,
  frequency: 'every_30m',
  timeLocal: '02:00',
  timezone: 'America/Chicago',
  lookbackDays: 45,
  fullEnabled: true,
  fullFrequency: 'nightly',
  fullTimeLocal: '02:00',
  rescanEnabled: true,
  rescanFrequency: 'every_6h',
  rescanTimeLocal: '03:00',
  miraRecheckEnabled: true,
  miraRecheckHours: 2,
}

export const FREQUENCIES: ReadonlyArray<{ id: SyncFrequency; label: string; hint: string; needsTime: 'none' | 'anchor' | 'time' }> = [
  { id: 'every_15m', label: 'Every 15 minutes', hint: 'Near real time', needsTime: 'none' },
  { id: 'every_30m', label: 'Every 30 minutes', hint: 'Recommended while 845s arrive all day', needsTime: 'none' },
  { id: 'hourly', label: 'Hourly', hint: 'Once an hour', needsTime: 'none' },
  { id: 'every_2h', label: 'Every 2 hours', hint: '12 times a day', needsTime: 'anchor' },
  { id: 'every_4h', label: 'Every 4 hours', hint: '6 times a day', needsTime: 'anchor' },
  { id: 'every_6h', label: 'Every 6 hours', hint: '4 times a day', needsTime: 'anchor' },
  { id: 'every_12h', label: 'Every 12 hours', hint: 'Twice a day', needsTime: 'anchor' },
  { id: 'daily', label: 'Daily', hint: 'Once a day at the chosen time', needsTime: 'time' },
  { id: 'weekdays', label: 'Weekdays', hint: 'Mon-Fri at the chosen time', needsTime: 'time' },
]

export const TIMEZONES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'America/New_York', label: 'Eastern' },
  { id: 'America/Chicago', label: 'Central' },
  { id: 'America/Denver', label: 'Mountain' },
  { id: 'America/Phoenix', label: 'Arizona' },
  { id: 'America/Los_Angeles', label: 'Pacific' },
  { id: 'UTC', label: 'UTC' },
]

export const LOOKBACK_OPTIONS = [14, 30, 45, 60, 90, 180] as const

export const MIRA_RECHECK_HOURS_OPTIONS = [1, 2, 4, 6, 12, 24] as const

export const isHm = (v: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v)

export function describeSchedule(s: SyncSchedule): string {
  const tz = TIMEZONES.find((t) => t.id === s.timezone)?.label ?? s.timezone
  const parts: string[] = []
  if (!s.enabled) {
    parts.push('Scheduled refresh off - manual Sync only')
  } else {
    const f = FREQUENCIES.find((x) => x.id === s.frequency)
    if (f?.needsTime === 'time') parts.push(`${f.label} at ${s.timeLocal} ${tz}`)
    else if (f?.needsTime === 'anchor') parts.push(`${f.label} (from ${s.timeLocal} ${tz})`)
    else parts.push(f?.label ?? s.frequency)
    parts.push(`last ${s.lookbackDays} days each run`)
  }
  if (!s.fullEnabled) {
    parts.push('full refresh off')
  } else if (s.fullFrequency === 'weekly') {
    parts.push(`full refresh weekly (Sunday) at ${s.fullTimeLocal} ${tz}`)
  } else {
    parts.push(`full refresh nightly at ${s.fullTimeLocal} ${tz}`)
  }
  if (!s.rescanEnabled) {
    parts.push('unmatched NDC / customer rescan off')
  } else {
    const f = FREQUENCIES.find((x) => x.id === s.rescanFrequency)
    const when =
      f?.needsTime === 'time' ? `${f.label} at ${s.rescanTimeLocal}` : f?.needsTime === 'anchor' ? `${f.label} from ${s.rescanTimeLocal}` : (f?.label ?? s.rescanFrequency)
    parts.push(`unmatched NDC / customer rescan: ${when.charAt(0).toLowerCase()}${when.slice(1)}`)
  }
  if (!s.miraRecheckEnabled) {
    parts.push('MIRA manual recheck off')
  } else {
    parts.push(`MIRA manual recheck every ${s.miraRecheckHours}h`)
  }
  return parts.join(' · ')
}
