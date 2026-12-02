import type { Edi845ExceptionLine, QuietRule } from '../types'
import { DAY_MS } from './dates'

export interface QuietState {
  reason: string
  by: string
  at: string
  expiresAt?: string
  ruleId?: string
}

export function ruleMatches(rule: QuietRule, line: Edi845ExceptionLine): boolean {
  if (!rule.enabled) return false
  const hasCriteria = rule.reasonCode || rule.category || rule.manufacturer || rule.ndc
  if (!hasCriteria) return false
  if (rule.reasonCode && rule.reasonCode !== line.reasonCode) return false
  if (rule.category && rule.category !== line.category) return false
  if (rule.manufacturer && rule.manufacturer.toLowerCase() !== line.manufacturer.toLowerCase()) return false
  if (rule.ndc && rule.ndc.replace(/-/g, '') !== (line.ndc ?? '').replace(/-/g, '')) return false
  return true
}

export function describeRule(rule: Pick<QuietRule, 'reasonCode' | 'category' | 'manufacturer' | 'ndc'>): string {
  const parts: string[] = []
  if (rule.category) parts.push(rule.category === 'PRICING_845' ? 'Pricing 845' : 'Rostering 845')
  if (rule.reasonCode) parts.push(rule.reasonCode)
  if (rule.manufacturer) parts.push(rule.manufacturer)
  if (rule.ndc) parts.push(`NDC ${rule.ndc}`)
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
