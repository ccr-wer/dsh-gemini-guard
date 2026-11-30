/**
 * Request pacing for one account.
 *
 * Two things look different to a risk system: a burst, and a burst right after
 * the exit address moved. This pacer bounds both without serialising the agent:
 * request *starts* keep a minimum gap, at most `max` streams run at once, and an
 * authentication refusal multiplies the gap. A waiter that exceeds its own
 * deadline proceeds anyway, so a slow probe or a stuck stream can never stall a
 * turn forever.
 *
 * @module dsh-gemini-guard/pacer
 */

const MAX_GAP_MS = 30_000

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
 * Create one pacer for one account.
 * @param options.now - clock, injected for tests
 */
export function createPacer(options = {}) {
  const now = options.now ?? Date.now
  let lastStart = 0
  let inflight = 0
  let intervalMs = 0
  let penaltyUntil = 0
  let strikes = 0
  let waiters = []

  const wake = () => {
    const pending = waiters
    waiters = []
    for (const resolve of pending) resolve()
  }

  const admit = () => {
    lastStart = now()
    inflight += 1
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
        const waitMs = Math.max(0, lastStart + gap - now(), penaltyUntil - now())
        if (inflight < max && waitMs <= 0) return admit()
        if (now() >= deadline) return admit()
        await new Promise((resolve) => {
          waiters.push(resolve)
          setTimeout(resolve, Math.min(250, Math.max(25, waitMs)))
        })
      }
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
      return { strikes, intervalMs, inflight, waiting: waiters.length, penaltyUntil }
    },
  }
}
