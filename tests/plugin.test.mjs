// Unit tests with a mock fetchImpl: no real network needed.
// Validates request construction, free/paid catalog, checkin idempotence &
// turnstile gating, and relay passthrough on the discovered endpoints.
import assert from "node:assert/strict"
import { test } from "node:test"
import { createClient } from "../src/client.mjs"
import { createCatalogReader, modelsFromPricing, staticModels } from "../src/catalog.mjs"
import { createCheckinKeeper } from "../src/checkin.mjs"
import { createRelay } from "../src/relay.mjs"
import { HowToFixPlugin } from "../index.mjs"

const pricingFixture = {
  success: true,
  vendors: [{ id: 16, name: "Anthropic" }, { id: 9, name: "xAI" }],
  data: [
    { model_name: "grok-4.7", vendor_id: 9, model_ratio: 0.092, completion_ratio: 2, enable_groups: ["free", "vip", "default", "cli"] },
    { model_name: "cc/claude-sonnet-5", vendor_id: 16, model_ratio: 0.897, completion_ratio: 5, enable_groups: ["pro"] },
  ],
  group_ratio: { cli: 1, default: 1, free: 1, pro: 2, vip: 2 },
}

function mockFetch(handler) {
  return async (url, init) => handler(String(url), init ?? {})
}

function jsonResponse(status, data, headers = {}) {
  const h = new Headers({ "content-type": "application/json", ...headers })
  return { status, ok: status >= 200 && status < 300, headers: h, body: null, async text() { return JSON.stringify(data) }, async json() { return data } }
}

test("pricing -> free/paid catalog with labels", () => {
  const models = modelsFromPricing(pricingFixture)
  assert.equal(Object.keys(models).length, 2)
  assert.equal(models["grok-4.7"].free, true)
  assert.match(models["grok-4.7"].name, /免费/)
  assert.equal(models["grok-4.7"].cost.input, 0)
  assert.equal(models["cc/claude-sonnet-5"].free, false)
  assert.match(models["cc/claude-sonnet-5"].name, /\$/)
  assert.ok(models["cc/claude-sonnet-5"].cost.input > 0)
})

test("static snapshot has 98 models / 9 free", () => {
  const models = staticModels()
  assert.equal(Object.keys(models).length, 98)
  assert.equal(Object.values(models).filter((m) => m.free).length, 9)
})

test("client console builds correct URL and headers", async () => {
  let seen
  const client = createClient({ fetchImpl: mockFetch((url, init) => {
    seen = { url, init }
    return jsonResponse(200, { success: true, data: { stats: {} } })
  }) })
  const res = await client.checkin({ cookies: { session: "abc" }, token: "tok", turnstile: "ts-1" })
  assert.equal(res.status, 200)
  assert.ok(seen.url.startsWith("https://howtofix.id/api/user/checkin?"))
  assert.ok(seen.url.includes("turnstile=ts-1"))
  assert.equal(seen.init.method, "POST")
  assert.equal(seen.init.headers.get("cookie"), "session=abc")
  assert.equal(seen.init.headers.get("authorization"), "Bearer tok")
})

test("checkin skips when already checked in today", async () => {
  const client = createClient({ fetchImpl: mockFetch(() => jsonResponse(200, {
    success: true, data: { stats: { checked_in_today: true, total_checkins: 3 } },
  })) })
  const keeper = createCheckinKeeper({ client, now: () => new Date("2026-12-07T10:00:00Z") })
  const auth = { metadata: { cookies: { session: "x" } } }
  const r = await keeper.tick.call(null)
  // tick needs getAuth via kick; use kick then tick
  keeper.kick(() => Promise.resolve(auth))
  const r2 = await keeper.tick()
  assert.equal(r2.already, true)
  assert.equal(r2.ok, true)
})

test("checkin reports needTurnstile when token missing", async () => {
  const statusCalls = []
  const client = createClient({ fetchImpl: mockFetch((url) => {
    if (url.includes("/user/checkin") && !url.includes("turnstile")) {
      statusCalls.push(url)
      return jsonResponse(200, { success: true, data: { stats: { checked_in_today: false } } })
    }
    return jsonResponse(400, { success: false, message: "should not POST" })
  }) })
  const keeper = createCheckinKeeper({ client, options: {}, now: () => new Date("2026-12-08T10:00:00Z") })
  keeper.kick(() => Promise.resolve({ metadata: { cookies: { session: "x" } } }))
  const r = await keeper.tick()
  assert.equal(r.needTurnstile, true)
  assert.equal(r.ok, false)
})

test("checkin posts with turnstile and records award", async () => {
  let posted = false
  const client = createClient({ fetchImpl: mockFetch((url, init) => {
    if (init.method === "POST") {
      posted = true
      assert.ok(url.includes("turnstile=live-token"))
      return jsonResponse(200, { success: true, data: { quota_awarded: 42, checkin_date: "2026-12-09" } })
    }
    return jsonResponse(200, { success: true, data: { stats: { checked_in_today: false } } })
  }) })
  const keeper = createCheckinKeeper({ client, options: { turnstileToken: "live-token" }, now: () => new Date("2026-12-09T10:00:00Z") })
  keeper.kick(() => Promise.resolve({ metadata: { cookies: { session: "x" } } }))
  const r = await keeper.tick()
  assert.equal(r.ok, true)
  assert.equal(r.awarded, 42)
  assert.equal(posted, true)
})

test("relay forwards chat body verbatim and strips howtofix/ prefix handled by gateway", async () => {
  const client = createClient({ fetchImpl: mockFetch((url, init) => {
    if (url.endsWith("/v1/models")) return jsonResponse(200, { object: "list", data: [{ id: "grok-4.7" }] })
    return jsonResponse(200, { id: "chatcmpl-1", choices: [{ message: { content: "ok" } }] }, { "x-upstream": "yes" })
  }) })
  const relay = createRelay({ getAuth: () => Promise.resolve({ key: "sk-test-key-1234567890" }), client })
  const chat = await relay("https://magpie.local/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "grok-4.7", messages: [{ role: "user", content: "hi" }], stream: false }),
  })
  assert.equal(chat.status, 200)
  assert.equal(chat.headers.get("x-upstream"), "yes")
  const models = await relay("https://magpie.local/v1/models", { method: "GET" })
  assert.equal(models.status, 200)
  const body = JSON.parse(await models.text())
  assert.ok(body.data.length >= 2)
})

test("relay maps 402 to quota_exceeded and 429 to rate_limited", async () => {
  const c402 = createClient({ fetchImpl: mockFetch(() => jsonResponse(402, { error: { message: "no balance" } })) })
  const r402 = await createRelay({ getAuth: () => Promise.resolve({ key: "sk-x-1234567890" }), client: c402 })("https://x/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(r402.status, 402)
  const b402 = JSON.parse(await r402.text())
  assert.equal(b402.error.code, "quota_exceeded")

  const c429 = createClient({ fetchImpl: mockFetch(() => jsonResponse(429, { error: { message: "slow down" } }, { "retry-after": "7" })) })
  const r429 = await createRelay({ getAuth: () => Promise.resolve({ key: "sk-x-1234567890" }), client: c429 })("https://x/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(r429.status, 429)
  assert.equal(r429.headers.get("retry-after"), "7")
})

test("Discord login opens an ordinary browser window and asks for nothing", async () => {
  let stateCalled = false
  const client = createClient({ fetchImpl: mockFetch((url, init) => {
    if (url.includes("/api/oauth/state")) {
      stateCalled = true
      assert.equal(init.method, "POST")
      return jsonResponse(200, { success: true, data: { flow_token: "flow-abc", expires_at: 0 } })
    }
    return jsonResponse(200, { success: true, data: { email: "u@example.com", group: "default" } })
  }) })
  const { howtofixAuth } = await import("../src/auth.mjs")
  const method = howtofixAuth({ client })[0]
  assert.equal(method.label, "Discord 授权登录（普通浏览器窗口，自动完成）")
  // No prompts: the host must not ask the user for anything.
  assert.equal(method.prompts, undefined)
  const auth = await method.authorize({})
  // 0.5.1：登录流程改成「插件自己开一个普通 Chrome 窗口 + CDP 读 cookie」之后，
  // 用户授权之前不再预打 /api/oauth/state 换 flow_token（旧设计已删除）。
  // 这条断言原先要求 stateCalled === true，于是整套 npm test 长期是红的。
  assert.equal(stateCalled, false, "用户还没在窗口里操作，不该先打任何上游接口")
  if (auth.type === "failed") {
    // 无 Chrome/Edge/Brave 的机器：如实失败并指向 key 登录，不装成功
    assert.match(auth.error, /Chrome|Edge|Brave/u)
  } else {
    assert.equal(auth.url, "https://howtofix.id/sign-in")
    assert.equal(auth.opened, true, "窗口由插件自己启动")
    assert.match(auth.instructions, /Chrome/u)
    assert.equal(typeof auth.callback, "function")
  }
})

test("plugin exposes 4 auth methods and checkin hook", async () => {
  const p = await HowToFixPlugin({}, {})
  assert.equal(p.auth.methods.length, 4)
  assert.equal(p.auth.methods[0].label, "Discord 授权登录（普通浏览器窗口，自动完成）")
  assert.equal(typeof p.auth.checkin, "function")
  assert.equal(p.provider.id, "howtofix")
})
