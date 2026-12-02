import { useMemo } from 'react'
import { Check, HelpCircle, PauseCircle } from 'lucide-react'
import type { StagingAction, StagingStatus, UnloadedContractRecord } from '../types'
import { contractHaystack, fmtInt, matchesQuery } from '../lib/format'
import { formatDate, formatDateTime, relativeTime } from '../lib/dates'
import { Badge, EmptyState, SectionHeader } from './ui'
import type { Tone } from './uiUtils'

const STATUS_TONE: Record<StagingStatus, Tone> = { NOT_STAGED: 'amber', STAGED: 'emerald', ON_HOLD: 'slate', INFO_REQUESTED: 'violet' }
const STATUS_LABEL: Record<StagingStatus, string> = { NOT_STAGED: 'Not staged', STAGED: 'Staged for load', ON_HOLD: 'On hold', INFO_REQUESTED: 'Info requested' }
const SOURCE_LABEL = { EDI_845: 'EDI 845', EMAIL: 'Email drop', PORTAL: 'GPO portal' } as const

interface Props {
  contracts: UnloadedContractRecord[]
  query: string
  canStage: boolean
  onStage: (contractNumber: string, action: StagingAction) => void
}

export function UnloadedContracts({ contracts, query, canStage, onStage }: Props) {
  const rows = useMemo(() => contracts.filter((c) => matchesQuery(contractHaystack(c), query)), [contracts, query])
  return (
    <section className="panel overflow-hidden">
      <SectionHeader
        title="Contracts Not Loaded"
        subtitle="Present in incoming 845 feeds (or email / portal drops) but missing or unposted in SAP"
        actions={<Badge tone="amber">{fmtInt(rows.reduce((n, c) => n + c.lineCount, 0))} lines pending</Badge>}
      />
      <div className="max-h-[62vh] overflow-auto">
        {rows.length === 0 ? (
          <EmptyState title="No unloaded contracts" hint="Every contract in the selected timeframe is posted to SAP." />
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
              {rows.map((c) => (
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
                    {c.stagedBy && (
                      <div className="mt-0.5 text-[10.5px] text-slate-500" title={formatDateTime(c.stagedAt)}>
                        {c.stagedBy} &middot; {relativeTime(c.stagedAt)}
                      </div>
                    )}
                  </td>
                  <td className="td">
                    <div className="flex items-center gap-1">
                      <button className="btn btn-primary !px-2 !py-1" disabled={!canStage || c.stagingStatus === 'STAGED'} onClick={() => onStage(c.contractNumber, 'STAGE_FOR_LOAD')} title={c.suggestedAction}>
                        <Check size={12} /> Stage
                      </button>
                      <button className="btn !px-2 !py-1" disabled={!canStage || c.stagingStatus === 'ON_HOLD'} onClick={() => onStage(c.contractNumber, 'HOLD')} title="Hold - do not load yet">
                        <PauseCircle size={12} />
                      </button>
                      <button className="btn !px-2 !py-1" disabled={!canStage || c.stagingStatus === 'INFO_REQUESTED'} onClick={() => onStage(c.contractNumber, 'REQUEST_INFO')} title="Request info from manufacturer / GPO">
                        <HelpCircle size={12} />
                      </button>
                    </div>
                    <div className="mt-1 max-w-[260px] truncate text-[10.5px] text-slate-500" title={c.suggestedAction}>
                      {c.suggestedAction}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}
