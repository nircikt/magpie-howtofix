# 更新记录

## 0.5.1 — 2026-12-12

**自检三修：整库 cookie 外泄面收窄、signIn 用回契约值、长期红的登录用例修正。**

1. `src/cdp-login.mjs` 的 `readCookies()` 原用 `Network.getAllCookies`，把用户浏览器
   **所有站点**的 cookie（邮箱、银行、企业 SSO）搬进插件进程，只为看 howtofix 的
   会话提示位。改为先用 `Network.getCookies { urls: ['https://howtofix.id/'] }`
   限定站点；老 build 忽略 `urls` 或命令报错时才回退全量，且两条路径都按域过滤，
   调用方拿不到别的站点的 cookie。
2. `src/usage.mjs` 的 `signIn` 用了自造值 `"partial"` / `"ok"`。契约只有
   `expired|kept|renewed`（dsh-plugin-dev `references/contract.md` L133）：
   未知值让宿主拿不到判定，而 `"ok"` 反而不算「干净读取」（清不掉 lapsed 标记）。
   只有 API key、读不到额度 → `kept`；成功读取 → 省略 `signIn`。
3. `tests/plugin.test.mjs` 里两条断言仍停在旧设计（要求 `authorize()` 先打
   `/api/oauth/state` 换 `flow_token`、标签写「系统浏览器」），而实现早已改成
   「插件自己开普通 Chrome 窗口 + CDP 读 cookie」。`npm test` 因此长期 15/17。
   断言改到现行契约：授权前不打任何上游接口、`opened:true`、
   `url === https://howtofix.id/sign-in`、`instructions` 提到 Chrome；
   无浏览器的机器如实 `failed` 并指向 key 登录。

`tests/audit-round10.test.mjs` 7 条新回归（R10-1..R10-6 + R10-2b），用假 WebSocket
顶替 CDP，覆盖「受限命令只回本站」「老 build 回整库也只交本站」「命令报错才回退」
「未登录空数组不掉进全量」「allowAllCookies:false 连回退都不做」「signIn 只用契约值」。
`npm test` 17/17 绿（修前 15/17）。
