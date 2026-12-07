// Browser session import: read the HowToFix access token straight from the
// local Chromium profile, so signing in needs no pasted value.
//
// Why this is needed: new-api fixes the OAuth redirect_uri to its own origin in
// the Discord app, so the plugin cannot receive a loopback callback. After the
// user finishes Discord authorization in the ordinary system browser, the site
// stores its access token (a JWT carrying user_id/sid/exp) in that browser's
// Local Storage. This module reads it directly.
//
// Safety rules:
//  - read-only: files are opened for reading, never written;
//  - a candidate is accepted only after the site itself confirms it via
//    GET /api/user/self returning 200, so another new-api site's token in the
//    same profile can never be mistaken for this one;
//  - the token value is never logged.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"

const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/gu
const MAX_FILE_BYTES = 96 * 1024 * 1024

// Chromium-family browsers and where their "User Data" root lives on each OS.
export function browserRoots({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(home, "AppData", "Local")
    const roaming = env.APPDATA || join(home, "AppData", "Roaming")
    return [
      ["Chrome", join(local, "Google", "Chrome", "User Data")],
      ["Edge", join(local, "Microsoft", "Edge", "User Data")],
      ["Brave", join(local, "BraveSoftware", "Brave-Browser", "User Data")],
      ["Vivaldi", join(local, "Vivaldi", "User Data")],
      ["Chromium", join(local, "Chromium", "User Data")],
      ["Chrome Beta", join(local, "Google", "Chrome Beta", "User Data")],
      ["Chrome Canary", join(local, "Google", "Chrome SxS", "User Data")],
      ["360极速", join(local, "360ChromeX", "Chrome", "User Data")],
      ["360安全", join(roaming, "360se6", "User Data")],
      ["QQ浏览器", join(local, "Tencent", "QQBrowser", "User Data")],
      ["Arc", join(local, "Packages", "TheBrowserCompany.Arc", "LocalCache", "Local", "Arc", "User Data")],
    ]
  }
  if (platform === "darwin") {
    const support = join(home, "Library", "Application Support")
    return [
      ["Chrome", join(support, "Google", "Chrome")],
      ["Edge", join(support, "Microsoft Edge")],
      ["Brave", join(support, "BraveSoftware", "Brave-Browser")],
      ["Vivaldi", join(support, "Vivaldi")],
      ["Chromium", join(support, "Chromium")],
    ]
  }
  const config = join(home, ".config")
  return [
    ["Chrome", join(config, "google-chrome")],
    ["Edge", join(config, "microsoft-edge")],
    ["Brave", join(config, "BraveSoftware", "Brave-Browser")],
    ["Chromium", join(config, "chromium")],
  ]
}

function profileDirs(root, { readdir = readdirSync, exists = existsSync } = {}) {
  if (!exists(root)) return []
  let entries
  try { entries = readdir(root, { withFileTypes: true }) } catch { return [] }
  return entries
    .filter((e) => e.isDirectory() && (e.name === "Default" || /^Profile \d+$/u.test(e.name)))
    .map((e) => join(root, e.name))
    .filter((dir) => exists(join(dir, "Local Storage", "leveldb")))
}

function leveldbFiles(profile, { readdir = readdirSync, exists = existsSync }) {
  const dir = join(profile, "Local Storage", "leveldb")
  if (!exists(dir)) return []
  try {
    return readdir(dir)
      .filter((name) => /\.(ldb|log)$/iu.test(name))
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

// Pull candidate new-api access tokens out of raw leveldb bytes.
// A HowToFix token payload always carries user_id + sid (new-api auth bundle).
export function tokensFromLeveldbBytes(buf) {
  const text = buf.toString("latin1")
  const out = []
  JWT_RE.lastIndex = 0
  let m
  while ((m = JWT_RE.exec(text))) {
    const token = m[0]
    const payload = jwtPayload(token)
    if (!payload) continue
    if (payload.user_id === undefined || payload.sid === undefined) continue
    const exp = Number(payload.exp)
    if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) continue
    out.push({ token, payload, expMs: exp * 1000 })
  }
  return out
}

export function jwtPayload(token) {
  try {
    const part = String(token).split(".")[1]
    if (!part) return null
    const b64 = part.replace(/-/gu, "+").replace(/_/gu, "/")
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4)
    return JSON.parse(Buffer.from(padded, "base64").toString("utf8"))
  } catch {
    return null
  }
}

export function fingerprint(token) {
  const s = String(token)
  return `${s.length}:${s.slice(-12)}`
}

// One pass over every profile of every installed browser.
export function scanProfiles({
  roots = browserRoots(),
  readdir = readdirSync,
  exists = existsSync,
  stat = statSync,
  readFile = readFileSync,
  now = () => Date.now(),
} = {}) {
  const found = []
  const seen = new Set()
  const scanned = []
  for (const [browser, root] of roots) {
    for (const profile of profileDirs(root, { readdir, exists })) {
      for (const file of leveldbFiles(profile, { readdir, exists })) {
        let size = 0
        try { size = stat(file).size } catch { continue }
        if (size <= 0 || size > MAX_FILE_BYTES) continue
        let buf
        try { buf = readFile(file) } catch { continue }
        scanned.push(file)
        for (const hit of tokensFromLeveldbBytes(buf)) {
          const fp = fingerprint(hit.token)
          if (seen.has(fp)) continue
          seen.add(fp)
          found.push({ browser, profile, file, token: hit.token, payload: hit.payload, expMs: hit.expMs })
        }
      }
    }
  }
  // newest expiry first: the freshest login is most likely the right account
  found.sort((a, b) => b.expMs - a.expMs)
  return { found, scanned: scanned.length, at: now() }
}

// Confirm a candidate against the site. Only a 200 makes it "ours".
export async function confirmToken(client, token) {
  try {
    const res = await client.me({ token })
    if (res.status !== 200) return null
    const data = res.data?.data
    if (!data || res.data?.success === false) return null
    return data
  } catch {
    return null
  }
}

// Find a token the site accepts, trying fresh candidates first.
export async function findLiveToken({ client, tried = new Set(), roots, scan = scanProfiles } = {}) {
  const { found, scanned } = scan(roots ? { roots } : undefined)
  for (const hit of found) {
    const fp = fingerprint(hit.token)
    if (tried.has(fp)) continue
    tried.add(fp)
    const user = await confirmToken(client, hit.token)
    if (user) return { token: hit.token, user, browser: hit.browser, profile: hit.profile, scanned }
  }
  return { token: "", user: null, scanned }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("登录已取消"), { name: "AbortError" }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error("登录已取消"), { name: "AbortError" }))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

// Poll until the browser holds a token the site accepts (the user may still be
// finishing Discord authorization), or the deadline passes.
export async function waitForBrowserToken({
  client,
  timeoutMs = 5 * 60_000,
  intervalMs = 3_000,
  signal,
  roots,
  scan = scanProfiles,
  findLive = findLiveToken,
  sleepImpl = sleep,
  now = () => Date.now(),
} = {}) {
  const deadline = now() + timeoutMs
  const tried = new Set()
  let lastScanned = 0
  while (now() < deadline) {
    const result = await findLive({ client, tried, roots, scan })
    lastScanned = result.scanned ?? lastScanned
    if (result.token) return result
    await sleepImpl(intervalMs, signal)
  }
  return { token: "", user: null, scanned: lastScanned, timedOut: true }
}
