import type { Edi845ExceptionLine, EdiVsSapComparisonRow, UnloadedContractRecord } from '../types'

export const fmtInt = (n: number) => n.toLocaleString('en-US')
export const fmtPct = (r: number, digits = 1) => `${(r * 100).toFixed(digits)}%`
export const fmtMoney = (n?: number) =>
  n === undefined ? '-' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 })
export const fmtSigned = (n: number, digits = 2) => `${n > 0 ? '+' : ''}${n.toFixed(digits)}`

/**
 * SAP customer account for display / export: strip leading zeros, keep only accounts that
 * then start with "1". Trade orgs (7…), sold-tos starting 2–9, and alpha codes are dropped.
 */
export function sapCustomerAccount(acct?: string | null): string | undefined {
  if (!acct) return undefined
  const trimmed = acct.replace(/^0+/, '')
  return trimmed && /^1/.test(trimmed) ? trimmed : undefined
}

/** All whitespace-separated terms must appear somewhere in the haystack (case-insensitive). */
export function matchesQuery(haystack: (string | undefined)[], query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return true
  const hay = haystack
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  const hayCompact = hay.replace(/-/g, '')
  return terms.every((t) => hay.includes(t) || hayCompact.includes(t.replace(/-/g, '')))
}

export const exceptionHaystack = (l: Edi845ExceptionLine) => [
  l.id,
  l.contractNumber,
  l.ndc,
  l.deaNumber,
  l.hin,
  l.id340b,
  l.manufacturer,
  l.gpo,
  l.reasonCode,
  l.reasonLabel,
  l.customerName,
  l.customerAccount,
  l.tradeOrg,
  l.batchId,
  l.itemDescription,
  l.quietReason,
]

export const comparisonHaystack = (r: EdiVsSapComparisonRow) => [
  r.contractNumber,
  r.ndc,
  r.deaNumber,
  r.hin,
  r.manufacturer,
  r.gpo,
  r.customerName,
  r.itemDescription,
  ...r.issues,
]

export const contractHaystack = (c: UnloadedContractRecord) => [c.contractNumber, c.manufacturer, c.gpo, c.source, c.sapStatus]

export function downloadCsv(filename: string, columns: string[], rows: Record<string, unknown>[]) {
  const esc = (v: unknown) => {
    const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
    // Neutralise spreadsheet formula injection from data values.
    const safe = /^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  const csv = [columns.join(','), ...rows.map((r) => columns.map((c) => esc(r[c])).join(','))].join('\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
