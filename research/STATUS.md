# HowToFix 插件开发状态（2026-12-08 暂停点）

> 上次续接从这里开始。所有机制均为本机实测（CDP + 上游源码），不是推断。

## 当前代码（v0.5.0，本地已写好、语法通过、**尚未提交推送**）

登录方法「Discord 授权登录（普通浏览器窗口，自动完成）」实现方式：

1. `src/cdp-login.mjs`：`chromeCandidates()` 找 Chrome/Edge/Brave；`findRunningCdp()` 优先复用插件自己已开的窗口（9333/9444/9555/9666/9777），否则 `launchBrowser()` 用**独立配置目录** `~/.cache/magpie/howtofix-browser` 起普通 Chrome 窗口（带 `--remote-debugging-port`）；
2. 等页面进入 `howtofix.id/dashboard/*` 且 cookie 里有 `htf_refresh`（`waitForSession`）判定已登录；
3. **在页面内**执行 `POST /api/user/auth/refresh`（`refreshInsidePage`，CDP Runtime.evaluate，credentials include）拿 access token —— 不打断浏览器会话；
4. `loginWithSession` → `revealFirstKey` 读 `/api/token/`（分页结构 `data.items`，key 字段打码必须 `POST /api/token/:id/key` 取明文），无 key 自动 `createKey`。

## 已实测确认的关键机制（别踩）

| 事实 | 证据 |
|---|---|
| 站点登录 cookie 改名：`new_api_refresh` → **`htf_refresh`**，`new_api_has_session` → `htf_has_session`（domain howtofix.id，HttpOnly） | CDP Network.getAllCookies |
| access token 只在页面内存（zustand），**不写 localStorage/sessionStorage/IndexedDB** | 前端 JS 分析 + 全目录扫描 |
| Chrome/Edge 运行时 Cookies sqlite 是**独占锁**：复制、`immutable=1`、FileShare.ReadWrite 全部失败 | 三次实测 |
| 已运行的 Chrome **忽略** `--remote-debugging-port`（加入现有实例） | 真实 profile 启动实测 |
| refresh token **一次性轮换**：外部用它换 token → 浏览器会话立即 401 掉线 | 实测（把 quior 会话弄失效了） |
| `/api/user/auth/refresh` 有 Origin 校验：外部请求需带 `Origin: https://howtofix.id`（否则 `request origin is not allowed`）；**从页面内发（同源）最稳** | 实测 |
| `/api/token/` 返回 `{data:{page,page_size,total,items}}`，items[].key 是打码值 `hcR3****xdsg` | 实测 |
| Discord OAuth 授权 URL：`redirect_uri=https://howtofix.id/oauth/discord`（站点根，非 /api/）、scope=`identify openid guilds.join`、client_id=1560641616753066135 | 抓站点自己的按钮跳转 |
| 免费额度：非 VIP 共享每日 $300，耗尽后所有模型 429 `free_group_daily_quota_reached`，午夜重置 | 直连上游实测 |

## 下一步（暂停在这）

1. 用户重登 Discord（上一个会话被外部 refresh 弄 401 了；窗口停在 sign-in/授权页，配置目录 `~/.cache/magpie/howtofix-browser` 保留了 Discord 登录态，下次通常免密）；
2. 跑 `_plugin_e2e.mjs` 完整验证：登录自动完成 → key 取到 → `magpie` 模型调用（注意每日额度可能仍 429）→ 签到；
3. `git add -A && git commit && git push origin main`（v0.5.0）；
4. 同步 `D:\DSH NEXT\Harness\dsh-home\plugin-src\magpie-howtofix` + `magpie plugin off/on` 重载；
5. 清理根目录 `_*.mjs` 探测脚本。

## 遗留问题

- 签到仍需 Turnstile token（`POST /api/user/checkin?turnstile=`），CDP 自动登录后未解决自动签到，登录 metadata 无 turnstileToken 时签到最后一步会如实报 `needTurnstile`。
- 账号 `quior`（user_id 4905，free 组）已有 key id 9203/9207（magpie 自动创建了一个），未验证模型调用（额度 429 中）。
