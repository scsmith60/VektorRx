import { useCallback, useEffect, useState } from 'react'
import { OctagonX, RefreshCw, Save } from 'lucide-react'
import type { AppUser, SyncSchedule, SyncStatus } from '../types'
import { getSyncSchedule, saveSyncSchedule } from '../services/vektorRxApi'
import { FREQUENCIES, LOOKBACK_OPTIONS, TIMEZONES, describeSchedule } from '../lib/schedule'
import { formatDateTime, relativeTime } from '../lib/dates'
import { Badge, EmptyState, SectionHeader } from './ui'

interface Props {
  actor: AppUser
  canEdit: boolean
  sync?: SyncStatus
  syncing: boolean
  onSyncNow: () => void
  onRequestFull?: () => void
  onRelease?: () => void
  releasing?: boolean
  notify: (tone: 'ok' | 'error', text: string) => void
}

export function SchedulePanel({ actor, canEdit, sync, syncing, onSyncNow, onRequestFull, onRelease, releasing, notify }: Props) {
  const [saved, setSaved] = useState<SyncSchedule | null>(null)
  const [draft, setDraft] = useState<SyncSchedule | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      const s = await getSyncSchedule()
      setSaved(s)
      setDraft(s)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the schedule')
    }
  }, [])

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(t)
  }, [load])

  if (error) {
    return (
      <section className="panel overflow-hidden">
        <SectionHeader title="Sync schedule" />
        <div className="m-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
      </section>
    )
  }
  if (!draft || !saved) {
    return (
      <section className="panel overflow-hidden">
        <SectionHeader title="Sync schedule" />
        <EmptyState title="Loading schedule…" />
      </section>
    )
  }

  const freq = FREQUENCIES.find((f) => f.id === draft.frequency)
  const rescanFreq = FREQUENCIES.find((f) => f.id === draft.rescanFrequency)
  const dirty = JSON.stringify(strip(draft)) !== JSON.stringify(strip(saved))
  const set = (patch: Partial<SyncSchedule>) => setDraft((d) => (d ? { ...d, ...patch } : d))
  const lookbacks = LOOKBACK_OPTIONS.includes(draft.lookbackDays as (typeof LOOKBACK_OPTIONS)[number])
    ? [...LOOKBACK_OPTIONS]
    : [...LOOKBACK_OPTIONS, draft.lookbackDays].sort((a, b) => a - b)

  const save = async () => {
    setSaving(true)
    try {
      const s = await saveSyncSchedule(draft, actor)
      setSaved(s)
      setDraft(s)
      notify('ok', 'Schedule saved - the agent picks it up on its next poll')
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Could not save the schedule')
    } finally {
      setSaving(false)
    }
  }

  const agentTone = sync?.state === 'LIVE' || sync?.state === 'SYNCING' || sync?.state === 'DEMO' ? 'emerald' : sync?.state === 'ERROR' || sync?.state === 'OFFLINE' ? 'rose' : 'amber'

  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="Sync schedule"
        subtitle="How often the Vortex agent on the VPN laptop refreshes EDI 845 lines and the SAP exception list. It reads this on every poll — no restart needed."
        actions={
          <div className="flex items-center gap-2">
            {onRequestFull && (
              <button className="btn" onClick={onRequestFull} disabled={!canEdit || syncing} title={canEdit ? 'Queue a one-off FULL pass (Jan 1 of last year) — heavy, only on a Pro-tier DB' : 'Admins only'}>
                <RefreshCw size={13} /> Run full now
              </button>
            )}
            <button className="btn" onClick={onSyncNow} disabled={!canEdit || syncing} title={canEdit ? 'Ask the agent to refresh right now' : 'Admins only'}>
              <RefreshCw size={13} className={syncing ? 'animate-spin' : ''} /> {syncing ? 'Requesting…' : 'Run now'}
            </button>
          </div>
        }
      />

      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-5">
          <fieldset disabled={!canEdit || saving} className="space-y-5">
            <div className="rounded-md border border-obsidian-600 bg-obsidian-850 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                <input type="checkbox" className="accent-cyan-400" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
                <b>Scheduled refresh</b> <span className="text-slate-500">(off = only the Sync / Run now button refreshes)</span>
              </label>
              <div className="mt-3 grid gap-3 md:grid-cols-3">
                <label className="block space-y-1">
                  <span className="panel-title">How often</span>
                  <select className="input" value={draft.frequency} onChange={(e) => set({ frequency: e.target.value as SyncSchedule['frequency'] })} disabled={!draft.enabled}>
                    {FREQUENCIES.map((f) => (
                      <option key={f.id} value={f.id}>{f.label}</option>
                    ))}
                  </select>
                  <span className="block text-[11px] text-slate-500">{freq?.hint}</span>
                </label>
                <label className="block space-y-1">
                  <span className="panel-title">{freq?.needsTime === 'time' ? 'Run at' : 'Starting from'}</span>
                  <input
                    className="input font-mono"
                    type="time"
                    value={draft.timeLocal}
                    onChange={(e) => set({ timeLocal: e.target.value })}
                    disabled={!draft.enabled || freq?.needsTime === 'none'}
                  />
                  <span className="block text-[11px] text-slate-500">
                    {freq?.needsTime === 'none' ? 'Not needed for this frequency' : freq?.needsTime === 'time' ? 'Local time in the zone on the right' : 'Anchor time the intervals count from'}
                  </span>
                </label>
                <label className="block space-y-1">
                  <span className="panel-title">Time zone</span>
                  <select className="input" value={draft.timezone} onChange={(e) => set({ timezone: e.target.value })}>
                    {!TIMEZONES.some((t) => t.id === draft.timezone) && <option value={draft.timezone}>{draft.timezone}</option>}
                    {TIMEZONES.map((t) => (
                      <option key={t.id} value={t.id}>{t.label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="mt-3 block max-w-xs space-y-1">
                <span className="panel-title">Each run covers the last</span>
                <select className="input" value={draft.lookbackDays} onChange={(e) => set({ lookbackDays: Number(e.target.value) })} disabled={!draft.enabled}>
                  {lookbacks.map((d) => (
                    <option key={d} value={d}>{d} days</option>
                  ))}
                </select>
                <span className="block text-[11px] text-slate-500">Lines older than this are only re-checked by the full refresh.</span>
              </label>
            </div>

            <div className="rounded-md border border-obsidian-600 bg-obsidian-850 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                <input type="checkbox" className="accent-cyan-400" checked={draft.fullEnabled} onChange={(e) => set({ fullEnabled: e.target.checked })} />
                <b>Full refresh</b> <span className="text-slate-500">(re-checks everything back to Jan 1 of last year, so this year vs last year stays accurate)</span>
              </label>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="panel-title">How often</span>
                  <select className="input" value={draft.fullFrequency} onChange={(e) => set({ fullFrequency: e.target.value as SyncSchedule['fullFrequency'] })} disabled={!draft.fullEnabled}>
                    <option value="nightly">Nightly (every day)</option>
                    <option value="weekly">Weekly (Sundays)</option>
                  </select>
                  <span className="block text-[11px] text-slate-500">Weekly cuts Fabric traffic to 1/7th - pick it if the delta + rescan cover most fixes.</span>
                </label>
                <label className="block space-y-1">
                  <span className="panel-title">Run after</span>
                  <input className="input font-mono" type="time" value={draft.fullTimeLocal} onChange={(e) => set({ fullTimeLocal: e.target.value })} disabled={!draft.fullEnabled} />
                </label>
              </div>
            </div>

            <div className="rounded-md border border-obsidian-600 bg-obsidian-850 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                <input type="checkbox" className="accent-cyan-400" checked={draft.rescanEnabled} onChange={(e) => set({ rescanEnabled: e.target.checked })} />
                <b>Rescan unmatched NDCs &amp; customers</b>
                <span className="text-slate-500">(picks up new products / customers added to SAP)</span>
              </label>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
                When a product or customer that open exceptions were waiting for (<b className="text-slate-400">Missing / invalid NDC</b>, unmatched HIN / DEA / party type) shows up in SAP, every 845 line
                for it is re-checked back to the start of the full refresh. Lines that now match are cleared, and the contract, price and date problems that were hidden behind the missing
                master data appear on the list. Daily totals for older days are re-balanced by the full refresh.
              </p>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="panel-title">How often</span>
                  <select
                    className="input"
                    value={draft.rescanFrequency}
                    onChange={(e) => set({ rescanFrequency: e.target.value as SyncSchedule['frequency'] })}
                    disabled={!draft.rescanEnabled}
                  >
                    {FREQUENCIES.map((f) => (
                      <option key={f.id} value={f.id}>{f.label}</option>
                    ))}
                  </select>
                  <span className="block text-[11px] text-slate-500">{rescanFreq?.hint}</span>
                </label>
                <label className="block space-y-1">
                  <span className="panel-title">{rescanFreq?.needsTime === 'time' ? 'Run at' : 'Starting from'}</span>
                  <input
                    className="input font-mono"
                    type="time"
                    value={draft.rescanTimeLocal}
                    onChange={(e) => set({ rescanTimeLocal: e.target.value })}
                    disabled={!draft.rescanEnabled || rescanFreq?.needsTime === 'none'}
                  />
                  <span className="block text-[11px] text-slate-500">
                    {rescanFreq?.needsTime === 'none' ? 'Not needed for this frequency' : 'Uses the time zone chosen above'}
                  </span>
                </label>
              </div>
              {draft.rescanReady === false && (
                <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  The database does not have the rescan settings yet. Run <span className="font-mono">0005_rescan_schedule.sql</span> in the Supabase SQL Editor - until then the agent does not rescan.
                </div>
              )}
            </div>
          </fieldset>

          <div className="flex flex-wrap items-center gap-3">
            <button className="btn btn-primary" onClick={() => void save()} disabled={!canEdit || !dirty || saving}>
              <Save size={13} /> {saving ? 'Saving…' : 'Save schedule'}
            </button>
            {dirty && (
              <button className="btn" onClick={() => setDraft(saved)} disabled={saving}>
                Discard changes
              </button>
            )}
            {!canEdit && <Badge tone="amber">Read-only - only admins can change the schedule</Badge>}
          </div>
        </div>

        <aside className="space-y-3 text-xs">
          <div className="rounded-md border border-obsidian-600 bg-obsidian-850 p-3">
            <div className="panel-title mb-1">In effect</div>
            <p className="text-slate-300">{describeSchedule(saved)}</p>
            {saved.updatedBy && (
              <p className="mt-2 text-[11px] text-slate-500">
                Set by {saved.updatedBy}
                {saved.updatedAt ? ` · ${formatDateTime(saved.updatedAt)}` : ''}
              </p>
            )}
          </div>
          <div className="rounded-md border border-obsidian-600 bg-obsidian-850 p-3">
            <div className="mb-1 flex items-center gap-2">
              <span className="panel-title">Agent</span>
              <Badge tone={agentTone}>{sync?.state ?? 'UNKNOWN'}</Badge>
              {canEdit && onRelease && sync?.state === 'SYNCING' && (
                <button
                  type="button"
                  onClick={onRelease}
                  disabled={releasing}
                  title="Stop the hung scan — the agent discards its results"
                  className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-sm px-1 py-0.5 text-[11px] font-medium text-amber-400 underline-offset-2 transition-colors hover:text-amber-300 hover:underline disabled:cursor-wait disabled:opacity-60"
                >
                  <OctagonX size={12} /> {releasing ? 'Releasing…' : 'Release job'}
                </button>
              )}
            </div>
            <p className="text-slate-400">{sync?.message ?? (sync?.lastSyncAt ? `Last heartbeat ${relativeTime(sync.lastSyncAt)}` : 'No heartbeat yet')}</p>
            {canEdit && onRelease && sync?.state === 'SYNCING' && (
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Scan queued on the VPN network — buttons unlock when the agent finishes. Stuck? Use Release job to kill it.
              </p>
            )}
          </div>
          <div className="rounded-md border border-obsidian-600 bg-obsidian-850 p-3">
            <div className="panel-title mb-1">Last scheduled run</div>
            {saved.lastRunAt ? (
              <>
                <p className="text-slate-300">
                  {saved.lastRunMode ?? 'run'} · {relativeTime(saved.lastRunAt)}
                </p>
                <p className="mt-1 break-words text-[11px] text-slate-500">{saved.lastRunMessage}</p>
              </>
            ) : (
              <p className="text-slate-500">No run recorded yet.</p>
            )}
          </div>
          <div className="rounded-md border border-obsidian-600 bg-obsidian-850 p-3">
            <div className="panel-title mb-1">Last rescan</div>
            {saved.lastRescanAt ? (
              <>
                <p className="text-slate-300">{relativeTime(saved.lastRescanAt)}</p>
                <p className="mt-1 break-words text-[11px] text-slate-500">{saved.lastRescanMessage}</p>
              </>
            ) : (
              <p className="text-slate-500">No rescan recorded yet.</p>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-slate-500">
            Lines that never appear on the exception list count as <b className="text-slate-400">auto-loaded</b>. Lines that appear and are later cleared count as{' '}
            <b className="text-slate-400">manually loaded</b>.
          </p>
        </aside>
      </div>
    </section>
  )
}

/** Only the user-editable fields decide whether the form is dirty. */
function strip(s: SyncSchedule) {
  return {
    enabled: s.enabled,
    frequency: s.frequency,
    timeLocal: s.timeLocal,
    timezone: s.timezone,
    lookbackDays: s.lookbackDays,
    fullEnabled: s.fullEnabled,
    fullFrequency: s.fullFrequency,
    fullTimeLocal: s.fullTimeLocal,
    rescanEnabled: s.rescanEnabled,
    rescanFrequency: s.rescanFrequency,
    rescanTimeLocal: s.rescanTimeLocal,
  }
}
