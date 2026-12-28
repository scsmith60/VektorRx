import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle } from 'lucide-react'
import type { AppUser, IgnoreCategory, QuietDraft, QuietRule, QuietRuleDraft, StagingAction, StagingStatus, Timeframe } from '../types'
import type { Permissions } from '../auth/roles'
import { useDashboard } from '../hooks/useDashboard'
import { prefsStore, type MainTab, type UiPrefs } from '../services/storage'
import { initialTheme, useTheme } from '../hooks/useTheme'
import {
  createQuietRule,
  dataMode,
  deleteQuietRule,
  listWorkbenchReasonCounts,
  quietExceptionLines,
  releaseSync,
  requestFull,
  setQuietRuleEnabled,
  stageUnloadedContract,
  syncEdiToSap,
  unquietExceptionLines,
} from '../services/vektorRxApi'
import { isUnmatchedReason, splitRosterReasonCounts } from '../lib/exceptionQueue'
import { withQuiet, withoutQuiet } from '../lib/quiet'
import { CommandBar } from './CommandBar'
import { KpiStrip } from './KpiStrip'
import { ExpiringTile } from './ExpiringTile'
import { HighlightsPanel } from './HighlightsPanel'
import { UnloadedContracts } from './UnloadedContracts'
import { ExceptionWorkbench, type QuietPatch } from './ExceptionWorkbench'
import { EmailDrilldown } from './EmailDrilldown'
import { QueryCenter } from './QueryCenter'
import { AdminPanel } from './AdminPanel'
import { Toasts } from './ui'
import { cx, type Toast } from './uiUtils'

interface Props {
  user: AppUser
  permissions: Permissions
  onSignOut: () => void
  onChangePassword: (current: string, next: string) => Promise<void>
}

export function Dashboard({ user, permissions, onSignOut, onChangePassword }: Props) {
  const [prefs, setPrefs] = useState<UiPrefs>(() => ({ ...prefsStore.get(), theme: initialTheme() }))
  useTheme(prefs.theme)
  const [emailsOpen, setEmailsOpen] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [releasing, setReleasing] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const toastId = useRef(0)

  // Background refresh debounced so rapid clicks don't fire heavy dashboard reloads while writes are in flight.
  const bgRefreshTimer = useRef<number | null>(null)
  const stageQueue = useRef<Promise<void>>(Promise.resolve())
  const stagePending = useRef(0)
  const [quietPatch, setQuietPatch] = useState<QuietPatch | null>(null)
  const quietPatchSeq = useRef(0)
  const [workbenchReload, setWorkbenchReload] = useState(0)

  const { snapshot, loading, refreshing, error, refresh, patch } = useDashboard(prefs.timeframe, true, () => stagePending.current > 0)
  const cancelBackgroundRefresh = useCallback(() => {
    if (bgRefreshTimer.current) {
      window.clearTimeout(bgRefreshTimer.current)
      bgRefreshTimer.current = null
    }
  }, [])
  const scheduleBackgroundRefresh = useCallback(() => {
    cancelBackgroundRefresh()
    bgRefreshTimer.current = window.setTimeout(() => {
      bgRefreshTimer.current = null
      if (stagePending.current === 0) void refresh({ silent: true })
    }, 5000)
  }, [cancelBackgroundRefresh, refresh])
  useEffect(() => () => cancelBackgroundRefresh(), [cancelBackgroundRefresh])

  const updatePrefs = useCallback((p: Partial<UiPrefs>) => {
    setPrefs((cur) => {
      const next = { ...cur, ...p }
      prefsStore.set(next)
      return next
    })
  }, [])

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), [])
  const notify = useCallback(
    (tone: Toast['tone'], text: string, action?: Toast['action']) => {
      const id = ++toastId.current
      setToasts((t) => [...t.slice(-3), { id, tone, text, action }])
      window.setTimeout(() => dismiss(id), action ? 9000 : 5000)
    },
    [dismiss],
  )

  const tab: MainTab =
    (prefs.tab === 'query' && !permissions.canQuery) ||
    (prefs.tab === 'admin' && !permissions.canAdmin) ||
    (prefs.tab as string) === 'schedule' || // old saved preference: Schedule now lives inside Admin
    (prefs.tab as string) === 'reconciliation' // dropped tab: 845 vs SAP was empty and duplicated Exceptions
      ? 'overview'
      : prefs.tab

  const [rosterReasonCounts, setRosterReasonCounts] = useState<Record<string, number> | null>(null)
  useEffect(() => {
    if (!snapshot) return
    let cancelled = false
    void listWorkbenchReasonCounts(snapshot.timeframe, 'ROSTERING_845')
      .then((res) => {
        if (!cancelled) setRosterReasonCounts(res)
      })
      .catch(() => {
        if (!cancelled) setRosterReasonCounts(null)
      })
    return () => {
      cancelled = true
    }
  }, [snapshot?.timeframe, snapshot?.generatedAt])

  const activeCounts = useMemo(() => {
    const ex = snapshot?.exceptions ?? []
    const pricing = snapshot?.exceptionCounts?.pricing ?? ex.filter((l) => l.category === 'PRICING_845' && !l.isQuieted).length
    const quieted = snapshot?.exceptionCounts?.quieted ?? ex.filter((l) => l.isQuieted).length
    if (rosterReasonCounts) {
      const split = splitRosterReasonCounts(rosterReasonCounts)
      return { pricing, roster: split.roster, unmatched: split.unmatched, quieted, ready: true }
    }
    if (snapshot?.exceptionCounts) {
      // The hourly roster total still includes some unmatched identifiers. Wait for the reason split.
      return { pricing, roster: 0, unmatched: 0, quieted, ready: false }
    }
    const openRoster = ex.filter((l) => l.category === 'ROSTERING_845' && !l.isQuieted)
    return {
      pricing,
      roster: openRoster.filter((l) => !isUnmatchedReason(l.reasonCode)).length,
      unmatched: openRoster.filter((l) => isUnmatchedReason(l.reasonCode)).length,
      quieted,
      ready: true,
    }
  }, [snapshot, rosterReasonCounts])

  /* ---------------- mutations (optimistic + audited server-side) ---------------- */

  const handleUnquiet = useCallback(
    async (ids: string[], silent = false): Promise<boolean> => {
      try {
        await unquietExceptionLines(ids, user)
        patch((s) => ({ ...s, exceptions: s.exceptions.map((l) => (ids.includes(l.id) ? withoutQuiet(l) : l)) }))
        setQuietPatch({ seq: ++quietPatchSeq.current, ids, quiet: null })
        if (!silent) notify('ok', `Restored ${ids.length} line${ids.length === 1 ? '' : 's'} to the active queue`)
        void refresh({ silent: true })
        return true
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Restore failed')
        return false
      }
    },
    [user, patch, notify, refresh],
  )

  const handleQuiet = useCallback(
    async (ids: string[], draft: QuietDraft, rule?: QuietRuleDraft): Promise<boolean> => {
      try {
        await quietExceptionLines(ids, draft, user)
        const at = new Date().toISOString()
        const q = { reason: draft.reason, by: user.fullName, at, expiresAt: draft.expiresAt }
        patch((s) => ({
          ...s,
          exceptions: s.exceptions.map((l) => (ids.includes(l.id) ? withQuiet(l, q) : l)),
        }))
        setQuietPatch({ seq: ++quietPatchSeq.current, ids, quiet: q })
        notify('ok', `Quieted ${ids.length} line${ids.length === 1 ? '' : 's'}: ${draft.reason}`, {
          label: 'Undo',
          run: () => void handleUnquiet(ids, true),
        })
        if (rule) {
          const { matched } = await createQuietRule(rule, user)
          notify('info', `Rule "${rule.name}" created${matched ? ` - quieted ${matched} more matching line${matched === 1 ? '' : 's'}` : ''}`)
          if (matched) setWorkbenchReload((n) => n + 1)
        }
        void refresh({ silent: true })
        return true
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Quiet failed')
        void refresh({ silent: true })
        return false
      }
    },
    [user, patch, notify, refresh, handleUnquiet],
  )

  const handleCreateRule = useCallback(
    async (draft: QuietRuleDraft): Promise<boolean> => {
      try {
        const { matched } = await createQuietRule(draft, user)
        notify('ok', `Rule "${draft.name}" created - quieted ${matched} matching line${matched === 1 ? '' : 's'}`)
        setWorkbenchReload((n) => n + 1)
        await refresh({ silent: true })
        return true
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Could not create rule')
        return false
      }
    },
    [user, notify, refresh],
  )

  const handleToggleRule = useCallback(
    async (id: string, enabled: boolean): Promise<boolean> => {
      try {
        await setQuietRuleEnabled(id, enabled)
        setWorkbenchReload((n) => n + 1)
        await refresh({ silent: true })
        return true
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Could not update rule')
        return false
      }
    },
    [notify, refresh],
  )

  const handleDeleteRule = useCallback(
    async (rule: QuietRule): Promise<boolean> => {
      try {
        await deleteQuietRule(rule.id)
        notify('ok', `Deleted rule "${rule.name}"`)
        setWorkbenchReload((n) => n + 1)
        await refresh({ silent: true })
        return true
      } catch (e) {
        notify('error', e instanceof Error ? e.message : 'Could not delete rule')
        return false
      }
    },
    [notify, refresh],
  )

  const handleStage = useCallback(
    async (contractNumber: string, action: StagingAction, reason?: string, manufacturer?: string, ignoreCategory?: IgnoreCategory) => {
      const status: StagingStatus =
        action === 'STAGE_FOR_LOAD' ? 'STAGED' : action === 'HOLD' ? 'ON_HOLD' : action === 'REQUEST_INFO' ? 'INFO_REQUESTED' : action === 'IGNORE' ? 'IGNORED' : 'NOT_STAGED'
      const trimmed = reason?.trim() ?? ''
      const sameRow = (mfr: string) => (manufacturer ? mfr === manufacturer : true)
      // Optimistic: reflect the click instantly (like Quiet already does), sync in the background.
      const prev = snapshot?.unloadedContracts.find((c) => c.contractNumber === contractNumber && sameRow(c.manufacturer))
      const at = new Date().toISOString()
      patch((s) => ({
        ...s,
        unloadedContracts: s.unloadedContracts.map((c) =>
          c.contractNumber === contractNumber && sameRow(c.manufacturer)
            ? {
                ...c,
                stagingStatus: status,
                stagedBy: user.email || user.fullName,
                stagedAt: at,
                ignoreReason: action === 'IGNORE' ? trimmed : undefined,
                ignoreCategory: action === 'IGNORE' ? ignoreCategory ?? null : undefined,
                stagingReason: action === 'STAGE_FOR_LOAD' || status === 'NOT_STAGED' ? undefined : trimmed,
                ignoredLineCount: action === 'IGNORE' ? c.lineCount : undefined,
              }
            : c,
        ),
        // Ignore also quiets this contract's exception lines — mirror that locally so they leave the queue now.
        exceptions:
          action === 'IGNORE'
            ? s.exceptions.map((l) =>
                l.contractNumber === contractNumber && sameRow(l.manufacturer) && !l.isQuieted
                  ? withQuiet(l, { reason: `Contract ignored: ${trimmed}`, by: user.email || user.fullName, at })
                  : l,
              )
            : s.exceptions,
      }))
      const base =
        action === 'STAGE_FOR_LOAD'
          ? 'staged for load'
          : action === 'UNSTAGE'
            ? 'unstaged'
            : action === 'HOLD'
              ? 'put on hold'
              : action === 'REQUEST_INFO'
                ? 'marked info-requested'
                : action === 'IGNORE'
                  ? 'ignored'
                  : 'reactivated'
      const label = action !== 'STAGE_FOR_LOAD' && action !== 'UNSTAGE' && trimmed ? `${base} (${trimmed})` : base
      notify('ok', `${contractNumber} ${label}`)
      // Serialize writes one-at-a-time so rapid clicks never contend with each other or with a
      // heavy background dashboard reload on Supabase. UI stays instant; one refresh runs 5s after the last click.
      cancelBackgroundRefresh()
      stagePending.current += 1
      stageQueue.current = stageQueue.current.then(async () => {
        try {
          // A lone staging UPDATE is milliseconds, so a timeout means contention (lock held by an agent write,
          // or a background reload). Retry with backoff (1s, 2s, 4s) before giving up; other errors fail at once.
          const delaysMs = [1000, 2000, 4000]
          for (let attempt = 0; ; attempt += 1) {
            try {
              await stageUnloadedContract(contractNumber, action, user, reason, manufacturer, ignoreCategory)
              break
            } catch (err) {
              const timedOut = /timeout|timed out/i.test(err instanceof Error ? err.message : String(err))
              if (!timedOut || attempt >= delaysMs.length) throw err
              await new Promise((r) => window.setTimeout(r, delaysMs[attempt]))
            }
          }
        } catch (e) {
          // Roll the optimistic edit back so the row shows the server truth again.
          if (prev) {
            patch((s) => ({
              ...s,
              unloadedContracts: s.unloadedContracts.map((c) => (c.contractNumber === contractNumber && sameRow(c.manufacturer) ? prev : c)),
            }))
          }
          // Name the contract: with several bulk clicks the toasts otherwise look identical.
          const msg = e instanceof Error ? e.message : 'Staging failed'
          notify('error', `${contractNumber} NOT saved as ${action === 'IGNORE' ? 'ignored' : action.toLowerCase()}: ${msg}`)
        } finally {
          stagePending.current = Math.max(0, stagePending.current - 1)
          if (stagePending.current === 0) scheduleBackgroundRefresh()
        }
      })
      await stageQueue.current
    },
    [snapshot, user, patch, notify, cancelBackgroundRefresh, scheduleBackgroundRefresh],
  )

  const handleSync = useCallback(async () => {
    setSyncing(true)
    try {
      const status = await syncEdiToSap(user)
      notify('ok', dataMode === 'SUPABASE' ? 'Sync requested - the Vortex agent will pick it up shortly' : 'Demo sync complete')
      patch((s) => ({ ...s, sync: status }))
      await refresh({ silent: true })
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Sync request failed')
    } finally {
      setSyncing(false)
    }
  }, [user, notify, patch, refresh])

  const handleRelease = useCallback(async () => {
    setReleasing(true)
    try {
      const status = await releaseSync(user)
      notify('ok', 'Release sent - the agent is stopping the scan. Buttons unlock when it finishes.')
      patch((s) => ({ ...s, sync: status }))
      await refresh({ silent: true })
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Release failed')
    } finally {
      setReleasing(false)
    }
  }, [user, notify, patch, refresh])

  const handleRequestFull = useCallback(async () => {
    setSyncing(true)
    try {
      const status = await requestFull(user)
      notify('ok', 'FULL refresh requested (Jan 1 of last year) - the Vortex agent will run it shortly')
      patch((s) => ({ ...s, sync: status }))
      await refresh({ silent: true })
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Full request failed')
    } finally {
      setSyncing(false)
    }
  }, [user, notify, patch, refresh])

  const tabs: { id: MainTab; label: string; badge?: number; show: boolean }[] = [
    { id: 'overview', label: 'Overview', show: true },
    { id: 'exceptions', label: '845 Exceptions', badge: activeCounts.ready ? activeCounts.pricing + activeCounts.roster : undefined, show: true },
    { id: 'contracts', label: 'Contracts Not Loaded', badge: snapshot?.unloadedContracts.filter((c) => c.stagingStatus !== 'IGNORED').length, show: true },
    { id: 'highlights', label: 'Weekly & YTD Highlights', show: true },
    { id: 'query', label: 'Query Center', show: permissions.canQuery },
    { id: 'admin', label: 'Admin', show: permissions.canAdmin },
  ]

  return (
    <div className="flex min-h-full flex-col">
      <CommandBar
        user={user}
        permissions={permissions}
        timeframe={prefs.timeframe}
        onTimeframe={(t: Timeframe) => updatePrefs({ timeframe: t })}
        showQuieted={prefs.showQuieted}
        onShowQuieted={(v) => updatePrefs({ showQuieted: v })}
        showExceptionVisibility={tab === 'exceptions'}
        sync={snapshot?.sync}
        mode={snapshot?.mode ?? dataMode}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        onSignOut={onSignOut}
        onChangePassword={onChangePassword}
        theme={prefs.theme}
        onToggleTheme={() => updatePrefs({ theme: prefs.theme === 'dark' ? 'light' : 'dark' })}
      />

      <nav className="flex flex-wrap border-b border-obsidian-600/70 bg-obsidian-900/60 px-3" aria-label="Sections">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
            <button key={t.id} className={cx('tab', tab === t.id && 'tab-active')} onClick={() => updatePrefs({ tab: t.id })} aria-current={tab === t.id ? 'page' : undefined}>
              {t.label}
              {t.badge !== undefined && (
                <span className={cx('ml-1.5 rounded-full px-1.5 py-px font-mono text-[10px]', tab === t.id ? 'bg-vx-500/25 text-vx-300' : 'bg-obsidian-600 text-slate-400')}>{t.badge}</span>
              )}
            </button>
          ))}
      </nav>

      <main className="flex-1 space-y-4 p-4">
        {error && (
          <div role="alert" className="flex items-center gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            <AlertCircle size={14} /> {error}
            <button className="btn ml-auto !py-0.5" onClick={() => void refresh()}>
              Retry
            </button>
          </div>
        )}

        {loading && !snapshot ? (
          <div className="flex h-64 items-center justify-center text-sm text-slate-500">Loading VektorRx data…</div>
        ) : snapshot ? (
          <>
            {tab === 'overview' && (
              <>
                <KpiStrip snapshot={snapshot} activeCounts={activeCounts} onNavigate={(t) => updatePrefs({ tab: t })} onOpenEmails={() => setEmailsOpen(true)} />
                <ExpiringTile expiry={snapshot.expiry} />
                <HighlightsPanel weekly={snapshot.weekly} ytd={snapshot.ytd} compact />
                <UnloadedContracts contracts={snapshot.unloadedContracts} canStage={permissions.canStage} onStage={(c, a, r, m, t) => void handleStage(c, a, r, m, t)} />
              </>
            )}
            {tab === 'exceptions' && (
              <>
                <KpiStrip snapshot={snapshot} activeCounts={activeCounts} onNavigate={(t) => updatePrefs({ tab: t })} onOpenEmails={() => setEmailsOpen(true)} />
                <ExceptionWorkbench
                  exceptions={snapshot.exceptions}
                  unloadedContractNumbers={snapshot.unloadedContracts.map((c) => c.contractNumber)}
                  timeframe={snapshot.timeframe}
                  totalCounts={snapshot.exceptionCounts}
                  rules={snapshot.quietRules}
                  showQuieted={prefs.showQuieted}
                  perms={permissions}
                  onQuiet={handleQuiet}
                  onUnquiet={(ids) => handleUnquiet(ids)}
                  onCreateRule={handleCreateRule}
                  onToggleRule={handleToggleRule}
                  onDeleteRule={handleDeleteRule}
                  quietPatch={quietPatch}
                  reloadToken={workbenchReload}
                />
              </>
            )}
            {tab === 'contracts' && <UnloadedContracts contracts={snapshot.unloadedContracts} canStage={permissions.canStage} onStage={(c, a, r, m, t) => void handleStage(c, a, r, m, t)} />}
            {tab === 'highlights' && <HighlightsPanel weekly={snapshot.weekly} ytd={snapshot.ytd} />}
            {tab === 'query' && permissions.canQuery && <QueryCenter mode={snapshot.mode} actor={user} />}
            {tab === 'admin' && permissions.canAdmin && (
              <AdminPanel
                currentUserId={user.id}
                actor={user}
                notify={(tone, text) => notify(tone, text)}
                sync={snapshot.sync}
                syncing={syncing}
                onSyncNow={() => void handleSync()}
                onRequestFull={() => void handleRequestFull()}
                onRelease={() => void handleRelease()}
                releasing={releasing}
              />
            )}
          </>
        ) : null}
      </main>

      <footer className="border-t border-obsidian-700/60 px-4 py-2 text-[10.5px] text-slate-600">
        VektorRx &middot; EDI 845 = incoming pricing + roster feed &middot; 844 = outbound chargeback context &middot; {snapshot ? `snapshot ${new Date(snapshot.generatedAt).toLocaleTimeString()}` : ''}
      </footer>

      {emailsOpen && snapshot && <EmailDrilldown email={snapshot.email} movements={snapshot.emailMovements} onClose={() => setEmailsOpen(false)} />}
      <Toasts toasts={toasts} dismiss={dismiss} />
    </div>
  )
}
