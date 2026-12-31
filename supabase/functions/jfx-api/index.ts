import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const TOKEN_PATTERN = /^jfx_pat_[a-z0-9]{8}_[A-Za-z0-9]{32}$/
const OAUTH_ACCESS_PATTERN = /^jfx_oat_[A-Za-z0-9_-]{32,}$/
const OAUTH_CODE_TTL_MS = 10 * 60 * 1000
const OAUTH_ACCESS_TTL_MS = 30 * 24 * 60 * 60 * 1000
const OAUTH_REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000
const OAUTH_SCOPES_SUPPORTED = ['mcp', 'trades:read', 'trades:write', 'notes:read', 'calendar:read']
const APP_ORIGINS = new Set(['https://jfx8.vercel.app', 'https://localhost', 'https://jfxjournal.site', 'https://www.jfxjournal.site', 'http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3000', 'http://127.0.0.1:3000'])

type ApiKey = { id: string; user_id: string; scopes: string[]; expires_at: string | null; portfolio_id: string | null }

const json = (body: unknown, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
})

const stripScheme = (v: string) => v.trim().replace(/^(Bearer|Token|ApiKey|APIKey)\s+/i, '').trim()

const extractRawKey = (req: Request) => {
  const fromHeader = req.headers.get('x-api-key')?.trim() ?? ''
  if (fromHeader) return stripScheme(fromHeader)
  // Accept Authorization: Bearer jfx_pat_... (harnesses vary; previously CORS-blocked)
  const auth = req.headers.get('authorization')?.trim() ?? ''
  if (auth) return stripScheme(auth)
  const legacy = req.headers.get('x-access-token')?.trim() ?? ''
  return stripScheme(legacy)
}

const CORS_ALLOW_HEADERS = 'content-type, x-api-key, authorization, accept, mcp-session-id, mcp-protocol-version'
const CORS_ALLOW_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS'

const cors = (req: Request): Record<string, string> => {
  const origin = req.headers.get('origin') ?? ''
  if (APP_ORIGINS.has(origin)) {
    return { 'access-control-allow-origin': origin, 'vary': 'Origin', 'access-control-allow-headers': CORS_ALLOW_HEADERS, 'access-control-allow-methods': CORS_ALLOW_METHODS, 'access-control-max-age': '86400' }
  }
  // API-key routes are server-to-server (no Origin) or from arbitrary agent UIs.
  // Allow * for API consumers while keeping tight checks for browser cookie flows.
  // NB: check Authorization too — previously only X-API-Key got `*`, so browser
  // harnesses using `Authorization: Bearer jfx_pat_...` were CORS-blocked and
  // looked like "auth failed".
  const hasApiKey = Boolean(extractRawKey(req))
  if (!origin || hasApiKey) {
    return { 'access-control-allow-origin': '*', 'access-control-allow-headers': CORS_ALLOW_HEADERS, 'access-control-allow-methods': CORS_ALLOW_METHODS, 'access-control-max-age': '86400' }
  }
  // Preflight (OPTIONS) never carries the API key itself — it only advertises it
  // via Access-Control-Request-Headers. Without this, browsers block the real
  // request and fetch() throws "Failed to fetch" (what the in-app Test button saw).
  if (req.method === 'OPTIONS') {
    const requested = (req.headers.get('access-control-request-headers') ?? '').toLowerCase()
    if (requested.includes('x-api-key') || requested.includes('authorization') || requested.includes('mcp-')) {
      return { 'access-control-allow-origin': '*', 'access-control-allow-headers': CORS_ALLOW_HEADERS, 'access-control-allow-methods': CORS_ALLOW_METHODS, 'access-control-max-age': '86400' }
    }
  }
  return {}
}

const fingerprint = async (token: string) => {
  const bytes = new TextEncoder().encode(token)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const randomOAuthSecret = (prefix: string, byteLen = 32) => {
  const bytes = new Uint8Array(byteLen)
  crypto.getRandomValues(bytes)
  return `${prefix}${base64Url(bytes)}`
}

const pkceS256 = async (verifier: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64Url(new Uint8Array(digest))
}

const safeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const isAllowedRedirectUri = (raw: string): boolean => {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:') return true
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) return true
    return false
  } catch {
    return false
  }
}

const parseOAuthParams = async (req: Request): Promise<Record<string, string>> => {
  const ct = (req.headers.get('content-type') ?? '').toLowerCase()
  const out: Record<string, string> = {}
  if (ct.includes('application/json')) {
    const obj = await req.json().catch(() => ({}))
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        if (v !== undefined && v !== null) out[k] = String(v)
      }
    }
    return out
  }
  const text = await req.text().catch(() => '')
  const params = new URLSearchParams(text)
  for (const [k, v] of params.entries()) out[k] = v
  return out
}

const renderAuthorizePage = (opts: {
  actionUrl: string
  clientId: string
  clientName: string
  redirectUri: string
  state: string
  scope: string
  codeChallenge: string
  codeChallengeMethod: string
  error?: string
}) => {
  const errHtml = opts.error
    ? `<div class="err">${escapeHtml(opts.error)}</div>`
    : ''
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Authorize JFX Journal MCP</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#0a0a0a;color:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
    .card{width:100%;max-width:420px;background:#121212;border:1px solid #262626;border-radius:18px;padding:28px;box-shadow:0 20px 60px rgba(0,0,0,.55)}
    .badge{display:inline-flex;align-items:center;gap:8px;padding:6px 10px;border-radius:999px;background:rgba(249,115,22,.12);border:1px solid rgba(249,115,22,.35);color:#fb923c;font-size:12px;font-weight:600;margin-bottom:16px}
    h1{margin:0 0 8px;font-size:22px;letter-spacing:-.02em}
    p{margin:0 0 18px;font-size:14px;line-height:1.5;color:#a3a3a3}
    label{display:block;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:#a3a3a3;margin-bottom:8px}
    input[type="password"],input[type="text"]{width:100%;padding:12px 14px;border-radius:12px;border:1px solid #303030;background:#0a0a0a;color:#fff;font-size:14px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;outline:none}
    input:focus{border-color:#f97316}
    .hint{margin-top:8px;font-size:12px;color:#737373;line-height:1.45}
    .err{margin:0 0 14px;padding:10px 12px;border-radius:10px;background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.4);color:#fca5a5;font-size:13px}
    .actions{margin-top:20px;display:flex;gap:10px}
    button,.cancel{flex:1;height:44px;border-radius:12px;font-size:14px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;text-decoration:none}
    button{border:none;background:#f97316;color:#0a0a0a}
    button:hover{background:#fb923c}
    .cancel{border:1px solid #2e2e2e;background:transparent;color:#d4d4d4}
    .meta{margin-top:16px;padding-top:14px;border-top:1px solid #222;font-size:12px;color:#737373;word-break:break-all}
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">JFX Journal · MCP OAuth</div>
    <h1>Connect ${escapeHtml(opts.clientName)}</h1>
    <p>Paste your JFX API key to authorize this client. Access stays scoped to that key&rsquo;s portfolio and permissions, and revoking the key in JFX disconnects it immediately.</p>
    ${errHtml}
    <form method="post" action="${escapeHtml(opts.actionUrl)}">
      <input type="hidden" name="client_id" value="${escapeHtml(opts.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(opts.redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(opts.state)}" />
      <input type="hidden" name="scope" value="${escapeHtml(opts.scope)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(opts.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(opts.codeChallengeMethod)}" />
      <label for="api_key">JFX API Key</label>
      <input id="api_key" name="api_key" type="password" placeholder="jfx_pat_..." autocomplete="off" required autofocus />
      <div class="hint">Find or create a key in JFX under <strong>Agent Portfolio Setup</strong> or <strong>Settings &rarr; Developer Tools</strong>.</div>
      <div class="actions">
        <button type="submit">Authorize</button>
      </div>
    </form>
    <div class="meta">Redirecting to: ${escapeHtml(opts.redirectUri)}</div>
  </div>
</body>
</html>`
}

const page = (url: URL) => {
  const requestedPage = Number(url.searchParams.get('page') ?? 1)
  const requestedLimit = Number(url.searchParams.get('limit') ?? 20)
  return { page: Math.max(1, Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1), limit: Math.min(100, Math.max(1, Number.isFinite(requestedLimit) ? Math.floor(requestedLimit) : 20)) }
}

const cleanBody = (body: Record<string, unknown>) => {
  const { id: _id, user_id: _userId, created_at: _created, updated_at: _updated, deleted_at: _deleted, ...safe } = body
  return safe
}

const isUuid = (value: string | undefined) => Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))

// Postgres numerics arrive as JS floats with spilled precision artifacts
// (e.g. entry_price 0.000011158099999999999). Trim to 8 decimals — FX prices
// carry at most ~6 significant decimals (JPY 3, metals 2), so nothing
// meaningful is lost; 16-digit float noise disappears.
const roundFixed = (v: unknown) => {
  const n = Number(v)
  if (!Number.isFinite(n) || Number.isInteger(n as number)) return v
  return Number(n.toFixed(8))
}
const normalizeTrade = (t: any) => {
  if (!t || typeof t !== 'object') return t
  return {
    ...t,
    entry_price: roundFixed(t.entry_price),
    exit_price: roundFixed(t.exit_price),
    pnl: roundFixed(t.pnl),
  }
}

// ---------------------------------------------------------------------------
// Discipline (checklists) + trading-locks + economic-calendar helpers.
// ---------------------------------------------------------------------------
const CHECKLIST_PHASES = new Set(['pre-entry', 'in-trade', 'post-trade'])
const MAX_TEMPLATES = 50
const MAX_TEMPLATE_ITEMS = 200
const MAX_ITEM_TEXT = 500
const MAX_TEMPLATE_NAME = 100
const MAX_DISCIPLINE_PAYLOAD = 200 * 1024
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
const LOCK_UNLOCK_COOLDOWN_MS = 24 * 60 * 60 * 1000
const CALENDAR_CACHE_TTL_MS = 15 * 60 * 1000

let calendarCache: { data: any[]; at: number } | null = null

const asTrimmedString = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  const s = v.trim()
  return s.length >= 1 && s.length <= max ? s : null
}

/** Whitelist-validate a checklist template array (ChecklistTemplate[] shape). */
const validateChecklistTemplates = (raw: unknown): { ok: boolean; templates?: any[]; error?: string } => {
  if (!Array.isArray(raw)) return { ok: false, error: 'templates_must_be_array' }
  if (raw.length > MAX_TEMPLATES) return { ok: false, error: 'too_many_templates' }
  const out: any[] = []
  for (const t of raw) {
    if (!t || typeof t !== 'object') return { ok: false, error: 'template_not_object' }
    const name = asTrimmedString(t.name, MAX_TEMPLATE_NAME) ?? (t.name === undefined || t.name === null ? 'My Checklist' : null)
    if (!name) return { ok: false, error: 'invalid_template_name' }
    let id = typeof t.id === 'string' && SAFE_ID.test(t.id) ? t.id : null
    if (!id) id = `tpl_${crypto.randomUUID()}`.slice(0, 64)
    if (!Array.isArray(t.items)) return { ok: false, error: 'items_must_be_array' }
    if (t.items.length > MAX_TEMPLATE_ITEMS) return { ok: false, error: 'too_many_items' }
    const items: any[] = []
    for (const item of t.items) {
      if (!item || typeof item !== 'object') return { ok: false, error: 'item_not_object' }
      const text = asTrimmedString(item.text, MAX_ITEM_TEXT)
      if (!text) return { ok: false, error: 'invalid_item_text' }
      if (!CHECKLIST_PHASES.has(item.phase)) return { ok: false, error: 'invalid_item_phase' }
      let itemId = typeof item.id === 'string' && SAFE_ID.test(item.id) ? item.id : null
      if (!itemId) itemId = `rule_${crypto.randomUUID()}`.slice(0, 64)
      items.push({ id: itemId, text, phase: item.phase })
    }
    out.push({
      id,
      name,
      isActive: t.isActive === true,
      createdAt: typeof t.createdAt === 'string' ? t.createdAt : new Date().toISOString(),
      // Preserve the writer's per-template stamp so the app's per-template
      // last-writer-wins merge is not destroyed by a blanket "now" on PUT.
      updatedAt: typeof t.updatedAt === 'string' && !Number.isNaN(Date.parse(t.updatedAt)) ? t.updatedAt : new Date().toISOString(),
      items,
    })
  }
  return { ok: true, templates: out }
}

const normalizeUnlockAt = (v: unknown): string | null => {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) return null
  return v
}

/**
 * Validate one trading-lock rule from an API payload. Returns a normalized
 * shape (dropping any caller-supplied pendingChange — the server computes
 * that) or an error. Only fields the enforcement engine reads are kept.
 */
const validateLockRule = (
  raw: any,
  needsMaxPerDay: boolean
): { ok: boolean; rule?: any; error?: string } => {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'rule_not_object' }
  const enabled = raw.enabled === true
  const rule: any = { enabled, unlockRequestedAt: normalizeUnlockAt(raw.unlockRequestedAt) }
  if (raw.symbolIds !== undefined && raw.symbolIds !== null) {
    if (!Array.isArray(raw.symbolIds)) return { ok: false, error: 'symbolIds_must_be_array' }
    if (raw.symbolIds.length > 100) return { ok: false, error: 'too_many_symbol_ids' }
    const ids = raw.symbolIds.map((v: unknown) => Number(v)).filter((n: number) => Number.isSafeInteger(n) && n > 0)
    rule.symbolIds = [...new Set(ids)]
    if (raw.symbolNames && typeof raw.symbolNames === 'object' && !Array.isArray(raw.symbolNames)) {
      const names: Record<string, string> = {}
      let count = 0
      for (const [k, v] of Object.entries(raw.symbolNames)) {
        if (count >= 100) break
        if (Number.isSafeInteger(Number(k)) && Number(k) > 0 && typeof v === 'string' && v.length <= 64) {
          names[k] = v
          count++
        }
      }
      rule.symbolNames = names
    }
  }
  if (needsMaxPerDay && raw.maxPerDay !== undefined) {
    const n = Number(raw.maxPerDay)
    if (!Number.isFinite(n) || n < 1 || n > 50) return { ok: false, error: 'maxPerDay_out_of_range' }
    rule.maxPerDay = Math.floor(n)
  } else if (needsMaxPerDay && enabled && raw.maxPerDay === undefined) {
    // Required only to enable: disabling ({enabled:false}) must work without
    // resending the current limit (SKILL.md contract).
    return { ok: false, error: 'maxPerDay_required' }
  }
  if (raw.minLots !== undefined) {
    const n = Number(raw.minLots)
    if (!Number.isFinite(n) || n <= 0 || n > 100) return { ok: false, error: 'minLots_out_of_range' }
    rule.minLots = n
  }
  if (raw.maxLots !== undefined) {
    const n = Number(raw.maxLots)
    if (!Number.isFinite(n) || n <= 0 || n > 100) return { ok: false, error: 'maxLots_out_of_range' }
    rule.maxLots = n
  }
  if (rule.minLots !== undefined && rule.maxLots !== undefined && rule.minLots > rule.maxLots) {
    return { ok: false, error: 'minLots_above_maxLots' }
  }
  return { ok: true, rule }
}

// ---- Lock write semantics (server mirror of the app's discipline engine) ---
//
// Enable / tighten: immediate. Disable: starts (or preserves) the 24h
// cooling-off — the rule keeps enforcing until the countdown elapses.
// Loosen an active rule: queued as pendingChange, binds 24h later.

const finiteBound = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

const lockActive = (rule: any, now: number): boolean =>
  Boolean(rule && rule.enabled === true && (!rule.unlockRequestedAt || Date.parse(rule.unlockRequestedAt) + LOCK_UNLOCK_COOLDOWN_MS > now))

const lockBase = (rule: any, now: number): any => {
  if (!rule) return null
  if (!rule.enabled) return { ...rule, pendingChange: null }
  if (rule.unlockRequestedAt && Date.parse(rule.unlockRequestedAt) + LOCK_UNLOCK_COOLDOWN_MS <= now) {
    return { ...rule, enabled: false, unlockRequestedAt: null, pendingChange: null }
  }
  if (rule.pendingChange && !Number.isFinite(Date.parse(rule.pendingChange.requestedAt))) {
    return { ...rule, pendingChange: null }
  }
  return rule
}

/** Port of app editMaxTrades: tighten now, loosen after 24h. */
const putLockMaxTrades = (current: any, desired: any, now: number): any => {
  const base = lockBase(current, now)
  const wantOn = desired.enabled === true
  const desiredMax = Math.max(1, Math.floor(Number(desired.maxPerDay) || Number(base?.maxPerDay) || 2))

  if (!wantOn) {
    if (!base || !lockActive(base, now)) {
      return { enabled: false, unlockRequestedAt: null, pendingChange: null, maxPerDay: desiredMax }
    }
    return {
      enabled: true,
      unlockRequestedAt: normalizeUnlockAt(base.unlockRequestedAt) ?? new Date(now).toISOString(),
      pendingChange: null,
      maxPerDay: base.maxPerDay,
    }
  }

  if (!lockActive(base, now)) {
    return { enabled: true, maxPerDay: desiredMax, unlockRequestedAt: null, pendingChange: null }
  }

  const currentMax = Math.max(1, Math.floor(Number(base!.maxPerDay) || 1))
  if (desiredMax <= currentMax) {
    return { enabled: true, maxPerDay: desiredMax, unlockRequestedAt: null, pendingChange: null }
  }

  const previous = base!.pendingChange
  const previousValue = Math.max(1, Math.floor(Number(previous?.value?.maxPerDay) || currentMax))
  return {
    enabled: true,
    maxPerDay: currentMax,
    unlockRequestedAt: null,
    pendingChange: {
      value: { maxPerDay: desiredMax },
      requestedAt: desiredMax > previousValue ? new Date(now).toISOString() : (normalizeUnlockAt(previous?.requestedAt) ?? new Date(now).toISOString()),
    },
  }
}

/** Port of app editLotGuard per-bound: tighten now, loosen after 24h. */
const putLockLotGuard = (current: any, desired: any, now: number): any => {
  const base = lockBase(current, now)
  const wantOn = desired.enabled === true
  const wantOffRestore = (rule: any, active: boolean) => {
    const r: any = {
      enabled: active ? true : false,
      unlockRequestedAt: active ? (normalizeUnlockAt(base?.unlockRequestedAt) ?? new Date(now).toISOString()) : null,
      pendingChange: null,
    }
    // Preserve stored bounds unless the caller sends new ones — disabling
    // must not silently drop the limits while the rule cools down.
    const baseMin = finiteBound(base?.minLots)
    const baseMax = finiteBound(base?.maxLots)
    if (baseMin !== undefined) r.minLots = baseMin
    if (baseMax !== undefined) r.maxLots = baseMax
    if (desired.minLots !== undefined) r.minLots = finiteBound(desired.minLots)
    if (desired.maxLots !== undefined) r.maxLots = finiteBound(desired.maxLots)
    return r
  }

  if (!wantOn) return wantOffRestore(base, Boolean(base && lockActive(base, now)))
  if (!lockActive(base, now)) {
    // Enabling from off applies immediately (was storing enabled:false).
    const r: any = { enabled: true, unlockRequestedAt: null, pendingChange: null }
    const mn = desired.minLots !== undefined ? finiteBound(desired.minLots) : finiteBound(base?.minLots)
    const mx = desired.maxLots !== undefined ? finiteBound(desired.maxLots) : finiteBound(base?.maxLots)
    if (mn !== undefined) r.minLots = mn
    if (mx !== undefined) r.maxLots = mx
    return r
  }
  if (base && base.unlockRequestedAt) return wantOffRestore(base, true) // re-enable during cooldown clears it

  const rule: any = { ...base, enabled: true }
  const pendingValue: any = { ...(base!.pendingChange?.value || {}) }
  let requestedAt = normalizeUnlockAt(base!.pendingChange?.requestedAt)
  let resetTimer = false

  const updateBound = (
    field: 'minLots' | 'maxLots',
    tighter: (d: number, c: number) => boolean,
    looser: (d: number | undefined, c: number | undefined) => boolean,
  ) => {
    if (desired[field] === undefined) return
    const c = finiteBound(base![field])
    const d = finiteBound(desired[field])
    const pendingHas = Object.prototype.hasOwnProperty.call(pendingValue, field)
    const previousPending = pendingHas ? finiteBound(pendingValue[field]) : undefined
    if (d === c) { if (pendingHas) delete pendingValue[field]; return }
    if (d !== undefined && (c === undefined || tighter(d, c))) {
      rule[field] = d
      if (pendingHas) delete pendingValue[field]
      return
    }
    pendingValue[field] = d === undefined ? null : d
    // Client parity (editLotGuard): the 24h timer resets only for a NEW
    // pending bound, or loosening beyond the previously pending one —
    // repeated identical PUTs must not keep postponing effectiveness.
    if (!pendingHas) resetTimer = true
    else if (d === undefined) { if (previousPending !== undefined) resetTimer = true }
    else if (previousPending !== undefined && looser(d, previousPending)) resetTimer = true
  }

  updateBound('minLots', (d, c) => d > c, (d, c) => d === undefined || c === undefined || d < c)
  updateBound('maxLots', (d, c) => d < c, (d, c) => d === undefined || c === undefined || d > c)

  if (Object.keys(pendingValue).length === 0) rule.pendingChange = null
  else rule.pendingChange = { value: pendingValue, requestedAt: resetTimer || !requestedAt ? new Date(now).toISOString() : requestedAt }
  return rule
}

/** Port of app editPairWhitelist: removal now, additions after 24h. */
const putLockPairWhitelist = (current: any, desired: any, now: number): any => {
  const base = lockBase(current, now)
  const wantOn = desired.enabled === true
  // Omitting symbolIds means "keep the stored list" (e.g. a bare disable) —
  // never wipe the whitelist to [] while the rule cools down.
  const desiredIds = (desired.symbolIds === undefined
    ? [...new Set(((base?.symbolIds as unknown[] | undefined) || []).map((v: unknown) => Number(v)).filter((n: number) => Number.isFinite(n) && n > 0))]
    : [...new Set((desired.symbolIds as unknown[] || []).map((v: unknown) => Number(v)).filter((n: number) => Number.isFinite(n) && n > 0))]) as number[]

  const restore = (symbolIds: number[], symbolNames: any, active: boolean): any => ({
    enabled: active ? true : false,
    unlockRequestedAt: active ? (normalizeUnlockAt(base?.unlockRequestedAt) ?? new Date(now).toISOString()) : null,
    pendingChange: null,
    symbolIds,
    symbolNames,
  })

  if (!wantOn) return restore(desiredIds, desired.symbolNames !== undefined ? desired.symbolNames : (base?.symbolNames || {}), Boolean(base && lockActive(base, now)))
  if (!lockActive(base, now)) {
    // Enabling from off applies immediately (was storing enabled:false).
    return {
      enabled: true,
      unlockRequestedAt: null,
      pendingChange: null,
      symbolIds: desiredIds,
      symbolNames: { ...(base?.symbolNames || {}), ...(desired.symbolNames || {}) },
    }
  }
  if (base && base.unlockRequestedAt) {
    return restore(desiredIds, { ...(base.symbolNames || {}), ...(desired.symbolNames || {}) }, true)
  }

  const currentIds = (base!.symbolIds || []).map((v: unknown) => Number(v)).filter((n: number) => Number.isFinite(n))
  const currentIdsUnique = [...new Set(currentIds)] as number[]
  const desiredSet = new Set<number>(desiredIds)
  const retained = currentIdsUnique.filter((id) => desiredSet.has(id))
  // A live rule must never end up emptier than "no pairs left" — that would
  // silently block every symbol.
  if (currentIdsUnique.length > 0 && retained.length === 0) return { ...base }
  const additions = desiredIds.filter((id) => !currentIdsUnique.includes(id))
  const names = { ...(base!.symbolNames || {}), ...(desired.symbolNames || {}) }
  const result: any = { enabled: true, unlockRequestedAt: null, symbolIds: retained, symbolNames: names, pendingChange: null }
  if (additions.length === 0) return result

  const previous = base!.pendingChange
  const previousIds = ((previous?.value?.symbolIds) || []).map((v: unknown) => Number(v)).filter((n: number) => Number.isFinite(n))
  const allPreviouslyPending = desiredIds.every((id: number) => previousIds.includes(id))
  result.pendingChange = {
    value: { symbolIds: desiredIds, symbolNames: names },
    requestedAt: previous && allPreviouslyPending ? normalizeUnlockAt(previous.requestedAt) : new Date(now).toISOString(),
  }
  return result
}

/** True when any lock rule is still enforcing (enabled or cooling down). */
const anyLockActive = (locks: any): boolean => {
  for (const key of ['pairWhitelist', 'maxTrades', 'lotGuard']) {
    const r = locks?.[key]
    if (!r || r.enabled !== true) continue
    const req = r.unlockRequestedAt ?? null
    if (!req) return true
    if (Date.parse(req) + LOCK_UNLOCK_COOLDOWN_MS > Date.now()) return true
  }
  return false
}

/** Normalize an existing stored lock doc: expired cooling → off, elapsed pending → applied. */
const normalizeStoredLockDoc = (locks: any, now = Date.now()): any => {
  if (!locks || typeof locks !== 'object') return locks
  const out: any = { ...locks }
  const pw = locks.pairWhitelist
  if (pw) {
    const base = lockBase(pw, now)
    if (base?.pendingChange && base.pendingChange.requestedAt && Date.parse(base.pendingChange.requestedAt) + LOCK_UNLOCK_COOLDOWN_MS <= now) {
      const value = base.pendingChange.value || {}
      const ids = Array.isArray(value.symbolIds)
        ? [...new Set(value.symbolIds.map((v: unknown) => Number(v)).filter((n: number) => Number.isFinite(n) && n > 0))]
        : base.symbolIds
      out.pairWhitelist = {
        ...base,
        symbolIds: Array.isArray(ids) && ids.length === 0 && base.symbolIds?.length > 0 ? base.symbolIds : ids,
        symbolNames: value.symbolNames && typeof value.symbolNames === 'object' && !Array.isArray(value.symbolNames)
          ? { ...base.symbolNames, ...value.symbolNames }
          : base.symbolNames,
        pendingChange: null,
      }
    } else {
      out.pairWhitelist = base
    }
  }
  const mx = locks.maxTrades
  if (mx) {
    const base = lockBase(mx, now)
    if (base?.pendingChange && base.pendingChange.requestedAt && Date.parse(base.pendingChange.requestedAt) + LOCK_UNLOCK_COOLDOWN_MS <= now) {
      const pendingMax = Number(base.pendingChange.value?.maxPerDay)
      out.maxTrades = { ...base, maxPerDay: Number.isFinite(pendingMax) ? Math.max(1, Math.floor(pendingMax)) : base.maxPerDay, pendingChange: null }
    } else {
      out.maxTrades = base
    }
  }
  const lg = locks.lotGuard
  if (lg) {
    const base = lockBase(lg, now)
    if (base?.pendingChange && base.pendingChange.requestedAt && Date.parse(base.pendingChange.requestedAt) + LOCK_UNLOCK_COOLDOWN_MS <= now) {
      const value = base.pendingChange.value || {}
      out.lotGuard = { ...base, pendingChange: null }
      if (Object.prototype.hasOwnProperty.call(value, 'minLots')) out.lotGuard.minLots = finiteBound(value.minLots)
      if (Object.prototype.hasOwnProperty.call(value, 'maxLots')) out.lotGuard.maxLots = finiteBound(value.maxLots)
    } else {
      out.lotGuard = base
    }
  }
  return out
}

/** Normalize a ForexFactory CDN row into the calendar shape. */
const normalizeCalendarRow = (item: any): any | null => {
  try {
    const d = new Date(item?.date)
    if (Number.isNaN(d.getTime())) return null
    return {
      event: String(item?.title || ''),
      currency: String(item?.country || ''),
      date: d.toISOString().split('T')[0],
      time: d.toISOString().split('T')[1].slice(0, 8),
      impact: String(item?.impact || 'Low').toLowerCase(),
      forecast: String(item?.forecast || ''),
      previous: String(item?.previous || ''),
      actual: String(item?.actual || ''),
      source: 'forexfactory-cdn',
    }
  } catch {
    return null
  }
}

Deno.serve(async (req) => {
  const started = performance.now()
  const responseHeaders = cors(req)
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: responseHeaders })
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return json({ error: 'server_not_configured' }, 500, responseHeaders)

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  const rawToken = extractRawKey(req)
  const url = new URL(req.url)
  const afterFn = url.pathname.replace(/^.*\/jfx-api(?=\/|$)/, '')
  const publicBase = `${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/jfx-api`
  const mcpResourceUrl = `${publicBase}/mcp`
  const protectedResourceMetadataUrl = `${publicBase}/.well-known/oauth-protected-resource`
  const oauthHeaders = { ...responseHeaders, 'access-control-allow-origin': '*', 'access-control-allow-headers': CORS_ALLOW_HEADERS, 'access-control-allow-methods': CORS_ALLOW_METHODS }

  // --- OAuth 2.0 Discovery & Flow (for Gemini Connected Apps & MCP clients) -
  if (afterFn === '/.well-known/oauth-protected-resource' || afterFn.startsWith('/.well-known/oauth-protected-resource/')) {
    return json({
      resource: mcpResourceUrl,
      authorization_servers: [publicBase],
      bearer_methods_supported: ['header'],
      scopes_supported: OAUTH_SCOPES_SUPPORTED,
    }, 200, oauthHeaders)
  }

  if (
    afterFn === '/.well-known/oauth-authorization-server' ||
    afterFn.startsWith('/.well-known/oauth-authorization-server/') ||
    afterFn === '/.well-known/openid-configuration' ||
    afterFn.startsWith('/.well-known/openid-configuration/')
  ) {
    return json({
      issuer: publicBase,
      authorization_endpoint: `${publicBase}/oauth/authorize`,
      token_endpoint: `${publicBase}/oauth/token`,
      registration_endpoint: `${publicBase}/oauth/register`,
      revocation_endpoint: `${publicBase}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256', 'plain'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: OAUTH_SCOPES_SUPPORTED,
    }, 200, oauthHeaders)
  }

  if (afterFn === '/oauth/register' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}))
    const redirectUris = Array.isArray(body?.redirect_uris)
      ? body.redirect_uris.filter((u: unknown): u is string => typeof u === 'string' && isAllowedRedirectUri(u))
      : []
    if (redirectUris.length === 0) {
      return json({ error: 'invalid_redirect_uri', error_description: 'At least one valid https (or localhost) redirect_uri is required.' }, 400, oauthHeaders)
    }
    const clientName = typeof body?.client_name === 'string' && body.client_name.trim()
      ? body.client_name.trim().slice(0, 100)
      : 'MCP Client'
    const authMethod = typeof body?.token_endpoint_auth_method === 'string' && ['none', 'client_secret_post', 'client_secret_basic'].includes(body.token_endpoint_auth_method)
      ? body.token_endpoint_auth_method
      : 'client_secret_post'
    const clientId = randomOAuthSecret('jfx_cid_', 16)
    const clientSecret = authMethod === 'none' ? null : randomOAuthSecret('jfx_cs_', 24)
    const clientSecretHash = clientSecret ? await fingerprint(clientSecret) : null
    const grantTypes = Array.isArray(body?.grant_types) && body.grant_types.length > 0
      ? body.grant_types
      : ['authorization_code', 'refresh_token']
    const responseTypes = Array.isArray(body?.response_types) && body.response_types.length > 0
      ? body.response_types
      : ['code']

    const { error: regErr } = await admin.from('mcp_oauth_clients').insert({
      client_id: clientId,
      client_secret_hash: clientSecretHash,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: authMethod,
    })
    if (regErr) {
      console.error('oauth register failed', regErr.message)
      return json({ error: 'server_error' }, 500, oauthHeaders)
    }
    return json({
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: authMethod,
    }, 201, oauthHeaders)
  }

  if (afterFn === '/oauth/authorize') {
    const htmlHeaders = {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
    }
    const consentPageBase = (Deno.env.get('MCP_OAUTH_CONSENT_URL') ?? 'https://jfx8.vercel.app/oauth/authorize.html').trim()
    if (req.method === 'GET') {
      const responseType = url.searchParams.get('response_type') ?? ''
      const clientId = url.searchParams.get('client_id') ?? ''
      const redirectUri = url.searchParams.get('redirect_uri') ?? ''
      const state = url.searchParams.get('state') ?? ''
      const scope = url.searchParams.get('scope') ?? 'mcp'
      const codeChallenge = url.searchParams.get('code_challenge') ?? ''
      const codeChallengeMethod = url.searchParams.get('code_challenge_method') ?? (codeChallenge ? 'S256' : '')
      if (responseType !== 'code') {
        return json({ error: 'unsupported_response_type', error_description: 'Only response_type=code is supported.' }, 400, oauthHeaders)
      }
      if (!clientId || !redirectUri || !isAllowedRedirectUri(redirectUri)) {
        return json({ error: 'invalid_request', error_description: 'Missing or invalid client_id or redirect_uri.' }, 400, oauthHeaders)
      }
      const { data: client } = await admin.from('mcp_oauth_clients').select('client_name,redirect_uris').eq('client_id', clientId).maybeSingle()
      const clientName = (client as any)?.client_name || 'External MCP Client'
      if (client && Array.isArray((client as any).redirect_uris) && (client as any).redirect_uris.length > 0) {
        if (!(client as any).redirect_uris.includes(redirectUri)) {
          return json({ error: 'invalid_redirect_uri', error_description: 'redirect_uri does not match registered client.' }, 400, oauthHeaders)
        }
      }
      const target = new URL(consentPageBase)
      target.searchParams.set('response_type', 'code')
      target.searchParams.set('client_id', clientId)
      target.searchParams.set('client_name', clientName)
      target.searchParams.set('redirect_uri', redirectUri)
      if (state) target.searchParams.set('state', state)
      target.searchParams.set('scope', scope)
      if (codeChallenge) target.searchParams.set('code_challenge', codeChallenge)
      if (codeChallengeMethod) target.searchParams.set('code_challenge_method', codeChallengeMethod)
      return new Response(null, { status: 302, headers: { ...oauthHeaders, location: target.toString(), 'cache-control': 'no-store' } })
    }

    if (req.method === 'POST') {
      const wantsJson = (req.headers.get('accept') ?? '').toLowerCase().includes('application/json') || (req.headers.get('content-type') ?? '').toLowerCase().includes('application/json')
      const form = await parseOAuthParams(req)
      const clientId = form.client_id ?? ''
      const redirectUri = form.redirect_uri ?? ''
      const state = form.state ?? ''
      const scope = form.scope || 'mcp'
      const codeChallenge = form.code_challenge ?? ''
      const codeChallengeMethod = form.code_challenge_method ?? (codeChallenge ? 'S256' : '')
      const pastedKey = stripScheme(form.api_key ?? '')

      if (!clientId || !redirectUri || !isAllowedRedirectUri(redirectUri)) {
        return json({ error: 'invalid_request', error_description: 'Missing or invalid client_id or redirect_uri.' }, 400, oauthHeaders)
      }
      const { data: client } = await admin.from('mcp_oauth_clients').select('client_name,redirect_uris').eq('client_id', clientId).maybeSingle()
      const clientName = (client as any)?.client_name || 'External MCP Client'
      if (client && Array.isArray((client as any).redirect_uris) && (client as any).redirect_uris.length > 0) {
        if (!(client as any).redirect_uris.includes(redirectUri)) {
          return json({ error: 'invalid_redirect_uri', error_description: 'redirect_uri does not match registered client.' }, 400, oauthHeaders)
        }
      }

      const showError = (msg: string) => wantsJson
        ? json({ error: 'access_denied', error_description: msg }, 400, oauthHeaders)
        : new Response(renderAuthorizePage({
          actionUrl: `${publicBase}/oauth/authorize`,
          clientId,
          clientName,
          redirectUri,
          state,
          scope,
          codeChallenge,
          codeChallengeMethod,
          error: msg,
        }), { status: 400, headers: htmlHeaders })

      if (!TOKEN_PATTERN.test(pastedKey)) {
        return showError('Invalid API key format. Paste your full key starting with jfx_pat_.')
      }
      const pastedHash = await fingerprint(pastedKey)
      const { data: apiKeyRow } = await admin.from('api_keys').select('id,expires_at').eq('key_hash', pastedHash).maybeSingle()
      if (!apiKeyRow) {
        return showError('API key not found or revoked. Create a new key in JFX and try again.')
      }
      if ((apiKeyRow as any).expires_at && new Date((apiKeyRow as any).expires_at).getTime() <= Date.now()) {
        return showError('This API key has expired. Create a new key in JFX and try again.')
      }

      const code = randomOAuthSecret('jfx_code_', 24)
      const codeHash = await fingerprint(code)
      const expiresAt = new Date(Date.now() + OAUTH_CODE_TTL_MS).toISOString()
      const { error: codeErr } = await admin.from('mcp_oauth_codes').insert({
        code_hash: codeHash,
        client_id: clientId,
        api_key_id: (apiKeyRow as any).id,
        redirect_uri: redirectUri,
        scope,
        code_challenge: codeChallenge || null,
        code_challenge_method: codeChallenge ? (codeChallengeMethod || 'S256') : null,
        expires_at: expiresAt,
      })
      if (codeErr) {
        console.error('oauth authorize code insert failed', codeErr.message)
        return showError('Could not issue authorization code. Please try again.')
      }

      const redirectTarget = new URL(redirectUri)
      redirectTarget.searchParams.set('code', code)
      if (state) redirectTarget.searchParams.set('state', state)
      if (wantsJson) {
        return json({ redirect_to: redirectTarget.toString() }, 200, { ...oauthHeaders, 'cache-control': 'no-store' })
      }
      return new Response(null, { status: 302, headers: { location: redirectTarget.toString(), 'cache-control': 'no-store' } })
    }
    return json({ error: 'method_not_allowed' }, 405, oauthHeaders)
  }

  if (afterFn === '/oauth/token' && req.method === 'POST') {
    const params = await parseOAuthParams(req)
    let clientId = params.client_id ?? ''
    let clientSecret = params.client_secret ?? ''
    const authHeader = req.headers.get('authorization') ?? ''
    if (authHeader.toLowerCase().startsWith('basic ')) {
      try {
        const decoded = atob(authHeader.slice(6).trim())
        const sep = decoded.indexOf(':')
        if (sep >= 0) {
          clientId = clientId || decodeURIComponent(decoded.slice(0, sep))
          clientSecret = clientSecret || decodeURIComponent(decoded.slice(sep + 1))
        }
      } catch {
        // Ignore malformed basic auth
      }
    }

    const verifyClient = async (cid: string): Promise<boolean> => {
      if (!cid) return false
      const { data: client } = await admin.from('mcp_oauth_clients').select('client_secret_hash').eq('client_id', cid).maybeSingle()
      const secretHash = (client as any)?.client_secret_hash as string | null | undefined
      if (!secretHash) return true
      if (!clientSecret) return false
      return safeEqual(await fingerprint(clientSecret), secretHash)
    }

    const grantType = params.grant_type ?? ''
    if (grantType === 'authorization_code') {
      const code = params.code ?? ''
      const redirectUri = params.redirect_uri ?? ''
      const codeVerifier = params.code_verifier ?? ''
      if (!code) return json({ error: 'invalid_request', error_description: 'Missing authorization code.' }, 400, oauthHeaders)
      const codeHash = await fingerprint(code)
      const { data: codeRow } = await admin.from('mcp_oauth_codes').select('*').eq('code_hash', codeHash).maybeSingle()
      if (!codeRow) return json({ error: 'invalid_grant', error_description: 'Authorization code not found.' }, 400, oauthHeaders)
      const cr = codeRow as any
      if (cr.used_at) return json({ error: 'invalid_grant', error_description: 'Authorization code already used.' }, 400, oauthHeaders)
      if (new Date(cr.expires_at).getTime() <= Date.now()) return json({ error: 'invalid_grant', error_description: 'Authorization code expired.' }, 400, oauthHeaders)
      if (clientId && cr.client_id !== clientId) return json({ error: 'invalid_grant', error_description: 'client_id mismatch.' }, 400, oauthHeaders)
      if (!(await verifyClient(cr.client_id))) return json({ error: 'invalid_client', error_description: 'Client authentication failed.' }, 401, oauthHeaders)
      if (redirectUri && cr.redirect_uri !== redirectUri) return json({ error: 'invalid_grant', error_description: 'redirect_uri mismatch.' }, 400, oauthHeaders)

      if (cr.code_challenge) {
        if (!codeVerifier) return json({ error: 'invalid_grant', error_description: 'Missing code_verifier.' }, 400, oauthHeaders)
        const method = (cr.code_challenge_method || 'S256').toUpperCase()
        const computed = method === 'PLAIN' ? codeVerifier : await pkceS256(codeVerifier)
        if (!safeEqual(computed, cr.code_challenge)) {
          return json({ error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed.' }, 400, oauthHeaders)
        }
      }

      const { data: marked } = await admin
        .from('mcp_oauth_codes')
        .update({ used_at: new Date().toISOString() })
        .eq('code_hash', codeHash)
        .is('used_at', null)
        .select('code_hash')
        .maybeSingle()
      if (!marked) return json({ error: 'invalid_grant', error_description: 'Authorization code already used.' }, 400, oauthHeaders)

      const accessToken = randomOAuthSecret('jfx_oat_', 32)
      const refreshToken = randomOAuthSecret('jfx_ort_', 32)
      const accessExpiresAt = new Date(Date.now() + OAUTH_ACCESS_TTL_MS).toISOString()
      const refreshExpiresAt = new Date(Date.now() + OAUTH_REFRESH_TTL_MS).toISOString()
      const { error: tokErr } = await admin.from('mcp_oauth_tokens').insert({
        access_token_hash: await fingerprint(accessToken),
        refresh_token_hash: await fingerprint(refreshToken),
        client_id: cr.client_id,
        api_key_id: cr.api_key_id,
        scope: cr.scope || 'mcp',
        access_expires_at: accessExpiresAt,
        refresh_expires_at: refreshExpiresAt,
      })
      if (tokErr) {
        console.error('oauth token insert failed', tokErr.message)
        return json({ error: 'server_error' }, 500, oauthHeaders)
      }
      return json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
        refresh_token: refreshToken,
        scope: cr.scope || 'mcp',
      }, 200, { ...oauthHeaders, 'cache-control': 'no-store' })
    }

    if (grantType === 'refresh_token') {
      const refreshToken = params.refresh_token ?? ''
      if (!refreshToken) return json({ error: 'invalid_request', error_description: 'Missing refresh_token.' }, 400, oauthHeaders)
      const refreshHash = await fingerprint(refreshToken)
      const { data: tokRow } = await admin.from('mcp_oauth_tokens').select('*').eq('refresh_token_hash', refreshHash).maybeSingle()
      if (!tokRow) return json({ error: 'invalid_grant', error_description: 'Refresh token not found.' }, 400, oauthHeaders)
      const tr = tokRow as any
      if (tr.revoked_at) return json({ error: 'invalid_grant', error_description: 'Refresh token revoked.' }, 400, oauthHeaders)
      if (tr.refresh_expires_at && new Date(tr.refresh_expires_at).getTime() <= Date.now()) {
        return json({ error: 'invalid_grant', error_description: 'Refresh token expired.' }, 400, oauthHeaders)
      }
      if (!(await verifyClient(tr.client_id))) return json({ error: 'invalid_client', error_description: 'Client authentication failed.' }, 401, oauthHeaders)

      const { data: apiKeyRow } = await admin.from('api_keys').select('id,expires_at').eq('id', tr.api_key_id).maybeSingle()
      if (!apiKeyRow) return json({ error: 'invalid_grant', error_description: 'Linked API key was revoked.' }, 400, oauthHeaders)
      if ((apiKeyRow as any).expires_at && new Date((apiKeyRow as any).expires_at).getTime() <= Date.now()) {
        return json({ error: 'invalid_grant', error_description: 'Linked API key has expired.' }, 400, oauthHeaders)
      }

      const newAccessToken = randomOAuthSecret('jfx_oat_', 32)
      const newAccessExpiresAt = new Date(Date.now() + OAUTH_ACCESS_TTL_MS).toISOString()
      const { error: updErr } = await admin
        .from('mcp_oauth_tokens')
        .update({
          access_token_hash: await fingerprint(newAccessToken),
          access_expires_at: newAccessExpiresAt,
          last_used_at: new Date().toISOString(),
        })
        .eq('id', tr.id)
      if (updErr) {
        console.error('oauth token refresh failed', updErr.message)
        return json({ error: 'server_error' }, 500, oauthHeaders)
      }
      return json({
        access_token: newAccessToken,
        token_type: 'Bearer',
        expires_in: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
        refresh_token: refreshToken,
        scope: tr.scope || 'mcp',
      }, 200, { ...oauthHeaders, 'cache-control': 'no-store' })
    }

    return json({ error: 'unsupported_grant_type', error_description: 'Supported grants: authorization_code, refresh_token.' }, 400, oauthHeaders)
  }

  if (afterFn === '/oauth/revoke' && req.method === 'POST') {
    const params = await parseOAuthParams(req)
    const token = params.token ?? ''
    if (token) {
      const h = await fingerprint(token)
      const nowIso = new Date().toISOString()
      await admin.from('mcp_oauth_tokens').update({ revoked_at: nowIso }).or(`access_token_hash.eq.${h},refresh_token_hash.eq.${h}`)
    }
    return new Response(null, { status: 200, headers: oauthHeaders })
  }

  const path = (afterFn === '/mcp' || afterFn.startsWith('/mcp/') || afterFn === '/v1/mcp')
    ? '/mcp'
    : afterFn.indexOf('/v1/') >= 0
      ? afterFn.slice(afterFn.indexOf('/v1/'))
      : afterFn
  let key: ApiKey | null = null

  const audit = async (status: number) => {
    if (!key) return
    await admin.from('api_key_audit').insert({
      key_id: key.id, user_id: key.user_id, portfolio_id: key.portfolio_id ?? null,
      method: req.method, path,
      status, duration_ms: Math.round(performance.now() - started),
      user_agent: req.headers.get('user-agent'),
    })
  }
  const respond = async (body: unknown, status = 200, extra: Record<string, string> = {}) => {
    await audit(status)
    return json(body, status, { ...responseHeaders, ...extra })
  }
  const unauthHeaders = path === '/mcp'
    ? { ...responseHeaders, 'www-authenticate': `Bearer realm="jfx-mcp", resource_metadata="${protectedResourceMetadataUrl}"` }
    : responseHeaders

  if (!rawToken) return json({ error: 'missing_api_key', message: 'Missing X-API-Key or Authorization header. Send X-API-Key: jfx_pat_... or Authorization: Bearer jfx_pat_...' }, 401, unauthHeaders)
  if (OAUTH_ACCESS_PATTERN.test(rawToken)) {
    const oatHash = await fingerprint(rawToken)
    const { data: tokRow } = await admin.from('mcp_oauth_tokens').select('id,api_key_id,access_expires_at,revoked_at').eq('access_token_hash', oatHash).maybeSingle()
    if (!tokRow || (tokRow as any).revoked_at || new Date((tokRow as any).access_expires_at).getTime() <= Date.now()) {
      return json({ error: 'invalid_token', message: 'OAuth access token is invalid or expired.' }, 401, unauthHeaders)
    }
    const { data: foundKey } = await admin.from('api_keys').select('id,user_id,scopes,expires_at,portfolio_id').eq('id', (tokRow as any).api_key_id).maybeSingle()
    key = foundKey as ApiKey | null
    if (!key) return json({ error: 'invalid_token', message: 'The JFX API key linked to this OAuth token was revoked.' }, 401, unauthHeaders)
    void admin.from('mcp_oauth_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', (tokRow as any).id)
  } else {
    if (!TOKEN_PATTERN.test(rawToken)) return json({ error: 'malformed_token', message: 'Malformed API key. Copy the full key from Settings → Developer Tools (it starts with jfx_pat_); do not truncate or URL-encode it.' }, 401, unauthHeaders)
    const keyHash = await fingerprint(rawToken)
    const { data: foundKey } = await admin.from('api_keys').select('id,user_id,scopes,expires_at,portfolio_id').eq('key_hash', keyHash).maybeSingle()
    key = foundKey as ApiKey | null
    if (!key) return json({ error: 'invalid_token', message: 'API key not recognised (revoked or never issued). Create a new one in Settings → Developer Tools.' }, 401, unauthHeaders)
  }
  if (key.expires_at && new Date(key.expires_at).getTime() <= Date.now()) return respond({ error: 'expired_token', message: 'This API key has expired. Create a new one in Settings → Developer Tools.' }, 401, path === '/mcp' ? { 'www-authenticate': `Bearer realm="jfx-mcp", resource_metadata="${protectedResourceMetadataUrl}"` } : {})

  // Freeze guard: when an Agent portfolio is frozen in the app, block ALL API
  // & MCP access (reads and writes) until the user taps Resume.
  if (key.portfolio_id) {
    const { data: pfFreeze } = await admin
      .from('portfolios')
      .select('is_frozen')
      .eq('id', key.portfolio_id)
      .maybeSingle()
    if ((pfFreeze as any)?.is_frozen === true) {
      return respond(
        {
          error: 'agent_frozen',
          message: 'This agent portfolio is frozen. Resume it in JFX to re-enable API and MCP access.',
        },
        423,
      )
    }
  }

  // 429 only when the limiter explicitly denies; RPC/transport errors are 503
  // so a missing migration is never misreported as "rate limited".
  const { data: allowed, error: rateError } = await admin.rpc('consume_api_key_rate_limit', { p_user_id: key.user_id, p_key_id: key.id })
  if (rateError) return respond({ error: 'rate_limiter_unavailable', message: 'Rate-limiter check failed on the server. Try again shortly.' }, 503)
  if (!allowed) return respond({ error: 'rate_limited', message: 'Too many requests for this key. Wait 60s and retry.', retry_after: 60 }, 429, { 'retry-after': '60' })

  const hasScope = (need: string) => {
    const scopes = key!.scopes || []
    if (scopes.includes(need)) return true
    // Imply read from write for ergonomic keys (trades:write => trades:read,
    // notes:write => notes:read, checklists:write => checklists:read, …)
    if (need.endsWith(':read') && scopes.includes(need.slice(0, -5) + ':write')) return true
    return false
  }
  const requireScope = async (scope: string) => hasScope(scope)
    ? null
    : respond({ error: 'insufficient_scope', need: scope, have: key!.scopes, message: scope === 'trades:write' ? 'This key lacks trades:write. Recreate it in Settings → Developer Tools with trades:write enabled.' : `This key lacks ${scope}. Recreate it with the required scope.`, hint: scope === 'trades:write' ? 'Recreate the key in Settings → Developer Tools with trades:write enabled' : `Requires ${scope}` }, 403)
  const touch = () => admin.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', key!.id)
  const boundPortfolioId = key.portfolio_id ?? null
  const portfolioScopeMismatch = async (explicit: unknown) => {
    if (!boundPortfolioId || explicit === undefined || explicit === null || explicit === '') return null
    if (String(explicit) !== boundPortfolioId) {
      return respond({ error: 'portfolio_scope_mismatch', message: 'This API key is bound to a specific Agent portfolio and cannot access another. Omit portfolio_id or use the bound portfolio id.' }, 403)
    }
    return null
  }

  try {
    // --- MCP (Model Context Protocol) Streamable HTTP endpoint ---------------
    if (path === '/mcp') {
      if (req.method === 'DELETE') {
        return new Response(null, { status: 204, headers: responseHeaders })
      }
      if (req.method === 'GET') {
        const accept = (req.headers.get('accept') ?? '').toLowerCase()
        if (accept.includes('text/event-stream')) {
          return respond({ error: 'sse_not_supported', message: 'Use POST /mcp for JSON-RPC 2.0 requests.' }, 405, { allow: 'POST, DELETE, OPTIONS' })
        }
        void touch()
        return respond({ name: 'jfx-journal', version: '1.0.0', protocol: 'mcp', endpoint: '/mcp', boundPortfolioId })
      }
      if (req.method !== 'POST') {
        return respond({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST, DELETE, OPTIONS' })
      }

      let payload: unknown
      try {
        payload = await req.json()
      } catch {
        return respond({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
      }

      const mcpTools: Array<{
        name: string
        description: string
        inputSchema: Record<string, unknown>
      }> = []
      if (hasScope('trades:read')) {
        mcpTools.push({
          name: 'list_trades',
          description: 'List journaled trades for the active scope (newest first).',
          inputSchema: {
            type: 'object',
            properties: {
              limit: { type: 'number', description: 'Max trades to return (1-100, default 20).' },
              status: { type: 'string', enum: ['open', 'closed'], description: 'Filter open or closed trades.' },
              pair: { type: 'string', description: 'Filter by pair symbol, e.g. EURUSD.' },
              from: { type: 'string', description: 'Start date YYYY-MM-DD.' },
              to: { type: 'string', description: 'End date YYYY-MM-DD.' },
            },
          },
        })
        mcpTools.push({
          name: 'get_analytics_summary',
          description: 'Get total trades, wins, losses, win rate, and total PnL.',
          inputSchema: {
            type: 'object',
            properties: {
              from: { type: 'string', description: 'Start date YYYY-MM-DD.' },
              to: { type: 'string', description: 'End date YYYY-MM-DD.' },
            },
          },
        })
      }
      if (hasScope('trades:write')) {
        mcpTools.push({
          name: 'log_trade',
          description: 'Log a new trade into JFX Journal (auto-tagged Agent and scoped to bound portfolio).',
          inputSchema: {
            type: 'object',
            required: ['pair'],
            properties: {
              pair: { type: 'string', description: 'Trading symbol, e.g. EURUSD.' },
              direction: { type: 'string', enum: ['Long', 'Short'], description: 'Trade direction.' },
              entry_price: { type: 'number', description: 'Entry price.' },
              exit_price: { type: 'number', description: 'Exit price (omit if open).' },
              stop_loss: { type: 'number', description: 'Stop-loss price.' },
              take_profit: { type: 'number', description: 'Take-profit price.' },
              lots: { type: 'number', description: 'Position size in lots.' },
              pnl: { type: 'number', description: 'Realized profit/loss.' },
              result: { type: 'string', enum: ['Win', 'Loss', 'BE'], description: 'Trade outcome.' },
              date: { type: 'string', description: 'Trade date YYYY-MM-DD.' },
              notes: { type: 'string', description: 'Trade notes / rationale.' },
              tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
            },
          },
        })
        mcpTools.push({
          name: 'update_trade',
          description: 'Update an existing journaled trade by UUID.',
          inputSchema: {
            type: 'object',
            required: ['id'],
            properties: {
              id: { type: 'string', description: 'Trade UUID.' },
              exit_price: { type: 'number' },
              stop_loss: { type: 'number' },
              take_profit: { type: 'number' },
              lots: { type: 'number' },
              pnl: { type: 'number' },
              result: { type: 'string', enum: ['Win', 'Loss', 'BE'] },
              notes: { type: 'string' },
            },
          },
        })
      }
      if (hasScope('trades:read') || hasScope('locks:read')) {
        mcpTools.push({
          name: 'list_portfolios',
          description: 'List portfolios accessible to this API key.',
          inputSchema: { type: 'object', properties: {} },
        })
      }
      if (hasScope('notes:read')) {
        mcpTools.push({
          name: 'list_notes',
          description: 'List recent trading journal notes.',
          inputSchema: {
            type: 'object',
            properties: { limit: { type: 'number', description: 'Max notes to return (1-100, default 20).' } },
          },
        })
      }
      if (hasScope('calendar:read')) {
        mcpTools.push({
          name: 'get_calendar',
          description: 'Get economic calendar events.',
          inputSchema: {
            type: 'object',
            properties: {
              from: { type: 'string', description: 'Start date YYYY-MM-DD.' },
              to: { type: 'string', description: 'End date YYYY-MM-DD.' },
            },
          },
        })
      }

      const handleMcpTool = async (name: string, args: Record<string, unknown>) => {
        const textResult = (data: unknown, isError = false) => ({
          content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
          ...(isError ? { isError: true } : {}),
        })

        if (name === 'list_trades') {
          if (!hasScope('trades:read')) return textResult({ error: 'insufficient_scope', need: 'trades:read' }, true)
          const limit = Math.min(100, Math.max(1, Math.floor(Number(args.limit) || 20)))
          let q = admin.from('trades').select('id,pair,direction,entry_price,exit_price,stop_loss,take_profit,lots,pnl,result,date,tags,notes,portfolio_id,created_at', { count: 'exact' }).eq('user_id', key!.user_id).is('deleted_at', null).order('date', { ascending: false }).limit(limit)
          if (boundPortfolioId) q = q.eq('portfolio_id', boundPortfolioId)
          if (typeof args.pair === 'string' && args.pair.trim()) q = q.eq('pair', args.pair.trim())
          if (typeof args.from === 'string' && args.from.trim()) q = q.gte('date', args.from.trim())
          if (typeof args.to === 'string' && args.to.trim()) q = q.lte('date', args.to.trim())
          if (args.status === 'open') q = q.is('exit_price', null)
          else if (args.status === 'closed') q = q.not('exit_price', 'is', null)
          const { data, count, error } = await q
          if (error) return textResult({ error: error.message }, true)
          void touch()
          return textResult({ data: (data ?? []).map((t: any) => normalizeTrade(t)), total: count ?? 0 })
        }

        if (name === 'get_analytics_summary') {
          if (!hasScope('trades:read')) return textResult({ error: 'insufficient_scope', need: 'trades:read' }, true)
          let q = admin.from('trades').select('pnl,result').eq('user_id', key!.user_id).is('deleted_at', null)
          if (boundPortfolioId) q = q.eq('portfolio_id', boundPortfolioId)
          if (typeof args.from === 'string' && args.from.trim()) q = q.gte('date', args.from.trim())
          if (typeof args.to === 'string' && args.to.trim()) q = q.lte('date', args.to.trim())
          const { data, error } = await q
          if (error) return textResult({ error: error.message }, true)
          const rows = data ?? []
          const wins = rows.filter((t: any) => Number(t.pnl) > 0)
          const losses = rows.filter((t: any) => Number(t.pnl) < 0)
          const totalPnl = rows.reduce((sum: number, t: any) => sum + (Number(t.pnl) || 0), 0)
          void touch()
          return textResult({
            total_trades: rows.length,
            wins: wins.length,
            losses: losses.length,
            win_rate: rows.length ? Number(((wins.length / rows.length) * 100).toFixed(2)) : 0,
            total_pnl: Number(totalPnl.toFixed(2)),
          })
        }

        if (name === 'log_trade') {
          if (!hasScope('trades:write')) return textResult({ error: 'insufficient_scope', need: 'trades:write' }, true)
          const safe = cleanBody(args)
          if (safe.lot_size !== undefined && safe.lots === undefined) {
            safe.lots = safe.lot_size
            delete safe.lot_size
          }
          if (boundPortfolioId && safe.portfolio_id !== undefined && String(safe.portfolio_id) !== boundPortfolioId) {
            return textResult({ error: 'portfolio_scope_mismatch' }, true)
          }
          if (typeof safe.pair !== 'string' || !safe.pair.trim()) {
            return textResult({ error: 'pair_required' }, true)
          }
          const rawTags = Array.isArray(safe.tags) ? safe.tags : []
          const row: any = {
            ...safe,
            pair: safe.pair.trim().toUpperCase(),
            user_id: key!.user_id,
            tags: Array.from(new Set(rawTags.map(String).filter(Boolean).concat(['Agent']))),
          }
          if (boundPortfolioId) row.portfolio_id = boundPortfolioId
          const { data, error } = await admin.from('trades').insert(row).select('*').single()
          if (error) return textResult({ error: error.message }, true)
          void touch()
          return textResult(normalizeTrade(data))
        }

        if (name === 'update_trade') {
          if (!hasScope('trades:write')) return textResult({ error: 'insufficient_scope', need: 'trades:write' }, true)
          const tradeId = typeof args.id === 'string' ? args.id.trim() : ''
          if (!isUuid(tradeId)) return textResult({ error: 'invalid_trade_id' }, true)
          const patch: any = cleanBody(args)
          if (patch.lot_size !== undefined && patch.lots === undefined) {
            patch.lots = patch.lot_size
            delete patch.lot_size
          }
          if (boundPortfolioId) patch.portfolio_id = boundPortfolioId
          let q = admin.from('trades').update(patch).eq('id', tradeId).eq('user_id', key!.user_id)
          if (boundPortfolioId) q = q.eq('portfolio_id', boundPortfolioId)
          const { data, error } = await q.select('*').maybeSingle()
          if (error) return textResult({ error: error.message }, true)
          if (!data) return textResult({ error: 'not_found' }, true)
          void touch()
          return textResult(normalizeTrade(data))
        }

        if (name === 'list_portfolios') {
          if (!hasScope('trades:read') && !hasScope('locks:read')) return textResult({ error: 'insufficient_scope', need: 'trades:read' }, true)
          let q = admin.from('portfolios').select('id,name,source,is_default,is_archived,created_at').eq('user_id', key!.user_id).order('created_at', { ascending: true })
          if (boundPortfolioId) q = q.eq('id', boundPortfolioId)
          const { data, error } = await q
          if (error) return textResult({ error: error.message }, true)
          void touch()
          return textResult({ data: data ?? [] })
        }

        if (name === 'list_notes') {
          if (!hasScope('notes:read')) return textResult({ error: 'insufficient_scope', need: 'notes:read' }, true)
          const limit = Math.min(100, Math.max(1, Math.floor(Number(args.limit) || 20)))
          const { data, error } = await admin.from('notes').select('*').eq('user_id', key!.user_id).order('updated_at', { ascending: false }).limit(limit)
          if (error) return textResult({ error: error.message }, true)
          void touch()
          return textResult({ data: data ?? [] })
        }

        if (name === 'get_calendar') {
          if (!hasScope('calendar:read')) return textResult({ error: 'insufficient_scope', need: 'calendar:read' }, true)
          if (!calendarCache || Date.now() - calendarCache.at > CALENDAR_CACHE_TTL_MS) {
            const res2 = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', {
              headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
            })
            if (!res2.ok) return textResult({ error: `calendar_upstream_${res2.status}` }, true)
            const raw = await res2.json().catch(() => [])
            const events = (Array.isArray(raw) ? raw : []).map(normalizeCalendarRow).filter(Boolean)
            if (events.length > 0) calendarCache = { data: events, at: Date.now() }
          }
          let events = calendarCache?.data ?? []
          const from = typeof args.from === 'string' ? args.from.trim() : ''
          const to = typeof args.to === 'string' ? args.to.trim() : ''
          if (from || to) events = events.filter((e: any) => e.date && (!from || e.date >= from) && (!to || e.date <= to))
          void touch()
          return textResult({ data: events })
        }

        return textResult({ error: `unknown_tool: ${name}` }, true)
      }

      const handleOneRpc = async (msg: any): Promise<any | null> => {
        if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
          return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } }
        }
        const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined
        if (!hasId || msg.method.startsWith('notifications/')) {
          return null
        }
        const params = (msg.params && typeof msg.params === 'object') ? msg.params : {}
        if (msg.method === 'initialize') {
          await touch()
          const requestedVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26'
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: requestedVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'jfx-journal', version: '1.0.0' },
            },
          }
        }
        if (msg.method === 'ping') {
          return { jsonrpc: '2.0', id: msg.id, result: {} }
        }
        if (msg.method === 'tools/list') {
          await touch()
          return { jsonrpc: '2.0', id: msg.id, result: { tools: mcpTools } }
        }
        if (msg.method === 'tools/call') {
          const toolName = typeof params.name === 'string' ? params.name : ''
          const toolArgs = (params.arguments && typeof params.arguments === 'object') ? params.arguments as Record<string, unknown> : {}
          const result = await handleMcpTool(toolName, toolArgs)
          return { jsonrpc: '2.0', id: msg.id, result }
        }
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } }
      }

      if (Array.isArray(payload)) {
        const results = (await Promise.all(payload.map(handleOneRpc))).filter((r) => r !== null)
        if (results.length === 0) {
          await audit(202)
          return new Response(null, { status: 202, headers: responseHeaders })
        }
        return respond(results, 200)
      }

      const result = await handleOneRpc(payload)
      if (result === null) {
        await audit(202)
        return new Response(null, { status: 202, headers: responseHeaders })
      }
      return respond(result, 200)
    }

    if (path === '/v1/me' && req.method === 'GET') {
      const denied = await requireScope('me:read'); if (denied) return denied
      const { data, error } = await admin.from('profiles').select('id,name,plan,created_at').eq('id', key.user_id).maybeSingle()
      if (error) throw error
      void touch()
      return respond(data ?? { id: key.user_id })
    }
    if (path === '/v1/me/keys' && req.method === 'GET') {
      const denied = await requireScope('me:read'); if (denied) return denied
      const { data, error } = await admin.from('api_keys').select('id,name,key_prefix,scopes,last_used_at,expires_at,created_at').eq('user_id', key.user_id).order('created_at', { ascending: false })
      if (error) throw error
      void touch()
      return respond({ data })
    }

    const tradeMatch = path.match(/^\/v1\/trades(?:\/([^/]+))?$/)
    if (tradeMatch) {
      const id = tradeMatch[1]
      const isWrite = req.method !== 'GET'
      const denied = await requireScope(isWrite ? 'trades:write' : 'trades:read'); if (denied) return denied
      if (id && !isUuid(id)) return respond({ error: 'not_found' }, 404)
        if (req.method === 'GET') {
          const scopeMismatch = await portfolioScopeMismatch(url.searchParams.get('portfolio_id') ?? url.searchParams.get('portfolioId'))
          if (scopeMismatch) return scopeMismatch
          // Response slimming ( PostgREST can't EXCEPT columns, so we project
          // in JS): ?include=candles:false drops embedded candle arrays (the
          // bulk of each row), ?fields=csv keeps only those fields on top.
          const includeParam = url.searchParams.get('include') ?? ''
          const fieldsParam = url.searchParams.get('fields') ?? ''
          const wantsCandlesOff = includeParam
            .split(',').map((s) => s.trim().toLowerCase())
            .some((s) => s === 'candles:false' || s === 'candles=0')
          const fieldList = fieldsParam
            ? fieldsParam.split(',').map((s) => s.trim()).filter((s) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s))
            : null
          const shape = (row: any) => {
            if (!row || typeof row !== 'object') return row
            let out = row
            if (wantsCandlesOff) {
              const { candles: _candles, ...rest } = row
              out = rest
            }
            if (fieldList && fieldList.length > 0) {
              out = Object.fromEntries(Object.entries(out).filter(([k]) => fieldList.includes(k)))
            }
            return out
          }
          if (id) {
            let detailQuery = admin.from('trades').select('*').eq('id', id).eq('user_id', key.user_id).is('deleted_at', null)
            if (boundPortfolioId) detailQuery = detailQuery.eq('portfolio_id', boundPortfolioId)
            const { data, error } = await detailQuery.maybeSingle()
            if (error) throw error
            if (!data) return respond({ error: 'not_found' }, 404)
            void touch(); return respond(shape(normalizeTrade(data)))
          }
          const { page: pageNumber, limit } = page(url)
          let query = admin.from('trades').select('*', { count: 'exact' }).eq('user_id', key.user_id).is('deleted_at', null).order('date', { ascending: false }).range((pageNumber - 1) * limit, pageNumber * limit - 1)
          if (boundPortfolioId) query = query.eq('portfolio_id', boundPortfolioId)
          const from = url.searchParams.get('from'); const to = url.searchParams.get('to'); const pair = url.searchParams.get('pair')
          if (from) query = query.gte('date', from); if (to) query = query.lte('date', to); if (pair) query = query.eq('pair', pair)
          // ?status=open|closed (accepted alias: is_open=true|false) — every
          // closed trade carries exit_price; open ones have exit_price null.
          const statusParam = (url.searchParams.get('status') || '').toLowerCase()
          const isOpenParam = url.searchParams.get('is_open')
          if (statusParam === 'open' || isOpenParam === 'true') query = query.is('exit_price', null)
          else if (statusParam === 'closed' || isOpenParam === 'false') query = query.not('exit_price', 'is', null)
          const { data, count, error } = await query; if (error) throw error
          void touch(); return respond({ data: (data ?? []).map((t: any) => shape(normalizeTrade(t))), page: pageNumber, limit, total: count ?? 0 })
        }
      const body = cleanBody(await req.json().catch(() => ({})))
      if (body.lot_size !== undefined && body.lots === undefined) {
        body.lots = body.lot_size
        delete body.lot_size
      }
      const bodyScopeMismatch = await portfolioScopeMismatch(body.portfolio_id ?? body.portfolioId)
      if (bodyScopeMismatch) return bodyScopeMismatch
      if (req.method === 'POST') {
        // Rows journalled directly by an agent get the 'Agent' tag at source so
        // the app journal renders the robot badge without a deal-import match.
        const bodyTags = Array.isArray(body.tags) ? body.tags : []
        const tagged = { ...body, tags: Array.from(new Set((bodyTags as unknown[]).map(String).filter(Boolean).concat(['Agent']))) }
        const insertRow: any = { ...tagged, user_id: key.user_id }
        if (boundPortfolioId) insertRow.portfolio_id = boundPortfolioId
        const { data, error } = await admin.from('trades').insert(insertRow).select('*').single(); if (error) throw error
        void touch(); return respond(data, 201)
      }
      if (req.method === 'PATCH' && id) {
        const patch: any = { ...body }
        if (boundPortfolioId) patch.portfolio_id = boundPortfolioId
        let patchQuery = admin.from('trades').update(patch).eq('id', id).eq('user_id', key.user_id)
        if (boundPortfolioId) patchQuery = patchQuery.eq('portfolio_id', boundPortfolioId)
        const { data, error } = await patchQuery.select('*').maybeSingle(); if (error) throw error
        if (!data) return respond({ error: 'not_found' }, 404); void touch(); return respond(data)
      }
      if (req.method === 'DELETE' && id) {
        let deleteQuery = admin.from('trades').update({ deleted_at: new Date().toISOString() }).eq('id', id).eq('user_id', key.user_id)
        if (boundPortfolioId) deleteQuery = deleteQuery.eq('portfolio_id', boundPortfolioId)
        const { data, error } = await deleteQuery.select('id').maybeSingle(); if (error) throw error
        if (!data) return respond({ error: 'not_found' }, 404); void touch(); return respond({ deleted: true })
      }
    }

    const noteMatch = path.match(/^\/v1\/notes(?:\/([^/]+))?$/)
    if (noteMatch) {
      const id = noteMatch[1]; const isWrite = req.method !== 'GET'
      const denied = await requireScope(isWrite ? 'notes:write' : 'notes:read'); if (denied) return denied
      if (id && !isUuid(id)) return respond({ error: 'not_found' }, 404)
      if (req.method === 'GET') {
        if (id) {
          const { data, error } = await admin.from('notes').select('*').eq('id', id).eq('user_id', key.user_id).maybeSingle(); if (error) throw error
          if (!data) return respond({ error: 'not_found' }, 404); void touch(); return respond(data)
        }
        const { page: pageNumber, limit } = page(url)
        const { data, count, error } = await admin.from('notes').select('*', { count: 'exact' }).eq('user_id', key.user_id).order('updated_at', { ascending: false }).range((pageNumber - 1) * limit, pageNumber * limit - 1)
        if (error) throw error; void touch(); return respond({ data, page: pageNumber, limit, total: count ?? 0 })
      }
      const body = cleanBody(await req.json().catch(() => ({})))
      if (req.method === 'POST') {
        const { data, error } = await admin.from('notes').insert({ ...body, user_id: key.user_id }).select('*').single(); if (error) throw error
        void touch(); return respond(data, 201)
      }
      if (req.method === 'PATCH' && id) {
        const { data, error } = await admin.from('notes').update(body).eq('id', id).eq('user_id', key.user_id).select('*').maybeSingle(); if (error) throw error
        if (!data) return respond({ error: 'not_found' }, 404); void touch(); return respond(data)
      }
      if (req.method === 'DELETE' && id) {
        const { data, error } = await admin.from('notes').delete().eq('id', id).eq('user_id', key.user_id).select('id').maybeSingle(); if (error) throw error
        if (!data) return respond({ error: 'not_found' }, 404); void touch(); return respond({ deleted: true })
      }
    }

    if (path === '/v1/analytics/summary' && req.method === 'GET') {
      const denied = await requireScope('trades:read'); if (denied) return denied
      let query = admin.from('trades').select('pnl,result').eq('user_id', key.user_id).is('deleted_at', null)
      if (boundPortfolioId) query = query.eq('portfolio_id', boundPortfolioId)
      const from = url.searchParams.get('from'); const to = url.searchParams.get('to'); if (from) query = query.gte('date', from); if (to) query = query.lte('date', to)
      const { data, error } = await query; if (error) throw error
      const trades = data ?? []; const wins = trades.filter(t => Number(t.pnl) > 0); const losses = trades.filter(t => Number(t.pnl) < 0)
      const grossProfit = wins.reduce((sum, trade) => sum + Number(trade.pnl ?? 0), 0); const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + Number(trade.pnl ?? 0), 0))
      void touch(); return respond({ total_trades: trades.length, win_rate: trades.length ? wins.length / trades.length : 0, pnl: grossProfit - grossLoss, profit_factor: grossLoss ? grossProfit / grossLoss : null })
    }

    if (path === '/v1/analytics/equity' && req.method === 'GET') {
      const denied = await requireScope('trades:read'); if (denied) return denied
      let equityQuery = admin.from('trades').select('id,date,close_time,pnl').eq('user_id', key.user_id).is('deleted_at', null).order('date', { ascending: true })
      if (boundPortfolioId) equityQuery = equityQuery.eq('portfolio_id', boundPortfolioId)
      const { data, error } = await equityQuery; if (error) throw error
      let equity = 0; const points = (data ?? []).map(trade => ({ id: trade.id, date: trade.close_time ?? trade.date, pnl: Number(trade.pnl ?? 0), equity: equity += Number(trade.pnl ?? 0) }))
      void touch(); return respond({ data: points })
    }

    // --- Portfolio registry ---------------------------------------------------
    // Canonical listing the UI, trades.portfolio_id and /v1/locks all agree
    // on. Agents use this to enumerate valid targets for /v1/locks/:id and to
    // spot trades filed under ids that are not registered here (orphans).
    if (path === '/v1/portfolios' && req.method === 'GET') {
      // Dual gate: trades:read (journal inventory) or locks:read (targets for
      // /v1/locks/:id) — mirrors /v1/positions' convenience pattern.
      if (!hasScope('trades:read') && !hasScope('locks:read')) {
        return respond({ error: 'insufficient_scope', need: 'trades:read', have: key!.scopes, hint: 'trades:read or locks:read required' }, 403)
      }
      let portfolioQuery = admin.from('portfolios').select('id,name,is_default,is_archived,accounts,created_at,updated_at').eq('user_id', key.user_id).order('created_at', { ascending: true })
      if (boundPortfolioId) portfolioQuery = portfolioQuery.eq('id', boundPortfolioId)
      const { data: portfolios, error } = await portfolioQuery; if (error) throw error
      // Tally live trades per portfolio_id (bounded read; enough for labels,
      // not a warehouse). alert_needed flags ids referenced by trades but not
      // present in the registry.
      let tradeRefQuery = admin.from('trades').select('id,portfolio_id,exit_price').eq('user_id', key.user_id).is('deleted_at', null).limit(10000)
      if (boundPortfolioId) tradeRefQuery = tradeRefQuery.eq('portfolio_id', boundPortfolioId)
      const { data: tradeRefs, error: tradeErr } = await tradeRefQuery; if (tradeErr) throw tradeErr
      const counts = new Map<string, { total: number; open: number }>()
      for (const t of tradeRefs ?? []) {
        const pid = t.portfolio_id === null || t.portfolio_id === undefined ? '__unassigned__' : String(t.portfolio_id)
        const c = counts.get(pid) ?? { total: 0, open: 0 }
        c.total++
        if (t.exit_price === null || t.exit_price === undefined) c.open++
        counts.set(pid, c)
      }
      const known = new Set((portfolios ?? []).map((p: any) => String(p.id)))
      known.add('__unassigned__')
      const orphaned: Array<{ portfolioId: string; trades: number }> = []
      for (const [pid, c] of counts) {
        if (!known.has(pid)) orphaned.push({ portfolioId: pid, trades: c.total })
      }
      const data = (portfolios ?? []).map((p: any) => {
        const c = counts.get(String(p.id)) ?? { total: 0, open: 0 }
        const accounts = Array.isArray(p.accounts) ? p.accounts : []
        return {
          id: p.id,
          name: p.name,
          isDefault: p.is_default === true,
          isArchived: p.is_archived === true,
          createdAt: p.created_at,
          updatedAt: p.updated_at,
          linkedAccounts: (accounts || [])
            .filter((a: any) => a && typeof a === 'object')
            .map((a: any) => ({ provider: a.provider ?? null, accountId: a.externalAccountId ?? a.accountId ?? null })),
          tradeCount: c.total,
          openTradeCount: c.open,
        }
      })
      const unassigned = counts.get('__unassigned__')
      void touch()
      return respond({
        data,
        orphaned,
        unassigned: unassigned ? { trades: unassigned.total, open: unassigned.open } : { trades: 0, open: 0 },
      })
    }

    if (path === '/v1/bridge/status' && req.method === 'GET') {
      const denied = await requireScope('bridge:read'); if (denied) return denied
      const { data, error } = await admin.from('user_sync_state').select('*').eq('user_id', key.user_id).maybeSingle(); if (error) throw error
      const status = data ?? { phase: 'disconnected' }
      // Stale-state watchdog: the bridge has been seen to park forever in
      // "provisioning/starting" with months-old timestamps and zero push
      // events. Agents must not treat such a snapshot as a live connection.
      const STALE_AFTER_MS = 6 * 60 * 60 * 1000
      const now = Date.now()
      const stampMs = (v: unknown): number | null => {
        const t = Date.parse(String(v ?? ''))
        return Number.isFinite(t) ? t : null
      }
      const newestStamp = [status.last_snapshot_at, status.updated_at, status.connected_at]
        .map(stampMs).filter((t: number | null): t is number => t !== null)
        .reduce((a, b) => Math.max(a, b), 0)
      const ageMs = newestStamp ? now - newestStamp : null
      const neverPushed = Number(status.total_push_events ?? 0) === 0
      const stale = (ageMs === null || ageMs > STALE_AFTER_MS) &&
        ['provisioning', 'provisioned', 'starting', 'connected'].includes(String(status.phase))
      void touch()
      return respond({
        ...status,
        stale,
        ...(stale
          ? {
              stale_reason: neverPushed ? 'no_push_events_ever' : `no_fresh_state_for_${STALE_AFTER_MS / 3600000}h`,
              phase_age_ms: ageMs,
            }
          : {}),
      })
    }
    if (path === '/v1/positions' && req.method === 'GET') {
      // MT5 bridge positions: allow bridge:read primary, but also accept trades:read/write for convenience
      // (agents often granted trading scopes and expect positions to work)
      if (!hasScope('bridge:read') && !hasScope('trades:read')) {
        return respond({ error: 'insufficient_scope', need: 'bridge:read', have: key!.scopes, hint: 'bridge:read or trades:read required' }, 403)
      }
      const { data, error } = await admin.from('mt_trades').select('*').eq('user_id', key.user_id).eq('is_open', true).order('open_time', { ascending: false }); if (error) throw error
      void touch(); return respond({ data })
    }

    // --- Rules & Trading Locks (single document row per user) --------
    const checklistMatch = path.match(/^\/v1\/checklists(?:\/([^/]+))?(?:\/items(?:\/([^/]+))?)?$/)
    if (checklistMatch) {
      const templateId = checklistMatch[1]
      const itemId = checklistMatch[2]
      const denied = await requireScope(req.method === 'GET' ? 'checklists:read' : 'checklists:write'); if (denied) return denied
      if (templateId && !SAFE_ID.test(templateId)) return respond({ error: 'not_found' }, 404)
      if (itemId && !SAFE_ID.test(itemId)) return respond({ error: 'not_found' }, 404)

      const readDoc = async () => {
        const { data, error } = await admin.from('discipline_settings').select('checklist_templates,active_checklist_template_id').eq('user_id', key.user_id).maybeSingle()
        if (error) throw error
        return {
          templates: Array.isArray(data?.checklist_templates) ? data!.checklist_templates : [],
          activeTemplateId: data?.active_checklist_template_id ?? null,
        }
      }
      const saveDoc = async (templates: any[], activeTemplateId: string | null) => {
        const { error } = await admin.from('discipline_settings').upsert(
          { user_id: key.user_id, checklist_templates: templates, active_checklist_template_id: activeTemplateId, updated_at: new Date().toISOString() },
          { onConflict: 'user_id' },
        )
        if (error) throw error
      }
      const findTemplate = (templates: any[], id: string) => templates.find((t: any) => t?.id === id)

      if (req.method === 'GET') {
        const doc = await readDoc(); void touch()
        if (templateId) {
          const tpl = findTemplate(doc.templates, templateId)
          return tpl ? respond(tpl) : respond({ error: 'not_found' }, 404)
        }
        return respond({ templates: doc.templates, activeTemplateId: doc.activeTemplateId })
      }

      const rawBody = await req.json().catch(() => ({}))
      const body = cleanBody(rawBody)
      if (JSON.stringify(body).length > MAX_DISCIPLINE_PAYLOAD) {
        return respond({ error: 'payload_too_large', message: `Discipline payload must be <= ${MAX_DISCIPLINE_PAYLOAD} bytes.` }, 413)
      }

      // PUT — full document replace (what the app's own sync sends).
      if (path === '/v1/checklists' && req.method === 'PUT') {
        const checked = validateChecklistTemplates(body.templates)
        if (!checked.ok) return respond({ error: checked.error, message: 'Checklist document failed validation.' }, 400)
        let templates = checked.templates!
        let activeTemplateId = typeof body.activeTemplateId === 'string' && SAFE_ID.test(body.activeTemplateId) && templates.some((t: any) => t.id === body.activeTemplateId)
          ? body.activeTemplateId
          : (templates.find((t: any) => t.isActive)?.id ?? templates[0]?.id ?? null)
        templates = templates.map((t: any) => ({ ...t, isActive: t.id === activeTemplateId }))
        await saveDoc(templates, activeTemplateId); void touch()
        return respond({ templates, activeTemplateId }, 200)
      }

      const doc = await readDoc()

      // POST /v1/checklists — create a template.
      if (!templateId && req.method === 'POST') {
        const checked = validateChecklistTemplates([{ id: body.id, name: body.name, isActive: false, items: body.items ?? [] }])
        if (!checked.ok) return respond({ error: checked.error, message: 'Checklist template failed validation.' }, 400)
        const template = checked.templates![0]
        if (doc.templates.length >= MAX_TEMPLATES) return respond({ error: 'too_many_templates' }, 400)
        const activeTemplateId = doc.activeTemplateId ?? template.id
        const templates = doc.templates.map((t: any) => ({ ...t, isActive: t.id === activeTemplateId }))
        templates.push({ ...template, isActive: template.id === activeTemplateId })
        await saveDoc(templates, activeTemplateId); void touch()
        return respond(template, 201)
      }

      if (templateId && !findTemplate(doc.templates, templateId)) {
        return respond({ error: 'not_found' }, 404)
      }

      // PATCH /v1/checklists/:templateId — rename and/or set active.
      if (templateId && itemId === undefined && req.method === 'PATCH') {
        let templates = doc.templates
        if (body.name !== undefined) {
          const name = asTrimmedString(body.name, MAX_TEMPLATE_NAME)
          if (!name) return respond({ error: 'invalid_template_name' }, 400)
          templates = templates.map((t: any) => (t.id === templateId ? { ...t, name, updatedAt: new Date().toISOString() } : t))
        }
        let activeTemplateId = doc.activeTemplateId
        if (body.isActive === true) {
          activeTemplateId = templateId
          templates = templates.map((t: any) => ({ ...t, isActive: t.id === templateId }))
        }
        await saveDoc(templates, activeTemplateId); void touch()
        return respond(findTemplate(templates, templateId))
      }

      // DELETE /v1/checklists/:templateId
      if (templateId && itemId === undefined && req.method === 'DELETE') {
        let templates = doc.templates.filter((t: any) => t.id !== templateId)
        let activeTemplateId = doc.activeTemplateId === templateId ? (templates.find((t: any) => t.isActive)?.id ?? templates[0]?.id ?? null) : doc.activeTemplateId
        templates = templates.map((t: any) => ({ ...t, isActive: t.id === activeTemplateId }))
        await saveDoc(templates, activeTemplateId); void touch()
        return respond({ deleted: true })
      }

      // Items: POST /v1/checklists/:templateId/items
      if (templateId && itemId === undefined && req.method === 'POST') {
        const phase = String(body.phase ?? '')
        if (!CHECKLIST_PHASES.has(phase as string)) return respond({ error: 'invalid_item_phase' }, 400)
        const text = asTrimmedString(body.text, MAX_ITEM_TEXT)
        if (!text) return respond({ error: 'invalid_item_text' }, 400)
        let templates = JSON.parse(JSON.stringify(doc.templates))
        const tpl = findTemplate(templates, templateId)
        if (!Array.isArray(tpl.items)) tpl.items = []
        if (tpl.items.length >= MAX_TEMPLATE_ITEMS) return respond({ error: 'too_many_items' }, 400)
        const item = { id: typeof body.id === 'string' && SAFE_ID.test(body.id) ? body.id : `rule_${crypto.randomUUID()}`.slice(0, 64), text, phase }
        tpl.items.push(item)
        tpl.updatedAt = new Date().toISOString()
        await saveDoc(templates, doc.activeTemplateId); void touch()
        return respond(item, 201)
      }

      if (!itemId) return respond({ error: 'not_found' }, 404)

      // PATCH /v1/checklists/:templateId/items/:itemId
      if (req.method === 'PATCH') {
        let templates = JSON.parse(JSON.stringify(doc.templates))
        const tpl = findTemplate(templates, templateId)!
        const idx = tpl.items.findIndex((i: any) => i.id === itemId)
        if (idx < 0) return respond({ error: 'not_found' }, 404)
        if (body.text !== undefined) {
          const text = asTrimmedString(body.text, MAX_ITEM_TEXT)
          if (!text) return respond({ error: 'invalid_item_text' }, 400)
          tpl.items[idx].text = text
        }
        if (body.phase !== undefined) {
          if (!CHECKLIST_PHASES.has(String(body.phase))) return respond({ error: 'invalid_item_phase' }, 400)
          tpl.items[idx].phase = body.phase
        }
        tpl.updatedAt = new Date().toISOString()
        await saveDoc(templates, doc.activeTemplateId); void touch()
        return respond(tpl.items[idx])
      }

      // DELETE /v1/checklists/:templateId/items/:itemId
      if (req.method === 'DELETE') {
        let templates = JSON.parse(JSON.stringify(doc.templates))
        const tpl = findTemplate(templates, templateId)!
        const before = tpl.items.length
        tpl.items = tpl.items.filter((i: any) => i.id !== itemId)
        if (tpl.items.length === before) return respond({ error: 'not_found' }, 404)
        tpl.updatedAt = new Date().toISOString()
        await saveDoc(templates, doc.activeTemplateId); void touch()
        return respond({ deleted: true })
      }
      return respond({ error: 'not_found' }, 404)
    }

    // --- Trading locks (24h cooling-off enforced server-side) ---------------
    const lockMatch = path.match(/^\/v1\/locks(?:\/([^/]+))?$/)
    if (lockMatch) {
      const portfolioId = lockMatch[1]
      if (portfolioId && !SAFE_ID.test(portfolioId)) return respond({ error: 'not_found' }, 404)
      if (boundPortfolioId) {
        const mismatch = await portfolioScopeMismatch(portfolioId)
        if (mismatch) return mismatch
      }
      if (req.method === 'GET') {
        const denied = await requireScope('locks:read'); if (denied) return denied
        let query = admin.from('portfolio_locks').select('portfolio_id,locks,updated_at').eq('user_id', key.user_id)
        if (portfolioId) query = query.eq('portfolio_id', portfolioId).limit(1)
        else if (boundPortfolioId) query = query.eq('portfolio_id', boundPortfolioId)
        const { data, error } = await query; if (error) throw error
        const rows = data ?? []
        if (portfolioId && rows.length === 0) {
          // Distinguish "no locks configured" (200, empty doc) from
          // "no such portfolio" (404) so agents need not guess.
          const { data: pf } = await admin.from('portfolios').select('id,name').eq('user_id', key.user_id).eq('id', portfolioId).maybeSingle()
          if (!pf) return respond({ error: 'not_found' }, 404)
          void touch()
          const zeroSummary = { active: false, cooldownMsRemaining: 0 }
          return respond({
            data: [{
              portfolioId,
              portfolioName: (pf as any).name ?? null,
              locks: {},
              summary: { pairWhitelist: zeroSummary, maxTrades: zeroSummary, lotGuard: zeroSummary },
            }],
          })
        }
        const names = new Map<string, string>()
        let nameQuery = admin.from('portfolios').select('id,name').eq('user_id', key.user_id)
        if (boundPortfolioId) nameQuery = nameQuery.eq('id', boundPortfolioId)
        const { data: pflio } = await nameQuery
        for (const p of pflio ?? []) names.set(String(p.id), p.name ?? null)
        const summarize = (locks: any) => {
          const one = (rule: any) => ({
            active: Boolean(rule && rule.enabled === true && (!rule.unlockRequestedAt || Date.parse(rule.unlockRequestedAt) + LOCK_UNLOCK_COOLDOWN_MS > Date.now())),
            cooldownMsRemaining: rule?.unlockRequestedAt ? Math.max(0, Date.parse(rule.unlockRequestedAt) + LOCK_UNLOCK_COOLDOWN_MS - Date.now()) : 0,
          })
          return {
            pairWhitelist: one(locks?.pairWhitelist),
            maxTrades: one(locks?.maxTrades),
            lotGuard: one(locks?.lotGuard),
          }
        }
        void touch()
        return respond({
          data: rows.map((r: any) => ({
            portfolioId: r.portfolio_id,
            portfolioName: names.get(String(r.portfolio_id)) ?? null,
            // One rule-cooldown left may have elapsed since the last write —
            // normalize so agents see what is actually enforced right now.
            locks: normalizeStoredLockDoc(r.locks ?? {}, Date.now()),
            summary: summarize(normalizeStoredLockDoc(r.locks ?? {}, Date.now())),
            updatedAt: r.updated_at,
          })),
        })
      }

      const denied = await requireScope('locks:write'); if (denied) return denied
      if (!portfolioId) return respond({ error: 'portfolio_id_required' }, 400)

      if (req.method === 'PUT') {
        // The portfolio must exist and belong to this key's user.
        const { data: owner } = await admin.from('portfolios').select('id').eq('id', portfolioId).eq('user_id', key.user_id).maybeSingle()
        if (!owner) return respond({ error: 'not_found', message: 'No portfolio with that id belongs to this user.' }, 404)
        const body = cleanBody(await req.json().catch(() => ({})))
        if (JSON.stringify(body).length > MAX_DISCIPLINE_PAYLOAD) {
          return respond({ error: 'payload_too_large', message: `Locks payload must be <= ${MAX_DISCIPLINE_PAYLOAD} bytes.` }, 413)
        }
        const doc = (body?.locks && typeof body.locks === 'object' ? body.locks : body) as Record<string, any>
        const editors: Record<string, (cur: any, desired: any, t: number) => any> = {
          pairWhitelist: putLockPairWhitelist,
          maxTrades: putLockMaxTrades,
          lotGuard: putLockLotGuard,
        }
        // Validate every provided rule first (400 on the first failure), then
        // write once. pendingChange is always server-computed.
        const desiredRules: Record<string, any> = {}
        for (const ruleKey of ['pairWhitelist', 'maxTrades', 'lotGuard']) {
          if (doc[ruleKey] === undefined) continue
          const checked = validateLockRule(doc[ruleKey], ruleKey === 'maxTrades')
          if (!checked.ok) return respond({ error: checked.error, message: `${ruleKey} failed validation.` }, 400)
          desiredRules[ruleKey] = checked.rule
        }
        if (Object.keys(desiredRules).length === 0) return respond({ error: 'no_rules_provided', message: 'Provide pairWhitelist, maxTrades or lotGuard.' }, 400)
        const { data: existingRow } = await admin.from('portfolio_locks').select('locks').eq('user_id', key.user_id).eq('portfolio_id', portfolioId).maybeSingle()
        const now = Date.now()
        const currentDoc = normalizeStoredLockDoc(existingRow?.locks ?? null, now)
        const nextDoc: any = { ...(currentDoc || {}) }
        const updatedAtIso = new Date(now).toISOString()
        for (const ruleKey of ['pairWhitelist', 'maxTrades', 'lotGuard']) {
          if (desiredRules[ruleKey] === undefined) continue
          nextDoc[ruleKey] = editors[ruleKey](currentDoc?.[ruleKey] ?? null, desiredRules[ruleKey], now)
        }
        nextDoc.updatedAt = updatedAtIso
        const { error } = await admin.from('portfolio_locks').upsert(
          { user_id: key.user_id, portfolio_id: portfolioId, locks: nextDoc, updated_at: updatedAtIso },
          { onConflict: 'user_id,portfolio_id' },
        )
        if (error) throw error
        void touch()
        return respond({ portfolioId, locks: nextDoc })
      }

      if (req.method === 'DELETE') {
        const { data: row } = await admin.from('portfolio_locks').select('locks').eq('user_id', key.user_id).eq('portfolio_id', portfolioId).maybeSingle()
        if (!row) return respond({ error: 'not_found' }, 404)
        const normalized = normalizeStoredLockDoc(row.locks || {}, Date.now())
        if (anyLockActive(normalized)) {
          // Cooling-off: a live/cooling lock cannot be hard-deleted. Convert
          // the delete into an unlock request is NOT done silently — the
          // agent must PUT a disable instead, which starts (or keeps) the
          // 24h countdown before deletion becomes possible.
          let unlockAt = Date.now()
          for (const k of ['pairWhitelist', 'maxTrades', 'lotGuard']) {
            const req2 = normalized[k]?.unlockRequestedAt
            if (normalized[k]?.enabled === true && req2) unlockAt = Math.max(unlockAt, Date.parse(req2) + LOCK_UNLOCK_COOLDOWN_MS)
          }
          return respond({ error: 'unlock_in_progress', message: 'A rule is still enforcing (24h cooling-off). Disable it via PUT first, then delete after the cooldown.', unlock_available_at: new Date(unlockAt).toISOString() }, 409)
        }
        const { error } = await admin.from('portfolio_locks').delete().eq('user_id', key.user_id).eq('portfolio_id', portfolioId)
        if (error) throw error
        void touch()
        return respond({ deleted: true })
      }
      return respond({ error: 'method_not_allowed' }, 405)
    }

    // --- Economic calendar (view only) --------------------------------------
    if (path === '/v1/calendar' && req.method === 'GET') {
      const denied = await requireScope('calendar:read'); if (denied) return denied
      if (!calendarCache || Date.now() - calendarCache.at > CALENDAR_CACHE_TTL_MS) {
        const res2 = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Accept': 'application/json' },
        })
        if (!res2.ok) throw new Error(`calendar_upstream_${res2.status}`)
        const raw = await res2.json().catch(() => [])
        const events = (Array.isArray(raw) ? raw : []).map(normalizeCalendarRow).filter(Boolean)
        if (events.length > 0) calendarCache = { data: events, at: Date.now() }
      }
      let events = calendarCache?.data ?? []
      const from = url.searchParams.get('from'); const to = url.searchParams.get('to')
      if (from || to) {
        events = events.filter((e: any) => e.date && (!from || e.date >= from) && (!to || e.date <= to))
      }
      void touch()
      return respond({ data: events, source: calendarCache ? 'forexfactory-cdn' : 'unavailable', cached: Boolean(calendarCache), timestamp: Date.now() })
    }

    return respond({ error: 'not_found' }, 404)
  } catch (error) {
    console.error('jfx-api request failed', error instanceof Error ? error.message : 'unknown error')
    return respond({ error: 'internal_error' }, 500)
  }
})
