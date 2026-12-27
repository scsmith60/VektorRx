import type { ExceptionCode } from '../types'

/** Identifier rows where SAP did not match the DEA, HIN, party type, or 340B ID. */
export const UNMATCHED_REASON_CODES = [
  'UNMATCHED_DEA',
  'UNMATCHED_HIN',
  'UNMATCHED_PARTY_TYPE',
  'UNMATCHED_340B_ID',
] as const satisfies readonly ExceptionCode[]

const UNMATCHED = new Set<string>(UNMATCHED_REASON_CODES)

export function isUnmatchedReason(code: string): boolean {
  return UNMATCHED.has(code)
}

/** PostgREST `in` list for the unmatched reason codes. */
export const UNMATCHED_REASON_IN = `(${UNMATCHED_REASON_CODES.join(',')})`

export function splitRosterReasonCounts(counts: Record<string, number>): { roster: number; unmatched: number } {
  let roster = 0
  let unmatched = 0
  for (const [code, n] of Object.entries(counts)) {
    if (isUnmatchedReason(code)) unmatched += n
    else roster += n
  }
  return { roster, unmatched }
}

export function reasonCountsForView(
  view: 'PRICING_845' | 'ROSTERING_845' | 'UNMATCHED_IDS',
  counts: Record<string, number>,
): Record<string, number> {
  if (view === 'PRICING_845') return counts
  const out: Record<string, number> = {}
  for (const [code, n] of Object.entries(counts)) {
    const unmatched = isUnmatchedReason(code)
    if (view === 'UNMATCHED_IDS' ? unmatched : !unmatched) out[code] = n
  }
  return out
}
