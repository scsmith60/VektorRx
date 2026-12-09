import { Fragment, useMemo, useState } from 'react'
import { ChevronRight, Search, X } from 'lucide-react'
import type { EmailItem, EmailMovement, EmailSummaryMetric } from '../types'
import { formatDateTime } from '../lib/dates'
import { matchesQuery } from '../lib/format'
import { Badge, EmptyState, Modal } from './ui'

const CATEGORY_LABELS: Record<EmailItem['category'], string> = {
  EDI_845_DROP: '845 drop',
  CONTRACT_AMENDMENT: 'Amendment',
  ROSTER_REQUEST: 'Roster request',
  PRICING_INQUIRY: 'Pricing inquiry',
  PORTAL_NOTICE: 'Portal notice',
}

function age(iso: string): { text: string; hours: number } {
  const hours = (Date.now() - new Date(iso).getTime()) / 3_600_000
  if (hours < 1) return { text: `${Math.max(1, Math.round(hours * 60))}m`, hours }
  if (hours < 48) return { text: `${Math.round(hours)}h`, hours }
  return { text: `${Math.round(hours / 24)}d`, hours }
}

/** received -> folder trail -> resolved, from the Graph delta movement history. */
function Timeline({ item, moves }: { item: EmailItem; moves: EmailMovement[] }) {
  const steps: { at: string; label: string; tone: 'slate' | 'cyan' | 'emerald' | 'amber' }[] = [
    { at: item.receivedAt, label: `Received in Inbox`, tone: 'slate' },
    ...moves.map((m) => ({
      at: m.movedAt,
      label: `Moved ${m.fromFolder ?? '?'} -> ${m.toFolder}`,
      tone: (m.toFolder === 'Archive' ? 'emerald' : 'cyan') as 'slate' | 'cyan' | 'emerald' | 'amber',
    })),
    ...(item.resolvedAt ? [{ at: item.resolvedAt, label: 'Resolved', tone: 'emerald' as const }] : []),
  ]
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-[11px]">
      {steps.map((s, i) => (
        <Fragment key={i}>
          {i > 0 && <ChevronRight size={11} className="text-slate-600" />}
          <span className="flex items-center gap-1.5">
            <Badge tone={s.tone}>{s.label}</Badge>
            <span className="text-slate-500">{formatDateTime(s.at)}</span>
          </span>
        </Fragment>
      ))}
    </div>
  )
}

export function EmailDrilldown({ email, movements, onClose }: { email: EmailSummaryMetric; movements: EmailMovement[]; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const byId = useMemo(() => {
    const m = new Map<string, EmailMovement[]>()
    for (const mv of movements) {
      const list = m.get(mv.messageId) ?? []
      list.push(mv)
      m.set(mv.messageId, list)
    }
    return m
  }, [movements])
  const items = useMemo(
    () =>
      email.openItems.filter((e) =>
        matchesQuery([e.subject, e.contractNumber, e.fromAddress, e.assignedTo, e.id, e.currentFolder], query),
      ),
    [email.openItems, query],
  )
  const stuckTotal = email.stuckByFolder.reduce((n, s) => n + s.count, 0)
  return (
    <Modal title={`Open inbox items (${items.length})`} onClose={onClose} wide>
      <div className="mb-3 flex flex-wrap gap-2 text-[11px]">
        {email.byCategory.map((c) => (
          <Badge key={c.category} tone="slate">
            {CATEGORY_LABELS[c.category]}: {c.resolved}/{c.received}
          </Badge>
        ))}
        {stuckTotal > 0 && (
          <Badge tone="rose">
            {stuckTotal} stuck outside Inbox ({email.stuckByFolder.map((s) => `${s.folder}: ${s.count}`).join(', ')})
          </Badge>
        )}
        {email.avgReceivedToArchivedHours !== null && (
          <Badge tone="cyan">
            avg received -&gt; left inbox: {email.avgReceivedToArchivedHours < 48 ? `${Math.round(email.avgReceivedToArchivedHours)}h` : `${Math.round(email.avgReceivedToArchivedHours / 24)}d`}
          </Badge>
        )}
        {email.resolvedUnarchived > 0 && <Badge tone="amber">{email.resolvedUnarchived} resolved, still in inbox</Badge>}
      </div>
      <div className="relative mb-2.5 w-full max-w-md">
        <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
        <input
          className="input !pl-8 !pr-7"
          placeholder="Search inbox items — subject, contract, sender…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), e.currentTarget.blur())}
          aria-label="Search inbox items"
        />
        {query && (
          <button className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-100" onClick={() => setQuery('')} aria-label="Clear search">
            <X size={13} />
          </button>
        )}
      </div>
      <div className="max-h-[55vh] overflow-auto rounded border border-obsidian-600">
        {items.length === 0 ? (
          <EmptyState title="Inbox is clear" hint="No open or in-progress emails match the current filters." />
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="th">Age</th>
                <th className="th">Subject</th>
                <th className="th">Type</th>
                <th className="th">Status</th>
                <th className="th">Folder</th>
                <th className="th">Assigned</th>
                <th className="th">Received</th>
              </tr>
            </thead>
            <tbody>
              {items.slice(0, 300).map((e) => {
                const a = age(e.receivedAt)
                const inFolder = e.lastFolderChangeAt ? age(e.lastFolderChangeAt) : a
                const moves = byId.get(e.id) ?? []
                const open = expanded === e.id
                return (
                  <Fragment key={e.id}>
                    <tr
                      className="cursor-pointer hover:bg-obsidian-700/50"
                      onClick={() => setExpanded(open ? null : e.id)}
                      title="Click for the folder timeline"
                    >
                      <td className="td">
                        <Badge tone={a.hours >= email.slaHours ? 'rose' : a.hours >= 4 ? 'amber' : 'slate'}>{a.text}</Badge>
                      </td>
                      <td className="td max-w-[320px] truncate" title={e.subject}>
                        {e.subject}
                      </td>
                      <td className="td text-slate-400">{CATEGORY_LABELS[e.category]}</td>
                      <td className="td">
                        <Badge tone={e.status === 'OPEN' ? 'amber' : 'cyan'}>{e.status.replace('_', ' ')}</Badge>
                      </td>
                      <td className="td">
                        <span className="flex items-center gap-1.5">
                          <Badge tone={e.currentFolder === 'Inbox' ? 'slate' : 'rose'}>{e.currentFolder}</Badge>
                          <span className="text-slate-500">{inFolder.text} in folder</span>
                        </span>
                      </td>
                      <td className="td text-slate-400">{e.assignedTo ?? 'Unassigned'}</td>
                      <td className="td text-slate-500">{formatDateTime(e.receivedAt)}</td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={7} className="border-b border-obsidian-700/70 bg-obsidian-850/60 px-2.5 py-1.5">
                          <Timeline item={e} moves={moves} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  )
}
