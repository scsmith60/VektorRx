import type { Edi845ExceptionLine, QuietRule, QuietRuleCondition, QuietRuleDraft, RuleField, RuleOp } from '../types'
import { DAY_MS } from './dates'

export interface QuietState {
  reason: string
  by: string
  at: string
  expiresAt?: string
  ruleId?: string
}

/** Rule-builder metadata: label shown in the dialog and which operators / value suggestions apply. */
export const RULE_FIELDS: { field: RuleField; label: string; kind: 'text' | 'enum'; values?: string[] }[] = [
  { field: 'contract_number', label: 'Contract #', kind: 'text' },
  { field: 'manufacturer', label: 'Manufacturer', kind: 'text' },
  { field: 'gpo', label: 'GPO', kind: 'text' },
  { field: 'ndc', label: 'NDC', kind: 'text' },
  { field: 'item_description', label: 'Item description', kind: 'text' },
  { field: 'customer_name', label: 'Customer name', kind: 'text' },
  { field: 'customer_account', label: 'Customer account', kind: 'text' },
  { field: 'dea_number', label: 'DEA #', kind: 'text' },
  { field: 'hin', label: 'HIN', kind: 'text' },
  { field: 'id_340b', label: '340B ID', kind: 'text' },
  { field: 'uom', label: 'UOM', kind: 'text' },
  { field: 'batch_id', label: 'Batch / interchange', kind: 'text' },
  { field: 'reason_code', label: 'Exception code', kind: 'enum' }, // values filled in the dialog (EXCEPTION_CODE_LIST)
  { field: 'category', label: '845 queue', kind: 'enum', values: ['PRICING_845', 'ROSTERING_845'] },
  { field: 'severity', label: 'Severity', kind: 'enum', values: ['HIGH', 'MEDIUM', 'LOW'] },
]

export const RULE_OPS: { op: RuleOp; label: string; needsValue: boolean }[] = [
  { op: 'eq', label: '= equals', needsValue: true },
  { op: 'ne', label: '≠ not equals', needsValue: true },
  { op: 'contains', label: 'contains', needsValue: true },
  { op: 'not_contains', label: 'does not contain', needsValue: true },
  { op: 'starts_with', label: 'starts with', needsValue: true },
  { op: 'ends_with', label: 'ends with', needsValue: true },
  { op: 'is_empty', label: 'is empty', needsValue: false },
  { op: 'not_empty', label: 'is not empty', needsValue: false },
]

/** Enum fields (code / queue / severity) only support equality. */
export function opsForField(field: RuleField): typeof RULE_OPS {
  const meta = RULE_FIELDS.find((f) => f.field === field)
  if (meta?.kind === 'enum') return RULE_OPS.filter((o) => o.op === 'eq' || o.op === 'ne')
  return RULE_OPS
}

const FIELD_LABEL: Record<string, string> = Object.fromEntries(RULE_FIELDS.map((f) => [f.field, f.label]))
const OP_SYMBOL: Record<RuleOp, string> = {
  eq: '=',
  ne: '≠',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  is_empty: 'is empty',
  not_empty: 'is not empty',
}

function lineField(line: Edi845ExceptionLine, field: RuleField): string {
  switch (field) {
    case 'contract_number': return line.contractNumber
    case 'manufacturer': return line.manufacturer
    case 'gpo': return line.gpo
    case 'ndc': return line.ndc ?? ''
    case 'item_description': return line.itemDescription ?? ''
    case 'customer_name': return line.customerName ?? ''
    case 'customer_account': return line.customerAccount ?? ''
    case 'dea_number': return line.deaNumber ?? ''
    case 'hin': return line.hin ?? ''
    case 'id_340b': return line.id340b ?? ''
    case 'reason_code': return line.reasonCode
    case 'category': return line.category
    case 'severity': return line.severity
    case 'uom': return line.uom ?? ''
    case 'batch_id': return line.batchId
  }
}

function conditionMatches(c: QuietRuleCondition, line: Edi845ExceptionLine): boolean {
  let actual = lineField(line, c.field)
  let value = c.value ?? ''
  if (c.field === 'ndc') {
    actual = actual.replace(/-/g, '')
    value = value.replace(/-/g, '')
  }
  const a = actual.toLowerCase()
  const v = value.toLowerCase()
  switch (c.op) {
    case 'eq': return a === v
    case 'ne': return a !== v
    case 'contains': return a.includes(v)
    case 'not_contains': return !a.includes(v)
    case 'starts_with': return a.startsWith(v)
    case 'ends_with': return a.endsWith(v)
    case 'is_empty': return actual.trim() === ''
    case 'not_empty': return actual.trim() !== ''
  }
}

/** Legacy fixed-field criteria expressed as conditions (for drafts/rules built before 0028). */
export function deriveConditions(draft: QuietRuleDraft): QuietRuleCondition[] {
  if (draft.conditions && draft.conditions.length) return draft.conditions
  const out: QuietRuleCondition[] = []
  if (draft.reasonCode) out.push({ field: 'reason_code', op: 'eq', value: draft.reasonCode })
  if (draft.category) out.push({ field: 'category', op: 'eq', value: draft.category })
  if (draft.manufacturer?.trim()) out.push({ field: 'manufacturer', op: 'eq', value: draft.manufacturer.trim() })
  if (draft.ndc?.trim()) out.push({ field: 'ndc', op: 'eq', value: draft.ndc.trim() })
  return out
}

export function ruleHasCriteria(rule: Pick<QuietRule, 'reasonCode' | 'category' | 'manufacturer' | 'ndc' | 'conditions'>): boolean {
  return Boolean(
    rule.reasonCode || rule.category || rule.manufacturer?.trim() || rule.ndc?.trim() || (rule.conditions?.length ?? 0) > 0,
  )
}

export function ruleMatches(rule: QuietRule, line: Edi845ExceptionLine): boolean {
  if (!rule.enabled) return false
  if (!ruleHasCriteria(rule)) return false
  if (rule.reasonCode && rule.reasonCode !== line.reasonCode) return false
  if (rule.category && rule.category !== line.category) return false
  if (rule.manufacturer && rule.manufacturer.toLowerCase() !== line.manufacturer.toLowerCase()) return false
  if (rule.ndc && rule.ndc.replace(/-/g, '') !== (line.ndc ?? '').replace(/-/g, '')) return false
  for (const c of rule.conditions ?? []) {
    if (!conditionMatches(c, line)) return false
  }
  return true
}

export function describeRule(rule: Pick<QuietRule, 'reasonCode' | 'category' | 'manufacturer' | 'ndc' | 'conditions'>): string {
  const parts: string[] = []
  for (const c of rule.conditions ?? []) {
    const label = FIELD_LABEL[c.field] ?? c.field
    if (c.op === 'is_empty' || c.op === 'not_empty') {
      parts.push(`${label} ${OP_SYMBOL[c.op]}`)
    } else {
      parts.push(`${label} ${OP_SYMBOL[c.op]} "${c.value ?? ''}"`)
    }
  }
  // Legacy-only rules (pre-0028) have no conditions; render the fixed fields.
  if (!(rule.conditions?.length ?? 0)) {
    if (rule.category) parts.push(rule.category === 'PRICING_845' ? 'Pricing 845' : 'Rostering 845')
    if (rule.reasonCode) parts.push(rule.reasonCode)
    if (rule.manufacturer) parts.push(rule.manufacturer)
    if (rule.ndc) parts.push(`NDC ${rule.ndc}`)
  }
  return parts.join(' + ') || '(no criteria)'
}

/** A quiet lapses once its expiry passes - the line returns to the active queue. */
export function normalizeQuiet(line: Edi845ExceptionLine, now: Date): Edi845ExceptionLine {
  if (!line.isQuieted) return line
  if (line.quietExpiresAt && new Date(line.quietExpiresAt).getTime() <= now.getTime()) {
    return {
      ...line,
      isQuieted: false,
      quietReason: undefined,
      quietedBy: undefined,
      quietedAt: undefined,
      quietExpiresAt: undefined,
      quietRuleId: undefined,
    }
  }
  return line
}

export function withQuiet(line: Edi845ExceptionLine, q: QuietState): Edi845ExceptionLine {
  return {
    ...line,
    isQuieted: true,
    quietReason: q.reason,
    quietedBy: q.by,
    quietedAt: q.at,
    quietExpiresAt: q.expiresAt,
    quietRuleId: q.ruleId,
  }
}

export function withoutQuiet(line: Edi845ExceptionLine): Edi845ExceptionLine {
  return {
    ...line,
    isQuieted: false,
    quietReason: undefined,
    quietedBy: undefined,
    quietedAt: undefined,
    quietExpiresAt: undefined,
    quietRuleId: undefined,
  }
}

/**
 * Applies enabled rules to active lines. Deterministic: quietedAt = later of (rule created, line received),
 * so re-running never shifts audit data. Returns the lines plus per-rule match counts.
 */
export function applyQuietRules(
  lines: Edi845ExceptionLine[],
  rules: QuietRule[],
  skipIds: ReadonlySet<string>,
  now: Date,
): { lines: Edi845ExceptionLine[]; matchCounts: Record<string, number> } {
  const matchCounts: Record<string, number> = {}
  const out = lines.map((line) => {
    if (line.isQuieted || skipIds.has(line.id)) return line
    const rule = rules.find((r) => ruleMatches(r, line))
    if (!rule) return line
    const at = new Date(Math.max(new Date(rule.createdAt).getTime(), new Date(line.receivedAt).getTime()))
    const expiresAt = rule.expiresInDays ? new Date(at.getTime() + rule.expiresInDays * DAY_MS).toISOString() : undefined
    matchCounts[rule.id] = (matchCounts[rule.id] ?? 0) + 1
    return normalizeQuiet(
      withQuiet(line, { reason: rule.reason, by: `Rule: ${rule.name}`, at: at.toISOString(), expiresAt, ruleId: rule.id }),
      now,
    )
  })
  return { lines: out, matchCounts }
}
