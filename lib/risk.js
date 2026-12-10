/**
 * Risk-control classification and the circuit breaker that follows it.
 *
 * Google reports account trouble in three very different shapes, and retrying
 * them is the one thing that makes a bad situation worse:
 *
 * - `ratelimit` — ordinary 429, retry after the window;
 * - `verify`    — "unusual activity", a challenge the human must clear in a
 *   browser; retrying the API only deepens the signal;
 * - `banned`    — the programming entitlement is disabled; nothing helps.
 *
 * The classifier turns a response into one of those, and the breaker stops the
 * plugin from hammering an account that just told it to stop. Both are pure with
 * an injected clock so the behaviour can be tested without a network.
 *
 * @module dsh-gemini-guard/risk
 */

/** How many recent risk events the breaker keeps for the page. */
export const RISK_EVENT_LIMIT = 20

const VERIFY_PATTERN = /unusual (activity|traffic)|verify (your )?(account|identity)|confirm (it'?s|that it'?s) you|captcha|suspicious|unrecognized/i
const BANNED_PATTERN = /(has been|was) (disabled|suspended|blocked|banned)|account (is )?(disabled|suspended)|violat(e|ion|ed) (the )?(terms|policies)|policy violation/i
const URL_PATTERN = /https:\/\/[^\s"'<>]+/u
/**
 * Google's numeric gateway refusals. Both mean "this code path cannot fix it",
 * so they are called out by number: retrying or re-authorizing changes nothing.
 * - `#3501` — the account holds no Antigravity/Code Assist entitlement;
 * - `1008`  — the region is not supported.
 */
const NO_PERMISSION_PATTERN = /#?3501|INVALID_PERMISSION|permission.*denied.*entitlement/i
const REGION_PATTERN = /\b1008\b|region not supported|not available in your (country|region)/i

/**
 * Classify one provider response.
 * @param options.status - HTTP status
 * @param options.body - response text, when available
 * @returns `{ kind, retryable, cooldownMs, advice, url }`
 */
export function classifyRisk(options = {}) {
  const status = Number.isFinite(options.status) ? options.status : 0
  const body = typeof options.body === 'string' ? options.body : ''
  const url = URL_PATTERN.exec(body)?.[0] ?? ''
  if (status === 429 || /resource_exhausted|quota (exceeded|exhausted)/i.test(body)) {
    return {
      kind: 'ratelimit',
      retryable: true,
      cooldownMs: 0,
      advice: '额度或速率受限，等窗口重开或降速重试。',
      url: '',
    }
  }
  if (status === 403) {
    if (VERIFY_PATTERN.test(body)) {
      return {
        kind: 'verify',
        retryable: false,
        cooldownMs: 15 * 60_000,
        advice: 'Google 要求验证账号：请在浏览器里完成验证，期间不要重试请求。',
        url,
      }
    }
    if (NO_PERMISSION_PATTERN.test(body)) {
      return {
        kind: 'banned',
        retryable: false,
        cooldownMs: 60 * 60_000,
        advice: '错误 #3501：这个账号没有 Antigravity / Code Assist 的使用许可。重新登录或重试都无法解决；请确认账号已开通订阅，或改用 API Key。',
        url: '',
      }
    }
    if (REGION_PATTERN.test(body)) {
      return {
        kind: 'banned',
        retryable: false,
        cooldownMs: 60 * 60_000,
        advice: '错误 1008：当前地区不受支持。换节点也无法保证可用；请使用受支持的地区出口，或改用 API Key。',
        url: '',
      }
    }
    if (BANNED_PATTERN.test(body)) {
      return {
        kind: 'banned',
        retryable: false,
        cooldownMs: 60 * 60_000,
        advice: '该账号的编程权限已被封禁，API 重试无法恢复；请通过官方渠道申诉，或改用 API Key。',
        url: '',
      }
    }
    return {
      kind: 'forbidden',
      retryable: false,
      cooldownMs: 5 * 60_000,
      advice: '请求被拒绝（403）。可能是账号资格、项目或地区限制，先别连着重试。',
      url,
    }
  }
  if (status === 401) {
    return { kind: 'auth', retryable: false, cooldownMs: 60_000, advice: '凭据失效，需要重新登录。', url: '' }
  }
  return { kind: 'none', retryable: false, cooldownMs: 0, advice: '', url: '' }
}

/**
 * A breaker that opens after repeated trouble and closes on its own.
 * @param options.now - clock
 * @param options.threshold - non-rate-limit refusals that trip it
 * @param options.windowMs - window those refusals are counted in
 */
export function createBreaker(options = {}) {
  const now = options.now ?? Date.now
  const threshold = Number.isFinite(options.threshold) ? Math.max(1, options.threshold) : 3
  const windowMs = Number.isFinite(options.windowMs) ? options.windowMs : 10 * 60_000
  let events = []
  let trippedUntil = 0
  let reason = ''
  let kind = ''

  const recent = () => events.filter(event => now() - event.at <= windowMs)

  return {
    /**
     * Record one classified refusal.
     * @returns `{ tripped, until, reason, kind }`
     */
    record(event = {}) {
      const at = now()
      const entry = {
        at,
        kind: typeof event.kind === 'string' ? event.kind : 'none',
        status: Number.isFinite(event.status) ? event.status : 0,
        message: typeof event.message === 'string' ? event.message.slice(0, 200) : '',
        // The official verification link, when Google supplied one: the page
        // offers it as the only in-plugin action, instead of a retry button.
        url: typeof event.url === 'string' && /^https:\/\//u.test(event.url) ? event.url.slice(0, 400) : '',
      }
      events.push(entry)
      if (events.length > RISK_EVENT_LIMIT) events = events.slice(-RISK_EVENT_LIMIT)
      const cooldown = Number.isFinite(event.cooldownMs) ? event.cooldownMs : 0
      const alwaysTrips = entry.kind === 'verify' || entry.kind === 'banned'
      const counted = recent().filter(item => item.kind !== 'ratelimit' && item.kind !== 'none')
      if (alwaysTrips || counted.length >= threshold) {
        // Never shorten an active cooldown with a smaller one.
        trippedUntil = Math.max(trippedUntil, at + Math.max(cooldown, 60_000))
        reason = typeof event.advice === 'string' && event.advice !== '' ? event.advice : '连续被拒，已暂停请求。'
        kind = entry.kind
      }
      return { tripped: now() < trippedUntil, until: trippedUntil, reason, kind }
    },
    /** Current state plus the events the page shows. */
    snapshot() {
      const at = now()
      const active = at < trippedUntil
      return {
        tripped: active,
        until: trippedUntil,
        remainingMs: active ? trippedUntil - at : 0,
        reason: active ? reason : '',
        kind: active ? kind : '',
        recent: events.slice(-5).map(event => ({ ...event })),
        count: recent().length,
      }
    },
    /** Clear the cooldown after the human says the account is sorted out. */
    reset() {
      trippedUntil = 0
      reason = ''
      kind = ''
      events = []
    },
  }
}
