import type { PriceConversionRule, PriceConversionRuleDraft } from '../types'

export function normalizePriceConversion(d: PriceConversionRuleDraft): PriceConversionRuleDraft {
  return {
    productName: d.productName.trim().replace(/\s+/g, ' ').toUpperCase(),
    strengthUnit: d.strengthUnit.trim().toUpperCase(),
    contractNumber: d.contractNumber?.trim().toUpperCase() || undefined,
    tolerance: Math.round(d.tolerance * 100) / 100,
    note: d.note.trim().slice(0, 200),
  }
}

/** Same limits as the check constraints in migration 0082. Expects a normalized draft. */
export function priceConversionError(d: PriceConversionRuleDraft): string | null {
  if (d.productName.length < 3) return 'Enter at least 3 characters of the product name.'
  if (!/^[A-Z0-9][A-Z0-9 ./-]{2,39}$/.test(d.productName) || d.productName.includes('--')) {
    return 'Product name can use letters, numbers, spaces, and . / - only.'
  }
  if (!/^[A-Z]{1,10}$/.test(d.strengthUnit)) return 'Strength unit must be letters only, such as IU.'
  if (d.contractNumber && (!/^[A-Z0-9._/ -]{1,40}$/.test(d.contractNumber) || d.contractNumber.includes('--'))) {
    return 'Contract number can use letters, numbers, spaces, and . _ / - only.'
  }
  if (!Number.isFinite(d.tolerance) || d.tolerance < 0 || d.tolerance > 100) return 'Tolerance must be between $0.00 and $100.00.'
  return null
}

export const priceConversionScope = (r: Pick<PriceConversionRule, 'productName' | 'contractNumber'>) =>
  r.contractNumber ? `${r.productName} on ${r.contractNumber}` : `${r.productName} on all contracts`

export const DUPLICATE_PRICE_CONVERSION = 'A price conversion rule for that product and contract already exists.'
