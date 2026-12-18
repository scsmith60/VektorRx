import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cx, type Toast, type Tone } from './uiUtils'

const TONES: Record<Tone, string> = {
  cyan: 'bg-vx-500/15 text-vx-300 ring-1 ring-vx-500/30',
  emerald: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30',
  amber: 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30',
  rose: 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30',
  violet: 'bg-violet-500/15 text-violet-300 ring-1 ring-violet-500/30',
  slate: 'bg-slate-500/15 text-slate-300 ring-1 ring-slate-500/30',
}

export function Badge({ tone = 'slate', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={cx('chip', TONES[tone])} title={title}>
      {children}
    </span>
  )
}

export function ProgressBar({ value, tone = 'cyan', className }: { value: number; tone?: 'cyan' | 'emerald' | 'amber' | 'rose'; className?: string }) {
  const color = { cyan: 'bg-vx-400', emerald: 'bg-emerald-400', amber: 'bg-amber-400', rose: 'bg-rose-400' }[tone]
  return (
    <div className={cx('h-1.5 w-full overflow-hidden rounded-full bg-obsidian-600', className)}>
      <div className={cx('h-full rounded-full transition-all', color)} style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
    </div>
  )
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const root = ref.current
    ;(root?.querySelector<HTMLElement>('input,textarea,select') ?? root?.querySelector<HTMLElement>('button'))?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      prev?.focus?.()
    }
  }, [])
  return createPortal(
    <div className="anim-fade-in fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/55 p-4 backdrop-blur-xl" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cx('anim-rise w-full rounded-xl border border-white/15 bg-obsidian-900/75 shadow-2xl shadow-black/60 backdrop-blur-2xl', wide ? 'max-w-3xl' : 'max-w-lg')}>
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
          <button className="btn btn-ghost !p-1" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>
        <div className="max-h-[80vh] overflow-y-auto p-4">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-white/10 px-4 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-4 py-12 text-center">
      <div className="text-sm font-medium text-slate-300">{title}</div>
      {hint && <div className="text-xs text-slate-500">{hint}</div>}
    </div>
  )
}

export function SectionHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-obsidian-600/70 px-4 py-2.5">
      <div>
        <h2 className="text-[13px] font-semibold text-slate-100">{title}</h2>
        {subtitle && <div className="text-[11px] text-slate-500">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  label: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-obsidian-500 bg-obsidian-900 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'rounded px-2.5 py-1 text-xs font-medium transition',
            value === o.value ? 'bg-vx-600/35 text-vx-300 shadow-[0_0_12px_var(--color-vx-glow)]' : 'text-slate-400 hover:text-slate-100',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toasts({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex max-w-sm flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cx(
            'panel anim-rise pointer-events-auto flex items-start gap-3 px-3 py-2.5 text-xs shadow-xl shadow-black/50',
            t.tone === 'error' && 'border-rose-500/60',
            t.tone === 'ok' && 'border-emerald-500/50',
          )}
        >
          <span className="flex-1 text-slate-200">{t.text}</span>
          {t.action && (
            <button
              className="font-semibold text-vx-300 hover:text-slate-100"
              onClick={() => {
                t.action?.run()
                dismiss(t.id)
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="text-slate-500 hover:text-slate-100" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  )
}
