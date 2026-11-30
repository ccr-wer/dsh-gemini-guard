/**
 * Egress stability guard: the anti-risk-control layer.
 *
 * A subscription is authorized against a Google account, not a client. When the
 * proxy node underneath changes, Google sees the same account talking from a
 * new address — and the combination that actually gets an account flagged is
 * *sensitive action on a fresh address*: a consent page, a token refresh, or a
 * burst of tool-call requests right after the IP moved.
 *
 * So this module does not try to hide anything. It measures the exit address,
 * and while that address is still fresh it holds back exactly the actions that
 * are expensive to get wrong:
 *
 * - sign-in is refused until the address has been stable for a while;
 * - token refresh is pushed ahead of expiry on a stable address, and deferred to
 *   the last moment while drifting, so "IP changed" and "must refresh now" never
 *   coincide;
 * - ordinary requests keep running, but at one-at-a-time with a minimum gap.
 *
 * Honest boundary: this lowers the chance of tripping a check. It cannot
 * guarantee an account will never be challenged, and it deliberately does not
 * forge fingerprints or automate verifications.
 *
 * @module dsh-gemini-guard/egress
 */

import { fetchText } from './http.js'

/** Deadline after which an unchanged address counts as stable. */
export const DEFAULT_STABLE_MS = 5 * 60 * 1000
const PROBE_TTL_MS = 60_000

/** Default probe: Cloudflare's plain-text trace names both address and country. */
export const DEFAULT_PROBE_URL = 'https://cloudflare.com/cdn-cgi/trace'

/**
 * Parse a probe reply: Cloudflare's `ip=`/`loc=` lines, or any JSON carrying `ip`.
 * @param text - raw body
 * @returns `{ ip, loc }`; `ip` is `''` when the body named no address
 */
export function parseEgressProbe(text) {
  const body = typeof text === 'string' ? text : ''
  const line = key => new RegExp(`^${key}=(.+)$`, 'mu').exec(body)?.[1]?.trim() ?? ''
  const fromLines = { ip: line('ip'), loc: line('loc') || line('colo') }
  if (fromLines.ip !== '') return fromLines
  try {
    const parsed = JSON.parse(body)
    return {
      ip: typeof parsed?.ip === 'string' ? parsed.ip.trim() : '',
      loc: typeof parsed?.country === 'string' ? parsed.country : '',
    }
  } catch {
    return { ip: '', loc: '' }
  }
}

/**
 * Fold one probe into the stored egress record.
 * @param previous - last stored record, or `undefined`
 * @param current - `{ ip, loc }` from the probe
 * @param options.now - clock
 * @returns the next record, with `changedAt` moved only on a real address change
 */
export function foldEgress(previous, current, options = {}) {
  const now = options.now ?? Date.now()
  const ip = typeof current?.ip === 'string' ? current.ip : ''
  if (ip === '') return previous ?? { ip: '', loc: '', at: 0, changedAt: 0, drifts: 0 }
  const loc = typeof current?.loc === 'string' ? current.loc : ''
  if (previous === undefined || previous.ip === '') {
    return { ip, loc, at: now, changedAt: now, drifts: 0 }
  }
  if (previous.ip === ip) return { ...previous, loc: loc === '' ? previous.loc : loc, at: now }
  return { ip, loc, at: now, changedAt: now, drifts: (previous.drifts ?? 0) + 1 }
}

/**
 * Describe an egress record at one moment.
 * @param egress - stored record
 * @param options.now - clock
 * @param options.stableMs - how long an unchanged address must hold
 */
export function describeEgress(egress, options = {}) {
  const now = options.now ?? Date.now()
  const stableMs = options.stableMs ?? DEFAULT_STABLE_MS
  if (egress === undefined || egress === null || egress.ip === '') {
    return { phase: 'unknown', ip: '', loc: '', stableForMs: 0, remainingMs: 0, drifts: 0, changedAt: 0 }
  }
  const since = Number.isFinite(egress.changedAt) && egress.changedAt > 0 ? egress.changedAt : now
  const stableForMs = Math.max(0, now - since)
  const remainingMs = Math.max(0, stableMs - stableForMs)
  return {
    phase: remainingMs > 0 ? 'drifting' : 'stable',
    ip: egress.ip,
    loc: egress.loc ?? '',
    stableForMs,
    remainingMs,
    drifts: Number.isFinite(egress.drifts) ? egress.drifts : 0,
    changedAt: since,
  }
}

/**
 * Decide whether one kind of action may run now.
 *
 * @param options.kind - `'login'`, `'refresh'` or `'request'`
 * @param options.state - output of {@link describeEgress}
 * @param options.guard - `'on'` or `'off'`
 * @param options.minIntervalMs - gap enforced while drifting
 * @returns a decision the caller acts on; `allow: false` carries a reason
 */
export function gateAction(options) {
  const { kind, state } = options
  const guard = options.guard ?? 'on'
  const minIntervalMs = Number.isFinite(options.minIntervalMs) ? options.minIntervalMs : 3000
  if (guard === 'off') {
    return { allow: true, reason: '', phase: state?.phase ?? 'unknown', maxConcurrent: 2, minIntervalMs: 0 }
  }
  if (state === undefined || state === null || state.phase === 'unknown') {
    // Without a measurement there is nothing to protect against; failing open
    // keeps a blocked probe from making the plugin unusable.
    return { allow: true, reason: '还没有读到出口地址。', phase: 'unknown', maxConcurrent: 1, minIntervalMs: 0 }
  }
  if (state.phase === 'stable') {
    return { allow: true, reason: '', phase: 'stable', maxConcurrent: 2, minIntervalMs: 0 }
  }
  const minutes = Math.max(1, Math.ceil(state.remainingMs / 60_000))
  if (kind === 'login') {
    return {
      allow: false,
      phase: 'drifting',
      reason: `出口地址刚变过（${state.ip}，${state.drifts} 次漂移）。风控最容易在这一刻被触发，请等约 ${minutes} 分钟地址稳定后再登录。`,
      maxConcurrent: 1,
      minIntervalMs,
    }
  }
  if (kind === 'refresh') {
    // Deferring a refresh is safe as long as the access token still works.
    return {
      allow: 'defer',
      phase: 'drifting',
      reason: `出口地址刚变，令牌刷新已推迟到过期前。`,
      maxConcurrent: 1,
      minIntervalMs,
    }
  }
  return {
    allow: true,
    phase: 'drifting',
    reason: `出口地址刚变，请求已降到单并发并加间隔。`,
    maxConcurrent: 1,
    minIntervalMs,
  }
}

/**
 * A small stateful wrapper over the pure helpers, owned by the host plugin.
 * @param options.load - reads the stored record
 * @param options.save - persists the next record
 * @param options.probeUrl - configured probe endpoint
 * @param options.preferences - reads `{ egressGuard, minIntervalMs, pinnedIp }`
 * @param options.stableMs - stable threshold
 */
export function createEgressGuard(options) {
  let cached = null
  let cachedAt = 0

  const refresh = async (signal, force = false) => {
    const now = Date.now()
    const prefs = options.preferences()
    if (!force && cached !== null && now - cachedAt < PROBE_TTL_MS) return cached
    const url = typeof prefs.probeUrl === 'string' && prefs.probeUrl !== '' ? prefs.probeUrl : DEFAULT_PROBE_URL
    // A probe sits on the request path, so it must never own the request's
    // lifetime: it gets its own short deadline.
    const timeout = AbortSignal.timeout(5000)
    const probeSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let measured
    try {
      const text = await fetchText(url, { signal: probeSignal }, probeSignal)
      measured = parseEgressProbe(text)
    } catch (error) {
      if (signal?.aborted === true) throw error
      // A failed probe is not evidence of a drift; keep the last measurement
      // and let the caller decide how to present "stale but usable".
      cachedAt = now
      return cached ?? { ip: '', loc: '', at: 0, changedAt: 0, drifts: 0, probeError: String(error?.message ?? error) }
    }
    const previous = (await options.load()) ?? undefined
    const next = foldEgress(previous, measured, { now })
    if (previous?.ip !== next.ip) await options.save(next)
    cached = next
    cachedAt = now
    return next
  }

  return {
    refresh,
    /** Current phase without forcing a probe; refreshes at most once a minute. */
    async state(signal) {
      const prefs = options.preferences()
      const record = cached ?? (await options.load())
      const described = describeEgress(record ?? undefined, { stableMs: options.stableMs })
      if (prefs.egressGuard === 'off') return { ...described, guard: 'off' }
      if (described.phase === 'unknown') {
        try {
          await refresh(signal)
        } catch {
          /* unknown stays unknown */
        }
        return { ...describeEgress(cached ?? undefined, { stableMs: options.stableMs }), guard: prefs.egressGuard }
      }
      return { ...described, guard: prefs.egressGuard }
    },
    /** Gate one action; measures first when the record is unknown. */
    async gate(kind, signal) {
      const prefs = options.preferences()
      let state
      try {
        state = await this.state(signal)
      } catch {
        state = describeEgress(cached ?? undefined, { stableMs: options.stableMs })
      }
      const decision = gateAction({
        kind,
        state,
        guard: prefs.egressGuard,
        minIntervalMs: prefs.minIntervalMs,
      })
      if (typeof prefs.pinnedIp === 'string' && prefs.pinnedIp !== '' && state.ip !== '' && state.ip !== prefs.pinnedIp) {
        // A pinned address is a warning, not a lock: the human may have moved on
        // purpose, and refusing outright would strand them.
        return { ...decision, pinnedMismatch: true, pinnedIp: prefs.pinnedIp }
      }
      return decision
    },
    /** Drop the cached measurement so the next read probes again. */
    invalidate() {
      cached = null
      cachedAt = 0
    },
  }
}
