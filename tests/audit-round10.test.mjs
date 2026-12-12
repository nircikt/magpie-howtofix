// tests/audit-round10.test.mjs —— 0.5.1 的两处自检修复
//
// ① readCookies 原用 `Network.getAllCookies`，把用户浏览器**所有**站点的 cookie
//    （邮箱、银行、企业 SSO）搬进插件进程，只为了看 howtofix 的会话提示位。
//    现在先用 `Network.getCookies` 限定站点；老 Chrome 忽略 urls 时回退全量，
//    但只把 howtofix 域下的 cookie 交给调用方。
// ② usage() 的 signIn 用了自造值 "partial" / "ok"，契约只有 expired|kept|renewed；
//    未知值让宿主拿不到判定，而且 "ok" 反而不算「干净读取」（清不了 lapsed 标记）。
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const { readCookies, SITE_ORIGIN } = await import("../src/cdp-login.mjs")

/** 用一个假 WebSocket 顶替 CDP：记录发出的 method，按表回包。 */
async function withFakeCdp(replies, fn) {
  const sent = []
  const savedWs = globalThis.WebSocket
  class FakeWs {
    constructor() {
      this.readyState = 1
      queueMicrotask(() => this.onopen?.())
    }
    send(raw) {
      const msg = JSON.parse(raw)
      sent.push({ method: msg.method, params: msg.params })
      const reply = replies[msg.method]
      queueMicrotask(() => {
        if (reply === undefined) return this.onmessage?.({ data: JSON.stringify({ id: msg.id, error: { message: "not found" } }) })
        this.onmessage?.({ data: JSON.stringify({ id: msg.id, result: reply }) })
      })
    }
    close() { this.readyState = 3 }
  }
  globalThis.WebSocket = FakeWs
  try {
    // 必须 await：否则 finally 在第一个 await 之前就把真 WebSocket 换回来了，
    // 回退分支会用真 socket 连 ws://fake（10s 超时后报 CDP WebSocket 错误）。
    return await fn(sent)
  } finally {
    globalThis.WebSocket = savedWs
  }
}

test("R10-1 优先用 Network.getCookies 限定站点，不再索取整库 cookie", async () => {
  await withFakeCdp({ "Network.getCookies": { cookies: [{ name: "htf_refresh", domain: "howtofix.id" }] } }, async (sent) => {
    const cookies = await readCookies("ws://fake")
    assert.deepEqual(cookies.map((c) => c.name), ["htf_refresh"])
    assert.equal(sent[0].method, "Network.getCookies")
    assert.deepEqual(sent[0].params.urls, [`${SITE_ORIGIN}/`])
    assert.equal(sent.some((s) => s.method === "Network.getAllCookies"), false, "受限命令成功时不该再问全库")
  })
})

test("R10-2 老 Chrome 忽略 urls、getCookies 回整库时，也只交出本站 cookie", async () => {
  await withFakeCdp({
    "Network.getCookies": {
      cookies: [
        { name: "htf_refresh", domain: "howtofix.id" },
        { name: "SID", domain: ".google.com" },
        { name: "session", domain: "bank.example" },
        { name: "cf_clearance", domain: ".howtofix.id" },
      ],
    },
  }, async (sent) => {
    const cookies = await readCookies("ws://fake")
    assert.deepEqual(cookies.map((c) => c.name).sort(), ["cf_clearance", "htf_refresh"])
    assert.equal(sent.some((s) => s.method === "Network.getAllCookies"), false)
  })
})

test("R10-2b getAllCookies 回退分支同样按域过滤", async () => {
  await withFakeCdp({
    "Network.getAllCookies": {
      cookies: [
        { name: "htf_refresh", domain: "howtofix.id" },
        { name: "SID", domain: ".google.com" },
      ],
    },
  }, async () => {
    const cookies = await readCookies("ws://fake")
    assert.deepEqual(cookies.map((c) => c.name), ["htf_refresh"])
  })
})

test("R10-3 受限命令抛错时才回退全量（老 build），且仍然过滤", async () => {
  await withFakeCdp({ "Network.getAllCookies": { cookies: [{ name: "htf_refresh", domain: "howtofix.id" }, { name: "x", domain: "evil.example" }] } }, async (sent) => {
    const cookies = await readCookies("ws://fake")
    assert.deepEqual(cookies.map((c) => c.name), ["htf_refresh"])
    assert.equal(sent.some((s) => s.method === "Network.getCookies"), true)
  })
})

test("R10-4 未登录是空数组（真答案），不会因为空就掉进全量读取", async () => {
  await withFakeCdp({ "Network.getCookies": { cookies: [] } }, async (sent) => {
    assert.deepEqual(await readCookies("ws://fake"), [])
    assert.equal(sent.some((s) => s.method === "Network.getAllCookies"), false)
  })
})

test("R10-5 allowAllCookies:false 时连回退都不做", async () => {
  await withFakeCdp({ "Network.getAllCookies": { cookies: [{ name: "htf_refresh", domain: "howtofix.id" }] } }, async (sent) => {
    assert.deepEqual(await readCookies("ws://fake", { allowAllCookies: false }), [])
    assert.equal(sent.some((s) => s.method === "Network.getAllCookies"), false)
  })
})

test("R10-6 usage 的 signIn 只用契约值 expired|kept|renewed（或省略）", () => {
  const source = readFileSync(join(ROOT, "src", "usage.mjs"), "utf8")
  const used = [...source.matchAll(/signIn:\s*"([^"]*)"/g)].map((m) => m[1])
  assert.deepEqual(used, ["kept", "expired"], `实际出现的 signIn 值：${JSON.stringify(used)}`)
  for (const value of used) {
    assert.ok(["expired", "kept", "renewed"].includes(value), `非契约 signIn 值：${value}`)
  }
  assert.equal(/signIn:\s*"ok"/.test(source), false, "干净读取应当省略 signIn，而不是给 ok")
})
