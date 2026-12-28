import type { ComparisonIssue, ExceptionCategory, ExceptionCode, Severity } from '../types'

export const ISSUE_LABELS: Record<ComparisonIssue, string> = {
  PRICE_DELTA: 'Price delta',
  UOM_MISMATCH: 'UOM mismatch',
  DATE_OVERLAP: 'Date overlap',
  MISSING_DEA_HIN: 'Missing DEA/HIN',
  MISSING_IN_SAP: 'Missing in SAP',
  ROSTER_STATUS_DIFF: 'Roster status diff',
}

/** EDI 845 exception reason codes (pricing + rostering). */
export const EXCEPTION_CODES: Record<ExceptionCode, { category: ExceptionCategory; label: string; severity: Severity }> = {
  PRICE_VARIANCE: { category: 'PRICING_845', label: 'Price variance vs. SAP', severity: 'HIGH' },
  INVALID_NDC: { category: 'PRICING_845', label: 'Missing / invalid NDC', severity: 'LOW' },
  UOM_MISMATCH: { category: 'PRICING_845', label: 'UOM conversion mismatch', severity: 'MEDIUM' },
  FUTURE_EFFECTIVE: { category: 'PRICING_845', label: 'Future effective date', severity: 'LOW' },
  EXPIRED_EFFECTIVE: { category: 'PRICING_845', label: 'Expired effective date', severity: 'MEDIUM' },
  DUPLICATE_LINE: { category: 'PRICING_845', label: 'Duplicate 845 line', severity: 'LOW' },
  UNMATCHED_DEA: { category: 'ROSTERING_845', label: 'Unmatched DEA number', severity: 'LOW' },
  UNMATCHED_HIN: { category: 'ROSTERING_845', label: 'Unmatched HIN', severity: 'LOW' },
  UNMATCHED_PARTY_TYPE: { category: 'ROSTERING_845', label: 'Party type mismatch', severity: 'LOW' },
  UNMATCHED_340B_ID: { category: 'ROSTERING_845', label: 'Unmatched 340B ID', severity: 'LOW' },
  INACTIVE_CUSTOMER: { category: 'ROSTERING_845', label: 'Inactive / unmapped customer account', severity: 'MEDIUM' },
  ROSTER_DATE_CONFLICT: { category: 'ROSTERING_845', label: 'Conflicting roster effective dates', severity: 'MEDIUM' },
  MEMBER_DROPPED: { category: 'ROSTERING_845', label: 'Member dropped on 845', severity: 'LOW' },
  MEMBER_ADDED: { category: 'ROSTERING_845', label: 'Member added on 845', severity: 'LOW' },
  // SAP / Vistex reconciliation codes (written by the Vortex agent; keep in sync with vektorrx.mts).
  PRODUCT_NOT_ON_CONTRACT: { category: 'PRICING_845', label: 'Product not on SAP contract', severity: 'HIGH' },
  PRODUCT_DATE_MISMATCH: { category: 'PRICING_845', label: 'Product dates differ from SAP', severity: 'MEDIUM' },
  DISCONTINUED_STILL_LOADED: { category: 'PRICING_845', label: 'Disc. still on contract', severity: 'MEDIUM' },
  CONTRACT_NOT_LOADED: { category: 'PRICING_845', label: 'Contract not loaded in SAP', severity: 'HIGH' },
  PRICE_CONTRACT_DATES: { category: 'PRICING_845', label: 'Contract dates differ from SAP (pricing)', severity: 'MEDIUM' },
  CUSTOMER_NOT_ON_CONTRACT: { category: 'ROSTERING_845', label: 'Customer not on SAP contract', severity: 'HIGH' },
  ROSTER_CONTRACT_DATES: { category: 'ROSTERING_845', label: 'Contract dates differ from SAP (roster)', severity: 'MEDIUM' },
  UNKNOWN_GPO_AFFILIATION: { category: 'ROSTERING_845', label: 'Unknown GPO affiliation', severity: 'LOW' },
  INACTIVE_ON_CONTRACT: { category: 'ROSTERING_845', label: 'Inactive customer is on contract', severity: 'HIGH' },
}

export const EXCEPTION_CODE_LIST = Object.keys(EXCEPTION_CODES) as ExceptionCode[]

export const CATEGORY_LABELS: Record<ExceptionCategory, string> = {
  PRICING_845: 'Pricing 845',
  ROSTERING_845: 'Rostering 845',
}

export const QUICK_QUIET_REASONS: readonly string[] = [
  'Verified as loaded',
  'TO effective date verified',
  'Known future effective date',
  'Non-stock NDC / out of distribution scope',
  'Duplicate 845 re-transmission',
  'Awaiting customer master onboarding',
  'Manufacturer confirmed correction pending',
  'Approved price variance (within tolerance)',
]

export const SEVERITY_RANK: Record<Severity, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 }
