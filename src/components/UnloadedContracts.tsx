import { useMemo, useState, type FormEvent } from 'react'
import { Check, Eye, EyeOff, HelpCircle, PauseCircle, RotateCcw } from 'lucide-react'
import type { StagingAction, StagingStatus, UnloadedContractRecord } from '../types'
import { contractHaystack, fmtInt, matchesQuery } from '../lib/format'
import { formatDate, formatDateTime, relativeTime } from '../lib/dates'
import { Badge, EmptyState, Modal, SectionHeader } from './ui'
import type { Tone } from './uiUtils'

const STATUS_TONE: Record<StagingStatus, Tone> = {
  NOT_STAGED: 'amber',
  STAGED: 'emerald',
  ON_HOLD: 'slate',
  INFO_REQUESTED: 'violet',
  IGNORED: 'slate',
}

const STATUS_LABEL: Record<StagingStatus, string> = {
  NOT_STAGED: 'Not staged',
  STAGED: 'Staged for load',
  ON_HOLD: 'On hold',
  INFO_REQUESTED: 'Info requested',
  IGNORED: 'Ignored',
}

const SOURCE_LABEL = { EDI_845: 'EDI 845', EMAIL: 'Email drop', PORTAL: 'GPO portal' } as const

const IGNORE_PRESETS = [
  "We don't deal with this GPO",
  'Not our customer / territory',
  'Products not carried',
  'Contract superseded / duplicate',
  'Do not load per manufacturer',
] as const

interface Props {
  contracts: UnloadedContractRecord[]
  query: string
  canStage: boolean
  onStage: (contractNumber: string, action: StagingAction, reason?: string) => void
}

export function UnloadedContracts({ contracts, query, canStage, onStage }: Props) {
  const [showIgnored, setShowIgnored] = useState(false)
  const [ignoreTarget, setIgnoreTarget] = useState<UnloadedContractRecord | null>(null)
  const [reason, setReason] = useState('')

  const matched = useMemo(() => contracts.filter((c) => matchesQuery(contractHaystack(c), query)), [contracts, query])
  const activeRows = useMemo(() => matched.filter((c) => c.stagingStatus !== 'IGNORED'), [matched])
  const ignoredRows = useMemo(() => matched.filter((c) => c.stagingStatus === 'IGNORED'), [matched])
  const rows = showIgnored ? ignoredRows : activeRows
  const changedIgnoredCount = useMemo(
    () => ignoredRows.filter((c) => c.ignoredLineCount !== undefined && c.lineCount > c.ignoredLineCount).length,
    [ignoredRows],
  )

  const openIgnore = (c: UnloadedContractRecord) => {
    setIgnoreTarget(c)
    setReason(c.ignoreReason ?? '')
  }

  const submitIgnore = (e: FormEvent) => {
    e.preventDefault()
    if (!ignoreTarget || !reason.trim()) return
    onStage(ignoreTarget.contractNumber, 'IGNORE', reason.trim())
    setIgnoreTarget(null)
    setReason('')
  }

  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="Contracts Not Loaded"
        subtitle={
          showIgnored
            ? 'Ignored contracts stay suppressed across future 845 syncs. Reactivate anytime — or recheck when new lines arrive.'
            : 'Present in incoming 845 feeds (or email / portal drops) but missing or unposted in SAP'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {ignoredRows.length > 0 && (
              <button
                type="button"
                className="btn !py-1"
                onClick={() => setShowIgnored((v) => !v)}
                title={showIgnored ? 'Return to active unloaded contracts' : 'View ignored contracts to recheck or reactivate'}
              >
                {showIgnored ? <Eye size={12} /> : <EyeOff size={12} />}
                {showIgnored ? `Active (${activeRows.length})` : `Ignored (${ignoredRows.length})`}
                {!showIgnored && changedIgnoredCount > 0 && <Badge tone="amber">{changedIgnoredCount} changed</Badge>}
              </button>
            )}
            <Badge tone={showIgnored ? 'slate' : 'amber'}>
              {fmtInt(rows.reduce((n, c) => n + c.lineCount, 0))} {showIgnored ? 'lines ignored' : 'lines pending'}
            </Badge>
          </div>
        }
      />
      <div className="max-h-[62vh] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState
            title={showIgnored ? 'No ignored contracts' : 'No unloaded contracts'}
            hint={
              showIgnored
                ? 'Contracts you ignore will stay here until you reactivate them or they are loaded into SAP.'
                : 'Every active contract in the selected timeframe is posted to SAP.'
            }
          />
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="th">Contract #</th>
                <th className="th">Manufacturer / GPO</th>
                <th className="th">Effective</th>
                <th className="th text-right">Lines</th>
                <th className="th">Source</th>
                <th className="th">SAP status</th>
                <th className="th">Detected</th>
                <th className="th">Staging</th>
                <th className="th">Staging action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const isIgnored = c.stagingStatus === 'IGNORED'
                const newLines = isIgnored && c.ignoredLineCount !== undefined && c.lineCount > c.ignoredLineCount ? c.lineCount - c.ignoredLineCount : 0
                return (
                  <tr key={c.contractNumber} className="hover:bg-obsidian-700/50">
                    <td className="td font-mono font-medium text-slate-100">{c.contractNumber}</td>
                    <td className="td">
                      <div>{c.manufacturer}</div>
                      <div className="text-[10.5px] text-slate-500">{c.gpo}</div>
                    </td>
                    <td className="td">
                      <div>{formatDate(c.effectiveDate)}</div>
                      <div className="text-[10.5px] text-slate-500">to {formatDate(c.expirationDate)}</div>
                    </td>
                    <td className="td text-right font-mono">
                      <div className="text-slate-100">{fmtInt(c.lineCount)}</div>
                      <div className="text-[10.5px] text-slate-500">
                        {fmtInt(c.pricingLineCount)} px / {fmtInt(c.rosterLineCount)} rstr
                      </div>
                      {newLines > 0 && (
                        <div className="mt-0.5">
                          <Badge tone="amber" title={`Had ${fmtInt(c.ignoredLineCount ?? 0)} lines when ignored — new 845 lines arrived`}>
                            +{fmtInt(newLines)} new
                          </Badge>
                        </div>
                      )}
                    </td>
                    <td className="td text-slate-400">{SOURCE_LABEL[c.source]}</td>
                    <td className="td">
                      <Badge tone={c.sapStatus === 'MISSING' ? 'rose' : c.sapStatus === 'PARTIAL' ? 'amber' : 'violet'}>{c.sapStatus}</Badge>
                    </td>
                    <td className="td text-slate-500" title={formatDateTime(c.detectedAt)}>
                      {relativeTime(c.detectedAt)}
                    </td>
                    <td className="td">
                      <Badge tone={STATUS_TONE[c.stagingStatus]}>{STATUS_LABEL[c.stagingStatus]}</Badge>
                      {isIgnored && c.ignoreReason && (
                        <div className="mt-1 max-w-[220px] text-[11px] text-slate-300" title={c.ignoreReason}>
                          “{c.ignoreReason}”
                        </div>
                      )}
                      {c.stagedBy && (
                        <div className="mt-0.5 text-[10.5px] text-slate-500" title={formatDateTime(c.stagedAt)}>
                          {c.stagedBy} &middot; {relativeTime(c.stagedAt)}
                        </div>
                      )}
                    </td>
                    <td className="td">
                      {isIgnored ? (
                        <div className="flex items-center gap-1">
                          <button
                            className="btn btn-primary !px-2 !py-1"
                            disabled={!canStage}
                            onClick={() => onStage(c.contractNumber, 'REACTIVATE')}
                            title="Return this contract to the active unloaded queue"
                          >
                            <RotateCcw size={12} /> Reactivate
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-1">
                            <button
                              className="btn btn-primary !px-2 !py-1"
                              disabled={!canStage || c.stagingStatus === 'STAGED'}
                              onClick={() => onStage(c.contractNumber, 'STAGE_FOR_LOAD')}
                              title={c.suggestedAction}
                            >
                              <Check size={12} /> Stage
                            </button>
                            <button
                              className="btn !px-2 !py-1"
                              disabled={!canStage || c.stagingStatus === 'ON_HOLD'}
                              onClick={() => onStage(c.contractNumber, 'HOLD')}
                              title="Hold - do not load yet"
                            >
                              <PauseCircle size={12} />
                            </button>
                            <button
                              className="btn !px-2 !py-1"
                              disabled={!canStage || c.stagingStatus === 'INFO_REQUESTED'}
                              onClick={() => onStage(c.contractNumber, 'REQUEST_INFO')}
                              title="Request info from manufacturer / GPO"
                            >
                              <HelpCircle size={12} />
                            </button>
                            <button
                              className="btn !px-2 !py-1"
                              disabled={!canStage}
                              onClick={() => openIgnore(c)}
                              title="Ignore contract — suppresses it on future 845 syncs (can reactivate anytime)"
                            >
                              <EyeOff size={12} />
                            </button>
                          </div>
                          <div className="mt-1 max-w-[260px] truncate text-[10.5px] text-slate-500" title={c.suggestedAction}>
                            {c.suggestedAction}
                          </div>
                        </>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {ignoreTarget && (
        <Modal
          title={`Ignore contract ${ignoreTarget.contractNumber}`}
          onClose={() => setIgnoreTarget(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setIgnoreTarget(null)}>
                Cancel
              </button>
              <button type="submit" form="ignore-contract-form" className="btn btn-primary" disabled={!reason.trim()}>
                <EyeOff size={13} /> Ignore contract
              </button>
            </>
          }
        >
          <form id="ignore-contract-form" onSubmit={submitIgnore} className="space-y-3 text-xs">
            <div className="rounded-md border border-obsidian-600 bg-obsidian-850 px-3 py-2 text-slate-300">
              <div className="font-semibold text-slate-100">
                {ignoreTarget.manufacturer}
                {ignoreTarget.gpo ? ` · ${ignoreTarget.gpo}` : ''}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                {fmtInt(ignoreTarget.lineCount)} lines ({fmtInt(ignoreTarget.pricingLineCount)} px / {fmtInt(ignoreTarget.rosterLineCount)} rstr) &middot;{' '}
                {formatDate(ignoreTarget.effectiveDate)} to {formatDate(ignoreTarget.expirationDate)}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="panel-title">Quick reasons</span>
              <div className="flex flex-wrap gap-1.5">
                {IGNORE_PRESETS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setReason(p)}
                    className="rounded-md border border-obsidian-500 bg-obsidian-800 px-2 py-1 text-[11px] text-slate-300 transition hover:border-vx-500/60 hover:text-vx-300"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="panel-title">Why are we not loading this contract?</span>
              <textarea
                className="input min-h-[76px] resize-y"
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. We don't participate with this GPO, or products are not carried…"
              />
            </label>

            <p className="text-[11px] leading-relaxed text-slate-500">
              This contract will stay hidden on future 845 syncs. If new 845 lines arrive later it will be flagged as{' '}
              <b className="text-slate-400">changed</b> in the Ignored tab so you can recheck or <b className="text-slate-400">Reactivate</b> it anytime. If it
              is ever loaded into SAP, it clears automatically.
            </p>
          </form>
        </Modal>
      )}
    </section>
  )
}
