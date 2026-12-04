import { CalendarClock } from 'lucide-react'
import type { ExpirySummary, ExpiryWindow } from '../types'
import { fmtInt } from '../lib/format'
import { relativeTime } from '../lib/dates'
import { Badge } from './ui'
import { cx } from './uiUtils'

const TONE: Record<ExpiryWindow['days'], { box: string; num: string; label: string }> = {
  30: { box: 'border-rose-500/40 bg-rose-500/5', num: 'text-rose-200', label: 'text-rose-300/80' },
  60: { box: 'border-amber-500/40 bg-amber-500/5', num: 'text-amber-200', label: 'text-amber-300/80' },
  90: { box: 'border-obsidian-600 bg-obsidian-850', num: 'text-slate-100', label: 'text-slate-500' },
}

function Group({
  title,
  hint,
  windows,
  unit = 'lines',
  showContracts = true,
}: {
  title: string
  hint: string
  windows: ExpiryWindow[]
  unit?: string
  showContracts?: boolean
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-semibold text-slate-200">{title}</span>
        <span className="text-[10.5px] text-slate-500">{hint}</span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {windows.map((w) => (
          <div key={w.days} className={cx('rounded border px-2 py-1.5', TONE[w.days].box)} title={`Ending within the next ${w.days} days (includes the shorter windows)`}>
            <div className={cx('text-[10px] font-semibold uppercase tracking-wide', TONE[w.days].label)}>{w.days} days</div>
            <div className={cx('font-mono text-lg font-semibold leading-tight', TONE[w.days].num)}>{fmtInt(showContracts ? w.lines : w.contracts)}</div>
            <div className="text-[10.5px] text-slate-500">
              {showContracts ? (
                <>
                  {unit} · <span className="font-mono text-slate-300">{fmtInt(w.contracts)}</span> contract{w.contracts === 1 ? '' : 's'}
                </>
              ) : (
                <>unique {unit}</>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Overview tile: SAP / Vistex chargeback agreements about to expire (unique contracts, 7xxxxx trade orgs, price lines, roster lines). */
export function ExpiringTile({ expiry }: { expiry?: ExpirySummary }) {
  return (
    <section className="panel flex flex-col gap-3 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="panel-title flex items-center gap-2">
          <span className="text-vx-400">
            <CalendarClock size={14} />
          </span>
          Expiring in the next 30 / 60 / 90 days
        </span>
        {expiry?.updatedAt && (
          <Badge tone="slate" title="When the agent last counted these in SAP">
            counted {relativeTime(expiry.updatedAt)}
          </Badge>
        )}
      </div>
      {expiry ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {expiry.contracts && <Group title="Unique contracts" hint="physical ControlNumber end date" windows={expiry.contracts} unit="contracts" showContracts={false} />}
          {expiry.tradeOrgs && <Group title="Trade orgs (7xxxxx)" hint="unique TradeOrg · TradOrgValidTo" windows={expiry.tradeOrgs} unit="trade orgs" />}
          <Group title="Price lines" hint="contract x product" windows={expiry.pricing} />
          <Group title="Roster lines" hint="contract x customer" windows={expiry.roster} />
        </div>
      ) : (
        <p className="text-[11px] leading-relaxed text-slate-500">
          Not counted yet. Run <span className="font-mono text-slate-400">0010_contract_expiry_summary.sql</span> in the Supabase SQL Editor and update the agent - the first refresh fills this in.
        </p>
      )}
      <p className="text-[10.5px] leading-relaxed text-slate-500">
        Counted in SAP / Vistex (all chargeback agreements, not only flagged lines). Each window includes the shorter ones; already-expired lines are not counted.
      </p>
    </section>
  )
}
