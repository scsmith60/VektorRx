import { Plus, Trash2 } from 'lucide-react'
import type { QuietRule } from '../types'
import { describeRule } from '../lib/quiet'
import { formatDate } from '../lib/dates'
import { Badge, EmptyState, SectionHeader } from './ui'

interface Props {
  rules: QuietRule[]
  canManage: boolean
  onNew: () => void
  onToggle: (id: string, enabled: boolean) => void
  onDelete: (rule: QuietRule) => void
}

export function QuietRulesPanel({ rules, canManage, onNew, onToggle, onDelete }: Props) {
  return (
    <div>
      <SectionHeader
        title="Quiet rules / patterns"
        subtitle="Matching 845 exception lines are auto-quieted on arrival so recurring non-actionable noise never hits the queue"
        actions={
          <button className="btn btn-primary" onClick={onNew} disabled={!canManage} title={canManage ? '' : 'Managers and admins can create quiet rules'}>
            <Plus size={13} /> New rule
          </button>
        }
      />
      {rules.length === 0 ? (
        <EmptyState title="No quiet rules yet" hint="Quiet a line and tick “also auto-quiet future lines”, or create a rule here." />
      ) : (
        <div className="overflow-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="th">Enabled</th>
                <th className="th">Rule</th>
                <th className="th">Matches</th>
                <th className="th">Quiet reason</th>
                <th className="th">Duration</th>
                <th className="th text-right">Lines quieted</th>
                <th className="th">Created</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id} className="hover:bg-obsidian-700/50">
                  <td className="td">
                    <button
                      role="switch"
                      aria-checked={r.enabled}
                      aria-label={`${r.enabled ? 'Disable' : 'Enable'} ${r.name}`}
                      disabled={!canManage}
                      onClick={() => onToggle(r.id, !r.enabled)}
                      className={`relative h-4 w-8 rounded-full transition disabled:opacity-40 ${r.enabled ? 'bg-vx-500' : 'bg-obsidian-500'}`}
                    >
                      <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${r.enabled ? 'left-4' : 'left-0.5'}`} />
                    </button>
                  </td>
                  <td className="td font-medium text-slate-100">{r.name}</td>
                  <td className="td font-mono text-[11px] text-vx-300">{describeRule(r)}</td>
                  <td className="td text-slate-300">{r.reason}</td>
                  <td className="td text-slate-400">{r.expiresInDays ? `${r.expiresInDays}d` : 'Until restored'}</td>
                  <td className="td text-right">
                    <Badge tone={r.matchCount ? 'cyan' : 'slate'}>{r.matchCount}</Badge>
                  </td>
                  <td className="td text-slate-500">
                    {r.createdBy} &middot; {formatDate(r.createdAt)}
                  </td>
                  <td className="td">
                    <button className="btn btn-ghost btn-danger !p-1.5" disabled={!canManage} onClick={() => onDelete(r)} aria-label={`Delete ${r.name}`} title="Delete rule (lines it quieted return to the active queue)">
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
