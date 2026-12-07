// Upstream URL normalisation for the HowToFix gateway.
//
// The host may hand the provider a full upstream URL (its baseURL is
// https://api.howtofix.id/v1), a bare path, or an already-prefixed "/v1/...".
// Everything funnels through here so the /v1 segment is never doubled and the
// origin is never concatenated twice.

export const GATEWAY_ORIGIN = "https://api.howtofix.id"
export const GATEWAY_BASE = `${GATEWAY_ORIGIN}/v1`

export function inputUrl(input) {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.toString()
  return String(input?.url ?? "")
}

// Strip scheme/host/query/fragment, collapse duplicate leading /v1 segments.
export function upstreamPath(input) {
  let path = inputUrl(input)
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/]+(\/.*)?$/iu.exec(path)
  if (m) path = m[1] ?? "/"
  path = String(path).split("?")[0].split("#")[0]
  if (!path.startsWith("/")) path = `/${path}`
  while (/^\/v1\/v1\//u.test(path)) path = path.slice(3)
  return path
}

// Absolute upstream URL: exactly one /v1, one origin.
export function upstreamUrl(input, base = GATEWAY_BASE) {
  const path = upstreamPath(input)
  const origin = String(base).replace(/\/v1\/?$/u, "").replace(/\/+$/u, "")
  if (path === "/v1" || path.startsWith("/v1/")) return `${origin}${path}`
  return `${String(base).replace(/\/+$/u, "")}${path}`
}
