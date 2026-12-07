// Daily check-in / points keeper.
//
// Reverse-engineered facts (2026-12-07):
//   /api/status -> checkin_enabled: true
//   GET  /api/user/checkin           -> { success, data: { enabled, min_quota, max_quota, stats } }
//   POST /api/user/checkin?turnstile=<token> -> { success, message, data: { quota_awarded, checkin_date } }
//   The POST route is wrapped in middleware.TurnstileCheck(): when the site has
//   turnstile_check=true (it does), a short-lived Cloudflare Turnstile widget token
//   is REQUIRED as the `turnstile` query parameter. That token can only be minted by
//   a real browser solving the widget - this module NEVER fabricates one. It uses a
//   token supplied at login (metadata.turnstileToken) or via plugin options, and
//   otherwise reports an actionable message asking the user to refresh it.
//
// Reward: random quota between min_quota and max_quota, once per calendar day.
// Also exposes referral info from GET /api/user/aff ($5 inviter / $20 invitee).

import { cookiesOf, userTokenOf, turnstileOf, emailOf, hasUserAuth } from "./auth.mjs"

function today(now) {
  const d = now instanceof Date ? now : new Date(now)
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10)
}

export function createCheckinKeeper({ client, logger, options = {}, intervalMs = 60 * 60_000, firstDelayMs = 8_000, now = () => new Date() } = {}) {
  if (!client) throw new Error("createCheckinKeeper 需要 client")

  const log = (message, level = "info") => {
    try { logger?.({ service: "howtofix-checkin", level, message }) } catch { /* ignore */ }
  }

  let timer = null
  let firstTimer = null
  let getAuth = null
  let signedDate = ""
  let lastFailure = ""
  let attempts = 0
  let inFlight = null

  async function checkStatus(auth) {
    return client.checkinStatus({
      cookies: cookiesOf(auth),
      token: userTokenOf(auth),
    })
  }

  async function tick() {
    if (!getAuth) return { skipped: "no-auth-loader" }
    const day = today(now())
    if (!day) return { skipped: "no-date" }
    if (signedDate === day) return { skipped: "already-signed" }
    if (inFlight) return inFlight

    let auth
    try {
      auth = await getAuth()
    } catch {
      return { skipped: "auth-error" }
    }
    if (!hasUserAuth(auth)) return { skipped: "no-browser-session" }

    attempts += 1
    inFlight = (async () => {
      // 1) Read status: does the account already have today's check-in?
      let status
      try {
        status = await checkStatus(auth)
      } catch (error) {
        lastFailure = `读取签到状态失败：${error?.message ?? error}`
        log(lastFailure, "warn")
        return { ok: false, error: lastFailure }
      }
      const stats = status?.data?.data?.stats ?? status?.data?.stats
      if (stats?.checked_in_today === true) {
        signedDate = day
        lastFailure = ""
        log(`${day} 今日已签到（累计 ${stats.total_checkins ?? "?"} 次）`)
        return { ok: true, day, already: true }
      }

      // 2) Turnstile token is mandatory on this site.
      const turnstile = turnstileOf(auth, options)
      if (!turnstile) {
        lastFailure = "缺少 Cloudflare Turnstile token：请在浏览器签到页抓取一次 token 并重新登录（登录方法 2 的“turnstile”输入框）"
        log(lastFailure, "warn")
        return { ok: false, error: lastFailure, needTurnstile: true }
      }

      try {
        const res = await client.checkin({
          cookies: cookiesOf(auth),
          token: userTokenOf(auth),
          turnstile,
        })
        const body = res?.data
        if (res.status === 200 && body?.success !== false) {
          signedDate = day
          lastFailure = ""
          const awarded = body?.data?.quota_awarded
          log(`${emailOf(auth) || "HowToFix"} ${day} 签到成功${awarded !== undefined ? `，获得 ${awarded} quota` : ""}`)
          return { ok: true, day, awarded }
        }
        const msg = String(body?.message ?? "").trim()
        lastFailure = `签到失败（HTTP ${res.status}）${msg ? `：${msg}` : ""}`
        log(lastFailure, "warn")
        return { ok: false, status: res.status, message: msg }
      } catch (error) {
        lastFailure = `签到请求失败：${error?.message ?? error}`
        log(lastFailure, "warn")
        return { ok: false, error: lastFailure }
      } finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  function kick(loader) {
    if (typeof loader === "function") getAuth = loader
    if (!timer) {
      timer = setInterval(() => { tick().catch(() => {}) }, intervalMs)
      if (typeof timer.unref === "function") timer.unref()
    }
    if (signedDate !== today(now()) && !firstTimer) {
      firstTimer = setTimeout(() => {
        firstTimer = null
        tick().catch(() => {})
      }, firstDelayMs)
      if (typeof firstTimer.unref === "function") firstTimer.unref()
    }
  }

  return {
    kick,
    tick,
    status: () => ({ signedDate, lastFailure, attempts, hasSession: Boolean(getAuth) }),
  }
}

// Referral activity: returns the account's affiliate code and the reward scheme.
export async function referralInfo(client, auth) {
  if (!hasUserAuth(auth)) return { available: false, reason: "no-browser-session" }
  const res = await client.aff({ cookies: cookiesOf(auth), token: userTokenOf(auth) })
  return {
    available: res.status === 200 && res.data?.success !== false,
    code: res?.data?.data?.code ?? "",
    link: res?.data?.data?.link ?? "",
  }
}
