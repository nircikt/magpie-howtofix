import { readFileSync } from "node:fs"
import { createRequire } from "node:module"

import {
  PROVIDER, PROVIDER_NAME, DISPLAY_NAME, ICON, SDK, API_BASE, ORIGIN, SIGN_IN_URL,
} from "./src/provider.mjs"
import { createClient } from "./src/client.mjs"
import { howtofixAuth, keyOf, hasUserAuth } from "./src/auth.mjs"
import { createCatalogReader, staticModels } from "./src/catalog.mjs"
import { createCheckinKeeper } from "./src/checkin.mjs"
import { createUsageReader } from "./src/usage.mjs"
import { createRelay } from "./src/relay.mjs"
import { CODES, errorResponse } from "./src/errors.mjs"

const VERSION = createRequire(import.meta.url)("./package.json").version

function errorText(error) {
  return String(error?.message ?? error ?? "登录失败")
}

export const HowToFixPlugin = async (ctx = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  const client = createClient({ fetchImpl })
  const logger = typeof options?.logger === "function"
    ? options.logger
    : (entry) => { try { ctx?.client?.app?.log?.(entry) } catch { /* ignore */ } }
  const catalogReader = createCatalogReader({ client })
  const checkinKeeper = createCheckinKeeper({ client, logger, options })
  const usageReader = createUsageReader({ client, catalogReader })
  const methods = howtofixAuth({ client })

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: SDK,
        api: API_BASE,
        models: staticModels(),
        searches: false,
        website: ORIGIN,
      }
      cfg.provider[PROVIDER].website ??= ORIGIN
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 3,
      methods,

      async loader(getAuth) {
        const auth = await getAuth()
        const loaderBase = {
          baseURL: API_BASE,
          apiKey: "",
          headers: { "user-agent": `magpie-howtofix/${VERSION}` },
        }
        if (!keyOf(auth)) {
          return {
            ...loaderBase,
            fetch: async () => errorResponse(401, CODES.signInRequired, "还没有登录 HowToFix：请粘贴 sk- API Key"),
          }
        }
        if (hasUserAuth(auth)) checkinKeeper.kick(getAuth)
        return {
          ...loaderBase,
          fetch: createRelay({ getAuth, client, catalogReader, checkinKeeper, options }),
        }
      },

      async usage(getAuth) {
        let auth
        try {
          auth = await getAuth()
        } catch {
          return { error: "读取登录态失败", windows: [] }
        }
        if (hasUserAuth(auth)) checkinKeeper.kick(getAuth)
        return usageReader.read(auth)
      },

      // Expose daily check-in as a magpie auth hook so it can be triggered by UI/CLI.
      async checkin(getAuth) {
        let auth
        try { auth = await getAuth() } catch { return { error: "读取登录态失败" } }
        const result = await checkinKeeper.tick()
        if (result?.skipped === "no-browser-session") {
          return { error: "自动签到需要浏览器会话（Cookie 或 access token）+ Turnstile token；仅 API Key 登录无法签到" }
        }
        return result
      },
    },

    provider: {
      id: PROVIDER,
      async models(_fallback, { auth } = {}) {
        // Always refresh from /api/pricing (public, no auth needed), with TTL cache.
        const models = await catalogReader.read().catch(() => null)
        return models && Object.keys(models).length ? models : staticModels()
      },
    },
  }
}

export const plugin = HowToFixPlugin
export default HowToFixPlugin
