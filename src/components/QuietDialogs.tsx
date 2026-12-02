import { useMemo, useState, type FormEvent } from 'react'
import type { Edi845ExceptionLine, ExceptionCategory, ExceptionCode, QuietDraft, QuietRule, QuietRuleDraft } from '../types'
import { CATEGORY_LABELS, EXCEPTION_CODES, EXCEPTION_CODE_LIST, QUICK_QUIET_REASONS } from '../lib/labels'
import { describeRule, ruleMatches } from '../lib/quiet'
import { Badge, Modal } from './ui'
import { cx } from './uiUtils'

const EXPIRY_OPTIONS = [
  { value: 0, label: 'Until restored (no expiry)' },
  { value: 1, label: '24 hours' },
  { value: 7, label: '7 days' },
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
] as const

function ReasonPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {QUICK_QUIET_REASONS.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => onChange(r)}
            className={cx(
              'rounded-md border px-2 py-1 text-[11px] transition',
              value === r ? 'border-vx-500 bg-vx-500/20 text-vx-300' : 'border-obsidian-500 bg-obsidian-700 text-slate-300 hover:border-vx-500/50 hover:text-slate-100',
            )}
          >
            {r}
          </button>
        ))}
      </div>
      <input className="input" placeholder="…or type a custom reason (required)" value={value} onChange={(e) => onChange(e.target.value)} maxLength={200} required aria-label="Quiet reason" />
    </div>
  )
}

export function QuietDialog({
  lines,
  canManageRules,
  onConfirm,
  onClose,
}: {
  lines: Edi845ExceptionLine[]
  canManageRules: boolean
  onConfirm: (draft: QuietDraft, rule?: QuietRuleDraft) => void
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [days, setDays] = useState<number>(0)
  const [asRule, setAsRule] = useState(false)

  const codes = useMemo(() => [...new Set(lines.map((l) => l.reasonCode))], [lines])
  const mfrs = useMemo(() => [...new Set(lines.map((l) => l.manufacturer))], [lines])
  const ruleEligible = canManageRules && codes.length === 1

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!reason.trim()) return
    const expiresAt = days ? new Date(Date.now() + days * 86_400_000).toISOString() : undefined
    const rule: QuietRuleDraft | undefined =
      asRule && ruleEligible
        ? {
            name: `Auto-quiet ${codes[0]}${mfrs.length === 1 ? ` - ${mfrs[0]}` : ''}`,
            reasonCode: codes[0],
            manufacturer: mfrs.length === 1 ? mfrs[0] : undefined,
            reason: reason.trim(),
            expiresInDays: days || undefined,
          }
        : undefined
    onConfirm({ reason: reason.trim(), expiresAt }, rule)
  }

  return (
    <Modal
      title={`Quiet ${lines.length} exception line${lines.length === 1 ? '' : 's'}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="quiet-form" className="btn btn-primary" disabled={!reason.trim()}>
            Quiet {lines.length} line{lines.length === 1 ? '' : 's'}
          </button>
        </>
      }
    >
      <form id="quiet-form" onSubmit={submit} className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {codes.slice(0, 4).map((c) => (
            <Badge key={c} tone="slate">
              {EXCEPTION_CODES[c].label}
            </Badge>
          ))}
          {codes.length > 4 && <Badge tone="slate">+{codes.length - 4} more</Badge>}
        </div>
        <div className="space-y-1.5">
          <div className="panel-title">Reason (required)</div>
          <ReasonPicker value={reason} onChange={setReason} />
        </div>
        <label className="block space-y-1.5">
          <span className="panel-title">Quiet duration</span>
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {EXPIRY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <span className="block text-[11px] text-slate-500">When a timed quiet lapses, the line returns to the active queue automatically.</span>
        </label>
        {ruleEligible && (
          <label className="flex cursor-pointer items-start gap-2 rounded-md border border-obsidian-600 bg-obsidian-850 p-2.5 text-xs text-slate-300">
            <input type="checkbox" className="mt-0.5 accent-cyan-400" checked={asRule} onChange={(e) => setAsRule(e.target.checked)} />
            <span>
              Also auto-quiet <b className="text-slate-100">future</b> <span className="font-mono">{codes[0]}</span> lines
              {mfrs.length === 1 && (
                <>
                  {' '}
                  from <b className="text-slate-100">{mfrs[0]}</b>
                </>
              )}{' '}
              with this reason (creates a quiet rule).
            </span>
          </label>
        )}
        <div className="text-[11px] text-slate-500">Your name and the timestamp are recorded in the audit trail. Quieted lines can be restored at any time from the Quieted Lines view.</div>
      </form>
    </Modal>
  )
}

export function RuleDialog({
  initial,
  exceptions,
  manufacturers,
  onSave,
  onClose,
}: {
  initial?: Partial<QuietRuleDraft>
  exceptions: Edi845ExceptionLine[]
  manufacturers: string[]
  onSave: (draft: QuietRuleDraft) => void
  onClose: () => void
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [category, setCategory] = useState<ExceptionCategory | ''>(initial?.category ?? '')
  const [reasonCode, setReasonCode] = useState<ExceptionCode | ''>(initial?.reasonCode ?? '')
  const [manufacturer, setManufacturer] = useState(initial?.manufacturer ?? '')
  const [ndc, setNdc] = useState(initial?.ndc ?? '')
  const [reason, setReason] = useState(initial?.reason ?? '')
  const [days, setDays] = useState<number>(initial?.expiresInDays ?? 0)

  const codeOptions = EXCEPTION_CODE_LIST.filter((c) => !category || EXCEPTION_CODES[c].category === category)
  const draft: QuietRuleDraft = {
    name,
    category: category || undefined,
    reasonCode: reasonCode || undefined,
    manufacturer: manufacturer.trim() || undefined,
    ndc: ndc.trim() || undefined,
    reason,
    expiresInDays: days || undefined,
  }
  const hasCriteria = Boolean(draft.category || draft.reasonCode || draft.manufacturer || draft.ndc)
  const preview = useMemo(() => {
    if (!hasCriteria) return 0
    const probe: QuietRule = { id: 'probe', enabled: true, createdBy: '', createdAt: '', matchCount: 0, ...draft }
    return exceptions.filter((l) => !l.isQuieted && ruleMatches(probe, l)).length
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exceptions, hasCriteria, category, reasonCode, manufacturer, ndc])

  const valid = name.trim() && reason.trim() && hasCriteria

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (valid) onSave(draft)
  }

  return (
    <Modal
      title="New quiet rule"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="rule-form" className="btn btn-primary" disabled={!valid}>
            Create rule &amp; quiet {preview} matching line{preview === 1 ? '' : 's'}
          </button>
        </>
      }
    >
      <form id="rule-form" onSubmit={submit} className="grid gap-4 md:grid-cols-2">
        <label className="space-y-1 md:col-span-2">
          <span className="panel-title">Rule name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Pfizer future-dated 845 lines" maxLength={80} required />
        </label>
        <label className="space-y-1">
          <span className="panel-title">845 queue</span>
          <select
            className="input"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value as ExceptionCategory | '')
              setReasonCode('')
            }}
          >
            <option value="">Any queue</option>
            {(Object.keys(CATEGORY_LABELS) as ExceptionCategory[]).map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="panel-title">Exception code</span>
          <select className="input" value={reasonCode} onChange={(e) => setReasonCode(e.target.value as ExceptionCode | '')}>
            <option value="">Any code</option>
            {codeOptions.map((c) => (
              <option key={c} value={c}>
                {c} - {EXCEPTION_CODES[c].label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="panel-title">Manufacturer</span>
          <input className="input" list="rule-mfrs" value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} placeholder="Any manufacturer" />
          <datalist id="rule-mfrs">
            {manufacturers.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        <label className="space-y-1">
          <span className="panel-title">NDC (pricing lines)</span>
          <input className="input font-mono" value={ndc} onChange={(e) => setNdc(e.target.value)} placeholder="Any NDC, e.g. 00074-0554-02" />
        </label>
        <div className="space-y-1.5 md:col-span-2">
          <div className="panel-title">Quiet reason (required)</div>
          <ReasonPicker value={reason} onChange={setReason} />
        </div>
        <label className="space-y-1">
          <span className="panel-title">Quiet duration per line</span>
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {EXPIRY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-end text-[11px] text-slate-500">
          {hasCriteria ? (
            <span>
              Matches: <span className="font-mono text-slate-300">{describeRule(draft)}</span> &middot; <b className="text-vx-300">{preview}</b> active line{preview === 1 ? '' : 's'} right now
            </span>
          ) : (
            <span className="text-amber-300">Pick at least one match criterion.</span>
          )}
        </div>
      </form>
    </Modal>
  )
}
