import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, OctagonX, RefreshCw, Save } from 'lucide-react'
import type { AppUser, SyncSchedule, SyncStatus } from '../types'
import { getSyncSchedule, requestMiraRecheck, requestRescan, saveSyncSchedule } from '../services/vektorRxApi'
import { FREQUENCIES, LOOKBACK_OPTIONS, MIRA_RECHECK_HOURS_OPTIONS, TIMEZONES, describeSchedule } from '../lib/schedule'
import { formatDateTime, relativeTime } from '../lib/dates'
import { Badge, EmptyState, Modal, SectionHeader } from './ui'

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
  const [rescanning, setRescanning] = useState(false)
  const [rescanQueued, setRescanQueued] = useState(false)
  const [miraRechecking, setMiraRechecking] = useState(false)
  const [miraRecheckQueued, setMiraRecheckQueued] = useState(false)

  useEffect(() => {
    // Once a sync finishes (lastSyncAt advances) or the agent isn't syncing after a release, unlock queued buttons.
    if (sync?.state && sync.state !== 'SYNCING') {
      setRescanQueued(false)
      setMiraRecheckQueued(false)
    }
  }, [sync?.state, sync?.lastSyncAt])

  const handleRescanNow = async () => {
    setRescanning(true)
    try {
      await requestRescan(actor)
      setRescanQueued(true)
      notify('ok', 'Rescan queued — the VPN agent will pick it up on its next poll.')
    } catch (e) {
      notify('error', (e as Error).message || 'Could not queue rescan')
    } finally {
      setRescanning(false)
    }
  }

  const handleMiraRecheckNow = async () => {
    setMiraRechecking(true)
    try {
      await requestMiraRecheck(actor)
      setMiraRecheckQueued(true)
      notify('ok', 'MIRA manual recheck queued — the VPN agent will pick it up on its next poll.')
    } catch (e) {
      notify('error', (e as Error).message || 'Could not queue MIRA manual recheck')
    } finally {
      setMiraRechecking(false)
    }
  }
  // Full refresh is high-risk (2-year scan, hundreds of thousands of writes, exhausts
  // the Free-tier Disk IO Budget). Both entry points — the one-off "Run full now"
  // button and enabling the scheduled full checkbox — require an explicit second
  // confirmation so it can't be triggered by accident.
  const [fullConfirm, setFullConfirm] = useState<'once' | 'scheduled' | null>(null)
  const [fullAck, setFullAck] = useState(false)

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
  const agentBusy = syncing || sync?.state === 'SYNCING'
  const miraStaging = sync?.miraStaging

  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="Sync schedule"
        subtitle="How often the Vortex agent on the VPN laptop refreshes EDI 845 lines and the SAP exception list. It reads this on every poll — no restart needed."
        actions={
          <div className="flex items-center gap-2">
            {onRequestFull && (
              <button
                className="btn !border-dashed !border-slate-600 !bg-slate-800/50 !text-slate-400 opacity-60 hover:!border-amber-500/60 hover:!text-amber-300"
                onClick={() => { setFullConfirm('once'); setFullAck(false) }}
                disabled={!canEdit || agentBusy}
                title={canEdit ? (agentBusy ? 'Sync already queued or running' : 'HIGH-RISK: queues a one-off FULL pass (Jan 1 of last year). Requires confirmation - only on a Pro-tier DB with IO headroom') : 'Admins only'}
              >
                <AlertTriangle size={13} /> Run full now
              </button>
            )}
            <button className="btn" onClick={onSyncNow} disabled={!canEdit || agentBusy} title={canEdit ? (agentBusy ? 'Sync already queued or running' : 'Ask the agent to refresh right now') : 'Admins only'}>
              <RefreshCw size={13} className={agentBusy ? 'animate-spin' : ''} /> {syncing ? 'Requesting…' : sync?.state === 'SYNCING' ? 'Syncing…' : 'Run now'}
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

            <div className="rounded-md border border-dashed border-slate-700 bg-slate-900/30 p-3 opacity-90">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
                <input
                  type="checkbox"
                  className="accent-amber-500"
                  checked={draft.fullEnabled}
                  onChange={(e) => {
                    if (e.target.checked && !draft.fullEnabled) {
                      setFullConfirm('scheduled')
                      setFullAck(false)
                    } else {
                      set({ fullEnabled: e.target.checked })
                    }
                  }}
                />
                <b className="text-slate-400">Full refresh</b> <Badge tone="amber">HIGH-RISK — OFF BY DEFAULT</Badge>
                <span className="text-slate-500">(re-checks everything back to Jan 1 of last year)</span>
              </label>
              <div className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] leading-relaxed text-slate-400">
                <b className="text-amber-300">Full re-checks are dangerous on the Free tier.</b> This scans ~2 years of EDI 845 lines (~8M+) and can rewrite hundreds of thousands of rows — enough to exhaust the Supabase Disk IO Budget and take the DB offline (522 timeouts). Keep this <b>off</b> and use <b>Run now</b> + the one-time backfill instead. Only enable on a Pro-tier DB with verified IO headroom. Enabling requires explicit confirmation.
              </div>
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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                  <input type="checkbox" className="accent-cyan-400" checked={draft.rescanEnabled} onChange={(e) => set({ rescanEnabled: e.target.checked })} />
                  <b>Rescan unmatched NDCs &amp; customers</b>
                  <span className="text-slate-500">(picks up new products / customers added to SAP)</span>
                </label>
                {canEdit && (
                  <button
                    type="button"
                    className="btn text-xs"
                    disabled={agentBusy || rescanning || rescanQueued || draft.rescanReady === false}
                    onClick={() => void handleRescanNow()}
                    title={agentBusy || rescanQueued ? 'Already queued or running on the VPN agent' : 'Queue an immediate rescan of unmatched NDCs and customers on the VPN agent'}
                  >
                    <RefreshCw size={12} className={rescanning || rescanQueued ? 'animate-spin' : ''} />
                    {rescanning ? 'Queuing…' : rescanQueued ? 'Queued…' : 'Rescan now'}
                  </button>
                )}
              </div>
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

            <div className="rounded-md border border-obsidian-600 bg-obsidian-850 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    className="accent-cyan-400"
                    checked={draft.miraRecheckEnabled}
                    onChange={(e) => set({ miraRecheckEnabled: e.target.checked })}
                  />
                  <b>Recheck open MIRA manual exceptions</b>
                  <span className="text-slate-500">(open flags, newly seen customers or products, and contracts that just loaded)</span>
                </label>
                {canEdit && (
                  <button
                    type="button"
                    className="btn text-xs"
                    disabled={agentBusy || miraRechecking || miraRecheckQueued || draft.miraRecheckReady === false}
                    onClick={() => void handleMiraRecheckNow()}
                    title={agentBusy || miraRecheckQueued ? 'Already queued or running on the VPN agent' : 'Queue an immediate recheck of open MIRA flags, newly seen customers or products, and contracts that just loaded'}
                  >
                    <RefreshCw size={12} className={miraRechecking || miraRecheckQueued ? 'animate-spin' : ''} />
                    {miraRechecking ? 'Queuing…' : miraRecheckQueued ? 'Queued…' : 'Recheck now'}
                  </button>
                )}
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
                The short pass keeps rechecking open roster and pricing flags, so a customer or product loaded in Vistex can leave the workbench on that pass. Every interval below, the full check also covers unmatched HIN / DEA / product lines and a contract that was not loaded and now is. Quieted unmatched lines stay quiet while SAP still lacks that customer or product.
              </p>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="panel-title">Recheck interval</span>
                  <select
                    className="input"
                    value={draft.miraRecheckHours}
                    onChange={(e) => set({ miraRecheckHours: Number(e.target.value) })}
                    disabled={!draft.miraRecheckEnabled}
                  >
                    {(MIRA_RECHECK_HOURS_OPTIONS.includes(draft.miraRecheckHours as (typeof MIRA_RECHECK_HOURS_OPTIONS)[number])
                      ? [...MIRA_RECHECK_HOURS_OPTIONS]
                      : [...MIRA_RECHECK_HOURS_OPTIONS, draft.miraRecheckHours].sort((a, b) => a - b)
                    ).map((h) => (
                      <option key={h} value={h}>
                        {h === 1 ? 'Every 1 hour' : `Every ${h} hours`}
                      </option>
                    ))}
                  </select>
                  <span className="block text-[11px] text-slate-500">Full check, including unmatched HIN and DEA, using the interval saved here.</span>
                </label>
              </div>
              {draft.miraRecheckReady === false && (
                <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  Run <span className="font-mono">0068_mira_manual_recheck_schedule.sql</span> in the Supabase SQL Editor to persist this setting (agent defaults to 2h until then).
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

          {miraStaging &&
            (miraStaging.error > 0 ||
              miraStaging.pending + miraStaging.processing > 0 ||
              (miraStaging.skipped ?? 0) > 0 ||
              (miraStaging.recent?.length ?? 0) > 0) && (
            <div
              className={
                miraStaging.error > 0
                  ? 'overflow-hidden rounded-md border border-rose-500/30 bg-gradient-to-br from-rose-500/10 via-obsidian-850 to-obsidian-850 p-3 shadow-[inset_3px_0_0_0_rgb(244_63_94)]'
                  : 'overflow-hidden rounded-md border border-violet-500/25 bg-gradient-to-br from-violet-500/10 via-obsidian-850 to-obsidian-850 p-3 shadow-[inset_3px_0_0_0_rgb(139_92_246)]'
              }
            >
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="panel-title">Manual staging</span>
                <Badge tone="violet" title="Digitized email / file loads via MIRA — not EDI 845">
                  Manual
                </Badge>
                {miraStaging.error > 0 ? <Badge tone="rose">{miraStaging.error} failed</Badge> : null}
                {miraStaging.processing > 0 ? <Badge tone="cyan">{miraStaging.processing} running</Badge> : null}
                {miraStaging.pending > 0 ? <Badge tone="slate">{miraStaging.pending} pending</Badge> : null}
                {(miraStaging.skipped ?? 0) > 0 ? (
                  <Badge tone="slate" title="Dupes / already in Contracts Not Loaded — dumped, not failures">
                    {miraStaging.skipped} dumped
                  </Badge>
                ) : null}
              </div>
              {miraStaging.error > 0 ? (
                <>
                  <p className="text-[11px] leading-relaxed text-rose-200/90">
                    {miraStaging.latestError ?? 'Batch failed on the VPN agent.'}
                  </p>
                  <p className="mt-1.5 text-[10px] uppercase tracking-[0.14em] text-slate-500">
                    Auto-retry every ~5 min · no SQL reset needed
                  </p>
                </>
              ) : miraStaging.pending + miraStaging.processing > 0 ? (
                <p className="text-[11px] leading-relaxed text-slate-400">
                  Waiting for the Vortex agent tick on the VPN laptop. Same exception rules as EDI once processed.
                </p>
              ) : (
                <p className="text-[11px] leading-relaxed text-slate-400">
                  No active queue — dumped rows are dupe or already in Contracts Not Loaded.
                </p>
              )}
              {(miraStaging.recent?.length ?? 0) > 0 ? (
                <div className="mt-3 max-h-56 overflow-auto rounded border border-obsidian-600/80">
                  <table className="w-full text-left text-[11px]">
                    <thead className="sticky top-0 bg-obsidian-900 text-[10px] uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-2 py-1.5 font-medium">Status</th>
                        <th className="px-2 py-1.5 font-medium">Contract</th>
                        <th className="px-2 py-1.5 font-medium">Kind</th>
                        <th className="px-2 py-1.5 font-medium">Lines</th>
                        <th className="px-2 py-1.5 font-medium">Why / file</th>
                      </tr>
                    </thead>
                    <tbody>
                      {miraStaging.recent.map((row) => (
                        <tr key={row.id} className="border-t border-obsidian-700/70 text-slate-300">
                          <td className="px-2 py-1.5 tabular-nums">
                            <span
                              className={
                                row.status === 'error'
                                  ? 'text-rose-300'
                                  : row.status === 'skipped'
                                    ? 'text-slate-500'
                                    : row.status === 'processing'
                                      ? 'text-cyan-300'
                                      : 'text-violet-300'
                              }
                            >
                              {row.status}
                            </span>
                          </td>
                          <td className="max-w-[7rem] truncate px-2 py-1.5 font-mono" title={row.contractNumber}>
                            {row.contractNumber || '—'}
                          </td>
                          <td className="px-2 py-1.5">{row.kind}</td>
                          <td className="px-2 py-1.5 tabular-nums">{row.lineCount}</td>
                          <td
                            className="max-w-[14rem] truncate px-2 py-1.5 text-slate-500"
                            title={row.errorMessage || row.sourceFilename || ''}
                          >
                            {row.errorMessage || row.sourceFilename || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          )}
          <div
            className={`rounded-md border p-3 ${
              /\b(FAILED|ERROR|TIMEOUT|RELEASED)\b/i.test(saved.lastRunMessage ?? '')
                ? 'border-rose-500/60 bg-rose-950/35'
                : 'border-obsidian-600 bg-obsidian-850'
            }`}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <div className="panel-title">Last scheduled run</div>
              {/\b(FAILED|ERROR|TIMEOUT|RELEASED)\b/i.test(saved.lastRunMessage ?? '') && (
                <span className="rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-rose-200 uppercase">
                  Error
                </span>
              )}
            </div>
            {saved.lastRunAt ? (
              <>
                <p
                  className={
                    /\b(FAILED|ERROR|TIMEOUT|RELEASED)\b/i.test(saved.lastRunMessage ?? '')
                      ? 'text-rose-200'
                      : 'text-slate-300'
                  }
                >
                  {saved.lastRunMode ?? 'run'} · {relativeTime(saved.lastRunAt)}
                </p>
                <p
                  className={`mt-1 break-words text-[11px] ${
                    /\b(FAILED|ERROR|TIMEOUT|RELEASED)\b/i.test(saved.lastRunMessage ?? '')
                      ? 'font-medium text-rose-300'
                      : 'text-slate-500'
                  }`}
                >
                  {saved.lastRunMessage}
                </p>
              </>
            ) : (
              <p className="text-slate-500">No run recorded yet.</p>
            )}
          </div>
          <div
            className={`rounded-md border p-3 ${
              /\b(FAILED|ERROR|TIMEOUT|RELEASED)\b/i.test(saved.lastRescanMessage ?? '')
                ? 'border-rose-500/60 bg-rose-950/35'
                : 'border-obsidian-600 bg-obsidian-850'
            }`}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <div className="panel-title">Last rescan</div>
              {/\b(FAILED|ERROR|TIMEOUT|RELEASED)\b/i.test(saved.lastRescanMessage ?? '') && (
                <span className="rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-rose-200 uppercase">
                  Error
                </span>
              )}
            </div>
            {saved.lastRescanAt ? (
              <>
                <p
                  className={
                    /\b(FAILED|ERROR|TIMEOUT|RELEASED)\b/i.test(saved.lastRescanMessage ?? '')
                      ? 'text-rose-200'
                      : 'text-slate-300'
                  }
                >
                  {relativeTime(saved.lastRescanAt)}
                </p>
                <p
                  className={`mt-1 break-words text-[11px] ${
                    /\b(FAILED|ERROR|TIMEOUT|RELEASED)\b/i.test(saved.lastRescanMessage ?? '')
                      ? 'font-medium text-rose-300'
                      : 'text-slate-500'
                  }`}
                >
                  {saved.lastRescanMessage}
                </p>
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

      {fullConfirm && (
        <Modal
          title="Full refresh is high-risk"
          onClose={() => setFullConfirm(null)}
          footer={
            <>
              <button className="btn" onClick={() => setFullConfirm(null)}>Cancel</button>
              <button
                className="btn btn-danger"
                disabled={!fullAck || syncing}
                onClick={() => {
                  if (fullConfirm === 'once') {
                    setFullConfirm(null)
                    onRequestFull?.()
                  } else if (fullConfirm === 'scheduled') {
                    set({ fullEnabled: true })
                    setFullConfirm(null)
                    notify('ok', 'Scheduled full refresh enabled — save the schedule to apply it')
                  }
                }}
              >
                <AlertTriangle size={13} /> {fullConfirm === 'once' ? 'Queue full anyway' : 'Enable scheduled full'}
              </button>
            </>
          }
        >
          <div className="space-y-3 text-xs leading-relaxed">
            <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
              <b>This will trigger a full re-check back to Jan 1 of last year (~2 years, ~8M EDI 845 lines).</b> It can rewrite hundreds of thousands of rows in
              hundreds of batches.
            </div>
            <p className="text-slate-300">
              On the current Free-tier Supabase project (Disk IO Budget at ~5 MB/s baseline) this will most likely <b>exhaust the IO budget</b> and put the DB
              into <b>Hot standby / not accepting connections</b> — the app shows <b>OFFLINE / ERROR</b> for minutes while WAL replays, and PostgREST returns
              522 timeouts. The safe path is <b>Run now</b> (incremental, last 45/90 days) plus the one-time trickle backfill.
            </p>
            <p className="text-slate-400">
              Only continue if you have upgraded to Pro, verified IO headroom in the Dashboard, and no agent run is in-flight. The agent will still skip already-known
              rows by default — but the Fabric scan itself is expensive and the write volume is large even in skip mode.
            </p>
            <label className="flex cursor-pointer items-start gap-2 rounded-md border border-slate-700 bg-slate-900/50 px-3 py-2 text-xs text-slate-200">
              <input type="checkbox" className="mt-0.5 accent-amber-500" checked={fullAck} onChange={(e) => setFullAck(e.target.checked)} />
              <span>I understand this can take the database offline on the Free tier and I want to proceed anyway.</span>
            </label>
          </div>
        </Modal>
      )}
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
    miraRecheckEnabled: s.miraRecheckEnabled,
    miraRecheckHours: s.miraRecheckHours,
  }
}
