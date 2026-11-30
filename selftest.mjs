/**
 * Local smoke test for the pieces that do no network I/O: state round-trip,
 * catalog resolution and the SSE envelope helpers.
 *
 * Run with: node selftest.mjs   (from the package directory)
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'gem-state-'))
process.env.DSH_HOME = home

const { createStateStore, loadState, QUOTA_DISPLAYS } = await import('./lib/state.js')
const { advertisedModels, isBakedLevel, isInternalModelId, resolveCatalogModel } = await import('./lib/catalog.js')
const { estimateRunway, planResume, recordSpend } = await import('./lib/resume.js')
const { describeEgress, foldEgress, foldEgressFailure, gateAction, parseEgressProbe
} = await import('./lib/egress.js')
const { backoffFor } = await import('./lib/pacer.js')
const { stateFile } = await import('./lib/paths.js')

try {
  const fresh = await loadState()
  assert.equal(fresh.mode, null)
  assert.equal(fresh.preferences.quotaDisplay, 'percent')
  assert.ok(QUOTA_DISPLAYS.includes(fresh.preferences.quotaDisplay))

  const store = createStateStore()
  await store.update(state => ({ ...state, mode: 'oauth', oauth: { refreshToken: 'r', accessToken: 'a', expiresAt: 1, email: 'e@example.com', projectId: 'p', tierId: 't', tierName: 'T', ineligible: '' } }))
  const saved = await store.read()
  assert.equal(saved.mode, 'oauth')
  assert.equal(saved.oauth.email, 'e@example.com')
  assert.ok(stateFile().startsWith(home))

  // Unknown preference values fall back instead of being stored.
  await store.update(state => ({ ...state, preferences: { quotaDisplay: 'nonsense', quotaWarnAt: 7 } }))
  const coerced = await store.read()
  assert.equal(coerced.preferences.quotaDisplay, 'percent')
  assert.equal(coerced.preferences.quotaWarnAt, 20)

  // Concurrent writes serialize rather than interleave.
  await Promise.all([
    store.update(state => ({ ...state, defaultModel: 'gemini-2.5-pro' })),
    store.update(state => ({ ...state, apiKey: 'AIzaTESTKEY0000000000000000000000000' })),
  ])
  const merged = await store.read()
  assert.equal(merged.defaultModel, 'gemini-2.5-pro')
  assert.equal(merged.apiKey, 'AIzaTESTKEY0000000000000000000000000')

  const catalog = advertisedModels()
  // No built-in list by design: before the account is connected there is nothing
  // to offer, and a guessed entry is worse than none.
  assert.equal(catalog.length, 0)
  assert.equal(resolveCatalogModel('gemini-2.5-pro').contextWindow, 1048576)
  assert.equal(resolveCatalogModel('gemini-2.5-flash-lite').reasoning, '')
  const unknown = resolveCatalogModel('gemini-9-ultra')
  assert.equal(unknown.contextWindow, 1048576)
  // An unfamiliar id must not receive a thinking config it may reject.
  assert.equal(unknown.reasoning, '')

  /* ------------------------------------------------- discovered catalog rules */

  // A discovered catalog replaces the fallback instead of extending it: offering
  // a stale built-in model the account cannot call fails only after a turn starts.
  const accountCatalog = [
    { id: 'gemini-3.7-flash-high', name: 'Gemini 3.7 Flash (High)', contextWindow: 272000, maxOutputTokens: 65535 },
    { id: 'gemini-3.1-pro-low', name: 'Gemini 3.1 Pro (Low)' },
    { id: 'chat_20706', name: 'internal completion model' },
    { id: 'tab_flash_lite_preview', name: 'internal tab completion' },
    { id: 'text-embedding-004', name: 'embedding' },
  ]
  const advertised = advertisedModels(accountCatalog)
  assert.deepEqual(advertised.map(entry => entry.id), ['gemini-3.7-flash-high', 'gemini-3.1-pro-low'])
  assert.equal(advertised[0].contextWindow, 272000)
  assert.equal(advertised[0].maxOutputTokens, 65535)

  // An intensity baked into the id must not also receive a thinking config.
  assert.equal(isBakedLevel('gemini-3.7-flash-high'), true)
  assert.equal(isBakedLevel('gemini-3.1-pro-low'), true)
  assert.equal(isBakedLevel('gemini-2.5-pro'), false)
  assert.equal(resolveCatalogModel('gemini-3.7-flash-high', accountCatalog).reasoning, '')
  assert.equal(isInternalModelId('chat_20706'), true)
  assert.equal(isInternalModelId('gemini-3-pro-preview'), false)

  // With nothing discovered there is no catalog at all — the menu stays empty.
  assert.equal(advertisedModels().length, 0)

  /* ---------------------------------------------------------- quota resume */

  const now = Date.parse('2026-11-30T12:00:00Z')
  const minutes = value => new Date(now + value * 60_000).toISOString()
  const bucket = (modelId, fraction, resetIn) => ({ modelId, remainingFraction: fraction, resetTime: minutes(resetIn) })

  // A window reopening inside the ceiling waits, with a little slack.
  const near = planResume({ quota: { buckets: [bucket('gemini-2.5-pro', 0, 3)] }, model: 'gemini-2.5-pro', capMs: 10 * 60_000, now })
  assert.equal(near.waitMs, 181_000)

  // The model's own bucket decides the reset, not a nearer unrelated one.
  const own = planResume({
    quota: { buckets: [bucket('gemini-2.5-flash', 0, 1), bucket('gemini-2.5-pro', 0, 6)] },
    model: 'gemini-2.5-pro',
    capMs: 10 * 60_000,
    now,
  })
  assert.equal(own.waitMs, 361_000)

  // Beyond the ceiling, disabling waiting, or having no reset at all fails fast.
  assert.equal(planResume({ quota: { buckets: [bucket('gemini-2.5-pro', 0, 20)] }, model: 'gemini-2.5-pro', capMs: 10 * 60_000, now }).code, 'ACCOUNT_QUOTA')
  assert.equal(planResume({ quota: { buckets: [bucket('gemini-2.5-pro', 0, 1)] }, model: 'gemini-2.5-pro', capMs: 0, now }).code, 'ACCOUNT_QUOTA')
  assert.equal(planResume({ quota: { buckets: [] }, model: 'gemini-2.5-pro', capMs: 10 * 60_000, now }).code, 'ACCOUNT_QUOTA')
  assert.equal(planResume({ quota: { buckets: [bucket('gemini-2.5-pro', 0, -5)] }, model: 'gemini-2.5-pro', capMs: 10 * 60_000, now }).code, 'ACCOUNT_QUOTA')

  /* --------------------------------------------------------- spend ledger */

  const first = recordSpend(undefined, { before: 0.9, after: 0.82, now })
  assert.equal(first.requests, 1)
  assert.ok(Math.abs(first.lastUsed - 0.08) < 1e-9)
  // A window reset between reads is not spending.
  const reset = recordSpend(first, { before: 0.2, after: 0.9, now })
  assert.equal(reset.samples.length, 1)
  assert.equal(reset.requests, 2)
  // Missing reads still count the request but add no sample.
  const noRead = recordSpend(reset, { before: null, after: 0.4, now })
  assert.equal(noRead.samples.length, 1)
  assert.equal(noRead.requests, 3)
  // Samples stay bounded.
  let long = undefined
  for (let index = 0; index < 120; index += 1) long = recordSpend(long, { before: 0.9, after: 0.8, now })
  assert.equal(long.samples.length, 50)

  const runway = estimateRunway({ samples: [0.1, 0.1, 0.05] }, 0.5)
  assert.ok(Math.abs(runway.average - 0.08333333333333333) < 1e-9)
  assert.equal(runway.requests, 6)
  assert.equal(estimateRunway(undefined, 0.5).requests, null)

  /* ------------------------------------------------------- egress / risk guard */

  // Cloudflare's trace is plain text; a JSON probe still parses.
  assert.deepEqual(parseEgressProbe('fl=1\nip=203.0.113.7\nloc=JP\n'), { ip: '203.0.113.7', loc: 'JP' })
  assert.deepEqual(parseEgressProbe('{"ip":"198.51.100.9","country":"SG"}'), { ip: '198.51.100.9', loc: 'SG' })
  assert.equal(parseEgressProbe('garbage').ip, '')

  const t0 = Date.parse('2026-11-30T12:00:00Z')
  const firstEgress = foldEgress(undefined, { ip: '203.0.113.7', loc: 'JP' }, { now: t0 })
  assert.equal(firstEgress.changedAt, t0)
  assert.equal(firstEgress.drifts, 0)

  // Same address keeps the stability clock; a new one restarts it.
  const egressSame = foldEgress(firstEgress, { ip: '203.0.113.7', loc: 'JP' }, { now: t0 + 60_000 })
  assert.equal(egressSame.changedAt, t0)
  assert.equal(egressSame.drifts, 0)
  const egressMoved = foldEgress(egressSame, { ip: '198.51.100.9', loc: 'SG' }, { now: t0 + 120_000 })
  assert.equal(egressMoved.changedAt, t0 + 120_000)
  assert.equal(egressMoved.drifts, 1)

  // Right after a move the phase is drifting and countdown is shown.
  const drifting = describeEgress(egressMoved, { now: t0 + 180_000, stableMs: 5 * 60_000 })
  assert.equal(drifting.phase, 'drifting')
  assert.equal(drifting.remainingMs, 240_000)
  const settled = describeEgress(egressMoved, { now: t0 + 500_000, stableMs: 5 * 60_000, offlineAfterMs: 10 * 60_000 })
  assert.equal(settled.phase, 'stable')

  // While drifting: sign-in is refused, refresh is deferred, requests are paced.
  const login = gateAction({ kind: 'login', state: drifting, guard: 'on', minIntervalMs: 3000 })
  assert.equal(login.allow, false)
  assert.ok(login.reason.includes('分钟'))
  assert.equal(gateAction({ kind: 'refresh', state: drifting, guard: 'on' }).allow, 'defer')
  const paced = gateAction({ kind: 'request', state: drifting, guard: 'on', minIntervalMs: 3000 })
  assert.equal(paced.allow, true)
  assert.equal(paced.maxConcurrent, 1)
  assert.equal(paced.minIntervalMs, 3000)
  // A stable address opens everything and raises concurrency.
  assert.equal(gateAction({ kind: 'login', state: settled, guard: 'on' }).allow, true)
  assert.equal(gateAction({ kind: 'request', state: settled, guard: 'on' }).maxConcurrent, 2)
  // Disabling the guard removes the pacing even while drifting.
  assert.equal(gateAction({ kind: 'request', state: drifting, guard: 'off' }).minIntervalMs, 0)
  // No measurement fails open rather than blocking every request.
  assert.equal(gateAction({ kind: 'request', state: { phase: 'unknown' }, guard: 'on' }).allow, true)

  // Authentication refusals widen the gap exponentially, then cap.
  assert.equal(backoffFor(0), 0)
  assert.equal(backoffFor(1), 2000)
  assert.equal(backoffFor(2), 4000)
  assert.equal(backoffFor(99), 30_000)

  /* ------------------------------------------------------------ outages */

  // A failed probe must not leave the last "stable" verdict standing.
  const failedOnce = foldEgressFailure(egressMoved, 'fetch failed', { now: t0 + 300_000 })
  assert.equal(failedOnce.failures, 1)
  assert.equal(failedOnce.at, egressMoved.at, 'the last successful reading is preserved')
  const offline = describeEgress(failedOnce, { now: t0 + 300_000, stableMs: 5 * 60_000, offlineAfterMs: 10 * 60_000 })
  assert.equal(offline.phase, 'offline')
  assert.equal(offline.lastError, 'fetch failed')
  assert.equal(offline.failures, 1)

  // Even with no recorded failure, a measurement that stopped ages into offline:
  // that is the "monitor died" case, which must not read as stable forever.
  const stalled = describeEgress(egressMoved, { now: t0 + 900_000, stableMs: 5 * 60_000, offlineAfterMs: 3 * 60_000 })
  assert.equal(stalled.phase, 'offline')

  // Recovery clears the streak and restores the address verdict.
  const recovered = foldEgress(failedOnce, { ip: egressMoved.ip, loc: 'SG' }, { now: t0 + 360_000 })
  assert.equal(recovered.failures, 0)
  assert.equal(recovered.lastError, '')
  assert.equal(describeEgress(recovered, { now: t0 + 500_000, stableMs: 5 * 60_000 }).phase, 'stable')

  // While offline, sign-in is refused rather than attempted on a path that may
  // change under the callback.
  const offlineLogin = gateAction({ kind: 'login', state: offline, guard: 'on', minIntervalMs: 3000 })
  assert.equal(offlineLogin.allow, false)
  assert.ok(offlineLogin.reason.includes('探测失败'))
  assert.equal(gateAction({ kind: 'refresh', state: offline, guard: 'on' }).allow, 'defer')
  const offlineRequest = gateAction({ kind: 'request', state: offline, guard: 'on', minIntervalMs: 3000 })
  assert.equal(offlineRequest.allow, true)
  assert.equal(offlineRequest.maxConcurrent, 1)

  console.log('selftest ok')
} finally {
  await rm(home, { recursive: true, force: true })
}
