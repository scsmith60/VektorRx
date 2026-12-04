import { useMemo, useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { Edi845ExceptionLine, QuietDraft, QuietRule, QuietRuleCondition, QuietRuleDraft, RuleField, RuleOp } from '../types'
import { EXCEPTION_CODES, EXCEPTION_CODE_LIST, QUICK_QUIET_REASONS } from '../lib/labels'
import { deriveConditions, describeRule, RULE_FIELDS, ruleMatches, opsForField } from '../lib/quiet'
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
  const [conditions, setConditions] = useState<QuietRuleCondition[]>(() => {
    const seeded = deriveConditions({ ...(initial ?? {}), name: '', reason: '' } as QuietRuleDraft)
    return seeded.length ? seeded : [{ field: 'contract_number', op: 'contains', value: '' }]
  })
  const [reason, setReason] = useState(initial?.reason ?? '')
  const [days, setDays] = useState<number>(initial?.expiresInDays ?? 0)

  const setCondition = (i: number, patch: Partial<QuietRuleCondition>) =>
    setConditions((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  const addCondition = () => setConditions((cs) => [...cs, { field: 'manufacturer', op: 'eq', value: '' }])
  const removeCondition = (i: number) => setConditions((cs) => cs.filter((_, j) => j !== i))

  const draft: QuietRuleDraft = {
    name,
    conditions,
    reason,
    expiresInDays: days || undefined,
  }
  const incomplete = conditions.some((c) => {
    const op = opsForField(c.field).find((o) => o.op === c.op)
    return !c.field || !c.op || (op?.needsValue && !(c.value ?? '').trim())
  })
  const hasCriteria = conditions.length > 0 && !incomplete
  const preview = useMemo(() => {
    if (!hasCriteria) return 0
    const probe: QuietRule = { id: 'probe', enabled: true, createdBy: '', createdAt: '', matchCount: 0, ...draft }
    return exceptions.filter((l) => !l.isQuieted && ruleMatches(probe, l)).length
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exceptions, hasCriteria, conditions])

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
        <div className="space-y-1.5 md:col-span-2">
          <div className="flex items-center justify-between">
            <span className="panel-title">Match conditions (all must match)</span>
            <button type="button" className="btn !py-1" onClick={addCondition}>
              <Plus size={12} /> Add condition
            </button>
          </div>
          <div className="space-y-1.5">
            {conditions.map((c, i) => {
              const meta = RULE_FIELDS.find((f) => f.field === c.field)
              const ops = opsForField(c.field)
              const currentOp = ops.find((o) => o.op === c.op) ?? ops[0]
              const datalist =
                c.field === 'reason_code'
                  ? EXCEPTION_CODE_LIST
                  : meta?.values
                    ? meta.values
                    : c.field === 'manufacturer'
                      ? manufacturers
                      : undefined
              return (
                <div key={i} className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto]">
                  <select
                    className="input"
                    value={c.field}
                    onChange={(e) => {
                      const f = e.target.value as RuleField
                      setCondition(i, { field: f, op: opsForField(f)[0].op, value: '' })
                    }}
                    aria-label={`Condition ${i + 1} field`}
                  >
                    {RULE_FIELDS.map((f) => (
                      <option key={f.field} value={f.field}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                  <select
                    className="input"
                    value={c.op}
                    onChange={(e) => setCondition(i, { op: e.target.value as RuleOp })}
                    aria-label={`Condition ${i + 1} operator`}
                  >
                    {ops.map((o) => (
                      <option key={o.op} value={o.op}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <input
                    className="input"
                    list={datalist ? `rule-val-${i}` : undefined}
                    value={c.value ?? ''}
                    disabled={!currentOp.needsValue}
                    onChange={(e) => setCondition(i, { value: e.target.value })}
                    placeholder={currentOp.needsValue ? 'Value, e.g. Cardinal' : '—'}
                    aria-label={`Condition ${i + 1} value`}
                  />
                  {datalist && (
                    <datalist id={`rule-val-${i}`}>
                      {datalist.map((v) => (
                        <option key={v} value={v} />
                      ))}
                    </datalist>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-danger !p-1.5"
                    onClick={() => removeCondition(i)}
                    disabled={conditions.length <= 1}
                    aria-label={`Remove condition ${i + 1}`}
                    title="Remove condition"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              )
            })}
          </div>
          <div className="text-[11px] text-slate-500">
            Every condition must match (AND). Text matching is case-insensitive; NDC ignores dashes. Example:{' '}
            <span className="text-slate-300">Contract # contains “Cardinal” AND Manufacturer ≠ “JNJ”</span> quiets those lines for every manufacturer
            except JNJ.
          </div>
        </div>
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
