// Usage / quota reader for the dashboard.
import { cookiesOf, userTokenOf, emailOf, hasUserAuth, keyOf } from "./auth.mjs"
import { staticModels, modelsFromPricing } from "./catalog.mjs"

function quotaWindow(auth, me) {
  const quota = Number(me?.quota ?? me?.data?.quota ?? 0)
  const used = Number(me?.used_quota ?? me?.data?.used_quota ?? 0)
  return {
    id: "balance",
    label: "HowToFix 余额 (USD)",
    remaining: Math.round(quota) / 100,
    used: Math.round(used) / 100,
    unit: "USD",
  }
}

export function createUsageReader({ client, catalogReader } = {}) {
  return {
    async read(auth, options = {}) {
      const who = emailOf(auth) || "HowToFix"
      if (!hasUserAuth(auth)) {
        return {
          error: "只有 API Key 登录：额度/签到需要浏览器会话（Cookie 或 access token）。请用登录方法 2 或 3。",
          windows: [],
          signIn: "partial",
        }
      }
      let me
      try {
        me = await client.me({ cookies: cookiesOf(auth), token: userTokenOf(auth) })
      } catch (error) {
        return { error: `读取额度失败：${error?.message ?? error}`, windows: [] }
      }
      if (me.status === 401 || me.status === 403) {
        return { error: "浏览器会话已过期，请重新导入 Cookie/令牌", windows: [], signIn: "expired" }
      }
      if (me.status !== 200 || !me.data) {
        return { error: `读取额度失败：HTTP ${me.status}`, windows: [] }
      }

      let models = staticModels()
      try {
        const pricing = await client.pricing()
        if (pricing.status === 200 && pricing.data) {
          const live = modelsFromPricing(pricing.data)
          if (live) models = live
        }
      } catch { /* keep snapshot */ }
      const freeCount = Object.values(models).filter((m) => m.free).length
      const paidCount = Object.keys(models).length - freeCount

      return {
        windows: [quotaWindow(auth, me.data)],
        models: `共 ${Object.keys(models).length} 个模型：${freeCount} 免费 / ${paidCount} 付费`,
        account: who,
        signIn: "ok",
      }
    },
  }
}
