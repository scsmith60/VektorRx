import { useCallback, useState } from 'react'
import { useAuth } from './auth/useAuth'
import { SplashScreen } from './components/SplashScreen'
import { LoginScreen } from './components/LoginScreen'
import { Dashboard } from './components/Dashboard'

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

export default function App() {
  const { user, loading, permissions, signOut, changePassword } = useAuth()
  const [splash, setSplash] = useState(() => !prefersReducedMotion())
  const closeSplash = useCallback(() => setSplash(false), [])

  return (
    <>
      {loading ? (
        <div className="flex h-full items-center justify-center text-sm text-slate-500">Checking session…</div>
      ) : user ? (
        <Dashboard user={user} permissions={permissions} onSignOut={() => void signOut()} onChangePassword={(current, next) => changePassword(current, next)} />
      ) : (
        <LoginScreen />
      )}
      {splash && <SplashScreen onDone={closeSplash} />}
    </>
  )
}
