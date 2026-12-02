import { useState, type FormEvent } from 'react'
import { Loader2, LockKeyhole, ShieldAlert } from 'lucide-react'
import { useAuth } from '../auth/useAuth'
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from '../auth/roles'
import { demoModeAllowed, isSupabaseConfigured } from '../lib/supabase'
import { DEMO_USERS } from '../services/demoSource'

export function LoginScreen() {
  const { signIn } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const configured = isSupabaseConfigured || demoModeAllowed

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await signIn(email, password)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <div className="anim-rise w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <img src="/logo.png" alt="VektorRx" className="anim-glow h-20 w-20 rounded-xl object-cover" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-100">
              Vektor<span className="text-vx-400">Rx</span>
            </h1>
            <p className="text-[11px] uppercase tracking-[0.18em] text-slate-500">Pharma Pricing &amp; Contracts Command Center</p>
          </div>
        </div>

        <form onSubmit={submit} className="panel space-y-3 p-5">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
            <LockKeyhole size={14} className="text-vx-400" /> Sign in to continue
          </div>
          {!configured && (
            <div className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-200">
              <ShieldAlert size={14} className="mt-0.5 shrink-0" />
              <span>
                Authentication is not configured. Set <span className="font-mono">VITE_SUPABASE_URL</span> and{' '}
                <span className="font-mono">VITE_SUPABASE_ANON_KEY</span> for this deployment.
              </span>
            </div>
          )}
          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">Work email</span>
            <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} disabled={!configured} />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">Password</span>
            <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} disabled={!configured} />
          </label>
          {error && (
            <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}
          <button className="btn btn-primary w-full !py-2" type="submit" disabled={busy || !configured}>
            {busy && <Loader2 size={14} className="animate-spin" />} Sign in
          </button>
          {isSupabaseConfigured && <p className="text-center text-[11px] text-slate-500">Access is invite-only. Contact an administrator for an account.</p>}
        </form>

        {demoModeAllowed && (
          <div className="panel mt-3 p-3">
            <div className="panel-title mb-2">Demo accounts (mock data, no Supabase)</div>
            <div className="space-y-1">
              {DEMO_USERS.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-obsidian-700"
                  onClick={() => {
                    setEmail(u.email)
                    setPassword(u.password)
                  }}
                >
                  <span>
                    <span className="font-mono text-[11px] text-vx-300">{u.email}</span>
                    <span className="block text-[10.5px] text-slate-500">{ROLE_DESCRIPTIONS[u.role]}</span>
                  </span>
                  <span className="chip bg-obsidian-600 text-slate-300">{ROLE_LABELS[u.role]}</span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-[10.5px] text-slate-500">
              Password for all demo accounts: <span className="font-mono">vektorrx</span>
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
