# Credits and prior art

This plugin is an independent implementation. No source code was copied from the
projects below; they shaped the design, and saying so precisely is part of shipping
it honestly.

## The UI this plugin is modelled on

**[dsh-codex-subscription](https://github.com/WSL043/dsh-codex-subscription)** by
[WSL043](https://github.com/WSL043), MIT licensed.

The Settings surface here — one settings section with its own navigation entry and
icon, a title row carrying version and a refresh action, a tab strip, and
card-grouped rows with segmented controls — follows that plugin's information
architecture and visual layout. Its built client bundle was read to learn the
**public** DeepSeek Harness conventions it exercises: how a client plugin registers
into `settings.section` / `settings.section.icon`, how a settings component reaches
the host over an authenticated `/api` RPC channel, and how the page composes its
cards. The markup, CSS, components, wording and behaviour in this repository were
written from scratch; the shared parts are DSH's own documented extension points,
which both plugins target.

If you like this shape of UI, go look at that plugin — it covers a ChatGPT/Codex
subscription and does far more than this one.

## Protocol and client identity

**[Gemini CLI](https://github.com/google-gemini/gemini-cli)** (Google, Apache-2.0)

- The `GenerateContent` request surface and the `v1internal` call shapes follow
  what that CLI documents in its open source.

**[Antigravity](https://antigravity.google)** (Google) — the subscription backend
this plugin now talks to, after Google retired the Gemini CLI consumer path in
June 2026.

- `ANTIGRAVITY_CLIENT_ID` / `ANTIGRAVITY_CLIENT_SECRET` in `lib/oauth.js` are the
  **public installed-application OAuth client** of Google's own Antigravity
  desktop app. Google ships the secret inside its installer, and community
  projects publish the pair verbatim — it is not a user credential. Provenance:
  [CLIProxyAPI `internal/auth/antigravity`](https://pkg.go.dev/github.com/router-for-me/CLIProxyAPI/v7@v7.2.69/internal/auth/antigravity#1)
  and [codex2api `auth/antigravity_client.go`](https://github.com/james-6-23/codex2api/blob/v3.1.1/auth/antigravity_client.go).
- The `daily-cloudcode-pa.googleapis.com` gateway, the three identity headers,
  the request envelope and the `response`-wrapped SSE shape were mapped from
  public community reverse-engineering of that app, cross-checked against the
  migration checklist this plugin's maintainer compiled from live traffic.

## Community plugins that informed the gaps

**[dsh-gemini-subscription](https://github.com/LeonMinGod/dsh-gemini-subscription)**
by LeonMinGod, and **[dsh-gemini-pool](https://github.com/qikairo7/dsh-gemini-pool)**
by qikairo7, both of which attach a Google subscription to DSH.

Reading what they already ship is what set this plugin's scope: they cover sign-in,
quota boards, account pooling, vision and image generation, so this one does not
compete on breadth. Their issue notes also flagged practical hazards — internal
catalog entries such as `chat_20706` / `tab_flash_lite_preview`, and an unstable
network exit dropping OAuth authorization — which are reflected in this plugin's
model filtering and egress guard. No code or text from them is used here.

## What this plugin adds on top

- Quota-line continuation: the step that hits a 429 waits for the window and re-runs
  itself in the same turn, or continues on a stored API key before any output.
- An egress stability guard that holds back sign-in and defers token refresh while
  the exit address is fresh.
- A spending ledger measured from real quota reads.
- No invented model catalog: the model menu is empty until the account's own list is
  read.

## 中文说明

本插件的设置页在**信息架构与视觉布局**上参考了 **WSL043** 的
[dsh-codex-subscription](https://github.com/WSL043/dsh-codex-subscription)（MIT 协议）：
独立设置分区、带图标的导航项、标题行与标签条、卡片分组与分段控件。为确认 DSH 公开的
客户端插件约定（`settings.section` 注册、`/api` RPC 通道、页面组合方式），我阅读过它的
构建产物；但本仓库的组件、样式、文案与行为均为重新编写，**没有复制其源码**。

Gemini 侧的请求形状来自 Google 开源的
[Gemini CLI](https://github.com/google-gemini/gemini-cli)（Apache-2.0）。2026 年 6 月
Google 下线了 Gemini CLI 的个人订阅通道后，本插件改接 Antigravity 的
`daily-cloudcode-pa` 网关：OAuth 凭据是 Google Antigravity 桌面端的**公开桌面客户端**
（secret 随安装包分发，CLIProxyAPI 与 codex2api 均原样公开），网关地址、伪装头与信封
格式来自社区对该客户端的公开逆向，并经本人抓包核对。同类插件
LeonMinGod/dsh-gemini-subscription 与 qikairo7/dsh-gemini-pool 让我看清了生态已覆盖
的范围与需要规避的坑（内部模型 id、换节点导致授权中断），本插件不与其比功能数量，
只补它们留空的"额度撞线不丢步骤"和"出口稳定性守卫"。
