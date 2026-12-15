import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, Check, ChevronDown, KeyRound, Loader2, LogOut, Moon, RefreshCw, Sun } from 'lucide-react'
import type { AppUser, MiraStagingHealth, SyncStatus, Timeframe } from '../types'
import type { Permissions } from '../auth/roles'
import { ROLE_LABELS } from '../auth/roles'
import { relativeTime } from '../lib/dates'
import { Modal, Segmented } from './ui'
import { cx } from './uiUtils'

interface Props {
  user: AppUser
  permissions: Permissions
  timeframe: Timeframe
  onTimeframe: (t: Timeframe) => void
  showQuieted: boolean
  onShowQuieted: (v: boolean) => void
  /** Only the 845 Exceptions workbench uses this toggle — hide it on other tabs. */
  showExceptionVisibility?: boolean
  sync?: SyncStatus
  mode?: 'SUPABASE' | 'DEMO'
  refreshing: boolean
  onRefresh: () => void
  onSignOut: () => void
  onChangePassword: (current: string, next: string) => Promise<void>
  theme: 'dark' | 'light'
  onToggleTheme: () => void
}

const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-slate-300 transition hover:bg-obsidian-600 hover:text-slate-100'

const SYNC_STYLE: Record<SyncStatus['state'], { dot: string; label: string }> = {
  LIVE: { dot: 'bg-emerald-400 anim-pulse-ring', label: 'Live' },
  SYNCING: { dot: 'bg-vx-400 animate-pulse', label: 'Syncing' },
  STALE: { dot: 'bg-amber-400', label: 'Data stale' },
  OFFLINE: { dot: 'bg-rose-500', label: 'Agent offline' },
  ERROR: { dot: 'bg-rose-500', label: 'Refresh failed' },
  DEMO: { dot: 'bg-violet-400', label: 'Demo data' },
}

/** Shown next to the status chip only for problem states. */
const SYNC_NOTICE: Partial<Record<SyncStatus['state'], { title: string; tone: string }>> = {
  OFFLINE: { title: 'Agent heartbeat lost - data may be out of date', tone: 'border-rose-500/40 bg-rose-500/10 text-rose-200' },
  STALE: { title: 'Data is stale', tone: 'border-amber-500/40 bg-amber-500/10 text-amber-200' },
  ERROR: { title: 'The last refresh failed', tone: 'border-rose-500/40 bg-rose-500/10 text-rose-200' },
}

/** Compact Manual-staging pill — same silhouette as the Live chip; violet = queue, rose = fail. */
function MiraStagingChip({ mira }: { mira: MiraStagingHealth }) {
  const { pending, processing, error, skipped = 0, latestError } = mira
  const queued = pending + processing
  // Soft dumps (dupe / already-unloaded) alone must not light "staging failed".
  if (error <= 0 && queued <= 0) return null

  const failing = error > 0
  const tip = failing
    ? [latestError, queued > 0 ? `${queued} still queued` : null, 'Open Admin → Manual staging for the list', 'Auto-retries about every 5 min']
        .filter(Boolean)
        .join(' · ')
    : [
        `${queued} manual batch${queued === 1 ? '' : 'es'} waiting for the Vortex agent`,
        skipped > 0 ? `${skipped} dumped (dupe/park)` : null,
        'Open Admin → Manual staging for detail',
      ]
        .filter(Boolean)
        .join(' · ')

  return (
    <div
      role={failing ? 'alert' : 'status'}
      aria-live="polite"
      title={tip}
      className={cx(
        'group relative flex max-w-[min(100%,22rem)] items-center gap-2 overflow-hidden rounded-md border px-2.5 py-1.5 transition',
        failing
          ? 'border-rose-500/35 bg-gradient-to-r from-rose-500/15 via-obsidian-850 to-obsidian-850 shadow-[inset_3px_0_0_0_rgb(244_63_94)]'
          : 'border-violet-500/30 bg-gradient-to-r from-violet-500/12 via-obsidian-850 to-obsidian-850 shadow-[inset_3px_0_0_0_rgb(139_92_246)]',
      )}
    >
      <span
        className={cx(
          'h-2 w-2 shrink-0 rounded-full',
          failing ? 'bg-rose-400 anim-pulse-ring' : processing > 0 ? 'bg-vx-400 animate-pulse' : 'bg-violet-400 anim-pulse-ring',
        )}
      />
      <div className="min-w-0 leading-tight">
        <div className="flex items-center gap-1.5">
          <span
            className={cx(
              'chip !px-1.5 !py-px text-[9px] font-semibold uppercase tracking-[0.12em]',
              failing ? 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-500/35' : 'bg-violet-500/20 text-violet-200 ring-1 ring-violet-500/35',
            )}
          >
            Manual
          </span>
          <span className={cx('text-[11px] font-semibold', failing ? 'text-rose-100' : 'text-slate-200')}>
            {failing ? 'staging failed' : processing > 0 ? 'processing' : 'in staging'}
          </span>
        </div>
        <div className={cx('truncate text-[10px] tabular-nums', failing ? 'text-rose-200/75' : 'text-slate-500')}>
          {failing ? (
            <>
              <span className="font-medium text-rose-200/90">{error}</span> error
              {queued > 0 ? (
                <>
                  {' · '}
                  <span className="text-slate-400">{queued}</span> queued
                </>
              ) : null}
              {' · '}
              <span className="text-slate-500">retry ~5m</span>
            </>
          ) : (
            <>
              <span className="font-medium text-violet-200/90">{queued}</span> batch{queued === 1 ? '' : 'es'}
              {processing > 0 ? ' · agent working' : ' · next tick'}
            </>
          )}
        </div>
      </div>
      {failing && latestError ? (
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-rose-400/50 to-transparent opacity-70" />
      ) : null}
    </div>
  )
}

export function CommandBar({ ...p }: Props) {
  const [, tick] = useState(0)
  const [profileOpen, setProfileOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const profileRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 30_000)
    return () => window.clearInterval(t)
  }, [])
  useEffect(() => {
    if (!profileOpen) return
    const onDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) setProfileOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setProfileOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [profileOpen])
  const style = p.sync ? SYNC_STYLE[p.sync.state] : undefined
  const notice = p.sync ? SYNC_NOTICE[p.sync.state] : undefined
  const mira = p.sync?.miraStaging
  const subtitle = !p.sync
    ? 'awaiting data'
    : p.sync.state === 'OFFLINE'
      ? p.sync.lastHeartbeatAt
        ? `last heartbeat ${relativeTime(p.sync.lastHeartbeatAt)}`
        : 'no heartbeat yet'
      : p.sync.lastSyncAt
        ? `updated ${relativeTime(p.sync.lastSyncAt)}`
        : p.sync.state === 'DEMO'
          ? 'sample data'
          : 'no refresh yet'

  return (
    <header className="sticky top-0 z-30 border-b border-obsidian-600/70 bg-obsidian-900/90 backdrop-blur-md">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
        {/* brand */}
        <div className="flex items-center gap-2.5">
          <img src="/logo.png" alt="" className="h-8 w-8 rounded-md object-cover" />
          <div className="leading-tight">
            <div className="text-[15px] font-semibold tracking-tight text-slate-100">
              Vektor<span className="text-vx-400">Rx</span>
            </div>
            <div className="hidden text-[9.5px] uppercase tracking-[0.16em] text-slate-500 md:block">Pricing &amp; Contracts Command Center</div>
          </div>
        </div>

        {/* sync status */}
        <div
          className="flex items-center gap-2 rounded-md border border-obsidian-600 bg-obsidian-850 px-2.5 py-1.5"
          title={p.sync?.message ?? ''}
          aria-live="polite"
        >
          <span className={cx('h-2 w-2 rounded-full', style?.dot ?? 'bg-slate-600')} />
          <div className="leading-tight">
            <div className="text-[11px] font-semibold text-slate-200">{style?.label ?? 'Connecting'}</div>
            <div className="text-[10px] text-slate-500">{subtitle}</div>
          </div>
        </div>

        {mira ? <MiraStagingChip mira={mira} /> : null}

        <button className="btn" onClick={p.onRefresh} disabled={p.refreshing} title="Reload dashboard data (R)">
          <RefreshCw size={13} className={cx(p.refreshing && 'animate-spin')} /> Refresh
        </button>

        {/* Data refreshes on the schedule set in Admin; this only appears when something is wrong. */}
        {notice && (
          <div
            role="alert"
            className={cx('flex max-w-md items-center gap-2 rounded-md border px-2.5 py-1.5 text-[11px] leading-tight', notice.tone)}
            title={p.sync?.message}
          >
            <AlertTriangle size={14} className="shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold">{notice.title}</div>
              <div className="truncate opacity-80">{p.sync?.message}</div>
            </div>
          </div>
        )}

        <Segmented
          label="Timeframe"
          value={p.timeframe}
          onChange={p.onTimeframe}
          options={[
            { value: 'TODAY', label: 'Today' },
            { value: 'WEEK', label: 'This Week' },
            { value: 'YTD', label: 'YTD' },
          ]}
        />

        <div className="ml-auto flex items-center gap-2">
          <div className="relative" ref={profileRef}>
            <button
              className="flex items-center gap-2 rounded-md border border-obsidian-600 bg-obsidian-850 py-1 pl-2.5 pr-2 transition hover:border-obsidian-500 hover:bg-obsidian-800"
              onClick={() => setProfileOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={profileOpen}
              aria-label="Account menu"
              title="Account"
            >
              <div className="text-right leading-tight">
                <div className="max-w-[140px] truncate text-[11px] font-medium text-slate-200">{p.user.fullName}</div>
                <div className="text-[9.5px] uppercase tracking-wider text-vx-400">{ROLE_LABELS[p.user.role]}</div>
              </div>
              <ChevronDown size={13} className={cx('text-slate-500 transition-transform', profileOpen && 'rotate-180')} />
            </button>
            {profileOpen && (
              <div role="menu" aria-label="Account" className="panel anim-rise absolute right-0 top-full z-50 mt-1.5 w-60 p-1.5 shadow-2xl shadow-black/60">
                <div className="border-b border-obsidian-600/70 px-2.5 pb-2 pt-1.5">
                  <div className="truncate text-xs font-semibold text-slate-100">{p.user.fullName}</div>
                  <div className="truncate text-[11px] text-slate-500">{p.user.email}</div>
                </div>
                <div className="px-2.5 pb-1 pt-2 text-[9.5px] font-semibold uppercase tracking-wider text-slate-500">Appearance</div>
                <button
                  role="menuitemradio"
                  aria-checked={p.theme === 'light'}
                  className={MENU_ITEM}
                  onClick={() => p.theme !== 'light' && p.onToggleTheme()}
                >
                  <Sun size={13} /> Light mode
                  {p.theme === 'light' && <Check size={13} className="ml-auto text-vx-400" />}
                </button>
                <button
                  role="menuitemradio"
                  aria-checked={p.theme === 'dark'}
                  className={MENU_ITEM}
                  onClick={() => p.theme !== 'dark' && p.onToggleTheme()}
                >
                  <Moon size={13} /> Dark mode
                  {p.theme === 'dark' && <Check size={13} className="ml-auto text-vx-400" />}
                </button>
                <div className="my-1 border-t border-obsidian-600/70" />
                <button
                  role="menuitem"
                  className={MENU_ITEM}
                  onClick={() => {
                    setProfileOpen(false)
                    setPasswordOpen(true)
                  }}
                >
                  <KeyRound size={13} /> Change password
                </button>
                <button role="menuitem" className={cx(MENU_ITEM, 'text-rose-300 hover:!bg-rose-500/15 hover:text-rose-200')} onClick={p.onSignOut}>
                  <LogOut size={13} /> Sign out
                </button>
              </div>
            )}
          </div>
        </div>
        {passwordOpen && <ChangePasswordDialog onClose={() => setPasswordOpen(false)} onChange={p.onChangePassword} />}
      </div>

      {(p.showExceptionVisibility || p.mode === 'DEMO') && (
        <div className="flex flex-wrap items-center gap-3 border-t border-obsidian-700/60 px-4 py-2">
          {p.showExceptionVisibility && (
            <Segmented
              label="Exception visibility"
              value={p.showQuieted ? 'ALL' : 'ACTIVE'}
              onChange={(v) => p.onShowQuieted(v === 'ALL')}
              options={[
                { value: 'ACTIVE', label: 'Active Exceptions Only' },
                { value: 'ALL', label: 'Show Quieted Lines' },
              ]}
            />
          )}
          {p.mode === 'DEMO' && (
            <span className="chip bg-violet-500/15 text-violet-300 ring-1 ring-violet-500/30">Demo mode - localStorage persistence</span>
          )}
        </div>
      )}
    </header>
  )
}

function ChangePasswordDialog({ onClose, onChange }: { onClose: () => void; onChange: (current: string, next: string) => Promise<void> }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    if (next.length < 6) return setError('New password must be at least 6 characters.')
    if (next !== confirm) return setError('New passwords do not match.')
    setSaving(true)
    try {
      await onChange(current, next)
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Change password"
      onClose={onClose}
      footer={
        done ? (
          <button className="btn btn-primary" onClick={onClose}>Done</button>
        ) : (
          <>
            <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
            <button className="btn btn-primary" type="submit" form="change-password-form" disabled={saving}>
              {saving ? <Loader2 size={13} className="animate-spin" /> : <KeyRound size={13} />} Update password
            </button>
          </>
        )
      }
    >
      {done ? (
        <div className="flex items-center gap-2 text-sm text-emerald-300">
          <Check size={15} /> Your password was updated.
        </div>
      ) : (
        <form id="change-password-form" onSubmit={submit} className="flex flex-col gap-3">
          {error && (
            <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-200">{error}</div>
          )}
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Current password
            <input className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            New password
            <input className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-400">
            Confirm new password
            <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
          </label>
        </form>
      )}
    </Modal>
  )
}
