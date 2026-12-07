// Login surface discovered on howtofix.id (new-api v1.0.0-rc.38, 2026-12-07):
//   1. Discord OAuth   - /api/oauth/discord (status.discord_oauth=true, client_id 1560641616753066135)
//                        NEW accounts are Discord-only (status.password_register_enabled=false)
//   2. Username/Password - POST /api/user/login (status.password_login_enabled=true,
//                        but TurnstileCheck is enforced -> needs a browser widget token)
//   3. Dashboard session cookie / PAT - for /api/user/* (checkin, referral, usage)
//   4. sk- API key      - created in console, used on https://api.howtofix.id/v1
//
// The plugin exposes three magpie login methods:
//   A. paste sk- key (fastest; relay only)
//   B. browser import: Discord login in browser, paste Cookie or dashboard access token,
//      plugin reads /api/user/self + /api/token/ and auto-reveals the first key
//   C. paste sk- key + Cookie/PAT together (relay + checkin/referral)
// Password login is intentionally not automated: Turnstile token must come from a real browser.

import { ORIGIN, SIGN_IN_URL, PROVIDER } from "./provider.mjs"
import { ApiError, CODES, detailOf, messageOfBody } from "./errors.mjs"
import { parseCookieString } from "./client.mjs"
import { waitForBrowserToken } from "./browser-import.mjs"

export function keyOf(auth) {
  const direct = String(auth?.key ?? "").trim()
  if (direct.startsWith("sk-")) return direct
  const meta = auth?.metadata ?? {}
  const fromMeta = String(meta.apiKey ?? "").trim()
  if (fromMeta.startsWith("sk-")) return fromMeta
  const access = String(auth?.access ?? "").trim()
  return access.startsWith("sk-") ? access : ""
}

export function userTokenOf(auth) {
  const meta = auth?.metadata ?? {}
  return String(meta.userToken ?? meta.accessToken ?? "").trim()
}

export function cookiesOf(auth) {
  const meta = auth?.metadata ?? {}
  const c = meta.cookies
  if (typeof c === "string") return parseCookieString(c)
  return c && typeof c === "object" ? c : {}
}

export function emailOf(auth) {
  const meta = auth?.metadata ?? {}
  return String(meta.email ?? "").trim() || String(auth?.accountId ?? "").trim()
}

export function turnstileOf(auth, options = {}) {
  const meta = auth?.metadata ?? {}
  return String(
    options.turnstileToken ??
    meta.turnstileToken ??
    ""
  ).trim()
}

export function hasUserAuth(auth) {
  return Object.keys(cookiesOf(auth)).length > 0 || Boolean(userTokenOf(auth))
}

function assertLogin(res, label) {
  if (res.status === 401 || res.status === 403) {
    throw new ApiError(`${label} 会话无效或已过期（HTTP ${res.status}），请在浏览器重新登录${detailOf(res)}`, {
      status: 401,
      code: CODES.sessionExpired,
    })
  }
  if (res.status !== 200 || !res.data) {
    throw new ApiError(`${label} HTTP ${res.status}${detailOf(res)}`, { status: 502, code: CODES.upstreamError })
  }
  return res.data
}

// Pick the first usable API key from GET /api/token/. This build paginates:
//   { data: { page, page_size, total, items: [{ id, key, status, name, ... }] } }
// and already includes the plaintext `key`, so no reveal call is needed; the
// older { data: [...] } shape is still accepted.
export function tokenRows(payload) {
  const d = payload?.data
  if (!d) return []
  if (Array.isArray(d)) return d
  if (Array.isArray(d.items)) return d.items
  if (Array.isArray(d.data)) return d.data
  return []
}

export async function revealFirstKey(client, { cookies, token, signal } = {}) {
  const res = await client.tokens({ cookies, token, signal })
  if (res.status !== 200 || res.data?.success === false) {
    throw new ApiError(`读取 API Key 列表失败：HTTP ${res.status}${detailOf(res)}`, { status: 502, code: CODES.upstreamError })
  }
  const rows = tokenRows(res.data)
  for (const row of rows) {
    if (!row || (row.status !== undefined && Number(row.status) !== 1)) continue
    // The list masks the key (e.g. "hcR3****xdsg"), so the plaintext always
    // comes from POST /api/token/:id/key.
    const inline = String(row.key ?? "").trim()
    if (isPlainKey(inline)) return { key: inline, name: String(row.name ?? ""), id: row.id }
    if (!row.id) continue
    const revealed = await client.tokenKey(row.id, { cookies, token, signal })
    const key = String(revealed?.data?.data?.key ?? revealed?.data?.key ?? "").trim()
    if (isPlainKey(key)) return { key, name: String(row.name ?? ""), id: row.id }
  }
  return { key: "", name: "", id: "" }
}

// A usable key is long and unmasked; "hcR3****xdsg" must never be treated as one.
export function isPlainKey(value) {
  const s = String(value ?? "").trim()
  return s.startsWith("sk-") && s.length > 20 && !s.includes("*")
}

// Create a key when the account has none, so a fresh sign-up still relays.
export async function createKey(client, { cookies, token, name = "magpie", signal } = {}) {
  const res = await client.createToken({ name, unlimited_quota: true, remain_quota: 0, expired_time: -1 }, { cookies, token, signal })
  if (res.status !== 200 || res.data?.success === false) {
    throw new ApiError(`创建 API Key 失败：HTTP ${res.status}${detailOf(res)}`, { status: 502, code: CODES.upstreamError })
  }
  // Some builds return the key inline; otherwise re-read the list.
  const inline = String(res.data?.data?.key ?? "").trim()
  if (inline.startsWith("sk-")) return { key: inline, name, id: res.data?.data?.id }
  return revealFirstKey(client, { cookies, token, signal })
}

export async function loginWithKey({ key, client, fetchImpl } = {}) {
  const clean = String(key ?? "").trim().replace(/^Bearer\s+/iu, "")
  if (!clean.startsWith("sk-") || clean.length < 20) {
    throw new ApiError("这不像是 HowToFix 的 API Key（应以 sk- 开头）", { status: 400, code: CODES.invalidRequest })
  }
  let res
  try {
    res = await client.validateKey(clean)
  } catch (error) {
    throw new ApiError(`连接 HowToFix 网关失败：${error?.message ?? error}`, { status: 503, code: CODES.upstreamUnavailable })
  }
  if (res.status === 401 || res.status === 403) {
    throw new ApiError(`HowToFix 不认这个 Key（HTTP ${res.status}）；请确认是 api.howtofix.id 的 sk- key${detailOf(res)}`, {
      status: 401,
      code: CODES.sessionExpired,
    })
  }
  if (!res.ok) {
    throw new ApiError(`校验 API Key 失败：HTTP ${res.status}${detailOf(res)}`, { status: 502, code: CODES.upstreamError })
  }
  const models = Array.isArray(res.data?.data) ? res.data.data : []
  return {
    type: "success",
    access: clean,
    key: clean,
    refresh: "",
    expires: 0,
    accountId: `${PROVIDER} key`,
    metadata: {
      site: ORIGIN,
      apiKey: clean,
      authVia: "key",
      models: models.length,
      savedAt: new Date().toISOString(),
    },
  }
}

// Browser import: a session cookie (preferred) or a dashboard access token.
// Auto-reveals an sk- key so the same account works for relay + checkin + referral.
export async function loginWithSession({ cookie, userToken, client, signal } = {}) {
  const jar = typeof cookie === "string" ? parseCookieString(cookie) : { ...(cookie ?? {}) }
  const ck = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ")
  const tok = String(userToken ?? "").trim()
  if (!ck && !tok) {
    throw new ApiError("没有拿到浏览器会话：请粘贴整行 Cookie，或 dashboard access token", {
      status: 400,
      code: CODES.invalidRequest,
    })
  }
  const me = assertLogin(await client.me({ cookies: jar, token: tok, signal }), "读取账号信息")
  const email = String(me?.data?.email ?? me?.data?.username ?? "").trim()

  let revealed = { key: "", name: "", id: "" }
  try {
    revealed = await revealFirstKey(client, { cookies: jar, token: tok, signal })
    if (!revealed.key) {
      // No key yet: create one so the same login serves relay + checkin.
      revealed = await createKey(client, { cookies: jar, token: tok, signal })
    }
  } catch {
    // Session is valid but keys are unavailable; relay will report it.
  }

  return {
    type: "success",
    access: email || revealed.key || tok || "browser",
    key: revealed.key,
    refresh: "",
    expires: 0,
    accountId: email || undefined,
    metadata: {
      site: ORIGIN,
      email: email || undefined,
      authVia: "browser",
      apiKey: revealed.key || undefined,
      keyName: revealed.name || undefined,
      cookies: jar,
      userToken: tok || undefined,
      group: String(me?.data?.group ?? ""),
      savedAt: new Date().toISOString(),
    },
  }
}

export function howtofixAuth({ client } = {}) {
  return [
    {
      // Prompt-free Discord login. Reading the user's own browser is impossible
      // (memory-only access token, HttpOnly refresh cookie behind an exclusive
      // sqlite lock), so we open an ordinary Chrome window with its own
      // persistent profile and read the cookie over CDP. See cdp-login.mjs.
      type: "oauth",
      label: "Discord 授权登录（普通浏览器窗口，自动完成）",

      async authorize(_inputs, ctx = {}) {
        let exe = ""
        try {
          const { chromeCandidates } = await import("./cdp-login.mjs")
          exe = chromeCandidates()[0] ?? ""
        } catch { /* handled below */ }
        if (!exe) {
          return {
            type: "failed",
            error: "没有找到 Chrome / Edge / Brave 浏览器，无法自动登录；请改用粘贴 sk- API Key 的方式。",
          }
        }

        const state = {
          port: 0,
          child: null,
          target: null,
          started: false,
        }

        return {
          url: SIGN_IN_URL,
          opened: true, // this method launches the window itself
          method: "auto",
          instructions: "已打开一个普通 Chrome 窗口（使用插件自己的配置目录，外观与平常一致）。请在窗口里点 Continue with Discord 完成授权；授权成功后插件会自动读取会话并完成登录，不需要粘贴任何内容。",

          async callback(_value, { signal } = {}) {
            const cdp = await import("./cdp-login.mjs")
            try {
              // Reuse a browser window this plugin already launched; otherwise
              // start one. The profile directory is single-instance, so a
              // second launch would join the first and lose the debug port.
              const running = await cdp.findRunningCdp()
              if (running) {
                state.port = running.port
                state.started = false
              } else {
                state.port = await cdp.findFreePort()
                state.child = cdp.launchBrowser({
                  exe,
                  port: state.port,
                  profileDir: cdp.CDP_PROFILE_DIR,
                  url: SIGN_IN_URL,
                })
                state.started = true
              }
              state.target = await cdp.waitForTarget(state.port, { tries: 60, signal })

              // Wait for a real signed-in session (console route + refresh cookie),
              // then refresh from inside the page so the browser keeps its cookie.
              const session = await cdp.waitForSession({
                port: state.port,
                timeoutMs: 5 * 60_000,
                signal,
              })
              if (!session.ready) {
                return {
                  type: "failed",
                  error: "在打开的浏览器里没有检测到 HowToFix 登录。请在窗口里完成 Discord 授权后重试（窗口配置会保留，下一次更快）。",
                }
              }
              const target = session.target ?? state.target
              const fresh = await cdp.refreshInsidePage(target.webSocketDebuggerUrl)
              if (!fresh.ok) {
                return {
                  type: "failed",
                  error: `已在浏览器里登录，但读取会话失败（${fresh.status || "无响应"}${fresh.message ? `：${fresh.message}` : ""}）。请在窗口里刷新页面后重试。`,
                }
              }
              const result = await loginWithSession({ userToken: fresh.accessToken, client, signal })
              result.metadata.authVia = "browser-cdp"
              if (fresh.user?.email) result.metadata.email = String(fresh.user.email)
              if (fresh.user?.id) result.metadata.userId = fresh.user.id
              if (fresh.user?.display_name) result.metadata.displayName = String(fresh.user.display_name)
              if (fresh.user?.group) result.metadata.group = String(fresh.user.group)
              return result
            } catch (error) {
              if (error?.name === "AbortError") return { type: "failed", error: "登录已取消" }
              return { type: "failed", error: String(error?.message ?? error ?? "登录失败") }
            } finally {
              // Only close a window we started; leave a reused one alone.
              if (state.started) {
                try { state.child?.kill() } catch { /* ignore */ }
              }
            }
          },
        }
      },
    },

    {
      type: "oauth",
      label: "粘贴 sk- API Key（最快，仅反代）",
      get prompts() {
        return [{
          type: "text",
          key: "key",
          message: "HowToFix API Key（控制台 → API Keys 创建，sk- 开头）",
          placeholder: "sk-xxxxxxxx…",
          validate: (v) => (String(v ?? "").trim().startsWith("sk-") ? undefined : "应以 sk- 开头"),
        }]
      },
      async authorize(inputs) {
        const key = String(inputs?.key ?? "").trim()
        if (!key) throw new Error("Key 为空")
        return {
          url: "",
          opened: true,
          method: "auto",
          instructions: "正在向 api.howtofix.id 校验这个 Key…",
          callback: async () => loginWithKey({ key, client }),
        }
      },
    },

    {
      type: "oauth",
      label: "浏览器登录导入（Discord 登录 → access token / Cookie，含签到积分）",
      get prompts() {
        return [
          {
            type: "text",
            key: "secret",
            message: `先在浏览器打开 ${SIGN_IN_URL} 用 Discord 登录；优先粘贴 access token（JWT，形如 eyJ...，从 DevTools → Network 里任意 /api/ 请求的 Request Headers → Authorization: Bearer 后面那段复制）。老版本也可粘贴整行 Cookie。`,
            placeholder: "eyJhbGciOi… 或 new_api_refresh=xxxx; i18next=en",
            validate: (v) => {
              const s = String(v ?? "").trim()
              if (!s) return "请粘贴 access token 或 Cookie"
              if (s.split(".").length >= 3 || s.includes("refresh") || s.includes("i18next") || s.includes("=")) return undefined
              return "粘贴 access token（JWT，含两个点）或整行 Cookie"
            },
          },
          {
            type: "text",
            key: "turnstile",
            message: "可选：从签到页抓到的 Cloudflare Turnstile token（用于自动签到领积分）",
            placeholder: "留空则签到时提示需要 token",
          },
        ]
      },
      async authorize(inputs) {
        const raw = String(inputs?.secret ?? "").trim()
        const turnstile = String(inputs?.turnstile ?? "").trim()
        if (!raw) throw new Error("没有拿到 Cookie 或 access token")
        const isToken = !raw.includes("=") && (raw.split(".").length >= 3 || /^[A-Za-z0-9_-]{30,}$/.test(raw))
        return {
          url: SIGN_IN_URL,
          opened: false,
          method: "auto",
          instructions: isToken
            ? "按 dashboard access token 校验并读取 API Key…"
            : "按浏览器 Cookie 校验会话并读取 API Key…",
          callback: async () => {
            const result = isToken
              ? await loginWithSession({ userToken: raw, client })
              : await loginWithSession({ cookie: raw, client })
            if (turnstile) result.metadata.turnstileToken = turnstile
            return result
          },
        }
      },
    },

    {
      type: "oauth",
      label: "API Key + Cookie（反代 + 自动签到）",
      get prompts() {
        return [
          { type: "text", key: "key", message: "sk- API Key", placeholder: "sk-xxxxxxxx…", validate: (v) => (String(v ?? "").trim().startsWith("sk-") ? undefined : "应以 sk- 开头") },
          { type: "text", key: "cookie", message: "浏览器 Cookie（含 session=…，用于签到/推荐）", placeholder: "session=xxxxx…" },
        ]
      },
      async authorize(inputs) {
        const key = String(inputs?.key ?? "").trim()
        const cookie = String(inputs?.cookie ?? "").trim()
        if (!key || !cookie) throw new Error("Key 或 Cookie 为空")
        return {
          url: SIGN_IN_URL,
          opened: false,
          method: "auto",
          instructions: "校验 Key 与会话…",
          callback: async () => {
            const base = await loginWithKey({ key, client })
            try {
              const session = await loginWithSession({ cookie, client })
              base.metadata.cookies = session.metadata.cookies
              base.metadata.authVia = "key+browser"
              if (session.metadata.email) base.metadata.email = session.metadata.email
              if (session.metadata.userToken) base.metadata.userToken = session.metadata.userToken
              base.accountId = session.accountId || base.accountId
            } catch {
              // Keep the key-only login; checkin will report missing session.
            }
            return base
          },
        }
      },
    },
  ]
}
