import { useEffect, useMemo, useState } from 'react'
import { BellOff, CalendarClock, Download, Loader2, RotateCcw, Search } from 'lucide-react'
import type { ExpiryBucket, ExpiryDetailRow, ExpiryKind, ExpirySummary, ExpiryWindow, QuietedExpiryContract } from '../types'
import { fmtInt, downloadCsv } from '../lib/format'
import { relativeTime } from '../lib/dates'
import { Badge, Modal } from './ui'
import { cx } from './uiUtils'
import { listExpiryDetails, listQuietedExpiryContracts, quietExpiryContract, unquietExpiryContract } from '../services/vektorRxApi'
import { useAuth } from '../auth/useAuth'

const TONE: Record<ExpiryBucket, { box: string; num: string; label: string }> = {
  [-30]: { box: 'border-red-500/60 bg-red-500/10', num: 'text-red-300', label: 'text-red-300' },
  30: { box: 'border-rose-500/40 bg-rose-500/5', num: 'text-rose-200', label: 'text-rose-300/80' },
  60: { box: 'border-amber-500/40 bg-amber-500/5', num: 'text-amber-200', label: 'text-amber-300/80' },
  90: { box: 'border-obsidian-600 bg-obsidian-850', num: 'text-slate-100', label: 'text-slate-500' },
}

const BAND_LABEL: Record<ExpiryBucket, string> = {
  [-30]: 'Expired (-1 to -30 days)',
  30: '0–30 days',
  60: '31–60 days',
  90: '61–90 days',
}

const BAND_TITLE: Record<ExpiryBucket, string> = {
  [-30]: 'Expired -1 to -30 days ago with no newer renewal band in SAP — click to review or quiet non-renewals',
  30: 'Expiring in the next 0–30 days — click to see which contracts / lines',
  60: 'Expiring in 31–60 days — this many MORE beyond the 0–30 band. Click to see which',
  90: 'Expiring in 61–90 days — this many MORE beyond the earlier bands. Click to see which',
}

const KIND_TITLE: Record<ExpiryKind, string> = {
  CONTRACTS: 'Unique contracts',
  TRADE_ORG: 'Trade orgs (7xxxxx)',
  PRICING: 'Price lines',
  ROSTER: 'Roster lines',
}

function daysLeft(endDate: string | null): number | null {
  if (!endDate) return null
  const t = new Date(new Date().toDateString()).getTime()
  const e = new Date(endDate.slice(0, 10)).getTime()
  if (!Number.isFinite(e)) return null
  return Math.round((e - t) / 86_400_000)
}

function Group({
  kind,
  title,
  hint,
  windows,
  unit = 'lines',
  showContracts = true,
  onSelect,
}: {
  kind: ExpiryKind
  title: string
  hint: string
  windows: ExpiryWindow[]
  unit?: string
  showContracts?: boolean
  onSelect: (kind: ExpiryKind, bucket: ExpiryBucket) => void
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-semibold text-slate-200">{title}</span>
        <span className="text-[10.5px] text-slate-500">{hint} · click a box to see which</span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {windows.map((w) => (
          <button
            key={w.days}
            type="button"
            onClick={() => onSelect(kind, w.days)}
            className={cx('rounded border px-2 py-1.5 text-left transition hover:ring-1 hover:ring-vx-400/50', TONE[w.days].box)}
            title={BAND_TITLE[w.days]}
          >
            <div className={cx('text-[10px] font-semibold uppercase tracking-wide', TONE[w.days].label)}>{BAND_LABEL[w.days]}</div>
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
          </button>
        ))}
      </div>
    </div>
  )
}

function DrillModal({ kind, bucket, onClose }: { kind: ExpiryKind; bucket: ExpiryBucket; onClose: () => void }) {
  const { user, permissions } = useAuth()
  const [rows, setRows] = useState<ExpiryDetailRow[] | null>(null)
  const [quieted, setQuieted] = useState<Map<string, QuietedExpiryContract>>(new Map())
  const [showQuieted, setShowQuieted] = useState(false)
  const [busyContract, setBusyContract] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([listExpiryDetails(kind, bucket), listQuietedExpiryContracts()])
      .then(([r, qList]) => {
        if (cancelled) return
        setRows(r)
        setQuieted(new Map(qList.map((item) => [item.contractNumber, item])))
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load expiry detail')
      })
    return () => {
      cancelled = true
    }
  }, [kind, bucket])

  const quietedCount = useMemo(
    () => (rows ?? []).filter((r) => r.contractNumber && quieted.has(r.contractNumber)).length,
    [rows, quieted],
  )

  const filtered = (rows ?? []).filter((r) => {
    const isQuieted = Boolean(r.contractNumber && quieted.has(r.contractNumber))
    if (isQuieted && !showQuieted) return false
    if (!q.trim()) return true
    const hay = `${r.contractNumber ?? ''} ${r.tradeOrg ?? ''} ${r.tradeOrgName ?? ''} ${r.customerAccount ?? ''} ${r.customerName ?? ''} ${r.ndc ?? ''} ${r.productNumber ?? ''} ${r.productDescription ?? ''} ${r.manufacturer ?? ''} ${r.gpoName ?? ''} ${r.agreementName ?? ''}`.toLowerCase()
    return hay.includes(q.trim().toLowerCase())
  })

  // Multi-select: quieting is per contract, so a picked row picks its contract (every row for that contract).
  const selectableContracts = [...new Set(filtered.map((r) => r.contractNumber).filter((c): c is string => Boolean(c) && !quieted.has(c as string)))]
  const allPicked = selectableContracts.length > 0 && selectableContracts.every((c) => picked.has(c))
  const togglePick = (c: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(c)) next.delete(c)
      else next.add(c)
      return next
    })
  const toggleAllPicked = () => setPicked(allPicked ? new Set() : new Set(selectableContracts))

  const handleBulkQuiet = async () => {
    if (!user || bulkBusy || picked.size === 0) return
    const contracts = [...picked]
    const reason = window.prompt(
      `Quiet ${contracts.length} contract${contracts.length === 1 ? '' : 's'} (will not be renewed)? Reason:`,
      'Not renewing',
    )
    if (reason === null) return
    setBulkBusy(true)
    setError(null)
    const failed: string[] = []
    for (const c of contracts) {
      try {
        const saved = await quietExpiryContract(c, reason, user)
        setQuieted((prev) => new Map(prev).set(saved.contractNumber, saved))
      } catch {
        failed.push(c)
      }
    }
    setPicked(new Set(failed))
    if (failed.length) setError(`${failed.length} contract(s) could not be quieted: ${failed.join(', ')}`)
    setBulkBusy(false)
  }

  const handleQuiet = async (contractNumber: string) => {
    if (!user || busyContract) return
    const reason = window.prompt(`Quiet contract ${contractNumber} (will not be renewed)? Reason:`, 'Not renewing')
    if (reason === null) return
    setBusyContract(contractNumber)
    try {
      const saved = await quietExpiryContract(contractNumber, reason, user)
      setQuieted((prev) => new Map(prev).set(saved.contractNumber, saved))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not quiet contract')
    } finally {
      setBusyContract(null)
    }
  }

  const handleUnquiet = async (contractNumber: string) => {
    if (busyContract) return
    setBusyContract(contractNumber)
    try {
      await unquietExpiryContract(contractNumber)
      setQuieted((prev) => {
        const next = new Map(prev)
        next.delete(contractNumber)
        return next
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not restore contract')
    } finally {
      setBusyContract(null)
    }
  }

  // Price lines have no trade org / customer; roster has no trade org / NDC; trade orgs have no customer / NDC.
  // Hide those always-empty columns instead of showing dashes.
  const showTradeOrg = kind === 'TRADE_ORG'
  const showCustomer = kind === 'ROSTER'
  const showNdc = kind === 'PRICING'
  const csvCols =
    kind === 'CONTRACTS'
      ? ['kind', 'bucket', 'contractNumber', 'agreementName', 'manufacturer', 'gpoName', 'endDate']
      : kind === 'PRICING'
        ? ['kind', 'bucket', 'contractNumber', 'ndc', 'productNumber', 'productDescription', 'manufacturer', 'gpoName', 'agreementName', 'endDate']
        : kind === 'ROSTER'
          ? ['kind', 'bucket', 'contractNumber', 'customerAccount', 'customerName', 'manufacturer', 'gpoName', 'agreementName', 'endDate']
          : ['kind', 'bucket', 'contractNumber', 'tradeOrg', 'tradeOrgName', 'manufacturer', 'gpoName', 'agreementName', 'endDate', 'contractEndDate']

  return (
    <Modal title={`${KIND_TITLE[kind]} — ${BAND_LABEL[bucket]}`} onClose={onClose} wide>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex-1 min-w-[220px]">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              className="input pl-8"
              placeholder="Filter contract, trade org, name, customer, NDC…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn"
            disabled={!filtered.length}
            onClick={() => downloadCsv(`vektorrx-expiring-${kind.toLowerCase()}-${bucket}.csv`, csvCols, filtered as unknown as Record<string, unknown>[])}
          >
            <Download size={13} /> CSV ({fmtInt(filtered.length)})
          </button>
          {permissions.canQuiet && picked.size > 0 && (
            <>
              <button type="button" className="btn border-amber-400/50 text-amber-200" disabled={bulkBusy} onClick={() => void handleBulkQuiet()}>
                {bulkBusy ? <Loader2 size={13} className="animate-spin" /> : <BellOff size={13} />} Quiet selected ({fmtInt(picked.size)} contract{picked.size === 1 ? '' : 's'})
              </button>
              <button type="button" className="btn" disabled={bulkBusy} onClick={() => setPicked(new Set())}>
                Clear selection
              </button>
            </>
          )}
          {quietedCount > 0 && (
            <button
              type="button"
              className={cx('btn', showQuieted && 'border-vx-400/50 text-vx-300')}
              onClick={() => setShowQuieted((v) => !v)}
            >
              <BellOff size={13} /> {showQuieted ? 'Hide' : 'Show'} quieted ({fmtInt(quietedCount)})
            </button>
          )}
          <span className="text-[11px] text-slate-500">
            {rows == null ? 'Loading…' : `${fmtInt(filtered.length)} of ${fmtInt(rows.length)} item${rows.length === 1 ? '' : 's'} shown`}
          </span>
        </div>

        {error && (
          <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {rows == null && !error && (
          <div className="flex items-center gap-2 py-8 text-sm text-slate-400">
            <Loader2 size={14} className="animate-spin" /> Loading expiring items from SAP…
          </div>
        )}

        {rows != null && filtered.length === 0 && !error && (
          <div className="py-8 text-center text-sm text-slate-500">
            {rows.length === 0 ? (
              <>
                No detail rows stored for this band yet. Run migration <span className="font-mono text-slate-400">0019_contract_expiry_details.sql</span> and let the agent refresh — the counts stay correct either way.
              </>
            ) : (
              'No rows match the filter.'
            )}
          </div>
        )}

        {filtered.length > 0 && (
          <div className="max-h-[50vh] overflow-auto rounded border border-obsidian-600">
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  {permissions.canQuiet && (
                    <th className="th w-8">
                      <input
                        type="checkbox"
                        className="accent-amber-400"
                        aria-label="Select all"
                        disabled={selectableContracts.length === 0 || bulkBusy}
                        checked={allPicked}
                        onChange={toggleAllPicked}
                      />
                    </th>
                  )}
                  <th className="th">Contract</th>
                  <th className="th">Agreement name</th>
                  <th className="th">Manufacturer</th>
                  <th className="th">GPO</th>
                  {showTradeOrg && <th className="th">Trade org</th>}
                  {showTradeOrg && <th className="th">Trade org name</th>}
                  {showCustomer && <th className="th">Customer</th>}
                  {showNdc && <th className="th">NDC / Product</th>}
                  <th className="th">{showTradeOrg ? 'Trade org ends' : 'Ends'}</th>
                  {showTradeOrg && <th className="th">Contract ends</th>}
                  <th className="th">{bucket === -30 ? 'Expired' : 'Days left'}</th>
                  {permissions.canQuiet && <th className="th text-right">Action</th>}
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, 500).map((r, i) => {
                  const left = daysLeft(r.endDate)
                  const quietInfo = r.contractNumber ? quieted.get(r.contractNumber) : undefined
                  return (
                    <tr key={i} className={cx('hover:bg-obsidian-700/50', quietInfo && 'opacity-60')}>
                      {permissions.canQuiet && (
                        <td className="td w-8">
                          {r.contractNumber && !quietInfo ? (
                            <input
                              type="checkbox"
                              className="accent-amber-400"
                              aria-label={`Select contract ${r.contractNumber}`}
                              disabled={bulkBusy}
                              checked={picked.has(r.contractNumber)}
                              onChange={() => togglePick(r.contractNumber!)}
                            />
                          ) : null}
                        </td>
                      )}
                      <td className="td font-mono text-slate-100">{r.contractNumber || '—'}</td>
                      <td className="td max-w-[220px]">
                        {r.agreementName ? <div className="truncate text-slate-200" title={r.agreementName}>{r.agreementName}</div> : <span className="text-slate-500">—</span>}
                      </td>
                      <td className="td max-w-[160px]">
                        {r.manufacturer ? <div className="truncate text-slate-200" title={r.manufacturer}>{r.manufacturer}</div> : <span className="text-slate-500">—</span>}
                      </td>
                      <td className="td max-w-[160px]">
                        {r.gpoName ? <div className="truncate text-slate-300" title={r.gpoName}>{r.gpoName}</div> : <span className="text-slate-500">—</span>}
                      </td>
                      {showTradeOrg && <td className="td font-mono text-slate-200">{r.tradeOrg || '—'}</td>}
                      {showTradeOrg && (
                        <td className="td max-w-[240px]">
                          {r.tradeOrgName ? <div className="truncate text-slate-200" title={r.tradeOrgName}>{r.tradeOrgName}</div> : <span className="text-slate-500">—</span>}
                        </td>
                      )}
                      {showCustomer && (
                        <td className="td max-w-[220px]">
                          {r.customerName ? <div className="truncate text-slate-200" title={r.customerName}>{r.customerName}</div> : null}
                          <div className="font-mono text-[10.5px] text-slate-500">{r.customerAccount || ''}</div>
                          {!r.customerName && !r.customerAccount && <span className="text-slate-500">—</span>}
                        </td>
                      )}
                      {showNdc && (
                        <td className="td max-w-[320px] min-w-[220px]">
                          {r.ndc ? <div className="font-mono text-slate-100">{r.ndc}</div> : null}
                          {(r.productNumber ?? '').replace(/^0+(?=.)/, '') ? (
                            <div className="font-mono text-[10.5px] text-slate-400">{(r.productNumber ?? '').replace(/^0+(?=.)/, '')}</div>
                          ) : null}
                          <div className="truncate text-[11px] text-slate-200" title={r.productDescription ?? ''}>{r.productDescription !== r.productNumber ? (r.productDescription ?? '') : ''}</div>
                          {!r.ndc && !r.productNumber && !r.productDescription && <span className="text-slate-500">—</span>}
                        </td>
                      )}
                      <td className="td font-mono text-slate-300">{r.endDate || '—'}</td>
                      {showTradeOrg && <td className="td font-mono text-slate-300">{r.contractEndDate || '—'}</td>}
                      <td className="td">
                        {left == null ? (
                          <span className="text-slate-500">—</span>
                        ) : left < 0 ? (
                          <Badge tone="rose">{Math.abs(left)}d ago</Badge>
                        ) : (
                          <Badge tone={left <= 30 ? 'rose' : left <= 60 ? 'amber' : 'slate'}>{left}d</Badge>
                        )}
                      </td>
                      {permissions.canQuiet && (
                        <td className="td text-right">
                          {r.contractNumber ? (
                            quietInfo ? (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 rounded border border-obsidian-500 px-1.5 py-0.5 text-[10.5px] text-slate-300 hover:border-vx-400/50 hover:text-vx-300"
                                disabled={busyContract === r.contractNumber}
                                title={`Quieted by ${quietInfo.quietedBy}: ${quietInfo.reason}`}
                                onClick={() => void handleUnquiet(r.contractNumber!)}
                              >
                                <RotateCcw size={11} /> Restore
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 rounded border border-obsidian-600 px-1.5 py-0.5 text-[10.5px] text-slate-400 hover:border-amber-400/50 hover:text-amber-200"
                                disabled={busyContract === r.contractNumber}
                                title="Quiet this contract (not renewing)"
                                onClick={() => void handleQuiet(r.contractNumber!)}
                              >
                                <BellOff size={11} /> Quiet
                              </button>
                            )
                          ) : null}
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {filtered.length > 500 && (
          <p className="text-[10.5px] text-slate-500">Showing first 500 of {fmtInt(filtered.length)} — download CSV for the full list.</p>
        )}
      </div>
    </Modal>
  )
}

/** Overview tile: SAP / Vistex chargeback agreements about to expire (unique contracts, 7xxxxx trade orgs, price lines, roster lines). */
export function ExpiringTile({ expiry }: { expiry?: ExpirySummary }) {
  const [drill, setDrill] = useState<{ kind: ExpiryKind; bucket: ExpiryBucket } | null>(null)
  return (
    <section className="panel flex flex-col gap-3 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="panel-title flex items-center gap-2">
          <span className="text-vx-400">
            <CalendarClock size={14} />
          </span>
          Expiring in the next 0–30 / 31–60 / 61–90 days
        </span>
        {expiry?.updatedAt && (
          <Badge tone="slate" title="When the agent last counted these in SAP">
            counted {relativeTime(expiry.updatedAt)}
          </Badge>
        )}
      </div>
      {expiry ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {expiry.contracts && (
            <Group kind="CONTRACTS" title="Unique contracts" hint="physical ControlNumber end date" windows={expiry.contracts} unit="contracts" showContracts={false} onSelect={(k, b) => setDrill({ kind: k, bucket: b })} />
          )}
          {expiry.tradeOrgs && (
            <Group kind="TRADE_ORG" title="Trade orgs (7xxxxx)" hint="unique TradeOrg · TradOrgValidTo" windows={expiry.tradeOrgs} unit="trade orgs" onSelect={(k, b) => setDrill({ kind: k, bucket: b })} />
          )}
          <Group kind="PRICING" title="Price lines" hint="contract x product" windows={expiry.pricing} onSelect={(k, b) => setDrill({ kind: k, bucket: b })} />
          <Group kind="ROSTER" title="Roster lines" hint="contract x customer" windows={expiry.roster} onSelect={(k, b) => setDrill({ kind: k, bucket: b })} />
        </div>
      ) : (
        <p className="text-[11px] leading-relaxed text-slate-500">
          Not counted yet. Run <span className="font-mono text-slate-400">0010_contract_expiry_summary.sql</span> in the Supabase SQL Editor and update the agent - the first refresh fills this in.
        </p>
      )}
      <p className="text-[10.5px] leading-relaxed text-slate-500">
        Counted in SAP / Vistex (all chargeback agreements, not only flagged lines). Expired (-1 to -30 days) shows items that ended in the last 30 days with no newer renewal band loaded; quiet a contract inside the modal if it is not renewing. Click any box to see details.
      </p>
      {drill && <DrillModal kind={drill.kind} bucket={drill.bucket} onClose={() => setDrill(null)} />}
    </section>
  )
}
