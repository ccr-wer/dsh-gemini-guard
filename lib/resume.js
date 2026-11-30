/**
 * Quota-aware continuation and spending math.
 *
 * Every Gemini subscription surface reports a remaining *fraction*, never a
 * request count, and none of them can rescue the step that was running when the
 * quota ran out. These two functions are that rescue, kept pure so they can be
 * reasoned about and tested without a network:
 *
 * - `planResume` decides, from the reported reset time, whether the failed step
 *   can wait for the window to reopen (the agent loop then re-runs the same step
 *   in the same turn) or must fail fast with an explanation.
 * - `recordSpend` folds one observed quota drop into a rolling estimate of how
 *   many further requests the account roughly still affords.
 *
 * @module dsh-gemini-guard/resume
 */

/** Default ceiling for an automatic wait, in milliseconds. */
export const DEFAULT_RESUME_CAP_MS = 10 * 60 * 1000
/** Selectable ceilings offered by the settings page, in milliseconds. */
export const RESUME_CAPS_MS = Object.freeze([0, 5 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000])

const MAX_SAMPLES = 50

/** Largest remaining fraction across the model the request used, else the best of all. */
function fractionFor(buckets, model) {
  if (!Array.isArray(buckets) || buckets.length === 0) return null
  const own = buckets.filter(bucket => bucket.modelId === model)
  const pool = own.length > 0 ? own : buckets
  return pool.reduce((best, bucket) => (typeof bucket.remainingFraction === 'number'
    ? Math.max(best, bucket.remainingFraction)
    : best), 0)
}

/** The nearest future reset among the model's buckets, else among all of them. */
function nextReset(buckets, model, now) {
  if (!Array.isArray(buckets)) return null
  const candidates = buckets
    .filter(bucket => typeof bucket.resetTime === 'string' && bucket.resetTime !== '')
    .map(bucket => ({ bucket, at: Date.parse(bucket.resetTime) }))
    .filter(entry => Number.isFinite(entry.at) && entry.at > now)
    .sort((left, right) => left.at - right.at)
  const own = candidates.filter(entry => entry.bucket.modelId === model)
  const pick = (own.length > 0 ? own : candidates)[0]
  return pick === undefined ? null : pick.at
}

/**
 * Decide what to do after the provider reported exhausted quota.
 *
 * @param options.quota - last known quota snapshot (`{ buckets }`)
 * @param options.model - model the failed request asked for
 * @param options.capMs - longest automatic wait; `0` disables waiting
 * @param options.now - clock, injected for tests
 * @returns `{ waitMs }` when the step should wait and be retried in place, or
 *   `{ code, message }` when it must fail with a precise, non-retryable reason
 */
export function planResume(options) {
  const now = options.now ?? Date.now()
  const capMs = Number.isFinite(options.capMs) ? options.capMs : DEFAULT_RESUME_CAP_MS
  const quota = options.quota
  const resetAt = nextReset(quota?.buckets, options.model, now)
  if (capMs <= 0) {
    return {
      code: 'ACCOUNT_QUOTA',
      message: 'Gemini 订阅额度已用尽，且自动续跑处于关闭状态。'
        + (resetAt === null ? '' : ` 额度将在 ${new Date(resetAt).toLocaleString()} 重置。`),
    }
  }
  if (resetAt === null) {
    return {
      code: 'ACCOUNT_QUOTA',
      message: 'Gemini 订阅额度已用尽，服务端没有给出可用的重置时间，因此不会空等。'
        + ' 可以在设置页刷新额度，或临时启用 API Key 兜底。',
    }
  }
  const waitMs = resetAt - now
  if (waitMs > capMs) {
    return {
      code: 'ACCOUNT_QUOTA',
      message: `Gemini 订阅额度已用尽，距离重置还有 ${Math.ceil(waitMs / 60000)} 分钟，超过自动等待上限`
        + `（${Math.round(capMs / 60000)} 分钟），因此不空等。可在设置页调高上限，或启用 API Key 兜底。`,
    }
  }
  // A hair of slack: the window may open a moment after the reported instant.
  return { waitMs: Math.max(1000, waitMs + 1000) }
}

/**
 * Fold one observed quota drop into the rolling estimate.
 * @param ledger - previous ledger (`{ samples, requests, lastUsed, updatedAt }`)
 * @param options.before - remaining fraction observed before the request
 * @param options.after - remaining fraction observed after it
 * @param options.now - clock
 * @returns the next ledger; unchanged when the sample is unusable
 */
export function recordSpend(ledger, options) {
  const base = {
    samples: [],
    requests: 0,
    lastUsed: null,
    updatedAt: 0,
    ...(typeof ledger === 'object' && ledger !== null ? ledger : {}),
  }
  const before = options.before
  const after = options.after
  const now = options.now ?? Date.now()
  const next = {
    samples: Array.isArray(base.samples) ? [...base.samples] : [],
    requests: Number.isSafeInteger(base.requests) ? base.requests : 0,
    lastUsed: typeof base.lastUsed === 'number' ? base.lastUsed : null,
    updatedAt: Number.isFinite(base.updatedAt) ? base.updatedAt : 0,
  }
  next.requests += 1
  if (typeof before !== 'number' || typeof after !== 'number' || !Number.isFinite(before) || !Number.isFinite(after)) {
    return next
  }
  const used = before - after
  // A negative drop means the window reset between the two reads; that is not a
  // sample of spending and must not drag the average below zero.
  if (used <= 0.0005 || used > 1) return next
  next.samples.push(Math.min(1, used))
  if (next.samples.length > MAX_SAMPLES) next.samples.splice(0, next.samples.length - MAX_SAMPLES)
  next.lastUsed = used
  next.updatedAt = now
  return next
}

/**
 * Turn a ledger and a remaining fraction into the "still about N requests"
 * estimate the page shows.
 * @param ledger - ledger from {@link recordSpend}
 * @param remaining - current lowest remaining fraction, or `null` when unknown
 * @returns `{ average, remaining, requests }`, each `null` when not estimable
 */
export function estimateRunway(ledger, remaining) {
  const samples = Array.isArray(ledger?.samples) ? ledger.samples.filter(value => typeof value === 'number' && value > 0) : []
  const average = samples.length === 0 ? null : samples.reduce((sum, value) => sum + value, 0) / samples.length
  if (average === null || typeof remaining !== 'number' || !Number.isFinite(remaining)) {
    return { average: null, remaining: typeof remaining === 'number' ? remaining : null, requests: null }
  }
  return {
    average,
    remaining,
    requests: Math.max(0, Math.floor(remaining / average)),
  }
}
