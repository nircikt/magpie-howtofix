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

// Pick the first usable API key from GET /api/token/. new-api returns
// { data: [{ id, name, status, ... }] }; the plaintext key needs POST /:id/key.
export async function revealFirstKey(client, { cookies, token, signal } = {}) {
  const listed = assertLogin(await client.tokens({ cookies, token, signal }), "读取 API Key 列表")
  const rows = Array.isArray(listed?.data) ? listed.data : (Array.isArray(listed) ? listed : [])
  for (const row of rows) {
    if (row && row.status !== undefined && Number(row.status) !== 1) continue
    if (!row?.id) continue
    const revealed = await client.tokenKey(row.id, { cookies, token, signal })
    const key = String(revealed?.data?.key ?? revealed?.data?.data?.key ?? "").trim()
    if (key.startsWith("sk-")) {
      return { key, name: String(row.name ?? ""), id: row.id }
    }
  }
  return { key: "", name: "", id: "" }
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
  } catch {
    // Session is valid but no key yet: user must create one in the console.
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
      // No prompts at all: the host opens the system browser, the user finishes
      // Discord authorization there, and the plugin picks the resulting session
      // up from the local browser profile. Nothing is pasted by hand.
      type: "oauth",
      label: "Discord 授权登录（系统浏览器，自动完成）",

      async authorize(inputs, ctx = {}) {
        let url = SIGN_IN_URL
        let instructions = "正在用系统浏览器打开 HowToFix 登录页，请在浏览器里用 Discord 完成授权；登录完成后插件会自动继续，不需要粘贴任何内容。"
        try {
          const res = await client.oauthState("discord", "login")
          const state = String(res?.data?.data?.flow_token ?? "")
          if (state) {
            url = client.discordAuthorizeUrl(state)
            instructions = "已在系统浏览器打开 Discord 授权页。完成授权后停留在页面上即可，插件会自动读取浏览器会话并完成登录（无需粘贴任何内容）。"
          }
        } catch {
          // Fall back to the plain sign-in page; polling still works once logged in.
        }

        return {
          url,
          opened: false, // ordinary system browser, not an isolated profile
          method: "auto",
          instructions,

          async callback(_value, { signal } = {}) {
            try {
              const hit = await waitForBrowserToken({ client, signal })
              if (!hit?.token) {
                return {
                  type: "failed",
                  error: hit?.timedOut
                    ? "在浏览器里没有检测到已登录的 HowToFix 会话。请确认已在打开的浏览器中完成 Discord 授权（或先在该浏览器登录一次），然后重试。"
                    : "没有读到浏览器里的 HowToFix 会话，请重试。",
                }
              }
              return await loginWithSession({ userToken: hit.token, client, signal })
            } catch (error) {
              if (error?.name === "AbortError") return { type: "failed", error: "登录已取消" }
              return { type: "failed", error: String(error?.message ?? error ?? "登录失败") }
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
