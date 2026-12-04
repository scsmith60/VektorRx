import { useCallback, useEffect, useRef, useState } from 'react'
import type { DashboardSnapshot, Timeframe } from '../types'
import { fetchDashboardSnapshot } from '../services/vektorRxApi'

const POLL_MS = 60_000

export interface DashboardState {
  snapshot: DashboardSnapshot | null
  loading: boolean
  refreshing: boolean
  error: string | null
  refresh: (opts?: { silent?: boolean }) => Promise<void>
  /** Optimistic local edit of the current snapshot (followed by a silent refresh from the caller). */
  patch: (updater: (s: DashboardSnapshot) => DashboardSnapshot) => void
}

export function useDashboard(timeframe: Timeframe, enabled: boolean, isBusy?: () => boolean): DashboardState {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)
  const inFlight = useRef(false)
  const isBusyRef = useRef(isBusy)
  isBusyRef.current = isBusy

  const refresh = useCallback(
    async (opts?: { silent?: boolean }) => {
      // Never overlap heavy dashboard reloads, and never start a silent poll while user writes are in flight.
      if (inFlight.current) return
      if (opts?.silent && isBusyRef.current?.()) return
      const id = ++seq.current
      inFlight.current = true
      if (!opts?.silent) setRefreshing(true)
      try {
        const next = await fetchDashboardSnapshot(timeframe)
        // If a local optimistic edit (patch) or newer refresh happened while this fetch was in flight,
        // discard the stale snapshot instead of overwriting the user's clicks.
        if (id !== seq.current || (opts?.silent && isBusyRef.current?.())) return
        setSnapshot(next)
        setError(null)
      } catch (e) {
        if (id === seq.current) setError(e instanceof Error ? e.message : 'Failed to load dashboard data')
      } finally {
        inFlight.current = false
        setLoading(false)
        setRefreshing(false)
      }
    },
    [timeframe],
  )

  useEffect(() => {
    if (!enabled) return
    const first = window.setTimeout(() => void refresh({ silent: true }), 0)
    const poll = window.setInterval(() => {
      if (document.hidden || isBusyRef.current?.()) return
      void refresh({ silent: true })
    }, POLL_MS)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(poll)
    }
  }, [enabled, refresh])

  const patch = useCallback((updater: (s: DashboardSnapshot) => DashboardSnapshot) => {
    // Bump seq so any in-flight refresh that started before this click cannot overwrite it with stale data.
    seq.current += 1
    setSnapshot((s) => (s ? updater(s) : s))
  }, [])

  return { snapshot, loading, refreshing, error, refresh, patch }
}
