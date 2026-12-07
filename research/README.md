# HowToFix reverse-engineering raw evidence (2026-12-07)

- status-snapshot.json  : GET https://howtofix.id/api/status  (auth flags, checkin_enabled, referral, prices)
- pricing-snapshot.json : GET https://howtofix.id/api/pricing (98 models, model_ratio, enable_groups, group_ratio)
- endpoints-probe.txt   : anonymous probe of /api/* + /api/oauth/* + /api/user/* routes
- model_defs.txt        : derived src/models.mjs rows (kept in _recon, not published)

Key facts:
  * stack = QuantumNous/new-api v1.0.0-rc.38 behind Cloudflare
  * login: Discord OAuth (new accounts Discord-only), password (Turnstile enforced), 2 credential forms (sk- key / session cookie+PAT)
  * disabled: github/telegram/wechat/oidc/passkey/linuxdo OAuth
  * checkin_enabled=true, POST /api/user/checkin?turnstile=<token> (middleware.TurnstileCheck)
  * referral: $5 inviter / $20 invitee bonus + $50 welcome credit, one per device/email/discord/network
  * free group (9): grok-4.6-liberated, grok-4.6, glm-5.3-flash, grok-4.7-liberated, grok-4.5, grok-4.7, deepseek-v4-flash-0731, deepseek-v4.1-flash-1017, grok-4.5-liberated
  * group_ratio free/default/cli=1, pro/vip=2; quota_per_unit=500000, usd_exchange_rate=20000