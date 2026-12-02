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

export function useDashboard(timeframe: Timeframe, enabled: boolean): DashboardState {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  const refresh = useCallback(
    async (opts?: { silent?: boolean }) => {
      const id = ++seq.current
      if (!opts?.silent) setRefreshing(true)
      try {
        const next = await fetchDashboardSnapshot(timeframe)
        if (id !== seq.current) return // a newer request superseded this one
        setSnapshot(next)
        setError(null)
      } catch (e) {
        if (id === seq.current) setError(e instanceof Error ? e.message : 'Failed to load dashboard data')
      } finally {
        if (id === seq.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [timeframe],
  )

  useEffect(() => {
    if (!enabled) return
    const first = window.setTimeout(() => void refresh({ silent: true }), 0)
    const poll = window.setInterval(() => void refresh({ silent: true }), POLL_MS)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(poll)
    }
  }, [enabled, refresh])

  const patch = useCallback((updater: (s: DashboardSnapshot) => DashboardSnapshot) => {
    setSnapshot((s) => (s ? updater(s) : s))
  }, [])

  return { snapshot, loading, refreshing, error, refresh, patch }
}
