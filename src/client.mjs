// Two HTTP surfaces:
//  - gateway: https://api.howtofix.id/v1  (Bearer sk-... key, OpenAI compatible)
//  - console: https://howtofix.id/api/*   (session cookie or dashboard access token)
// new-api auth accepts `Authorization: Bearer <token>` for both dashboard PAT and
// (on /v1) the sk- key; session is passed as a Cookie header.
import { API_BASE, ORIGIN, UA, REQUEST_TIMEOUT_MS, CHAT_TIMEOUT_MS, CONFIG_TIMEOUT_MS } from "./provider.mjs"

export function parseCookieString(raw) {
  const out = {}
  const text = String(raw ?? "").trim()
  if (!text) return out
  for (const part of text.split(/;\s*/u)) {
    const eq = part.indexOf("=")
    if (eq <= 0) continue
    const name = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (name) out[name] = value
  }
  return out
}

export function cookieHeader(cookies) {
  if (typeof cookies === "string") return cookies.trim()
  if (!cookies || typeof cookies !== "object") return ""
  return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ")
}

function timeoutSignal(ms, signal) {
  const list = []
  if (Number.isFinite(ms) && ms > 0) list.push(AbortSignal.timeout(ms))
  if (signal) list.push(signal)
  if (list.length === 0) return undefined
  if (list.length === 1) return list[0]
  return AbortSignal.any(list)
}

async function readJson(res) {
  let text = ""
  try { text = await res.text() } catch { /* ignore */ }
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  return { status: res.status, text, data, headers: res.headers }
}

export function createClient({ fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== "function") throw new Error("createClient 需要 fetch")

  async function gateway(path, { token, bodyText, rawBody, stream, headers, method = "POST", signal, timeout = CHAT_TIMEOUT_MS } = {}) {
    const h = new Headers()
    h.set("user-agent", UA)
    if (token) h.set("authorization", `Bearer ${token}`)
    if (stream) h.set("accept", "text/event-stream")
    for (const [k, v] of Object.entries(headers ?? {})) h.set(k, v)
    let payload
    if (rawBody !== undefined) {
      payload = rawBody
      if (!h.has("content-type")) h.set("content-type", "application/json")
    } else if (bodyText !== undefined) {
      payload = typeof bodyText === "string" ? bodyText : JSON.stringify(bodyText)
      if (!h.has("content-type")) h.set("content-type", "application/json")
    }
    const res = await fetchImpl(`${API_BASE}${path}`, {
      method,
      headers: h,
      body: payload,
      signal: timeoutSignal(timeout, signal),
    })
    return { status: res.status, headers: res.headers, body: res, text: null, data: null, readJson: () => readJson(res) }
  }

  async function console(path, {
    method = "GET",
    cookies = "",
    token = "",
    body,
    query,
    headers,
    signal,
    timeout = REQUEST_TIMEOUT_MS,
  } = {}) {
    const h = new Headers()
    h.set("user-agent", UA)
    h.set("accept", "application/json")
    const ck = cookieHeader(cookies)
    if (ck) h.set("cookie", ck)
    if (token) h.set("authorization", `Bearer ${token}`)
    if (body !== undefined) h.set("content-type", "application/json")
    for (const [k, v] of Object.entries(headers ?? {})) h.set(k, v)
    let url = `${ORIGIN}/api${path}`
    if (query && typeof query === "object") {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") qs.set(k, String(v))
      }
      const s = qs.toString()
      if (s) url += `?${s}`
    }
    const res = await fetchImpl(url, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeoutSignal(timeout, signal),
    })
    return readJson(res)
  }

  return {
    gateway,
    console,

    // GET /api/status - public site config (checkin_enabled, groups, prices, oauth flags)
    async status({ signal } = {}) {
      return console("/status", { signal, timeout: CONFIG_TIMEOUT_MS })
    },

    // GET /api/pricing - public model table, 98 models
    async pricing({ signal } = {}) {
      return console("/pricing", { signal, timeout: CONFIG_TIMEOUT_MS })
    },

    // GET /v1/models with the sk- key - verifies the key and lists callable models
    async validateKey(token, { signal } = {}) {
      const r = await gateway("/models", { token, method: "GET", signal, timeout: CONFIG_TIMEOUT_MS })
      const parsed = await r.readJson()
      return { ...parsed, ok: r.status === 200 && Array.isArray(parsed.data?.data) }
    },

    // GET /api/user/self - dashboard identity (cookie or PAT)
    async me({ cookies, token, signal } = {}) {
      return console("/user/self", { cookies, token, signal })
    },

    // GET /api/user/models - models available to the logged-in user
    async userModels({ cookies, token, signal } = {}) {
      return console("/user/models", { cookies, token, signal })
    },

    // GET /api/token/ - list API tokens for the account (requires user auth)
    async tokens({ cookies, token, signal } = {}) {
      return console("/token/", { cookies, token, signal })
    },

    // POST /api/token/:id/key - reveal a token's key
    async tokenKey(id, { cookies, token, signal } = {}) {
      return console(`/token/${encodeURIComponent(id)}/key`, { method: "POST", cookies, token, body: {}, signal })
    },

    // GET /api/user/access_tokens - PAT list (newer new-api)
    async pats({ cookies, token, signal } = {}) {
      return console("/user/access_tokens", { cookies, token, signal })
    },

    // POST /api/user/access_tokens - create a dashboard PAT (scoped to checkin/usage)
    async createPat(body, { cookies, token, signal } = {}) {
      return console("/user/access_tokens", { method: "POST", cookies, token, body, signal })
    },

    // GET /api/user/checkin - status + history (no turnstile needed)
    async checkinStatus({ cookies, token, signal } = {}) {
      return console("/user/checkin", { cookies, token, signal })
    },

    // POST /api/user/checkin?turnstile=<token> - daily check-in, grants random quota.
    // turnstile is required when the site has turnstile_check=true (it does).
    // The token is a short-lived Cloudflare widget token obtained in a browser;
    // the plugin accepts it from the login metadata / options and does NOT mint it.
    async checkin({ cookies, token, turnstile, signal } = {}) {
      return console("/user/checkin", { method: "POST", cookies, token, query: { turnstile }, body: {}, signal })
    },

    // GET /api/user/aff - referral code
    async aff({ cookies, token, signal } = {}) {
      return console("/user/aff", { cookies, token, signal })
    },

    // POST /api/oauth/state - start a Discord login flow. new-api returns
    // { success, data: { flow_token, expires_at } }; the redirect_uri is fixed
    // to the site (/api/oauth/discord) by the Discord app, so it cannot point
    // at a plugin loopback. The browser opens that URL and the session stays
    // in the browser; the plugin then reads the access token from it.
    async oauthState(provider = "discord", intent = "login", { signal } = {}) {
      return console("/oauth/state", { method: "POST", body: { provider, intent }, signal })
    },

    // GET /api/oauth/discord?state=<flow_token> - 302 to Discord authorize.
    // The plugin never fetches this itself; the system browser does.
    oauthAuthorizeUrl(state) {
      return `${ORIGIN}/api/oauth/discord?state=${encodeURIComponent(state)}`
    },

    // GET /api/user/checkin via alias for readability in tests
    async chat({ token, bodyText, stream, signal, headers, timeout }) {
      return gateway("/chat/completions", { token, bodyText, stream, signal, headers, timeout })
    },
  }
}

export { CONFIG_TIMEOUT_MS }
