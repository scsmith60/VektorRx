/**
 * Quiet plain LOW UNMATCHED_* by PK walk (Supabase caps each response at 1000 rows).
 *
 *   cd C:\Dev\VektorRx
 *   $env:VEKTORRX_SUPABASE_URL = "https://qvvygzkvzsjdufuhwhow.supabase.co"
 *   $env:VEKTORRX_SUPABASE_SECRET_KEY = "service-role-key"
 *   npx tsx scripts/backfill-quiet-unmatched.mts
 */
const url = (
  process.env.VEKTORRX_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  ''
).replace(/\/$/, '')
const key =
  process.env.VEKTORRX_SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  ''

if (!url || !key) {
  console.error('Set VEKTORRX_SUPABASE_URL + VEKTORRX_SUPABASE_SECRET_KEY (service role).')
  process.exit(1)
}

// Supabase API max-rows default is 1000 — do not set higher.
const PAGE = 1000
const PATCH = 100
const CODES = new Set(['UNMATCHED_HIN', 'UNMATCHED_DEA', 'UNMATCHED_PARTY_TYPE'])
const headers = {
  apikey: key,
  Authorization: `Bearer ${key}`,
  'Content-Type': 'application/json',
}

type Rule = { id: string; name: string; reason: string; reason_code: string }
type Row = {
  id: string
  reason_code: string
  severity: string
  is_quieted: boolean
  fuzzy_match: boolean | null
  category: string
  resolved_at: string | null
}

async function restJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: { ...headers, ...(init?.headers ?? {}) },
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${res.status} ${path.slice(0, 100)}: ${text.slice(0, 400)}`)
  return (text ? JSON.parse(text) : null) as T
}

async function loadRules(): Promise<Map<string, Rule>> {
  const q =
    `quiet_rules?select=id,name,reason,reason_code` +
    `&created_by=eq.system&enabled=eq.true` +
    `&reason_code=in.(UNMATCHED_HIN,UNMATCHED_DEA,UNMATCHED_PARTY_TYPE)`
  const rows = await restJson<Rule[]>(q)
  const map = new Map<string, Rule>()
  for (const r of rows ?? []) map.set(r.reason_code, r)
  for (const c of CODES) {
    if (!map.has(c)) throw new Error(`Missing system quiet rule for ${c} — run 0035 part 1 first`)
  }
  return map
}

function isTarget(r: Row): boolean {
  return (
    r.category === 'ROSTERING_845' &&
    CODES.has(r.reason_code) &&
    (r.resolved_at == null || r.resolved_at === '') &&
    r.is_quieted !== true &&
    r.severity === 'LOW' &&
    !r.fuzzy_match
  )
}

async function fetchPage(afterId: string | null): Promise<Row[]> {
  let q =
    `edi845_exceptions?select=id,reason_code,severity,is_quieted,fuzzy_match,category,resolved_at` +
    `&order=id.asc&limit=${PAGE}`
  if (afterId) q += `&id=gt.${encodeURIComponent(afterId)}`
  return (await restJson<Row[]>(q)) ?? []
}

async function quietChunk(ids: string[], rule: Rule): Promise<void> {
  const inList = ids.map(encodeURIComponent).join(',')
  const res = await fetch(`${url}/rest/v1/edi845_exceptions?id=in.(${inList})`, {
    method: 'PATCH',
    headers: { ...headers, Prefer: 'return=minimal' },
    body: JSON.stringify({
      is_quieted: true,
      quiet_reason: rule.reason,
      quiet_rule_id: rule.id,
      quiet_expires_at: null,
      quieted_by: `Rule: ${rule.name}`,
      quieted_at: new Date().toISOString(),
    }),
  })
  if (!res.ok) throw new Error(`${res.status} patch: ${(await res.text()).slice(0, 400)}`)
}

async function main() {
  console.log(`Quiet unmatched LOW @ ${url} (page=${PAGE}, pk walk until empty)`)
  const rules = await loadRules()
  let cursor: string | null = null
  let scanned = 0
  let quieted = 0
  let pages = 0
  let loggedSample = false

  for (;;) {
    const page = await fetchPage(cursor)
    if (!page.length) break
    pages += 1
    scanned += page.length
    cursor = page[page.length - 1].id

    const hits = page.filter(isTarget)
    if (!loggedSample && page.length) {
      loggedSample = true
      const s = page[0]
      console.log(
        `  sample row: code=${s.reason_code} sev=${s.severity} quiet=${s.is_quieted} fuzzy=${s.fuzzy_match} cat=${s.category} resolved=${s.resolved_at}`,
      )
    }

    const byCode = new Map<string, string[]>()
    for (const h of hits) {
      const list = byCode.get(h.reason_code) ?? []
      list.push(h.id)
      byCode.set(h.reason_code, list)
    }
    for (const [code, ids] of byCode) {
      const rule = rules.get(code)!
      for (let i = 0; i < ids.length; i += PATCH) {
        const chunk = ids.slice(i, i + PATCH)
        await quietChunk(chunk, rule)
        quieted += chunk.length
      }
    }

    if (pages % 25 === 0 || hits.length > 0) {
      console.log(
        `  page ${pages}: scanned ${scanned.toLocaleString()}, quieted ${quieted.toLocaleString()}, hits=${hits.length}`,
      )
    }

    // Server capped at 1000: only stop when a short page is returned.
    if (page.length < PAGE) break
  }

  console.log(`Done. Scanned ${scanned.toLocaleString()}, quieted ${quieted.toLocaleString()}.`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
