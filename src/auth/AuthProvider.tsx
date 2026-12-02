import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AppRole, AppUser } from '../types'
import { demoModeAllowed, supabase } from '../lib/supabase'
import { findDemoUser, getAllDemoUsers } from '../services/demoUsers'
import { demoStore } from '../services/storage'
import { AuthContext, type AuthContextValue } from './authContext'
import { permissionsFor } from './roles'

const NO_ACCESS = 'Your account is not active in VektorRx yet. Ask an administrator to approve your access.'

async function loadProfile(userId: string, email: string): Promise<AppUser> {
  if (!supabase) throw new Error('Supabase is not configured.')
  const { data, error } = await supabase
    .from('profiles')
    .select('id,email,full_name,role,is_active')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data || !data.is_active) throw new Error(NO_ACCESS)
  return {
    id: data.id as string,
    email: (data.email as string) || email,
    fullName: (data.full_name as string) || email,
    role: data.role as AppRole,
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null>(() => (demoModeAllowed ? demoStore.session.get() : null))
  const [loading, setLoading] = useState<boolean>(Boolean(supabase))

  useEffect(() => {
    if (!supabase) return
    let cancelled = false
    const apply = async (session: { user: { id: string; email?: string } } | null) => {
      if (!session) {
        if (!cancelled) setUser(null)
        return
      }
      try {
        const profile = await loadProfile(session.user.id, session.user.email ?? '')
        if (!cancelled) setUser(profile)
      } catch {
        // No active profile => treat as signed out so no data requests are attempted.
        await supabase?.auth.signOut()
        if (!cancelled) setUser(null)
      }
    }
    void supabase.auth.getSession().then(({ data }) => apply(data.session).finally(() => !cancelled && setLoading(false)))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      // Defer to avoid deadlocking the auth client when calling it from inside the callback.
      setTimeout(() => void apply(session), 0)
    })
    return () => {
      cancelled = true
      sub.subscription.unsubscribe()
    }
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    if (supabase) {
      const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
      if (error) throw new Error(error.message)
      try {
        setUser(await loadProfile(data.user.id, data.user.email ?? email))
      } catch (e) {
        await supabase.auth.signOut()
        throw e
      }
      return
    }
    if (!demoModeAllowed) throw new Error('Authentication is not configured for this deployment.')
    const match = findDemoUser(email, password)
    if (!match) throw new Error('Invalid demo credentials.')
    if (!match.isActive) throw new Error(NO_ACCESS)
    const demoUser: AppUser = { id: match.id, email: match.email, fullName: match.fullName, role: match.role }
    demoStore.session.set(demoUser)
    setUser(demoUser)
  }, [])

  const signOut = useCallback(async () => {
    if (supabase) await supabase.auth.signOut()
    else demoStore.session.set(null)
    setUser(null)
  }, [])

  const changePassword = useCallback(async (currentPassword: string, nextPassword: string) => {
    const current = user
    if (!current) throw new Error('You must be signed in to change your password.')
    if (!nextPassword || nextPassword.length < 6) throw new Error('New password must be at least 6 characters.')
    if (supabase) {
      // Re-verify the current password before updating.
      const { error: verifyError } = await supabase.auth.signInWithPassword({ email: current.email, password: currentPassword })
      if (verifyError) throw new Error('Current password is incorrect.')
      const { error } = await supabase.auth.updateUser({ password: nextPassword })
      if (error) throw new Error(error.message)
      return
    }
    if (!demoModeAllowed) throw new Error('Authentication is not configured for this deployment.')
    const account = getAllDemoUsers().find((u) => u.id === current.id)
    if (!account) throw new Error('Demo account not found.')
    if (account.password !== currentPassword) throw new Error('Current password is incorrect.')
    demoStore.passwordOverrides.set({ ...demoStore.passwordOverrides.get(), [current.id]: nextPassword })
  }, [user])

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, permissions: permissionsFor(user?.role ?? 'viewer'), signIn, signOut, changePassword }),
    [user, loading, signIn, signOut, changePassword],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
