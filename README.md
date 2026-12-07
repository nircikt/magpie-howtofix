# magpie-howtofix

把 [HowToFix](https://howtofix.id)（OpenAI 兼容 API 中转站）接进 magpie 的插件：98 个模型（免费/付费标注）、三种登录方式、每日自动签到领积分、推荐返利信息、余额读取。

- provider id：`howtofix`
- 网关 Base URL：`https://api.howtofix.id/v1`
- 上游栈：`QuantumNous/new-api` `v1.0.0-rc.38`（Cloudflare 反代）
- GitHub：`nircikt/magpie-howtofix`

---

## 1. 网站逆向（2026-12-07 实测）

### 1.1 登录方式有几种？

站点 `/api/status` 明确给出开关。实际可用 **2 种对外登录** + **2 种凭据形态**：

| 方式 | 状态字段 | 实测结论 |
|---|---|---|
| **Discord OAuth** | `discord_oauth: true`，`discord_client_id: 1560641616753066135` | 主登录方式。**新账号只能用 Discord 注册**（`password_register_enabled: false`；公告："New accounts are Discord-only"） |
| **账号 + 密码** | `password_login_enabled: true` | 老账号可登；`POST /api/user/login` 被 `TurnstileCheck()` 包裹，需要浏览器 Cloudflare Turnstile token |
| 邮箱验证注册 | `email_verification: true`、`register_enabled: true` | 注册页存在但密码注册被关，实际走 Discord |
| 关闭的方式 | `github_oauth:false`、`telegram_oauth:false`、`wechat_login:false`、`oidc_enabled:false`、`passkey_login:false`、`linuxdo_oauth:false` | 均未启用 |

调用 API 另有 **2 种凭据**：
- `sk-` API Key（控制台创建，走 `https://api.howtofix.id/v1`）
- dashboard session Cookie / access token（走 `https://howtofix.id/api/user/*`，用于签到、额度、推荐）

本插件提供 4 个 magpie 登录入口：① **Discord 授权登录（系统浏览器，自动完成）**——点登录即用系统默认浏览器打开站点 Discord 授权页，授权完成后插件自动从本机浏览器读取会话完成登录，**全程不弹输入框、不粘贴任何东西**；② 粘贴 sk- Key（最快，仅反代）；③ 浏览器 access token / Cookie 手动导入（备用，含签到积分）；④ Key + Cookie。密码登录需要浏览器过 Turnstile，不做自动化（也不伪造 token）。

### 登录为什么能"不粘贴"

站点 OAuth 的 `redirect_uri` 由 HowToFix 自己的 Discord 应用固定为本站域名，插件无法注册 loopback 回调，所以授权结果只能落在浏览器里。插件因此不去抢回调，而是**读浏览器已经存下的会话**：new-api 前端把 access token（JWT，载荷含 `user_id`/`sid`/`exp`）写在 Chromium 系浏览器的 Local Storage（leveldb）里，插件用只读方式扫描这些文件，并对每个候选调用一次 `GET /api/user/self`——只有站点返回 200 的才认作本站凭据。因此同一浏览器里其他 new-api 站点的 token 不会被误认（实测本机 Chrome 里的两个外站 token 均被 401 正确拒绝）。扫描每 3 秒一次、最多等 5 分钟，一旦读到就立即完成登录。

### 1.2 可调用的模型（98 个，免费/付费标注）

数据源：`GET https://howtofix.id/api/pricing`（公开，无需登录）。快照见 `src/models.mjs`。

- **免费模型 9 个**（在 `free` 分组，共享每日免费额度；公告 2026-11-23 重置过 free tier）：
  `grok-4.6-liberated`、`grok-4.6`、`glm-5.3-flash`、`grok-4.7-liberated`、`grok-4.5`、`grok-4.7`、`deepseek-v4-flash-0731`、`deepseek-v4.1-flash-1017`、`grok-4.5-liberated`
- **付费模型 89 个**：Claude（cc/、kiro/、ag/）、GPT（cx/、cmc/）、Gemini（ag/）、DeepSeek、GLM、Kimi、MiniMax、Qwen、Grok 等，按 token 计费，倍率见 `model_ratio` / `completion_ratio`。
- 分组倍率（`group_ratio`）：`free/default/cli = 1`，`pro/vip = 2`。
- 插件在模型名上标注：免费模型显示 `(免费)`，付费模型显示 `· $X/1M`（输入价）。`model.cost` 与 `model.free` 字段同步标注，magpie 可直接识别。

> 价格换算：`quota_per_unit=500000`、`usd_exchange_rate=20000`，1M token 基准 = 2 个单位，故 `USD/1M = model_ratio × group_ratio × 2`。实际站点界面会随上游浮动，插件每次刷新会重新拉 `/api/pricing`（30 分钟 TTL）。

### 1.3 网站功能与活动

| 功能/活动 | 端点 | 说明 |
|---|---|---|
| **每日签到领积分** | `GET/POST /api/user/checkin` | `checkin_enabled: true`，随机 quota 奖励，每天一次。POST 需要 `?turnstile=<token>`（见下） |
| **推荐返利** | `GET /api/user/aff` | 邀请人得 **$5**，被邀请人得 **$20** 额外 + **$50** 欢迎额度（=$70）。同一设备/邮箱/Discord/网络只能领一次 |
| **按量付费余额** | `GET /api/user/self`、`/api/token/` | 所有模型共用余额，`quota_display_type: USD` |
| **多客户端一键导入** | `/api/status` 的 `chats` 字段 | Cherry Studio、AionUI、Lobe Chat、DeepChat、CC Switch、OpenCat 等 10 种 |
| **图片生成** | `/v1/images/generations`、`/v1/images/edits` | `enable_drawing: true` |
| **终端编码代理** | `/code`（HowToCode） | 免费软件，账单进 howtofix 账号 |
| **任务系统** | `/api/task/self` | `enable_task: true`（异步视频/图片任务） |
| **实时用量/排名** | `/api/rankings`、`/api/perf-metrics` | 公开统计 |

### 1.4 自动签到领积分的实现与限制（重要）

实测签到请求链：

```
GET  /api/user/checkin                      -> { data: { enabled, min_quota, max_quota,
                                                      stats: { checked_in_today, total_checkins, ... } } }
POST /api/user/checkin?turnstile=<token>    -> { success, message,
                                                 data: { quota_awarded, checkin_date } }
```

`POST` 路由在服务端被 `middleware.TurnstileCheck()` 包裹，站点 `turnstile_check: true`（site key `0x4AAAAAAGBcvoAkx1MJpdxM`）。**Turnstile token 是 Cloudflare 人机验证一次性短令牌，只能由真实浏览器完成验证后产生。** 本插件：

- 每天自动先查 `GET /api/user/checkin`；若 `checked_in_today=true` 直接跳过（幂等）。
- 若未签到：使用登录时提供的 Turnstile token（登录方法 ② 的 `turnstile` 输入框，或 `options.turnstileToken`）调用 POST。
- **不会伪造 token**；缺少 token 时如实上报 `needTurnstile`，并在日志里给出抓取方法，不会假装签到成功。
- 每个自然日最多成功一次，失败每小时重试，定时器 `unref`，不阻塞宿主。

> 获取 Turnstile token 的方法：浏览器 Discord 登录后打开 `https://howtofix.id/console` 的签到区域，DevTools → Network 里找到 `POST /api/user/checkin?turnstile=...`，复制 URL 里的 `turnstile` 值，在插件登录方法 ② 的第三栏粘贴。token 有时效（几分钟），过期后重新抓一次即可。

---

## 2. 安装

```bash
# 从 GitHub 安装
magpie plugin use github:nircikt/magpie-howtofix howtofix
magpie provider on howtofix
```

或本机路径开发：
```bash
magpie plugin add "D:\DSH NEXT\Harness\dsh-home\plugin-src\magpie-howtofix"
magpie provider on howtofix
```

## 3. 登录

在 magpie 里给 `howtofix` 添加账号，四种方式任选：

1. **Discord 授权登录（系统浏览器，自动完成，推荐）**：点登录 → 插件调 `POST /api/oauth/state` 发起 Discord 流程 → 用**系统默认浏览器**打开授权页（`opened:false`，不隔离、不自启独立 profile）→ 你在浏览器里完成 Discord 授权 → 插件自动从本机 Chromium 系浏览器读到会话并完成登录。**没有输入框，不需要粘贴。** 若浏览器里还没登录本站，插件会持续等待（最多 5 分钟）；在浏览器里登录一次即可。
2. **粘贴 sk- API Key（最快，仅反代）**：控制台 → API Keys 创建；只做模型调用，不能签到。
3. **浏览器 access token / Cookie 手动导入（备用）**：不想让插件读浏览器时可手工粘贴 access token 或整行 Cookie（`new_api_refresh=`）。
4. **API Key + Cookie**：手工同时提供，反代 + 签到。

## 4. 使用中会调用的模型

`howtofix/<model-id>`，例如：

```
howtofix/claude-sonnet-5-5
howtofix/gpt-6-luna
howtofix/grok-4.7          <- 免费
howtofix/glm-5.3-flash     <- 免费
howtofix/deepseek-v4.1-flash-1017  <- 免费
```

插件把 `howtofix/` 前缀剥掉后转发给上游，支持流式、工具调用、图片、embeddings、rerank。

## 5. 文件结构

- `index.mjs` — 插件入口（config / auth / provider hooks）
- `src/provider.mjs` — provider 常量、价格换算、图标
- `src/models.mjs` — 98 个模型快照（逆向自 `/api/pricing`）
- `src/catalog.mjs` — 模型目录（静态快照 + 30 分钟 Live 刷新，免费/付费标注）
- `src/client.mjs` — 网关 + 控制台双 HTTP 客户端
- `src/auth.mjs` — 四种登录方式、凭据归一化
- `src/browser-import.mjs` — 只读扫描本机 Chromium 系浏览器的 Local Storage，自动取回登录会话（无输入框登录的核心）
- `src/checkin.mjs` — 每日签到 keeper + 推荐信息
- `src/usage.mjs` — 余额读取
- `src/relay.mjs` — OpenAI 兼容反代
- `src/errors.mjs` — 错误码
- `research/` — 逆向原始证据

## 6. 许可

MIT © nircikt
