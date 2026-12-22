# dsh-gemini-guard

[![npm version](https://img.shields.io/npm/v/dsh-gemini-guard?color=1f5fd0)](https://www.npmjs.com/package/dsh-gemini-guard)
[![license](https://img.shields.io/npm/l/dsh-gemini-guard)](LICENSE)
[![node](https://img.shields.io/node/v/dsh-gemini-guard)](package.json)

Use a **Gemini subscription** (Google account, no API key, no Gemini CLI) in
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — with the two
problems that other Gemini plugins leave open handled explicitly:

1. **The step that hits the quota line does not die.** On a 429 the plugin reads the
   server's reset instant and parks the step: if the window reopens inside your
   ceiling (10 minutes by default) it **re-runs the same step in the same turn**; if
   not, it fails immediately with the minutes remaining instead of spinning. A
   stored API key takes over the same request when nothing was emitted yet.
2. **An unstable proxy node is less likely to get the account flagged.** The guard
   measures the exit address every 45 seconds and holds back exactly the actions
   that are expensive to get wrong: sign-in waits for the address to settle, token
   refresh moves ahead of expiry (and is deferred to the edge while drifting), and
   requests drop to one at a time with a gap. **A failed probe is its own state** —
   an outage reads as `offline` with the reason, never as a stale "stable". It
   lowers the chance of a check; it promises nothing more.
 3. **Dual-stack hosts are not mistaken for a moving exit.** IPv4 and IPv6 public
    addresses on the same link are tracked separately; a probe switching families
    (Cloudflare answers over IPv6, ipinfo.io over IPv4) is one connection, not a
    drift. Only a change within the same family restarts the stability clock, and a
    pinned address matches either family. Old single-address records migrate with
    their inflated drift counts reset.

It also keeps a **spending ledger** (quota read before and after each request, so
the page reports the real average cost and roughly how many requests remain) and
**never invents a model catalog** — the model menu is empty until the account's own
list is read.

## Features

- Settings → **Gemini subscription**: sign-in (browser PKCE + device code), quota
  window, quota-line continuation policy, egress guard, API-key fallback, model
  catalog with per-model connectivity tests.
- Provider route `gemini-guard`: Gemini models in the composer model menu,
  streaming translated into the harness chunk protocol, tool calls included, with
  thought signatures replayed so multi-step tool rounds survive.
- One adapter serves both access paths (`cloudcode-pa` for the subscription,
  `generativelanguage` for a key) because both speak `GenerateContent`.
- **Account-trouble breaker**: a 403 is classified (verification / disabled
  entitlement / plain refusal), verification and repeated refusals pause requests
  with a visible cooldown, and the page lists the recent events. Retrying into a
  challenge is the one thing that makes it worse.

## Install

From npm ([dsh-gemini-guard](https://www.npmjs.com/package/dsh-gemini-guard)):

```
dsh plugin --profile desktop add dsh-gemini-guard
```

From this checkout (linked install):

```
Plugins → Add plugin → the absolute path of this directory
```

Then open **Settings → Gemini subscription**.

## Requirements

- DeepSeek Harness with the Web settings surface and a profile you can add bundles to.
- Node.js 22 or newer.
- Reachability to Google. Behind a proxy, set `HTTPS_PROXY` before launching DSH;
  the plugin picks it up (via `undici` when available) and the egress guard uses the
  same path.

## Platforms

The plugin is plain ESM with no dependencies, and its tests run on all three
platforms on every push:

| Platform | Node 22 | Node 24 |
| --- | --- | --- |
| Linux (ubuntu) | ✅ | ✅ |
| macOS (arm64) | ✅ | — |
| Windows | ✅ | — |

`platformtest.mjs` checks the filesystem behaviour the plugin actually depends on,
not just its logic: a state path containing non-ASCII characters and a space,
replacing an existing file through `rename` (which differs on Windows), POSIX
permission bits (absent on Windows, where the file is created `0666`), UTF-8
round-tripping, and loading a state file written with CRLF line endings.

Run them locally with `node selftest.mjs && node smoke.mjs && node platformtest.mjs`.

## State

`<DSH_HOME>/state/gemini-guard/state.json` holds account markers, the discovered
model catalog, the spending ledger and display preferences. OAuth tokens and API
keys live in that file too and never reach the browser: the page only ever receives
markers such as the email, tier and project id.

## Known limits

- **The Google calls were not exercised in the development environment** (that
  machine cannot reach Google). The endpoints follow the public surface the Gemini
  CLI uses; whether sign-in, quota and probes work depends on your network and
  account eligibility. Failures are reported, never silently rerouted to a paid
  provider.
- The subscription path relies on Google tolerating a third-party client using that
  desktop OAuth identity. If that changes, sign-in fails loudly; the API-key path
  still works.
- The route accepts text and tool calls; images and files reach the model as text
  placeholders.
- There is no built-in model catalog: before sign-in the menu offers nothing.

Read [`docs/DETAIL.zh.md`](docs/DETAIL.zh.md) (Chinese) or
[`docs/DETAIL.md`](docs/DETAIL.md) for the full operating contract.

## Credits

The Settings layout is modelled on
**[dsh-codex-subscription](https://github.com/WSL043/dsh-codex-subscription)** by
**WSL043** (MIT): its section/icon/tab/card structure, and the public DSH plugin
conventions it exercises, shaped this surface. This is an independent
implementation — no source was copied. The Gemini endpoints and the public
installed-app OAuth client come from Google's
[Gemini CLI](https://github.com/google-gemini/gemini-cli) (Apache-2.0). Full
attribution, including the community plugins that framed the gaps this one targets:
[`CREDITS.md`](CREDITS.md).

## License

MIT — see [LICENSE](LICENSE).
