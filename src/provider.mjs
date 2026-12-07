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
  "data:image/png;base64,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";

export const MODEL_INPUTS = Object.freeze({
  "glm-5.3-flash": ["text", "image"],
})

export const CLI_CONTEXT_WINDOW = 200_000
export const CLI_MAX_OUTPUT = 32_768
