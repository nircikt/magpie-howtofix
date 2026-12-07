// Smoke test the browser-import scanner against this machine (read-only).
import { scanProfiles, browserRoots, jwtPayload, fingerprint, tokensFromLeveldbBytes } from "../src/browser-import.mjs"
import { createClient } from "../src/client.mjs"

const roots = browserRoots()
console.log("browser roots that exist:")
for (const [name, root] of roots) {
  const { existsSync } = await import("node:fs")
  if (existsSync(root)) console.log(`  ${name}: ${root}`)
}

const scan = scanProfiles()
console.log(`\nscanned ${scan.scanned} leveldb files, ${scan.found.length} candidate new-api tokens`)
for (const hit of scan.found) {
  const who = String(hit.payload?.email ?? "").replace(/^(.)(.*)@/, "$1***@")
  console.log(`  ${hit.browser} user_id=${hit.payload?.user_id} exp=${new Date(hit.expMs).toISOString()} email=${who} fp=${fingerprint(hit.token)}`)
}

// Confirm none of them belong to howtofix (expected: all rejected)
const client = createClient({})
let ours = 0
for (const hit of scan.found) {
  const res = await client.me({ token: hit.token }).catch(() => ({ status: "ERR" }))
  console.log(`  ${hit.browser} user_id=${hit.payload?.user_id} -> howtofix /api/user/self: ${res.status}`)
  if (res.status === 200) ours += 1
}
console.log(`\nhowtofix-owned tokens in browser right now: ${ours}`)

// unit checks
const fakeJwtPayload = (obj) => "eyJhbGciOiJIUzI1NiJ9." + Buffer.from(JSON.stringify(obj)).toString("base64url") + ".sig"
const good = fakeJwtPayload({ user_id: 1, sid: "x", exp: Math.floor(Date.now() / 1000) + 600 })
const expired = fakeJwtPayload({ user_id: 2, sid: "y", exp: Math.floor(Date.now() / 1000) - 600 })
const notNewApi = fakeJwtPayload({ sub: "abc", exp: Math.floor(Date.now() / 1000) + 600 })
const buf = Buffer.from(`_https://howtofix.id\x00\x01access_token${good}${expired}${notNewApi}`, "latin1")
const parsed = tokensFromLeveldbBytes(buf)
console.log(`\nfixture parse: ${parsed.length} accepted (expect 1: only the valid new-api shape)`)
console.log(`  accepted user_id=${parsed[0]?.payload?.user_id}`)
console.log(parsed.length === 1 && parsed[0].payload.user_id === 1 ? "PASS" : "FAIL")
