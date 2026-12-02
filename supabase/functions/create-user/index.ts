// =====================================================================================
// VektorRx - create-user Edge Function (admin-only user creation)
//
// Why this exists: the browser only has the ANON (publishable) key, and Supabase Auth does
// not allow anon-key clients to create users. This function runs server-side with the
// SERVICE ROLE key (injected by Supabase into Edge Functions - never exposed to the browser),
// verifies the caller is an active admin, then creates the Auth user + profile.
//
// Deploys with:  supabase functions deploy create-user
// (or Dashboard > Edge Functions). No extra secrets needed - SUPABASE_URL / SUPABASE_ANON_KEY /
// SUPABASE_SERVICE_ROLE_KEY are injected automatically.
//
// Invoke (from the app):  supabase.functions.invoke('create-user', { body: {...} })
// Body: { email, fullName, role, password? (auto-generated if omitted), isActive? }
// =====================================================================================
import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const ROLES = ['admin', 'manager', 'analyst', 'viewer'] as const
type Role = (typeof ROLES)[number]

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

function generatePassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return `VektorRx-${[...bytes].map((b) => alphabet[b % alphabet.length]).join('')}!`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: 'Server misconfigured: missing Supabase env.' }, 500)

  // 1) Who is calling? Validate the caller's JWT with the anon client.
  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Missing Authorization header.' }, 401)
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  })
  const { data: { user: caller }, error: callerErr } = await callerClient.auth.getUser()
  if (callerErr || !caller) return json({ error: 'Invalid or expired session.' }, 401)

  // 2) Service-role client (bypasses RLS) - used only after the admin check below.
  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  // 3) Caller must be an active admin. (The app also gates this in the UI; this is authoritative.)
  const { data: callerProfile, error: profileErr } = await admin
    .from('profiles')
    .select('role,is_active')
    .eq('id', caller.id)
    .maybeSingle()
  if (profileErr) return json({ error: profileErr.message }, 500)
  if (!callerProfile?.is_active || callerProfile.role !== 'admin') {
    return json({ error: 'Only active admins can create users.' }, 403)
  }

  // 4) Validate input.
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400)
  }
  const email = String(body.email ?? '').trim().toLowerCase()
  const fullName = String(body.fullName ?? '').trim()
  const role = String(body.role ?? 'analyst') as Role
  const isActive = body.isActive === undefined ? true : Boolean(body.isActive)
  const providedPassword = body.password ? String(body.password).trim() : ''

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Enter a valid email address.' }, 400)
  if (!fullName) return json({ error: 'Full name is required.' }, 400)
  if (!ROLES.includes(role)) return json({ error: `Role must be one of: ${ROLES.join(', ')}.` }, 400)
  if (providedPassword && providedPassword.length < 8) return json({ error: 'Password must be at least 8 characters.' }, 400)

  const password = providedPassword || generatePassword()

  // 5) Create the Auth user. The profiles trigger (handle_new_user) creates a viewer/inactive
  //    profile row; we immediately correct it to the requested role/access below.
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  })
  if (createErr || !created?.user) {
    return json({ error: createErr?.message ?? 'Could not create user.' }, 400)
  }

  const { data: profile, error: updateErr } = await admin
    .from('profiles')
    .update({ role, is_active: isActive, full_name: fullName })
    .eq('id', created.user.id)
    .select('id,email,full_name,role,is_active,created_at')
    .single()
  if (updateErr) {
    // Roll back the Auth user so a failed profile write doesn't leave an orphan login.
    await admin.auth.admin.deleteUser(created.user.id)
    return json({ error: `User created but profile setup failed: ${updateErr.message}` }, 500)
  }

  return json({ user: profile, temporaryPassword: providedPassword ? undefined : password })
})
