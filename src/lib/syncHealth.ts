import type { SyncFrequency, SyncStatus } from '../types'

/** No heartbeat for this long = the EDI agent is considered offline. The agent beats about once a minute. */
export const AGENT_LOST_MS = 15 * 60_000

const FREQUENCY_MINUTES: Record<SyncFrequency, number> = {
  every_15m: 15,
  every_30m: 30,
  hourly: 60,
  every_2h: 120,
  every_4h: 240,
  every_6h: 360,
  every_12h: 720,
  daily: 1440,
  weekdays: 1440,
}

/** How old the last successful refresh may get before the data is called stale. */
export function staleLimitMs(schedule: { enabled: boolean; frequency: SyncFrequency }): number {
  if (!schedule.enabled) return 24 * 3_600_000 // manual-only: flag after a day
  if (schedule.frequency === 'weekdays') return 72 * 3_600_000 // covers a weekend
  const interval = FREQUENCY_MINUTES[schedule.frequency] ?? 30
  return Math.max(2 * interval + 15, 60) * 60_000
}

export interface SyncHealthInput {
  /** The EDI agent's row in agent_heartbeats (agent = 'vortex'); null = it has never reported. */
  heartbeat: { lastSeen: string; status: string; message?: string } | null
  /** agent_schedule row; null when the table is missing (migration 0004 not run). */
  schedule: {
    enabled: boolean
    frequency: SyncFrequency
    lastRunAt?: string
    killRequestedAt?: string
    killRequestedBy?: string
  } | null
  pendingRequests: number
}

const ago = (ms: number): string => {
  const m = Math.max(0, Math.round(ms / 60_000))
  if (m < 1) return 'moments'
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h} h ${m % 60} min`
  return `${Math.floor(h / 24)} days`
}

export function evaluateSync(input: SyncHealthInput, now: number = Date.now()): SyncStatus {
  const { heartbeat, schedule, pendingRequests } = input
  const lastSyncAt = schedule?.lastRunAt

  if (!heartbeat) {
    return {
      state: 'OFFLINE',
      source: 'vortex',
      lastSyncAt,
      message: 'The EDI agent has not reported in yet. Check that the Vortex agent is running with the VEKTORRX settings.',
    }
  }

  const beatAge = now - new Date(heartbeat.lastSeen).getTime()
  const base = { source: 'vortex' as const, lastSyncAt, lastHeartbeatAt: heartbeat.lastSeen }

  if (beatAge > AGENT_LOST_MS) {
    return { ...base, state: 'OFFLINE', message: `No heartbeat from the EDI agent for ${ago(beatAge)}. Check the VPN laptop, the VPN and the agent window.` }
  }
  if (heartbeat.status.toUpperCase() === 'ERROR') {
    return { ...base, state: 'ERROR', message: heartbeat.message || 'The last refresh failed.' }
  }
  const beatMs = new Date(heartbeat.lastSeen).getTime()
  const released = Boolean(
    schedule?.killRequestedAt &&
      new Date(schedule.killRequestedAt).getTime() >= beatMs,
  )
  // If a run finished (lastRunAt) at or after the last "Syncing…" beat, that beat is stale — don't stick on SYNCING.
  const finishedAfterBeat = Boolean(lastSyncAt && new Date(lastSyncAt).getTime() >= beatMs - 5_000)
  if (!released && !finishedAfterBeat && /^syncing/i.test(heartbeat.message ?? '')) {
    return { ...base, state: 'SYNCING', message: heartbeat.message }
  }
  if (pendingRequests > 0) {
    return { ...base, state: 'SYNCING', message: 'Refresh requested - the agent picks it up on its next poll' }
  }

  const releaseNote = released ? `Released by ${schedule?.killRequestedBy || 'admin'}` : undefined

  if (schedule) {
    const limit = staleLimitMs(schedule)
    if (!lastSyncAt) {
      return {
        ...base,
        state: 'STALE',
        message: releaseNote ? `${releaseNote} · no refresh has completed yet.` : 'The agent is online but no refresh has completed yet.',
      }
    }
    const age = now - new Date(lastSyncAt).getTime()
    if (age > limit) {
      return {
        ...base,
        state: 'STALE',
        message: releaseNote
          ? `${releaseNote} · data is ${ago(age)} old.`
          : `Data is ${ago(age)} old - older than the schedule allows. The agent is online, so check the last run for errors.`,
      }
    }
  }

  return { ...base, state: 'LIVE', ...(releaseNote ? { message: releaseNote } : {}) }
}
