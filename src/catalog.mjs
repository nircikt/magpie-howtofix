// Model catalogue: static snapshot of all 98 models + live refresh from /api/pricing.
// Free models are those enabled for the 'free' group (shared daily quota).
// Paid models are billed per token against the account balance.
import { API_BASE, SDK, CLI_CONTEXT_WINDOW, CLI_MAX_OUTPUT, GROUP_RATIO, USD_PER_1M_UNIT, PROVIDER, ORIGIN } from "./provider.mjs"
import { MODEL_ROWS } from "./models.mjs"
import { MODEL_INPUTS } from "./provider.mjs"

const CATALOG_TTL_MS = 30 * 60_000
const CATALOG_FAILURE_TTL_MS = 30_000

function priceOf(row, group = "default") {
  const ratio = Number(row.in ?? 0)
  const outRatio = Number(row.out ?? 0)
  const gr = Number(GROUP_RATIO[group] ?? 1)
  return {
    input: Number((ratio * gr * USD_PER_1M_UNIT).toFixed(6)),
    output: Number((outRatio * gr * USD_PER_1M_UNIT).toFixed(6)),
  }
}

export function modelEntry(row, { defaultId } = {}) {
  const id = String(row?.id ?? "").trim()
  if (!id) return null
  const free = Boolean(row?.free)
  const groups = typeof row?.groups === "string"
    ? row.groups.split(",").filter(Boolean)
    : (Array.isArray(row?.groups) ? row.groups : [])
  const group = groups.includes("free") ? "free" : (groups[0] || "default")
  const inputs = MODEL_INPUTS[id] ?? ["text"]
  const attachment = inputs.some((x) => ["image", "audio", "video", "pdf"].includes(x))
  const price = priceOf(row, group)
  return {
    id,
    name: free ? `${id} (免费)` : `${id} · $${price.input}/1M`,
    api: { id, url: API_BASE, npm: SDK },
    status: "active",
    free,
    ...(free ? {} : { rate: `$${price.input}/1M in · $${price.output}/1M out` }),
    ...(defaultId && id === defaultId ? { default: true } : {}),
    limit: { context: CLI_CONTEXT_WINDOW, output: CLI_MAX_OUTPUT },
    tool_call: true,
    toolcall: true,
    attachment,
    modalities: { input: [...inputs], output: ["text"] },
    capabilities: {
      temperature: true,
      reasoning: true,
      toolcall: true,
      attachment,
      input: { text: inputs.includes("text"), image: inputs.includes("image"), audio: inputs.includes("audio"), video: inputs.includes("video"), pdf: inputs.includes("pdf") },
      output: { text: true },
    },
    cost: free
      ? { input: 0, output: 0, cache: { read: 0, write: 0 } }
      : { input: price.input, output: price.output, cache: { read: 0, write: 0 } },
    metadata: {
      vendor: String(row?.vendor ?? "Unknown"),
      groups,
      price,
      site: ORIGIN,
    },
  }
}

export function modelsFromRows(rows, { defaultId } = {}) {
  const out = {}
  const chosen = defaultId || rows.find((r) => r?.free)?.id || rows[0]?.id || ""
  for (const row of rows) {
    const entry = modelEntry(row, { defaultId: chosen })
    if (entry) out[entry.id] = entry
  }
  return out
}

export function staticModels({ defaultId } = {}) {
  return modelsFromRows(MODEL_ROWS, { defaultId })
}

export function modelsFromPricing(pricing, { defaultId } = {}) {
  const vendorMap = new Map()
  for (const v of (Array.isArray(pricing?.vendors) ? pricing.vendors : [])) vendorMap.set(String(v.id), v.name)
  const rows = (Array.isArray(pricing?.data) ? pricing.data : []).map((m) => ({
    id: String(m.model_name ?? ""),
    vendor: vendorMap.get(String(m.vendor_id)) ?? "Unknown",
    free: Array.isArray(m.enable_groups) && m.enable_groups.includes("free"),
    groups: Array.isArray(m.enable_groups) ? m.enable_groups.join(",") : "",
    in: Number(m.model_ratio ?? 0),
    out: Number(m.completion_ratio ?? 0),
  })).filter((r) => r.id)
  return rows.length ? modelsFromRows(rows, { defaultId }) : null
}

export function createCatalogReader({ client, ttlMs = CATALOG_TTL_MS, failureTtlMs = CATALOG_FAILURE_TTL_MS, now = () => Date.now() } = {}) {
  let cache = staticModels()
  let cachedAt = now()
  let failureAt = 0
  let inflight = null

  async function refresh(signal) {
    try {
      const res = await client.pricing({ signal })
      if (res.status === 200 && res.data?.success !== false) {
        const live = modelsFromPricing(res.data)
        if (live && Object.keys(live).length > 0) {
          cache = live
          cachedAt = now()
          failureAt = 0
          return live
        }
      }
    } catch {
      /* keep static snapshot */
    }
    failureAt = now()
    return cache
  }

  async function read({ signal, force = false } = {}) {
    if (!force && now() - cachedAt < ttlMs) return cache
    if (!force && failureAt && now() - failureAt < failureTtlMs) return cache
    if (inflight) return inflight
    inflight = refresh(signal).finally(() => { inflight = null })
    return inflight
  }

  return { read, snapshot: () => cache }
}

export function modelsResponse(models) {
  const data = Object.values(models ?? {}).map((m) => ({
    id: m.id,
    object: "model",
    created: 0,
    owned_by: PROVIDER,
  }))
  return new Response(JSON.stringify({ object: "list", data }), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}
