// OpenAI-compatible relay: magpie -> https://api.howtofix.id/v1
// The gateway is a stock new-api OpenAI-compatible endpoint, so we pass the body
// through verbatim (including stream, tools, images) and only swap the sk- key.
import { PROVIDER, UA } from "./provider.mjs"
import { CODES, asApiError, codeOfBody, errorResponse, messageOfBody } from "./errors.mjs"
import { keyOf } from "./auth.mjs"
import { modelsResponse, staticModels } from "./catalog.mjs"
import { upstreamPath } from "./url.mjs"

const MODELS_PATH = /\/models\/?$/u
const CHAT_PATH = /\/chat\/completions\/?$/u
const EMBED_PATH = /\/embeddings\/?$/u
const IMAGE_PATH = /\/images\/(generations|edits)\/?$/u
const RERANK_PATH = /\/rerank\/?$/u

const ALLOWED = [MODELS_PATH, CHAT_PATH, EMBED_PATH, IMAGE_PATH, RERANK_PATH]

function parseError(text) {
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { /* ignore */ }
  return {
    data,
    code: codeOfBody(data),
    message: (messageOfBody(data) || String(text ?? "")).slice(0, 300),
  }
}

async function readBody(input, init) {
  const body = init?.body
  if (typeof body === "string") return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  if (body && typeof body.getReader === "function") return await new Response(body).text()
  if (input instanceof Request) return await input.text()
  return ""
}

export function createRelay({ getAuth, client, catalogReader, checkinKeeper, options = {} } = {}) {
  if (typeof getAuth !== "function") throw new Error("createRelay 需要 getAuth")

  async function models(catalog) {
    const use = catalog || (catalogReader ? await catalogReader.read().catch(() => staticModels()) : staticModels())
    return modelsResponse(use && Object.keys(use).length ? use : staticModels())
  }

  return async function relayFetch(input, init) {
    let auth
    try {
      auth = await getAuth()
    } catch (error) {
      return errorResponse(503, CODES.upstreamUnavailable, `读取 HowToFix 登录态失败：${error?.message ?? error}`)
    }
    const token = keyOf(auth)
    if (!token) return errorResponse(401, CODES.signInRequired, "还没有登录 HowToFix：请粘贴 sk- API Key")

    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input?.url ?? "")
    const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    const path = upstreamPath(url)

    // Kick the daily check-in keeper on any authenticated request (non-blocking).
    if (checkinKeeper && !options.disableAutoCheckin) checkinKeeper.kick(getAuth)

    if (MODELS_PATH.test(path) && method === "GET") return models()

    if (!ALLOWED.some((re) => re.test(path))) {
      return errorResponse(
        501,
        CODES.notImplemented,
        `该端点没有实现：${method} ${path}。本插件提供 /models、/chat/completions、/embeddings、/images/*、/rerank。`,
      )
    }

    const bodyText = await readBody(input, init)
    const stream = /"stream"\s*:\s*true/u.test(bodyText)
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    const headers = { "user-agent": UA }

    let res
    try {
      res = await client.gateway(url, {
        token,
        rawBody: bodyText,
        stream,
        method,
        signal,
        headers,
      })
    } catch (error) {
      const err = asApiError(error)
      if (signal?.aborted) return errorResponse(499, CODES.clientCanceled, "客户端已取消请求")
      if (err.status === 504) return errorResponse(504, CODES.upstreamTimeout, `等待 HowToFix 网关超时：${err.message}`)
      return errorResponse(503, CODES.upstreamUnavailable, `连接 HowToFix 网关失败：${err.message}`)
    }

    if (res.status === 200) {
      // Preserve upstream headers but strip hop-by-hop ones.
      const h = new Headers()
      for (const [k, v] of res.headers.entries()) {
        if (["connection", "content-encoding", "transfer-encoding"].includes(k.toLowerCase())) continue
        h.set(k, v)
      }
      return new Response(res.body, { status: res.status, headers: h })
    }

    const parsed = await res.readJson()
    const { code, message } = parseError(parsed.text ?? "")
    if (parsed.status === 401 || parsed.status === 403) {
      return errorResponse(
        401,
        CODES.sessionExpired,
        `HowToFix 网关拒绝了这个 Key（HTTP ${parsed.status}）${message ? `：${message}` : ""}；请重新创建 sk- key`,
      )
    }
    if (parsed.status === 429) {
      const retryAfter = res.headers?.get?.("retry-after") ?? "20"
      // The site's shared free pool reports a stable code. Name it plainly so a
      // "model does not respond" report is diagnosed in one line.
      const dailyPool = /free_group_daily_quota_reached|Daily quota reached/iu.test(`${code} ${message}`)
      if (dailyPool) {
        return errorResponse(
          429,
          CODES.rateLimited,
          `HowToFix 站点共享免费额度已用尽（非 VIP 用户共用每日 $300 池，额度重置前所有模型都会同样报错，与插件/模型本身无关）。上游原文：${message || code}`,
          { "retry-after": "3600" },
        )
      }
      return errorResponse(
        429,
        CODES.rateLimited,
        `HowToFix 限流或免费额度已用尽${message ? `：${message}` : ""}`,
        { "retry-after": retryAfter },
      )
    }
    if (parsed.status === 402) {
      return errorResponse(402, CODES.quotaExceeded, `HowToFix 余额不足${message ? `：${message}` : ""}`)
    }
    return errorResponse(parsed.status, code || CODES.upstreamError, message || `HowToFix 网关返回 HTTP ${parsed.status}`)
  }
}
