import type { DemoCreatedUser } from './storage'
import { demoStore } from './storage'

export interface DemoCredential {
  id: string
  email: string
  fullName: string
  role: 'admin' | 'manager' | 'analyst' | 'viewer'
  password: string
  isActive: boolean
  createdAt: string
}

export const BUILT_IN_DEMO_USERS: DemoCredential[] = [
  { id: 'demo-admin', email: 'admin@vektorrx.demo', fullName: 'Avery Admin', role: 'admin', password: 'vektorrx', isActive: true, createdAt: '2026-09-01T00:00:00.000Z' },
  { id: 'demo-manager', email: 'manager@vektorrx.demo', fullName: 'Morgan Manager', role: 'manager', password: 'vektorrx', isActive: true, createdAt: '2026-09-01T00:00:00.000Z' },
  { id: 'demo-analyst', email: 'analyst@vektorrx.demo', fullName: 'Alex Analyst', role: 'analyst', password: 'vektorrx', isActive: true, createdAt: '2026-09-01T00:00:00.000Z' },
  { id: 'demo-viewer', email: 'viewer@vektorrx.demo', fullName: 'Val Viewer', role: 'viewer', password: 'vektorrx', isActive: true, createdAt: '2026-09-01T00:00:00.000Z' },
]

/** Built-in demo accounts + admin-created demo users, with role/active/password overrides applied. */
export function getAllDemoUsers(): DemoCredential[] {
  const overrides = demoStore.userOverrides.get()
  const passwords = demoStore.passwordOverrides.get()
  const created: DemoCreatedUser[] = demoStore.createdUsers.get()
  const builtIn = BUILT_IN_DEMO_USERS.map((u) => ({ ...u, ...(overrides[u.id] ?? {}), ...(passwords[u.id] ? { password: passwords[u.id] } : {}) }))
  return [...builtIn, ...created.map((u) => ({ ...u, ...(passwords[u.id] ? { password: passwords[u.id] } : {}) }))]
}

export function findDemoUser(email: string, password: string): DemoCredential | undefined {
  const e = email.trim().toLowerCase()
  return getAllDemoUsers().find((u) => u.email.toLowerCase() === e && u.password === password)
}

/** Back-compat alias used by the login screen. */
export const DEMO_USERS = BUILT_IN_DEMO_USERS

export function generateTempPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = new Uint8Array(10)
  crypto.getRandomValues(bytes)
  return `VektorRx-${[...bytes].map((b) => alphabet[b % alphabet.length]).join('')}!`
}
