import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

/** Browser client. Uses the ANON key only - Row Level Security is what protects the data. */
export const supabase: SupabaseClient | null =
  url && anonKey
    ? createClient(url, anonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      })
    : null

export const isSupabaseConfigured = supabase !== null

/**
 * Demo accounts + mock data are only available when Supabase is NOT configured, and only in dev
 * or when explicitly enabled (VITE_ALLOW_DEMO_AUTH=true). A production deploy with Supabase
 * configured can never fall back to demo auth.
 */
export const demoModeAllowed =
  !isSupabaseConfigured && (import.meta.env.DEV || import.meta.env.VITE_ALLOW_DEMO_AUTH === 'true')

export function requireSupabase(): SupabaseClient {
  if (!supabase) throw new Error('Supabase is not configured (set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).')
  return supabase
}
