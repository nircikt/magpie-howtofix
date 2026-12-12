// CDP-based login: the only reliable way to read this site's session.
//
// Why reading browser files cannot work (measured 2026-12-08):
//  - new-api keeps the access token in page memory only (no localStorage entry);
//  - the durable credential is the HttpOnly `new_api_refresh` cookie;
//  - Chrome/Edge hold an exclusive lock on their Cookies sqlite while running
//    (copy, immutable=1 and shared-read all fail), and an already-running
//    Chrome ignores --remote-debugging-port, so the user's own profile cannot
//    be attached to.
//
// So we launch an ordinary Chrome window (visible, normal UI) with its own
// persistent profile directory and a debug port. After the user finishes the
// Discord authorization in it, we read the cookie over CDP, exchange it for an
// access token, and the window closes. The profile directory is reused, so the
// Discord login inside it survives for next time.

import { spawn } from "node:child_process"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"

export const CDP_PROFILE_DIR = join(homedir(), ".cache", "magpie", "howtofix-browser")

export function chromeCandidates({ platform = process.platform, env = process.env, home = homedir(), exists = existsSync } = {}) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(home, "AppData", "Local")
    const pf = env.PROGRAMFILES || "C:\\Program Files"
    const pf86 = env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)"
    return [
      join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      join(local, "Google", "Chrome", "Application", "chrome.exe"),
      join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      join(local, "Chromium", "Application", "chrome.exe"),
    ].filter(exists)
  }
  if (platform === "darwin") {
    const apps = "/Applications"
    return [
      join(apps, "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
      join(apps, "Microsoft Edge.app", "Contents", "MacOS", "Microsoft Edge"),
      join(apps, "Brave Browser.app", "Contents", "MacOS", "Brave Browser"),
      join(apps, "Chromium.app", "Contents", "MacOS", "Chromium"),
    ].filter(exists)
  }
  return [
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium",
    "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser",
  ].filter(exists)
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("登录已取消"), { name: "AbortError" }))
      return
    }
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); reject(Object.assign(new Error("登录已取消"), { name: "AbortError" })) }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

async function fetchJson(url, timeoutMs = 2000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    clearTimeout(timer)
    return res.ok ? await res.json() : null
  } catch {
    clearTimeout(timer)
    return null
  }
}

// Ports are tried in order; a busy port is simply skipped.
export const CDP_PORTS = [9333, 9444, 9555, 9666, 9777]

// If a CDP endpoint is already listening on one of our ports, reuse it: the
// profile directory is single-instance, so launching again would only join the
// existing Chrome and silently ignore --remote-debugging-port.
export async function findRunningCdp(ports = CDP_PORTS) {
  for (const port of ports) {
    const json = await fetchJson(`http://127.0.0.1:${port}/json/version`, 800)
    if (json) return { port, browser: String(json.Browser ?? "") }
  }
  return null
}

export async function findFreePort(ports = CDP_PORTS) {
  for (const port of ports) {
    const json = await fetchJson(`http://127.0.0.1:${port}/json/version`, 800)
    if (!json) return port // nothing listening here
  }
  return ports[0]
}

export function launchBrowser({ exe, port, profileDir, url, spawnImpl = spawn } = {}) {
  mkdirSync(profileDir, { recursive: true })
  // --user-data-dir gives this window its own persistent profile (not the user's
  // live one, which is locked) while still being a normal, visible browser.
  const child = spawnImpl(exe, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate",
    `--app=${url}`,
  ], { stdio: "ignore", detached: false })
  return child
}

export async function waitForTarget(port, { tries = 60, intervalMs = 500, kind = "page", signal } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const list = await fetchJson(`http://127.0.0.1:${port}/json`, 1500)
    if (Array.isArray(list)) {
      const hit = list.find((t) => t.type === kind)
      if (hit?.webSocketDebuggerUrl) return hit
    }
    await sleep(intervalMs, signal)
  }
  return null
}

export function cdpCommand(wsUrl, method, params = {}, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    let ws
    try {
      ws = new WebSocket(wsUrl)
    } catch (error) {
      reject(error)
      return
    }
    const timer = setTimeout(() => {
      try { ws.close() } catch { /* ignore */ }
      reject(new Error(`CDP ${method} 超时`))
    }, timeoutMs)
    ws.onopen = () => {
      try { ws.send(JSON.stringify({ id: 1, method, params })) } catch (error) { clearTimeout(timer); reject(error) }
    }
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data)
        if (msg?.id === 1) {
          clearTimeout(timer)
          try { ws.close() } catch { /* ignore */ }
          resolve(msg)
        }
      } catch { /* ignore */ }
    }
    ws.onerror = () => { clearTimeout(timer); reject(new Error("CDP WebSocket 错误")) }
  })
}

// Read the site's cookies only.
//
// 0.1.9: this used `Network.getAllCookies`, which hands over **every** cookie in
// the user's browser profile — email sessions, bank, corporate SSO, everything —
// into this plugin's process, just to look for one site's session hint. The
// scoped command (`Network.getCookies` with `urls`) returns the same answer for
// howtofix and nothing else. All-cookies stays as an explicit fallback for old
// Chrome builds that ignore `urls` (they return the full jar; we then filter by
// domain exactly as before, and nothing is logged or persisted either way).
export const SITE_ORIGIN = "https://howtofix.id"

function domainMatches(cookieDomain, origin) {
  let host
  try { host = new URL(origin).hostname } catch { return false }
  const domain = String(cookieDomain || "").replace(/^\./u, "").toLowerCase()
  const target = host.toLowerCase()
  return domain === target || target.endsWith(`.${domain}`)
}

export async function readCookies(wsUrl, { origin = SITE_ORIGIN, allowAllCookies = true } = {}) {
  const urls = [`${String(origin).replace(/\/+$/u, "")}/`]
  try {
    const scoped = await cdpCommand(wsUrl, "Network.getCookies", { urls })
    const cookies = scoped?.result?.cookies
    // A conforming browser answers with site cookies only; an old build ignores
    // `urls` and answers with the whole jar. Filter either way, so the caller
    // never sees another site's cookie. An empty array is a real answer (not
    // signed in yet) and does not fall through.
    if (Array.isArray(cookies)) return cookies.filter((cookie) => domainMatches(cookie?.domain, origin))
  } catch {
    // Old/odd builds: fall through to the whole jar.
  }
  if (!allowAllCookies) return []
  const res = await cdpCommand(wsUrl, "Network.getAllCookies")
  const all = Array.isArray(res?.result?.cookies) ? res.result.cookies : []
  // Never hand the caller the other sites' cookies.
  return all.filter((cookie) => domainMatches(cookie?.domain, origin))
}

// Poll until the launched browser actually holds a signed-in session.
// Detection: the page reached a console route (the app only renders those when
// authenticated) or the site's session hint cookie exists. We never spend the
// refresh token here.
export async function waitForSession({ port, timeoutMs = 5 * 60_000, intervalMs = 1500, signal, onTick } = {}) {
  const deadline = Date.now() + timeoutMs
  let ticks = 0
  while (Date.now() < deadline) {
    const target = await waitForTarget(port, { tries: 3, intervalMs: 400, signal })
    if (target?.webSocketDebuggerUrl) {
      const cookies = await readCookies(target.webSocketDebuggerUrl).catch(() => [])
      const names = cookies.filter((c) => /howtofix/iu.test(String(c.domain))).map((c) => c.name)
      const hasRefresh = names.some((n) => REFRESH_COOKIE_NAMES.includes(n))
      const onConsole = /howtofix\.id\/(dashboard|console|token|panel|profile)/iu.test(String(target.url))
      ticks += 1
      try { onTick?.({ ticks, url: target.url, names, hasRefresh, onConsole }) } catch { /* ignore */ }
      if (hasRefresh && onConsole) return { ready: true, target, names }
    }
    await sleep(intervalMs, signal)
  }
  return { ready: false, target: null, names: [] }
}

// Exchange the HttpOnly refresh cookie for a live access token.
//
// IMPORTANT (measured 2026-12-08): the site rotates the refresh token on every
// use and revokes the session when the same refresh token is presented twice.
// Calling this out-of-band therefore signs the browser out. Prefer
// `refreshInsidePage`, which performs the refresh from inside the page — the
// browser owns that cookie, so its session stays valid.
export const REFRESH_COOKIE_NAMES = ["htf_refresh", "new_api_refresh"]

// Run the refresh from inside the page via CDP. This is the safe path: the
// browser presents its own cookie and keeps the rotated one.
export async function refreshInsidePage(wsUrl, { origin } = {}) {
  const expr = `(async () => {
    try {
      const r = await fetch('/api/user/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-auth-session': '' },
      });
      const j = await r.json().catch(() => null);
      if (r.ok && j && j.success !== false && j.data && j.data.access_token) {
        return JSON.stringify({ ok: true, accessToken: j.data.access_token, user: j.data.user || null, session: j.data.session || null });
      }
      return JSON.stringify({ ok: false, status: r.status, message: (j && (j.message || j.code)) || '' });
    } catch (e) { return JSON.stringify({ ok: false, status: 0, message: String(e && e.message || e) }); }
  })()`
  const res = await cdpCommand(wsUrl, "Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })
  const raw = res?.result?.result?.value
  if (!raw) return { ok: false, status: 0, message: "页面内刷新没有返回结果" }
  try {
    const parsed = JSON.parse(raw)
    if (parsed.ok && parsed.accessToken) {
      return { ok: true, accessToken: String(parsed.accessToken), user: parsed.user ?? null, session: parsed.session ?? null }
    }
    return { ok: false, status: Number(parsed.status || 0), message: String(parsed.message || "") }
  } catch {
    return { ok: false, status: 0, message: String(raw).slice(0, 200) }
  }
}

// Out-of-band exchange. Only safe when the browser session is disposable; it
// rotates (and thereby invalidates) the browser's own refresh token.
export async function exchangeRefresh({ origin, cookieValue, cookieName = "htf_refresh", fetchImpl = globalThis.fetch } = {}) {
  if (!cookieValue) throw new Error("refresh cookie 为空")
  // /api/user/auth/refresh is behind SessionCookieOriginGuard: it rejects a
  // request whose Origin does not match the site (error "request origin is not
  // allowed"), so the Origin must be present and equal to the site origin.
  const res = await fetchImpl(`${origin}/api/user/auth/refresh`, {
    method: "POST",
    headers: {
      cookie: cookieName + "=" + cookieValue,
      "content-type": "application/json",
      origin,
      referer: `${origin}/dashboard`,
      "sec-fetch-site": "same-origin",
      "sec-fetch-mode": "cors",
      "user-agent": UA,
    },
  })
  const body = await res.json().catch(() => null)
  if (res.status === 200 && body?.success !== false && body?.data?.access_token) {
    return {
      accessToken: String(body.data.access_token),
      user: body.data.user ?? null,
      session: body.data.session ?? null,
      refreshCookie: cookieValue,
      cookieName,
    }
  }
  const message = String(body?.message ?? body?.error?.message ?? `HTTP ${res.status}`)
  throw new Error(`用 refresh cookie 换 access token 失败：${message}`)
}
