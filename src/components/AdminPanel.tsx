import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Check, Copy, KeyRound, Plus, UserPlus } from 'lucide-react'
import type { AppRole, AppUser, CreatedUserResult, ManagedUser, SyncStatus } from '../types'
import { createManagedUser, listManagedUsers, updateUserAccess } from '../services/vektorRxApi'
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from '../auth/roles'
import { formatDate } from '../lib/dates'
import { Badge, EmptyState, Modal, SectionHeader } from './ui'
import { SchedulePanel } from './SchedulePanel'

const ROLES: AppRole[] = ['admin', 'manager', 'analyst', 'viewer']

interface AdminPanelProps {
  currentUserId: string
  actor: AppUser
  notify: (tone: 'ok' | 'error', text: string) => void
  sync?: SyncStatus
  syncing: boolean
  onSyncNow: () => void
  onRequestFull?: () => void
  onRelease?: () => void
  releasing?: boolean
}

export function AdminPanel({ currentUserId, actor, notify, sync, syncing, onSyncNow, onRequestFull, onRelease, releasing }: AdminPanelProps) {
  const [users, setUsers] = useState<ManagedUser[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [created, setCreated] = useState<CreatedUserResult | null>(null)

  const load = useCallback(async () => {
    try {
      setUsers(await listManagedUsers())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load users')
    }
  }, [])

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(t)
  }, [load])

  const save = async (u: ManagedUser, patch: { role?: AppRole; isActive?: boolean }) => {
    setSavingId(u.id)
    try {
      await updateUserAccess(u.id, patch)
      notify('ok', `Updated ${u.email}`)
      await load()
    } catch (e) {
      notify('error', e instanceof Error ? e.message : 'Update failed')
    } finally {
      setSavingId(null)
    }
  }

  return (
    <div className="space-y-4">
    <SchedulePanel actor={actor} canEdit sync={sync} syncing={syncing} onSyncNow={onSyncNow} onRequestFull={onRequestFull} onRelease={onRelease} releasing={releasing} notify={notify} />
    <section className="panel overflow-hidden">
      <SectionHeader
        title="User access"
        subtitle="Create users, approve access and assign roles. Enforced by Row Level Security in Postgres — creation itself runs server-side (see README)."
        actions={
          <button className="btn btn-primary" onClick={() => { setCreated(null); setShowCreate(true) }}>
            <UserPlus size={13} /> Create user
          </button>
        }
      />
      <div className="grid gap-2 border-b border-obsidian-700/70 p-4 md:grid-cols-4">
        {ROLES.map((r) => (
          <div key={r} className="rounded-md border border-obsidian-600 bg-obsidian-850 p-2.5">
            <div className="text-xs font-semibold text-vx-300">{ROLE_LABELS[r]}</div>
            <div className="text-[11px] text-slate-500">{ROLE_DESCRIPTIONS[r]}</div>
          </div>
        ))}
      </div>
      {error && <div className="m-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>}
      {!users && !error && <EmptyState title="Loading users…" />}
      {users && users.length === 0 && <EmptyState title="No users yet" hint="Create the first user above — the first account bootstraps as admin." />}
      {users && users.length > 0 && (
        <div className="overflow-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="th">User</th>
                <th className="th">Role</th>
                <th className="th">Access</th>
                <th className="th">Created</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const self = u.id === currentUserId
                return (
                  <tr key={u.id} className="hover:bg-obsidian-700/50">
                    <td className="td">
                      <div className="text-slate-100">{u.fullName}</div>
                      <div className="font-mono text-[10.5px] text-slate-500">{u.email}</div>
                    </td>
                    <td className="td">
                      <select className="input !w-32" value={u.role} disabled={self || savingId === u.id} onChange={(e) => void save(u, { role: e.target.value as AppRole })} aria-label={`Role for ${u.email}`}>
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="td">
                      <button className="btn" disabled={self || savingId === u.id} onClick={() => void save(u, { isActive: !u.isActive })}>
                        {u.isActive ? 'Revoke access' : 'Approve access'}
                      </button>{' '}
                      <Badge tone={u.isActive ? 'emerald' : 'amber'}>{u.isActive ? 'Active' : 'Pending'}</Badge>
                      {self && <span className="ml-2 text-[10.5px] text-slate-500">(you)</span>}
                    </td>
                    <td className="td text-slate-500">{formatDate(u.createdAt)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {showCreate && (
        <CreateUserDialog
          actor={actor}
          onClose={() => setShowCreate(false)}
          onCreated={(res) => {
            setShowCreate(false)
            setCreated(res)
            notify('ok', `Created ${res.user.email} (${ROLE_LABELS[res.user.role]})`)
            void load()
          }}
        />
      )}
      {created && (
        <Modal title="User created" onClose={() => setCreated(null)}>
          <div className="space-y-3 text-xs">
            <div className="flex items-center gap-2 text-emerald-300">
              <Check size={14} /> <b>{created.user.email}</b> can sign in now as <b>{ROLE_LABELS[created.user.role]}</b>.
            </div>
            {created.temporaryPassword ? (
              <>
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold text-amber-200">
                    <KeyRound size={12} /> Temporary password — share it securely, it won't be shown again
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 rounded bg-obsidian-900 px-2 py-1.5 font-mono text-vx-300">{created.temporaryPassword}</code>
                    <button className="btn" onClick={() => void navigator.clipboard?.writeText(created.temporaryPassword ?? '')}>
                      <Copy size={12} /> Copy
                    </button>
                  </div>
                  <p className="mt-2 text-[11px] text-slate-400">Send it via a secure channel (not plain email) and ask the user to change it after first sign-in.</p>
                </div>
              </>
            ) : (
              <p className="text-slate-400">You set a password for this user — share it with them via a secure channel.</p>
            )}
          </div>
          <div className="mt-4 flex justify-end">
            <button className="btn btn-primary" onClick={() => setCreated(null)}>Done</button>
          </div>
        </Modal>
      )}
    </section>
    </div>
  )
}

function CreateUserDialog({ actor, onClose, onCreated }: { actor: AppUser; onClose: () => void; onCreated: (r: CreatedUserResult) => void }) {
  const [email, setEmail] = useState('')
  const [fullName, setFullName] = useState('')
  const [role, setRole] = useState<AppRole>('analyst')
  const [password, setPassword] = useState('')
  const [isActive, setIsActive] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await createManagedUser({ email, fullName, role, password: password || undefined, isActive }, actor)
      onCreated(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create user')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Create user"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" form="create-user-form" className="btn btn-primary" disabled={busy}>
            <Plus size={13} /> {busy ? 'Creating…' : 'Create user'}
          </button>
        </>
      }
    >
      <form id="create-user-form" onSubmit={submit} className="space-y-3">
        <label className="block space-y-1">
          <span className="panel-title">Work email</span>
          <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="jane.doe@company.com" autoComplete="off" />
        </label>
        <label className="block space-y-1">
          <span className="panel-title">Full name</span>
          <input className="input" required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Jane Doe" autoComplete="off" />
        </label>
        <label className="block space-y-1">
          <span className="panel-title">Role</span>
          <select className="input" value={role} onChange={(e) => setRole(e.target.value as AppRole)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>{ROLE_LABELS[r]} — {ROLE_DESCRIPTIONS[r]}</option>
            ))}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="panel-title">Temporary password (leave blank to auto-generate)</span>
          <input className="input font-mono" type="text" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Auto-generated if blank" autoComplete="new-password" minLength={8} />
          <span className="block text-[11px] text-slate-500">Min 8 characters. If blank, a strong password is generated and shown once after creation.</span>
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
          <input type="checkbox" className="accent-cyan-400" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Active immediately (can sign in right away)
        </label>
        {error && (
          <div role="alert" className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{error}</div>
        )}
        <p className="text-[11px] text-slate-500">
          Creation runs server-side via the <span className="font-mono">create-user</span> Edge Function (service-role key never reaches the browser), same pattern as Vortex / TracePlus.
        </p>
      </form>
    </Modal>
  )
}
