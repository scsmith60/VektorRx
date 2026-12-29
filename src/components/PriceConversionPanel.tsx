import { useEffect, useState, type FormEvent } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import type { PriceConversionRule } from '../types'
import { useAuth } from '../auth/useAuth'
import { formatDate } from '../lib/dates'
import { normalizePriceConversion, priceConversionError, priceConversionScope } from '../lib/priceConversion'
import {
  deletePriceConversionRule,
  listPriceConversionRules,
  savePriceConversionRule,
  setPriceConversionRuleEnabled,
} from '../services/vektorRxApi'
import { Badge, EmptyState, Modal, SectionHeader } from './ui'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

const sortRules = (rules: PriceConversionRule[]) =>
  [...rules].sort((a, b) => a.productName.localeCompare(b.productName) || a.createdAt.localeCompare(b.createdAt))

function RuleStatus({ rule }: { rule: PriceConversionRule }) {
  if (!rule.enabled) return <Badge tone="slate">Off</Badge>
  if (!rule.recheckedAt) return <Badge tone="amber" title="The next sync applies this rule and rechecks open lines">Pending next sync</Badge>
  const note = rule.recheckNote ?? 'Applied'
  const problem = /^(No SAP product|Not applied)/.test(note)
  return (
    <Badge tone={problem ? 'rose' : 'emerald'} title={`Checked ${formatDate(rule.recheckedAt)}`}>
      {note}
    </Badge>
  )
}

function RuleDialog({ editing, onSaved, onClose }: { editing: PriceConversionRule | null; onSaved: (r: PriceConversionRule) => void; onClose: () => void }) {
  const { user } = useAuth()
  const [productName, setProductName] = useState(editing?.productName ?? '')
  const [strengthUnit, setStrengthUnit] = useState(editing?.strengthUnit ?? 'IU')
  const [contractNumber, setContractNumber] = useState(editing?.contractNumber ?? '')
  const [tolerance, setTolerance] = useState((editing?.tolerance ?? 0).toFixed(2))
  const [note, setNote] = useState(editing?.note ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const draft = normalizePriceConversion({
    productName,
    strengthUnit,
    contractNumber,
    tolerance: tolerance.trim() === '' ? Number.NaN : Number(tolerance),
    note,
  })
  const problem = priceConversionError(draft)
  const shownError = error ?? (productName.trim() ? problem : null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (problem || saving || !user) return
    setSaving(true)
    setError(null)
    try {
      onSaved(await savePriceConversionRule(draft, user, editing?.id))
    } catch (err) {
      setError(message(err))
      setSaving(false)
    }
  }

  return (
    <Modal
      title={editing ? 'Edit price conversion rule' : 'New price conversion rule'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="price-conversion-form" className="btn btn-primary" disabled={!!problem || saving}>
            {editing ? 'Save rule' : 'Add rule'}
          </button>
        </>
      }
    >
      <form id="price-conversion-form" className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)} onChange={() => setError(null)}>
        <label className="block space-y-1 sm:col-span-2">
          <span className="panel-title">Product name</span>
          <input className="input" value={productName} onChange={(e) => setProductName(e.target.value)} placeholder="e.g. BENEFIX" maxLength={40} required />
          <span className="block text-[11px] text-slate-500">Covers every strength whose SAP description has this name. BENEFIX also covers BENEFIX-RT.</span>
        </label>
        <label className="block space-y-1">
          <span className="panel-title">Strength unit</span>
          <input className="input" value={strengthUnit} onChange={(e) => setStrengthUnit(e.target.value)} placeholder="IU" maxLength={10} required />
        </label>
        <label className="block space-y-1">
          <span className="panel-title">Contract # (optional)</span>
          <input className="input" value={contractNumber} onChange={(e) => setContractNumber(e.target.value)} placeholder="All contracts" maxLength={40} />
        </label>
        <label className="block space-y-1">
          <span className="panel-title">Tolerance ($)</span>
          <input className="input" type="number" min="0" max="100" step="0.01" value={tolerance} onChange={(e) => setTolerance(e.target.value)} required />
          <span className="block text-[11px] text-slate-500">0.00 flags any difference of a cent or more.</span>
        </label>
        <label className="block space-y-1 sm:col-span-1">
          <span className="panel-title">Note (optional)</span>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why this product converts" maxLength={200} />
        </label>
        {shownError ? (
          <p role="alert" className="text-xs text-rose-300 sm:col-span-2">
            {shownError}
          </p>
        ) : (
          !problem && (
            <p className="rounded-md border border-obsidian-600 bg-obsidian-850 p-2.5 text-xs text-slate-300 sm:col-span-2">
              For <b className="text-slate-100">{priceConversionScope(draft)}</b>, the EDI price is divided by the number before{' '}
              <b className="text-slate-100">{draft.strengthUnit}</b> in the description and rounded to cents. The next sync applies it and rechecks open lines.
            </p>
          )
        )}
      </form>
    </Modal>
  )
}

export function PriceConversionPanel({ canManage }: { canManage: boolean }) {
  // undefined = loading, null = table not installed
  const [rules, setRules] = useState<PriceConversionRule[] | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ editing: PriceConversionRule | null } | null>(null)
  const [toDelete, setToDelete] = useState<PriceConversionRule | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    listPriceConversionRules().then(
      (r) => live && setRules(r),
      (e) => live && setError(message(e)),
    )
    return () => {
      live = false
    }
  }, [])

  const put = (rule: PriceConversionRule) => setRules((rs) => sortRules([...(rs ?? []).filter((r) => r.id !== rule.id), rule]))

  const run = async (id: string, action: () => Promise<void>) => {
    setBusyId(id)
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="border-t border-obsidian-600/70">
      <SectionHeader
        title="Price conversion rules"
        subtitle="For products that send a package price on the 845 while SAP holds a per-unit price. Date checks stay the same."
        actions={
          <button
            className="btn btn-primary"
            onClick={() => setDialog({ editing: null })}
            disabled={!canManage || !rules}
            title={canManage ? '' : 'Managers and admins can create price conversion rules'}
          >
            <Plus size={13} /> New conversion
          </button>
        }
      />
      {error && (
        <p role="alert" className="px-4 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}
      {rules === undefined ? (
        !error && <EmptyState title="Loading price conversion rules…" />
      ) : rules === null ? (
        <EmptyState title="Price conversion rules are not set up" hint="Run migration 0082_price_conversion_rules.sql in the Supabase SQL Editor." />
      ) : rules.length === 0 ? (
        <EmptyState title="No price conversion rules yet" hint="Add one when the EDI price has to be divided by the product strength to compare with SAP." />
      ) : (
        <div className="overflow-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="th">Enabled</th>
                <th className="th">Product</th>
                <th className="th">Contract</th>
                <th className="th">Conversion</th>
                <th className="th">Tolerance</th>
                <th className="th">Status</th>
                <th className="th">Created</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => {
                const scope = priceConversionScope(r)
                const locked = !canManage || busyId === r.id
                return (
                  <tr key={r.id} className="hover:bg-obsidian-700/50">
                    <td className="td">
                      <button
                        role="switch"
                        aria-checked={r.enabled}
                        aria-label={`${r.enabled ? 'Disable' : 'Enable'} ${scope}`}
                        disabled={locked}
                        onClick={() => void run(r.id, async () => put(await setPriceConversionRuleEnabled(r.id, !r.enabled)))}
                        className={`relative h-4 w-8 rounded-full transition disabled:opacity-40 ${r.enabled ? 'bg-vx-500' : 'bg-obsidian-500'}`}
                      >
                        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${r.enabled ? 'left-4' : 'left-0.5'}`} />
                      </button>
                    </td>
                    <td className="td">
                      <div className="font-medium text-slate-100">{r.productName}</div>
                      {r.note && <div className="whitespace-normal text-[11px] text-slate-500">{r.note}</div>}
                    </td>
                    <td className="td text-slate-300">{r.contractNumber ? <span className="font-mono">{r.contractNumber}</span> : 'All contracts'}</td>
                    <td className="td text-vx-300">EDI price ÷ {r.strengthUnit} strength</td>
                    <td className="td text-slate-300">{r.tolerance ? `$${r.tolerance.toFixed(2)}` : 'Exact to the cent'}</td>
                    <td className="td">
                      <RuleStatus rule={r} />
                    </td>
                    <td className="td text-slate-500">
                      {r.createdBy} &middot; {formatDate(r.createdAt)}
                    </td>
                    <td className="td whitespace-nowrap">
                      <button className="btn btn-ghost !p-1.5" disabled={locked} onClick={() => setDialog({ editing: r })} aria-label={`Edit ${scope}`} title="Edit rule">
                        <Pencil size={13} />
                      </button>
                      <button className="btn btn-ghost btn-danger !p-1.5" disabled={locked} onClick={() => setToDelete(r)} aria-label={`Delete ${scope}`} title="Delete rule">
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {dialog && (
        <RuleDialog
          editing={dialog.editing}
          onClose={() => setDialog(null)}
          onSaved={(r) => {
            setError(null)
            put(r)
            setDialog(null)
          }}
        />
      )}
      {toDelete && (
        <Modal
          title="Delete price conversion rule?"
          onClose={() => setToDelete(null)}
          footer={
            <>
              <button className="btn" onClick={() => setToDelete(null)}>
                Cancel
              </button>
              <button
                className="btn btn-danger"
                onClick={() => {
                  const id = toDelete.id
                  setToDelete(null)
                  void run(id, async () => {
                    await deletePriceConversionRule(id)
                    setRules((rs) => (rs ?? []).filter((r) => r.id !== id))
                  })
                }}
              >
                Delete rule
              </button>
            </>
          }
        >
          <p className="text-xs text-slate-300">
            <b className="text-slate-100">{priceConversionScope(toDelete)}</b> will go back to comparing the EDI price as sent. Lines inside the sync window that
            this rule cleared will be flagged again.
          </p>
        </Modal>
      )}
    </div>
  )
}
