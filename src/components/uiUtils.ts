import type { Severity } from '../types'

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ')
}

export type Tone = 'cyan' | 'emerald' | 'amber' | 'rose' | 'violet' | 'slate'

export const severityTone = (s: Severity): Tone => (s === 'HIGH' ? 'rose' : s === 'MEDIUM' ? 'amber' : 'slate')

export interface Toast {
  id: number
  tone: 'ok' | 'error' | 'info'
  text: string
  action?: { label: string; run: () => void }
}
