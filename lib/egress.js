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
/** Per-endpoint probe deadline. Generous: a slow node is not a dead node. */
const PROBE_TIMEOUT_MS = 10_000
/**
 * Consecutive failed rounds before an outage is declared. One dropped request is
 * normal on a mobile or proxy link; three in a row is a real outage.
 */
export const OUTAGE_AFTER_FAILURES = 3

/** Default probe: Cloudflare's plain-text trace names both address and country. */
export const DEFAULT_PROBE_URL = 'https://cloudflare.com/cdn-cgi/trace'

/**
 * Endpoints tried in order. They are different operators with different paths to
 * the edge, so a single blocked or slow host does not produce a false outage.
 * Each is either Cloudflare's `ip=`/`loc=` trace or a JSON body carrying `ip`.
 */
export const PROBE_URLS = Object.freeze([
  DEFAULT_PROBE_URL,
  'https://www.cloudflare.com/cdn-cgi/trace',
  'https://api.ipify.org?format=json',
  'https://ipinfo.io/json',
])

/**
 * Which address family an IP belongs to. A dual-stack host has one of each;
 * they are two faces of the same connection, not two different exits.
 * @param ip - address text
 * @returns `'ipv4'`, `'ipv6'`, or `''` when it is not an address
 */
export function addressFamily(ip) {
  const value = typeof ip === 'string' ? ip.trim() : ''
  if (value.includes(':')) return 'ipv6'
  if (value.includes('.')) return 'ipv4'
  return ''
}

/**
 * Coerce a stored egress record into the current shape.
 *
 * Records written before the dual-stack fix hold a single top-level address.
 * Those counters were inflated by the probe alternating between a Cloudflare
 * IPv6 answer and an IPv4 fallback, so a legacy record is migrated with a fresh
 * drift count and a stability clock anchored at its last measurement — the
 * old number described a detection bug, not the network.
 *
 * @param raw - stored record, or `undefined`
 * @returns a normalized record with one entry per address family
 */
export function normalizeEgressRecord(raw) {
  const base = {
    ip: '', loc: '', at: 0, changedAt: 0, drifts: 0, activeFamily: '',
    addresses: {}, failures: 0, lastError: '', failedAt: 0,
  }
  if (typeof raw !== 'object' || raw === null) return base
  const addresses = {}
  const source = raw.addresses !== null && typeof raw.addresses === 'object' ? raw.addresses : {}
  for (const family of ['ipv4', 'ipv6']) {
    const entry = source[family]
    if (typeof entry?.ip !== 'string' || entry.ip.trim() === '') continue
    addresses[family] = {
      ip: entry.ip.trim(),
      loc: typeof entry.loc === 'string' ? entry.loc : '',
      at: Number.isFinite(entry.at) ? entry.at : 0,
      changedAt: Number.isFinite(entry.changedAt) ? entry.changedAt : 0,
      drifts: Number.isSafeInteger(entry.drifts) && entry.drifts >= 0 ? entry.drifts : 0,
    }
  }
  const legacyIp = typeof raw.ip === 'string' ? raw.ip.trim() : ''
  const migrated = legacyIp !== '' && Object.keys(addresses).length === 0
  if (migrated) {
    const family = addressFamily(legacyIp)
    if (family !== '') {
      addresses[family] = {
        ip: legacyIp,
        loc: typeof raw.loc === 'string' ? raw.loc : '',
        at: Number.isFinite(raw.at) ? raw.at : 0,
        changedAt: Number.isFinite(raw.at) ? raw.at : 0,
        drifts: 0,
      }
    }
  }
  const preferred = ['ipv4', 'ipv6'].includes(raw.activeFamily)
    ? raw.activeFamily
    : addressFamily(legacyIp)
  const activeFamily = preferred !== '' && addresses[preferred] !== undefined
    ? preferred
    : Object.keys(addresses)[0] ?? ''
  const next = {
    ...base,
    addresses,
    activeFamily,
    failures: Number.isFinite(raw.failures) ? raw.failures : 0,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : '',
    failedAt: Number.isFinite(raw.failedAt) ? raw.failedAt : 0,
  }
  const active = addresses[activeFamily]
  if (active !== undefined) {
    Object.assign(next, {
      ip: active.ip, loc: active.loc, at: active.at,
      changedAt: active.changedAt, drifts: active.drifts,
    })
  } else if (legacyIp !== '') {
    next.ip = legacyIp
    next.loc = typeof raw.loc === 'string' ? raw.loc : ''
    next.at = Number.isFinite(raw.at) ? raw.at : 0
  }
  return next
}

/** All addresses currently known for this connection, for pin comparisons. */
export function addressesOf(record) {
  const normalized = normalizeEgressRecord(record)
  const values = Object.values(normalized.addresses).map(entry => entry.ip).filter(ip => ip !== '')
  if (normalized.ip !== '' && !values.includes(normalized.ip)) values.push(normalized.ip)
  return values
}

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
 *
 * A dual-stack host exposes two public addresses at once: an IPv4 and an IPv6.
 * Different probe operators answer on different families (Cloudflare's trace
 * returns IPv6 here, ipinfo.io returns IPv4), so alternating between them is
 * normal and must not be counted as a drift. Each family keeps its own address
 * and stability clock; only a change *within* the same family restarts the
 * clock. `activeFamily` follows whichever family just answered.
 *
 * @param previous - last stored record, or `undefined`
 * @param current - `{ ip, loc }` from the probe
 * @param options.now - clock
 * @returns the next record, with `changedAt` moved only on a real same-family change
 */
export function foldEgress(previous, current, options = {}) {
  const now = options.now ?? Date.now()
  const ip = typeof current?.ip === 'string' ? current.ip.trim() : ''
  const loc = typeof current?.loc === 'string' ? current.loc : ''
  const family = addressFamily(ip)
  if (family === '') {
    return previous === undefined
      ? normalizeEgressRecord(undefined)
      : normalizeEgressRecord(previous)
  }
  const base = normalizeEgressRecord(previous)
  const prior = base.addresses[family]
  const entry = prior === undefined
    // First sighting of this family. A dual-stack host has both families on the
    // same link — the probe simply may never have asked this one before (the
    // record migrated from a single-address version holds only one of them).
    // That is not an address change: inherit the stability clock the record
    // already has instead of starting a fresh 5-minute "just moved" countdown.
    // With no prior address at all there is nothing to inherit and the clock
    // starts now, as before.
    ? { ip, loc, at: now, changedAt: base.changedAt > 0 ? base.changedAt : now, drifts: 0 }
    : prior.ip === ip
      ? { ...prior, loc: loc === '' ? prior.loc : loc, at: now }
      : { ...prior, ip, loc: loc === '' ? prior.loc : loc, at: now, changedAt: now, drifts: (prior.drifts ?? 0) + 1 }
  const addresses = { ...base.addresses, [family]: entry }
  const activeEntry = addresses[family]
  return {
    ...base,
    addresses,
    activeFamily: family,
    ip: activeEntry.ip,
    loc: activeEntry.loc,
    at: activeEntry.at,
    changedAt: activeEntry.changedAt,
    drifts: activeEntry.drifts,
    failures: 0,
    lastError: '',
    failedAt: 0,
  }
}

/**
 * Record one failed probe. The last successful reading is kept (so the page can
 * still show which address was last seen), but the failure count makes the state
 * *offline* rather than quietly "stable".
 * @param previous - last stored record
 * @param message - redacted probe failure
 * @param options.now - clock
 */
export function foldEgressFailure(previous, message, options = {}) {
  const now = options.now ?? Date.now()
  const base = normalizeEgressRecord(previous)
  return {
    ...base,
    failures: (Number.isFinite(base.failures) ? base.failures : 0) + 1,
    lastError: String(message ?? '').slice(0, 300),
    failedAt: now,
  }
}

/**
 * Describe an egress record at one moment.
 *
 * A failed or stale measurement is its own phase: reporting "stable for N minutes"
 * from a timestamp alone is exactly the lie that hides an outage.
 *
 * @param egress - stored record
 * @param options.now - clock
 * @param options.stableMs - how long an unchanged address must hold
 * @param options.offlineAfterMs - age of the last success that counts as offline
 * @param options.outageAfterFailures - consecutive failures that mean an outage
 */
export function describeEgress(egress, options = {}) {
  const now = options.now ?? Date.now()
  const stableMs = options.stableMs ?? DEFAULT_STABLE_MS
  const offlineAfterMs = options.offlineAfterMs ?? PROBE_TTL_MS * 3
  const outageAfter = Number.isFinite(options.outageAfterFailures)
    ? Math.max(1, options.outageAfterFailures)
    : OUTAGE_AFTER_FAILURES
  const failures = Number.isFinite(egress?.failures) ? egress.failures : 0
  const lastError = typeof egress?.lastError === 'string' ? egress.lastError : ''
  const known = addressesOf(egress)
  if (egress === undefined || egress === null || egress.ip === '') {
    const failed = failures >= outageAfter
    return {
      phase: failed ? 'offline' : 'unknown',
      ip: '',
      loc: '',
      family: '',
      addresses: known,
      stableForMs: 0,
      remainingMs: 0,
      drifts: 0,
      changedAt: 0,
      measuredAt: 0,
      measuredAgoMs: 0,
      failures,
      lastError,
    }
  }
  const since = Number.isFinite(egress.changedAt) && egress.changedAt > 0 ? egress.changedAt : now
  const measuredAt = Number.isFinite(egress.at) && egress.at > 0 ? egress.at : 0
  const measuredAgoMs = measuredAt === 0 ? Number.POSITIVE_INFINITY : Math.max(0, now - measuredAt)
  const stableForMs = Math.max(0, now - since)
  const remainingMs = Math.max(0, stableMs - stableForMs)
  const offline = failures >= outageAfter || measuredAgoMs > offlineAfterMs
  return {
    phase: offline ? 'offline' : (remainingMs > 0 ? 'drifting' : 'stable'),
    ip: egress.ip,
    loc: egress.loc ?? '',
    family: addressFamily(egress.ip),
    addresses: known,
    stableForMs,
    remainingMs,
    drifts: Number.isFinite(egress.drifts) ? egress.drifts : 0,
    changedAt: since,
    measuredAt,
    measuredAgoMs,
    failures,
    lastError,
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
  if (state.phase === 'offline') {
    // An outage is not a stable address: treat it exactly like a transition, so
    // the first request after the network comes back is not a burst on a fresh path.
    const detail = state.lastError === '' ? '出口探测失败' : `出口探测失败：${state.lastError}`
    if (kind === 'login') {
      return {
        allow: false,
        phase: 'offline',
        reason: `${detail}。网络还没恢复时不要登录：授权页与回调很容易被判为异常来源。`,
        maxConcurrent: 1,
        minIntervalMs,
      }
    }
    if (kind === 'refresh') {
      return {
        allow: 'defer',
        phase: 'offline',
        reason: `${detail}，令牌刷新已推迟到过期前。`,
        maxConcurrent: 1,
        minIntervalMs,
      }
    }
    return {
      allow: true,
      phase: 'offline',
      reason: `${detail}，请求已降到单并发并加间隔。`,
      maxConcurrent: 1,
      minIntervalMs,
    }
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
  let inflight = null
  let inflightMeasure = null

  /** Persist only transitions: an address change, a recovery, or a failure streak. */
  const persist = async (next, previous) => {
    const previousRecord = normalizeEgressRecord(previous)
    const previousFailures = previousRecord.failures ?? 0
    const failures = next.failures ?? 0
    // A family switch is not an address change: both addresses stay stored, so
    // switching which one probes answered with needs no write on its own.
    const changedAddress = ['ipv4', 'ipv6'].some((family) => {
      const before = previousRecord.addresses[family]?.ip ?? ''
      const after = next.addresses?.[family]?.ip ?? ''
      // A first sighting of the other family is a learning event, not a change:
      // it must still be written so the record keeps both addresses.
      return before !== after
    })
    const recovered = previousFailures > 0 && failures === 0
    const firstFailure = previousFailures === 0 && failures === 1
    const everyTenth = failures > 0 && failures % 10 === 0
    if (changedAddress || recovered || firstFailure || everyTenth) await options.save(next)
  }

  /**
   * Try one probe URL. A probe is a GET of a tiny text endpoint; the failure
   * kinds that matter are "no answer in time" and "answer without an address".
   */
  const probeOnce = async (url, signal) => {
    const text = await fetchText(url, { signal }, signal)
    const measured = parseEgressProbe(text)
    if (measured.ip === '') throw new Error('探针返回里没有出口地址')
    return measured
  }

  const measure = async (signal, force) => {
    const now = Date.now()
    const prefs = options.preferences()
    if (!force && cached !== null && now - cachedAt < PROBE_TTL_MS) return cached
    if (inflightMeasure !== null) return inflightMeasure
    inflightMeasure = (async () => {
    const configured = typeof prefs.probeUrl === 'string' && prefs.probeUrl !== '' ? prefs.probeUrl : ''
    // Try the configured endpoint first, then the built-in fallbacks. One of four
    // public endpoints being slow must not read as "the network is down".
    const urls = configured === '' ? PROBE_URLS : [configured, ...PROBE_URLS.filter(url => url !== configured)]
    const previous = cached ?? (await options.load()) ?? undefined
    let measured = null
    let lastError = null
    for (const url of urls) {
      // Each endpoint gets its own deadline, and the whole run is bounded by the
      // caller's signal so a probe can never outlive its turn.
      const deadline = AbortSignal.timeout(PROBE_TIMEOUT_MS)
      const probeSignal = signal === undefined ? deadline : AbortSignal.any([signal, deadline])
      try {
        measured = await probeOnce(url, probeSignal)
        break
      } catch (error) {
        if (signal?.aborted === true) throw error
        lastError = error
      }
    }
    let next
    if (measured !== null) {
      next = foldEgress(previous, measured, { now })
    } else {
      next = foldEgressFailure(previous, String(lastError?.message ?? lastError ?? 'probe failed'), { now })
    }
    cached = next
    cachedAt = now
    await persist(next, previous)
    return next
    })().finally(() => {
      inflightMeasure = null
    })
    return inflightMeasure
  }

  const refresh = (signal, force = false) => {
    // One probe at a time: a monitor tick and a page refresh must not race into
    // two requests whose answers disagree.
    if (inflight !== null && !force) return inflight
    const run = measure(signal, force).finally(() => {
      inflight = null
    })
    inflight = run
    return run
  }

  /** Describe with the guard's own notion of what counts as "too old". */
  const describeNow = (record, prefs) => describeEgress(normalizeEgressRecord(record), {
    stableMs: options.stableMs,
    // Nothing is enforced while the guard is off, so an ageing reading must not
    // turn into a failure verdict on a page that only displays it.
    offlineAfterMs: prefs?.egressGuard === 'off' ? Number.POSITIVE_INFINITY : PROBE_TTL_MS * 3,
    outageAfterFailures: prefs?.egressGuard === 'off' ? Number.POSITIVE_INFINITY : OUTAGE_AFTER_FAILURES,
  })

  return {
    refresh,
    describeNow,
    /**
     * Non-blocking read for the settings page: describe what is known and start a
     * probe in the background when the reading is stale. Opening the page during
     * an outage must not wait five seconds for a probe that will fail anyway.
     */
    async snapshot() {
      const prefs = options.preferences()
      const record = cached ?? (await options.load()) ?? undefined
      const stale = cached === null || Date.now() - cachedAt >= PROBE_TTL_MS
      // Only a guard that is actually enforcing needs a live reading.
      if (stale && prefs.egressGuard !== 'off') void refresh(undefined, true).catch(() => {})
      return {
        ...describeNow(record, prefs),
        guard: prefs.egressGuard,
        measuring: stale && prefs.egressGuard !== 'off',
      }
    },
    /**
     * Current state, re-measured when the last reading is older than the TTL.
     * A stale record is never reported as "stable".
     */
    async state(signal) {
      const prefs = options.preferences()
      if (cached === null || Date.now() - cachedAt >= PROBE_TTL_MS) {
        try {
          await refresh(signal)
        } catch {
          /* keep whatever we have; describe() reports it as offline */
        }
      }
      const record = cached ?? (await options.load()) ?? undefined
      return {
        ...describeNow(record, prefs),
        guard: prefs.egressGuard,
      }
    },
    /**
     * Gate one action from the last measurement without blocking on a probe.
     * The monitor keeps that measurement fresh; if it looks dead here, a probe is
     * fired and not awaited.
     */
    async gate(kind, signal) {
      const prefs = options.preferences()
      const record = cached ?? (await options.load()) ?? undefined
      if (cached === null || Date.now() - cachedAt >= PROBE_TTL_MS * 2) {
        void refresh(undefined, true).catch(() => {})
      }
      const state = describeNow(record, prefs)
      const decision = gateAction({
        kind,
        state,
        guard: prefs.egressGuard,
        minIntervalMs: prefs.minIntervalMs,
      })
      if (typeof prefs.pinnedIp === 'string' && prefs.pinnedIp !== '' && state.addresses.length > 0 && !state.addresses.includes(prefs.pinnedIp)) {
        // A pinned address is a warning, not a lock: the human may have moved on
        // purpose, and refusing outright would strand them. Match against every
        // known address — a dual-stack host has both an IPv4 and an IPv6, and a
        // probe switching families must not read as the pinned exit disappearing.
        return { ...decision, pinnedMismatch: true, pinnedIp: prefs.pinnedIp }
      }
      return decision
    },
  /**
   * Probe on a schedule so the page and the guard both see an outage instead of
   * a growing "stable for N minutes" counter.
   *
   * A single failed probe is not an outage: networks drop one request all the
   * time. Only a run of consecutive failures counts, and the run survives a
   * restart through the stored record.
   *
   * @returns the disposer
   */
  monitor(settings = {}) {
      const intervalMs = Number.isFinite(settings.intervalMs) ? settings.intervalMs : 45_000
      let stopped = false
      const tick = () => {
        if (stopped) return
        // Staying silent until an account exists keeps the plugin from making
        // periodic outbound requests on behalf of someone who never signed in.
        if (typeof settings.enabled === 'function' && settings.enabled() !== true) return
        void refresh(undefined, true).catch(() => {})
      }
      tick()
      const timer = setInterval(tick, intervalMs)
      timer.unref?.()
      return () => {
        stopped = true
        clearInterval(timer)
      }
    },
    /** Drop the cached measurement so the next read probes again. */
    invalidate() {
      cached = null
      cachedAt = 0
    },
  }
}
