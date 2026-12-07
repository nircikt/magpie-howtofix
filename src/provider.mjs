// HowToFix provider constants.
// Reverse-engineered from https://howtofix.id on 2026-12-07.
// Stack: QuantumNous/new-api v1.0.0-rc.38 behind Cloudflare.

export const PROVIDER = "howtofix"
export const PROVIDER_NAME = "HowToFix"
export const DISPLAY_NAME = "HowToFix"

// Web/console origin (auth, /api/pricing, /api/user/*, Discord OAuth).
export const ORIGIN = "https://howtofix.id"
// OpenAI-compatible gateway (per /api/status server_address).
export const API_BASE = "https://api.howtofix.id/v1"
// Sign-in page: /sign-in (Discord OAuth + username/password).
export const SIGN_IN_URL = `${ORIGIN}/sign-in`
export const SIGN_UP_URL = `${ORIGIN}/sign-up`

export const SDK = "@ai-sdk/openai-compatible"

// Extra HTTP headers forwarded to the gateway. The site is OpenAI-compatible;
// no custom headers are required, but a stable UA helps upstream routing.
export const CLIENT_VERSION = "0.1.0"
export const UA = `magpie-howtofix/${CLIENT_VERSION}`

export const REQUEST_TIMEOUT_MS = 30_000
export const CHAT_TIMEOUT_MS = 600_000
export const CONFIG_TIMEOUT_MS = 15_000

// Referral: $5 to inviter, $20 bonus + $50 welcome credit to invitee.
// Discovered in /api/status announcements (2026-12-01).
export const REFERRAL = Object.freeze({
  inviterRewardUsd: 5,
  inviteeBonusUsd: 20,
  welcomeCreditUsd: 50,
  note: "One bonus per person (device / email / Discord / network). New accounts are Discord-only.",
})

// Group ratios from /api/pricing: default/free/cli = 1, pro/vip = 2.
export const GROUP_RATIO = Object.freeze({ cli: 1, default: 1, free: 1, pro: 2, vip: 2 })

// USD price per 1M tokens = model_ratio * 1000000 / quota_per_unit * group_ratio / (usd_exchange_rate/quota_per_unit)
// We compute display prices from model_ratio * group ratio * a site constant.
// quota_per_unit = 500000, usd_exchange_rate = 20000 -> 1 unit USD = 20000 quota, 1M tokens = 2 units base.
// So USD per 1M input = in_ratio * group_ratio * 2.
export const USD_PER_1M_UNIT = 2

export const ICON =
  "data:image/svg+xml;base64," +
  "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMjggMTI4Ij48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9ImciIHgxPSIwIiB5MT0iMCIgeDI9IjEiIHkyPSIxIj48c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiMxMWI5ODEiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwZjdlZDAiLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cmVjdCB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCIgcng9IjI4IiBmaWxsPSJ1cmwoI2cpIi8+PHRleHQgeD0iNjQiIHk9IjgzIiBmb250LWZhbWlseT0iR2VvcmdpYSwgJ1RpbWVzIE5ldyBSb21hbicsIHNlcmlmIiBmb250LXNpemU9IjU4IiBmb250LXdlaWdodD0iNzAwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmaWxsPSIjZmZmIj5IRjwvdGV4dD48L3N2Zz4="

export const MODEL_INPUTS = Object.freeze({
  "glm-5.3-flash": ["text", "image"],
})

export const CLI_CONTEXT_WINDOW = 200_000
export const CLI_MAX_OUTPUT = 32_768
