import type { ExpirySummary, ExpiryWindow } from '../types'

export const EXPIRY_DAYS = [-30, 30, 60, 90] as const

/**
 * contract_expiry_summary rows (kind, bucket, contracts, lines, updated_at) -> the tile's data.
 * Returns undefined when there are no rows yet, so the tile can say "not counted yet" instead of showing zeros.
 * A window the agent did not write is shown as 0, and the counts are used as stored (they are already cumulative).
 */
export function buildExpirySummary(rows: Record<string, unknown>[]): ExpirySummary | undefined {
  if (!rows.length) return undefined
  const hasKind = (kind: string) => rows.some((x) => String(x.kind) === kind)
  const windows = (kind: 'PRICING' | 'ROSTER' | 'CONTRACTS' | 'TRADE_ORG'): ExpiryWindow[] =>
    EXPIRY_DAYS.map((days) => {
      const r = rows.find((x) => String(x.kind) === kind && Number(x.bucket) === days)
      return { days, contracts: Math.max(0, Number(r?.contracts ?? 0) || 0), lines: Math.max(0, Number(r?.lines ?? 0) || 0) }
    })
  const stamps = rows.map((r) => (r.updated_at ? new Date(String(r.updated_at)).getTime() : NaN)).filter((t) => Number.isFinite(t))
  return {
    pricing: windows('PRICING'),
    roster: windows('ROSTER'),
    contracts: hasKind('CONTRACTS') ? windows('CONTRACTS') : undefined,
    tradeOrgs: hasKind('TRADE_ORG') ? windows('TRADE_ORG') : undefined,
    updatedAt: stamps.length ? new Date(Math.min(...stamps)).toISOString() : undefined,
  }
}
