# Gemini subscription

Use Gemini in DSH through either a Google account's subscription entitlement or an API key.

## The gap it closes

Existing Gemini plugins sign in and show quota. What they all leave broken is the
moment quota runs out **while a step is running**: the tool round dies, the turn
ends, and you re-send the message by hand — losing the work already done.

This plugin closes that step:

- **Quota-line continuation** — on a 429 it reads the server's reset instant. If
  the window reopens inside the configured ceiling (10 minutes by default), the
  step waits and **re-runs itself in the same turn** once the window opens.
  Beyond the ceiling it fails immediately and says how many minutes remain — no
  spinning, no silent retries.
- **API-key relay** — with a stored key, a quota rejection before any content was
  emitted retries the same request on the key path and leaves a record on the page.
- **Spending ledger** — quota is read before and after each request, so the page
  reports the real average cost and an approximate number of further requests,
  from this account's own numbers.
- **Native thinking effort** — one model entry plus three efforts through DSH's
  own reasoning selector, instead of one duplicated model name per intensity.
- **Tool-signature fidelity** — a `thoughtSignature` returned with a function call
  is stored in the session replay state and sent back on the next step, so
  multi-step tool rounds are not rejected by signature checks.
- **Egress stability guard** — when a proxy node is not pinned, what trips a risk
  check is rarely the new address itself but *signing in or refreshing a token
  right after it changed*. The guard holds sign-in back, moves token refresh ahead
  of expiry, and drops requests to one at a time with a gap, until the address
  has stayed put for five minutes.

## Egress and risk control

The position first: **this lowers the chance of a challenge; it does not
guarantee an account is never asked to verify, and it forges nothing.**

What it does:

1. **Measure the exit** — the plugin probes the exit IP and region every 45 seconds
   (Cloudflare's plain-text trace by default, replaceable on the page). **A failed
   probe is its own state (`offline`)** — never "stable": the page shows the failure,
   its reason and when the last measurement succeeded, and the guard treats it like a
   drift (sign-in refused, refresh deferred, one request at a time). Probing only runs
   once an account exists, so the plugin is not making background requests for someone
   who never connected.
2. **Judge stability** — a changed address restarts a stability clock
   (`drifting`); five unchanged minutes make it `stable`. History and the drift
   count are kept, and a long stretch without a successful measurement (three probe
   periods) also degrades to `offline`, so a timestamp alone can never read as stable.
3. **Gate by action** — sign-in is refused outright while drifting (with the
   minutes remaining), token refresh runs 20 minutes ahead on a stable address
   and is deferred to the final minute while drifting, and requests keep running
   at one at a time with a three-second start gap.
4. **Back off on refusals** — an `AUTH` (401/403) widens the next gap 2s→4s→8s…,
   capped at 30 seconds, reset by one success.
5. **Warn on a pinned exit** — a pinned IP that no longer matches raises a
   warning without blocking, since you may have moved on purpose.
6. **Never wedge the agent** — a waiter that exceeds 30 seconds proceeds anyway,
   so a slow probe or a stuck stream cannot stall a turn.

The guard is on by default; switching it off returns everything to plain
pass-through.

## What else Google watches

The exit address is one dimension. Here is the rest, and where this plugin stands:

| Dimension | What it looks like | Handling |
|---|---|---|
| Exit address / ASN / geo jump | one account, new address in minutes | ✅ egress guard: sign-in refused, refresh deferred, one request at a time |
| Sensitive action on a fresh address | consent or token refresh right after a move | ✅ sign-in gate + refresh ahead/defer |
| Burst and rhythm | per-second concurrency, a metronome-like cadence | ✅ token bucket (6 burst, 12/min) + jitter + concurrency cap |
| Racing the reset second | first request fired exactly when the window opens | ✅ random 5–30 s courtesy delay after a reset |
| Inconsistent client identity | user-agent, `x-goog-api-client` and the account-setup `pluginType/pluginVersion` disagreeing | ✅ all three come from `lib/identity.js`; the self-test pins the version to `package.json` |
| Three kinds of 403 conflated | verification / disabled entitlement / plain refusal | ✅ `lib/risk.js` classifies each |
| Retrying into the signal | hammering after a refusal turns "suspicious" into "confirmed" | ✅ breaker: verification or three refusals pause requests |
| TLS / JA3 fingerprint | a non-official TLS profile | ❌ not attempted: that is fingerprint forgery, and it cannot change without swapping the TLS stack |
| Account eligibility / region | Google's own policy | ❌ not attempted: reported honestly, never guessed around |
| Content safety | a safety block on prompt or output | ❌ separate concern: `CONTENT_REFUSED`, not account risk control |

**The boundary holds:** these lower the chance of a challenge and stop a small
signal from becoming a large one. Nothing here guarantees an account will never be
asked to verify, and nothing here forges or automates a verification.

### Risk events and the breaker

- A 403 is classified from its body: `verify` (with the official URL), `banned`,
  `forbidden`, or `auth`.
- Verification and disabled-entitlement refusals trip the breaker **immediately**;
  plain refusals trip it at three inside a ten-minute window.
- While it is open, requests are refused at the entry point without touching the
  network; the page shows the cooldown, the reason, and the last five events.
- **Handled — clear the cooldown** resets it once the human has sorted the account out.

## What this plugin does not do: a model-aggregation panel

There is **no** provider list, balance panel, model catalog or top-up entry here.
A pointer card was built (four OpenAI-compatible Base URLs, console links, a
read-only view of registered routes) and removed before release: next to the
mature aggregation plugins it was a half-product, and keeping it invited people to
mistake this for one of them.

The three reasons hold:

1. **balances are not queryable uniformly** — the APIs differ wildly and most
   (Groq / xAI / Mistral) expose no balance at all, so a number would be invented;
2. **the catalog should not be rebuilt** — DSH's own Models page already pulls
   `/models` and creates routes;
3. **payment was never in the plugin** — no plugin in this ecosystem takes a card
   in-app; they all open the official console.

For a real balance/catalog panel use a dedicated plugin (for example
`dsh-model-panel`, `dsh-balance-panel`, `dsh-openrouter-providers`); this plugin
does not compete on that layer.

## What it adds

- A **Gemini subscription** page in Settings with two tabs — Start and Models — for sign-in, quota and the default model.
- A model provider named `gemini-guard`, so Gemini models appear in the composer model menu and take part in conversation and tool calls.
- No API key and no Gemini CLI installation on the subscription path: the plugin performs Google OAuth inside the DSH host process and then calls models under the account's Gemini Code Assist entitlement.
- The API-key path is for accounts without an entitlement: the stored key calls the `generativelanguage` endpoint and refreshes the catalog from its `/models` listing.

## The two paths

### 1. Google account subscription

Settings → Gemini subscription → Start → **Browser sign-in**:

1. DSH opens a temporary `127.0.0.1` port for the redirect and opens Google's consent page in the default browser;
2. the authorization code comes back to DSH and is exchanged inside the host process for an access token and a refresh token;
3. the plugin then asks Gemini for the account's tier and project, and the quota card starts reporting the window the service returns.

**Device code** is the alternative entry on the same account system: the plugin requests a device code and you type it on `google.com/device` from any device. Whether Google offers device codes to this client type is Google's decision; if the endpoint refuses, the page says so and points at browser sign-in.

Tokens are written only into the local DSH state directory:

```
<DSH_HOME>/state/gemini-guard/state.json
```

The page and the browser only ever receive markers such as the email, tier and project id — never a token.

### 2. API key fallback

The **API key fallback** card takes a key starting with `AIza` and verifies it against `/models` before storing it and switching modes.

## Where the model list comes from

**There is no built-in catalog and no placeholder model names.** A guessed name is
worse than none: the menu would offer a model the account may not hold, and the
failure would only surface after a turn had started.

So there is exactly one source — what was actually read:

1. **the account's own catalog** — after sign-in and project provisioning the
   plugin calls `v1internal:fetchAvailableModels` and takes the models that account
   may call, with display name and token limits;
2. **the API key's `/models` listing**, on that access path.

Before either exists, the model menu offers **no Gemini model at all**, and the
page says the catalog is read after sign-in. That is intentional: a selectable
model must be a callable one.

Rules that follow:

- **Internal entries are filtered** — ids starting with `chat_`, `tab_`, `aqa_`,
  `embedding`, `text-embedding`, `imagen`, `veo`, `gemma` stay out of the menu.
- **Intensity baked into the id** (`gemini-3.7-flash-high`, `gemini-3.1-pro-low`)
  gets no thinking config and is labelled as such; only models without a baked
  level expose the effort selector.
- Switching accounts **clears** the previous catalog immediately.
- The catalog is stored beside the account with its source and update time, and
  **Refresh catalog** re-reads it through the current access path.
- An id the catalog never described can still be requested: it gets conservative
  default limits, and no capability is guessed.

## Models and quota

- The **Models** tab lists the current catalog with context, output cap and
  thinking support per row; a model can be made the default and each row has a
  connectivity test.
- The quota card renders as a percentage, a bar, or a per-model list; the reminder
  threshold turns the row into a warning below it.
- Quota comes from the account's quota window, is cached for 30 seconds, and can be re-read with **Refresh**.

## Known limits

- **This plugin's calls to Google were not exercised in its development environment** (the machine cannot reach Google). The protocol follows the public endpoints the Gemini CLI uses; whether sign-in, quota and probes succeed on your network depends on connectivity and account eligibility.
- The subscription path relies on Google tolerating a third-party client using that desktop OAuth identity. If Google changes that policy the sign-in fails with an explicit error; use the API key path instead.
- The model catalog is read per account (`fetchAvailableModels`); when that endpoint
  refuses or answers empty the page shows an empty catalog and the reason, rather
  than filling the gap with stale names.
- This route accepts text and tool calls only; images and files enter the request as text placeholders.
- A proxy is used only when `HTTPS_PROXY` is set and `undici` is resolvable; otherwise requests go direct.

## Uninstall

Disable it on the Plugins page. To remove account material, sign out and remove the key on this page first, then delete the `state.json` above.
