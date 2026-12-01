/**
 * Request pacing for one account.
 *
 * Three things look unlike a human client: a burst, a burst right after the exit
 * address moved, and a burst exactly at the instant a quota window reopens. This
 * pacer shapes all three without serialising the agent:
 *
 * - a token bucket bounds both burst size and sustained rate;
 * - request starts keep a minimum gap, with jitter so the pattern is not a
 *   metronome;
 * - an authentication refusal multiplies the gap.
 *
 * A waiter that exceeds its own deadline proceeds anyway, so a slow probe or a
 * stuck stream can never stall a turn forever.
 *
 * @module dsh-gemini-guard/pacer
 */

const MAX_GAP_MS = 30_000
const DEFAULT_CAPACITY = 6
const DEFAULT_REFILL_PER_MINUTE = 12

/**
 * Exponential gap for repeated authentication refusals.
 * @param strikes - consecutive refusals
 * @returns the gap in milliseconds, capped
 */
export function backoffFor(strikes) {
  const count = Number.isFinite(strikes) ? Math.max(0, Math.floor(strikes)) : 0
  if (count <= 0) return 0
  return Math.min(MAX_GAP_MS, 1000 * 2 ** Math.min(count, 5))
}

/**
 * A small random wait to add after a quota window reopens, so the first request
 * is not fired at the exact reset second every period.
 * @param random - injected randomness
 * @returns 5–30 seconds in milliseconds
 */
export function resetEtiquette(random = Math.random) {
  return 5000 + Math.floor(random() * 25_000)
}

/**
 * Create one pacer for one account.
 * @param options.now - clock, injected for tests
 * @param options.random - randomness, injected for tests
 */
export function createPacer(options = {}) {
  const now = options.now ?? Date.now
  const random = options.random ?? Math.random
  let lastStart = 0
  let inflight = 0
  let intervalMs = 0
  let penaltyUntil = 0
  let strikes = 0
  let waiters = []
  let jitterRatio = 0.15
  const bucket = {
    capacity: DEFAULT_CAPACITY,
    refillPerMinute: DEFAULT_REFILL_PER_MINUTE,
    tokens: DEFAULT_CAPACITY,
    at: now(),
  }

  const refill = () => {
    const at = now()
    const elapsed = Math.max(0, at - bucket.at)
    if (elapsed === 0) return
    bucket.tokens = Math.min(bucket.capacity, bucket.tokens + (elapsed / 60_000) * bucket.refillPerMinute)
    bucket.at = at
  }

  /** Millisecond wait until one token is available. */
  const bucketWait = () => {
    refill()
    if (bucket.tokens >= 1) return 0
    if (bucket.refillPerMinute <= 0) return MAX_GAP_MS
    return Math.ceil(((1 - bucket.tokens) / bucket.refillPerMinute) * 60_000)
  }

  const take = () => {
    refill()
    bucket.tokens = Math.max(0, bucket.tokens - 1)
  }

  const jitter = gap => (gap <= 0 ? 0 : gap * (1 + (random() - 0.5) * 2 * jitterRatio))

  const wake = () => {
    const pending = waiters
    waiters = []
    for (const resolve of pending) resolve()
  }

  const admit = () => {
    lastStart = now()
    inflight += 1
    take()
    let released = false
    return () => {
      if (released) return
      released = true
      inflight -= 1
      wake()
    }
  }

  return {
    /**
     * Wait for a slot.
     * @param options.intervalMs - minimum gap between starts
     * @param options.maxConcurrent - streams allowed at once
     * @param options.timeoutMs - fail-open deadline for this waiter
     * @param options.signal - cancellation
     * @returns the release function
     */
    async acquire(settings = {}) {
      const gap = Number.isFinite(settings.intervalMs) ? settings.intervalMs : intervalMs
      const max = Number.isFinite(settings.maxConcurrent) ? Math.max(1, settings.maxConcurrent) : 2
      const deadline = now() + (Number.isFinite(settings.timeoutMs) ? settings.timeoutMs : 30_000)
      for (;;) {
        if (settings.signal?.aborted === true) throw settings.signal.reason ?? new Error('aborted')
        const gapWait = Math.max(0, lastStart + jitter(gap) - now())
        const waitMs = Math.max(gapWait, penaltyUntil - now(), bucketWait())
        if (inflight < max && waitMs <= 0) return admit()
        if (now() >= deadline) return admit()
        await new Promise((resolve) => {
          waiters.push(resolve)
          setTimeout(resolve, Math.min(250, Math.max(25, waitMs)))
        })
      }
    },
    /** Replace the pacing policy, e.g. when the page changes the burst budget. */
    configure(settings = {}) {
      if (Number.isFinite(settings.capacity) && settings.capacity >= 1) {
        bucket.capacity = Math.min(60, Math.floor(settings.capacity))
        bucket.tokens = Math.min(bucket.tokens, bucket.capacity)
      }
      if (Number.isFinite(settings.refillPerMinute) && settings.refillPerMinute >= 0) {
        bucket.refillPerMinute = Math.min(600, settings.refillPerMinute)
      }
      if (Number.isFinite(settings.jitterRatio) && settings.jitterRatio >= 0) {
        jitterRatio = Math.min(1, settings.jitterRatio)
      }
      return { capacity: bucket.capacity, refillPerMinute: bucket.refillPerMinute, jitterRatio }
    },
    /** Record one authentication refusal; the gap grows and a cooldown starts. */
    penalize() {
      strikes += 1
      intervalMs = Math.max(intervalMs, backoffFor(strikes))
      penaltyUntil = now() + intervalMs
      return { strikes, intervalMs }
    },
    /** A successful request relaxes the pace back to the caller's policy. */
    reward() {
      if (strikes === 0) return
      strikes = 0
      intervalMs = 0
      penaltyUntil = 0
    },
    /** Current pacing facts, for the page and diagnostics. */
    snapshot() {
      refill()
      return {
        strikes,
        intervalMs,
        inflight,
        waiting: waiters.length,
        penaltyUntil,
        capacity: bucket.capacity,
        refillPerMinute: bucket.refillPerMinute,
        tokens: Math.floor(bucket.tokens * 10) / 10,
      }
    },
  }
}
