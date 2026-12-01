/**
 * dsh-gemini-guard — a Gemini subscription surface and provider route.
 *
 * The plugin owns three things and nothing else:
 *
 * 1. one provider route (`gemini-guard`) on the harness LLM service, so
 *    Gemini models appear in the model menu and stream through the agent loop;
 * 2. Google-account sign-in with a server-reported quota window, plus an API
 *    key fallback for accounts without a subscription entitlement;
 * 3. the Settings page that drives both, over one authenticated RPC channel.
 *
 * It never writes the profile's `cordis.patch.yml`, never touches DSH's settings
 * document, and never lets a token or a key leave the host process.
 *
 * @module dsh-gemini-guard
 */

import { createLoginCoordinator, isFresh, refreshCredential } from './lib/oauth.js'
import { ensureAccount, fetchAvailableModels, listApiKeyModels, probeModel, retrieveQuota } from './lib/gemini.js'
import { GeminiRequestError, activeProxy } from './lib/http.js'
import { createGeminiAdapter } from './lib/adapter.js'
import { advertisedModels, isBakedLevel } from './lib/catalog.js'
import { createEgressGuard, describeEgress } from './lib/egress.js'
import { createPacer, resetEtiquette } from './lib/pacer.js'
import { createBreaker } from './lib/risk.js'
import { RESUME_CAPS_MS, estimateRunway, planResume, recordSpend } from './lib/resume.js'
import { createStateStore } from './lib/state.js'

export const name = 'gemini-guard'
export const inject = ['llm']

/** The provider route this plugin owns. */
export const PROVIDER = 'gemini-guard'
export const VERSION = '0.1.0'
const CHANNEL = 'gemini-guard'
const QUOTA_FRESH_MS = 30_000

const RPC_ENDPOINTS = Object.freeze([
  'status',
  'login/start',
  'login/status',
  'login/cancel',
  'logout',
  'api-key/set',
  'api-key/clear',
  'quota/refresh',
  'preferences/update',
  'models',
  'models/refresh',
  'models/probe',
  'default-model/select',
  'egress/probe',
  'egress/pin',
  'egress/clear-pin',
  'risk/reset',
  'providers',
])

const failure = (code, message) => ({ ok: false, error: { code, message, details: {} } })
const success = value => ({ ok: true, value })

function asObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}

function messageOf(error) {
  if (error instanceof GeminiRequestError) return error.message
  if (error instanceof Error && error.message !== '') return error.message
  return 'Gemini 请求失败。'
}

/**
 * Mount the plugin.
 * @param ctx - the plugin's Cordis context
 * @param config - row configuration from `cordis.patch.yml`
 */
export function apply(ctx, config = {}) {
  const store = createStateStore()
  /** Latest credential snapshot the adapter may read synchronously. */
  let credential = null
  /** Models discovered from the account or an API key; empty means nothing to offer. */
  let discovered = []
  /** Where `discovered` came from and when, so the page never presents a guess as fact. */
  let catalogMeta = { source: 'none', at: 0 }
  let quotaFailure = ''
  /** Cached preferences, so the synchronous retry-policy read sees the latest. */
  let prefs = null

  const log = (level, ...rest) => {
    try {
      ctx.logger?.[level]?.(`[gemini-guard]`, ...rest)
    } catch {
      /* logging must never break a request */
    }
  }

  const peekCredential = () => credential
  const getDiscovered = () => discovered

  /** Egress measurement and the gate that holds back risky actions. */
  const egress = createEgressGuard({
    load: async () => (await store.read()).egress,
    save: async (record) => {
      await store.update(state => ({ ...state, egress: record }))
    },
    preferences: () => prefs ?? {
      egressGuard: 'on',
      probeUrl: '',
      pinnedIp: '',
      minIntervalMs: 3000,
    },
  })
  /** One pacer per mounted plugin: a single account per host profile. */
  const pacer = createPacer()
  /** Account-trouble breaker: verified/banned refusals open it, and it self-closes. */
  const breaker = createBreaker()

  /** Current egress description for the page: never blocks on a probe. */
  const egressState = async () => {
    try {
      return await egress.snapshot()
    } catch (error) {
      return { ...describeEgress(undefined), guard: prefs?.egressGuard ?? 'on', probeError: messageOf(error) }
    }
  }

  /** The lowest remaining fraction across buckets: the number the page shows. */
  const overallOf = (buckets) => {
    if (!Array.isArray(buckets) || buckets.length === 0) return null
    return buckets.reduce((min, bucket) => (typeof bucket.remainingFraction === 'number'
      ? Math.min(min, bucket.remainingFraction)
      : min), 1)
  }

  /** Persist a discovered catalog and make it the advertised one. */
  const applyCatalog = async (models, source) => {
    discovered = Array.isArray(models) ? models : []
    catalogMeta = { source, at: Date.now() }
    await store.update(state => ({
      ...state,
      catalog: { source: catalogMeta.source, at: catalogMeta.at, models: discovered },
    }))
  }

  /** Load the persisted account into the adapter-visible snapshot. */
  const sync = async () => {
    const state = await store.read()
    prefs = state.preferences
    discovered = state.catalog.models
    catalogMeta = { source: state.catalog.source, at: state.catalog.at }
    if (state.mode === 'api-key' && state.apiKey !== null) {
      credential = { mode: 'api-key', apiKey: state.apiKey, projectId: '', accessToken: '', email: '' }
      return state
    }
    if (state.mode === 'oauth' && state.oauth !== null) {
      credential = { mode: 'oauth', ...state.oauth }
      return state
    }
    credential = null
    return state
  }

  /** Persist a refreshed OAuth credential and make it visible to the adapter. */
  const persistOauth = async next => {
    const saved = await store.update(state => ({ ...state, mode: 'oauth', oauth: { ...state.oauth, ...next } }))
    credential = { mode: 'oauth', ...saved.oauth }
    return saved
  }

  /**
   * Return a credential ready for a request, refreshing an expired token (and
   * provisioning the project) as needed.
   */
  const resolveCredential = async (signal) => {
    if (credential === null) await sync()
    if (credential === null) {
      throw new GeminiRequestError(
        '还没有接入 Gemini。请在「设置 → Gemini 订阅」里用 Google 账号登录，或填入一个 API Key。',
        'MISSING_CREDENTIAL',
        {},
      )
    }
    const current = credential
    if (current.mode === 'api-key') return current
    let next = current
    // Refresh *before* expiry rather than right at the edge. On a stable address
    // that is free; while the address is drifting it is the difference between a
    // background refresh and a refresh under a fresh-IP flag.
    const remainingMs = Number.isFinite(next.expiresAt) ? next.expiresAt - Date.now() : 0
    const decision = await egress.gate('refresh', signal)
    const aheadMs = decision.phase === 'stable' ? 20 * 60 * 1000 : 0
    const wantsRefresh = !isFresh(next) || remainingMs <= aheadMs
    if (wantsRefresh) {
      const mayRefresh = decision.allow === true
      // A deferred refresh still runs when the token is at the very edge: an
      // unauthenticated request cannot succeed either way.
      const atEdge = remainingMs <= 60 * 1000
      if (mayRefresh || atEdge) {
        next = { ...next, ...(await refreshCredential(next, signal)) }
        await persistOauth(next)
      } else {
        log('info', 'token refresh deferred while the egress address settles')
      }
    }
    if (next.projectId === '') {
      const account = await ensureAccount(next, persistOauth, signal)
      next = { mode: 'oauth', ...account }
      credential = next
    }
    return next
  }

  /** Read the quota window, reusing a recent answer unless `force` is set. */
  const readQuota = async (force, signal) => {
    const state = await store.read()
    if (state.mode !== 'oauth' || state.oauth === null) {
      return {
        available: false,
        reason: state.mode === 'api-key'
          ? 'API Key 模式没有账号额度窗口；额度由 Google 按 Key 计费与限速。'
          : '登录后可读取 Gemini 返回的额度窗口。',
        at: 0,
        buckets: [],
      }
    }
    if (!force && state.quota !== null && Date.now() - state.quota.at < QUOTA_FRESH_MS) {
      return { available: true, reason: '', at: state.quota.at, buckets: state.quota.buckets }
    }
    try {
      const resolved = await resolveCredential(signal)
      const quota = await retrieveQuota(resolved, signal)
      await store.update(current => ({ ...current, quota }))
      quotaFailure = ''
      return { available: true, reason: '', at: quota.at, buckets: quota.buckets }
    } catch (error) {
      if (signal?.aborted === true) throw error
      quotaFailure = messageOf(error)
      log('warn', 'quota read failed:', quotaFailure)
      return { available: false, reason: quotaFailure, at: 0, buckets: [] }
    }
  }

  const accountSummary = state => ({
    signedIn: state.mode === 'oauth' && state.oauth !== null,
    mode: state.mode,
    email: state.oauth?.email ?? '',
    tierId: state.oauth?.tierId ?? '',
    tierName: state.oauth?.tierName ?? '',
    projectId: state.oauth?.projectId ?? '',
    ineligible: state.oauth?.ineligible ?? '',
    apiKeySet: state.apiKey !== null,
    apiKeyHint: state.apiKey === null ? '' : `${state.apiKey.slice(0, 6)}…${state.apiKey.slice(-4)}`,
  })

  const coordinator = createLoginCoordinator(store, async (next) => {
    await store.update(state => ({
      ...state,
      mode: 'oauth',
      oauth: { ...next, projectId: '', tierId: '', tierName: '', ineligible: '' },
      quota: null,
      // A different account serves a different catalog; drop the old one now so
      // the menu cannot keep offering models this account does not hold.
      catalog: { source: 'none', at: 0, models: [] },
    }))
    credential = { mode: 'oauth', ...(await store.read()).oauth }
    discovered = []
    catalogMeta = { source: 'none', at: 0 }
    // Provision the project right away so the quota card has an answer as soon
    // as the human returns to the page; failures surface on the quota read.
    let resolved
    try {
      resolved = await resolveCredential(undefined)
    } catch (error) {
      log('warn', 'post-login provisioning failed:', messageOf(error))
      return
    }
    // The account's own catalog replaces the built-in table as soon as it loads.
    try {
      const models = await fetchAvailableModels(resolved, undefined)
      if (models.length > 0) await applyCatalog(models, 'account')
      else log('info', 'account returned an empty model catalog; keeping the fallback')
    } catch (error) {
      log('warn', 'account model catalog failed:', messageOf(error))
    }
  })

  /** One RPC call: `endpoint` selects the operation, `payload` carries inputs. */
  const handle = async (endpoint, payload, signal) => {
    const input = asObject(payload)
    if (endpoint === 'status') {
      const state = await store.read()
      prefs = state.preferences
      const quota = await readQuota(false, signal)
      const advertised = advertisedModels(discovered)
      // With no discovered catalog there is no default to name: the route offers
      // nothing to select until the account is connected.
      const defaultModel = state.defaultModel !== '' ? state.defaultModel : (advertised[0]?.id ?? '')
      return success({
        version: VERSION,
        provider: PROVIDER,
        account: accountSummary(state),
        preferences: state.preferences,
        defaultModel,
        quota,
        runway: estimateRunway(state.ledger, overallOf(quota.buckets)),
        ledger: { requests: state.ledger.requests, lastUsed: state.ledger.lastUsed, updatedAt: state.ledger.updatedAt },
        relay: state.relay,
        egress: await egressState(),
        pacing: pacer.snapshot(),
        risk: breaker.snapshot(),
        catalog: { source: catalogMeta.source, at: catalogMeta.at, discovered: discovered.length, advertised: advertised.length },
        proxy: (await activeProxy()) !== '',
        stateFile: config.stateFileHint ?? '',
      })
    }
    if (endpoint === 'login/start') {
      const method = input.method === 'device' ? 'device' : 'browser'
      // Sign-in on a just-changed address is the cheapest way to get an account
      // challenged, so it is the one action the guard may refuse outright.
      const gate = await egress.gate('login', signal)
      if (gate.allow !== true) return failure('risk-guard', gate.reason)
      return success({ login: await coordinator.start(method) })
    }
    if (endpoint === 'login/status') {
      const id = typeof input.id === 'string' ? input.id : ''
      if (id === '') return failure('invalid-input', '缺少登录请求 id。')
      const login = coordinator.read(id)
      if (login.phase === 'ready') await sync()
      return success({ login })
    }
    if (endpoint === 'login/cancel') {
      const id = typeof input.id === 'string' ? input.id : ''
      return success({ login: coordinator.cancel(id) })
    }
    if (endpoint === 'logout') {
      coordinator.dispose()
      await store.update(state => ({ ...state, mode: null, oauth: null, quota: null }))
      credential = null
      return success({ ok: true })
    }
    if (endpoint === 'api-key/set') {
      const key = typeof input.key === 'string' ? input.key.trim() : ''
      if (key.length < 20 || !/^[A-Za-z0-9_-]+$/u.test(key)) return failure('invalid-input', '这不像一个 Gemini API Key（通常以 AIza 开头）。')
      let models
      try {
        models = await listApiKeyModels(key, signal)
      } catch (error) {
        if (signal?.aborted === true) throw error
        return failure(error instanceof GeminiRequestError ? error.code.toLowerCase() : 'operation-error', messageOf(error))
      }
      await store.update(state => ({ ...state, mode: 'api-key', apiKey: key, quota: null }))
      credential = { mode: 'api-key', apiKey: key, projectId: '', accessToken: '', email: '' }
      await applyCatalog(models, 'apikey')
      return success({ models: discovered.length })
    }
    if (endpoint === 'api-key/clear') {
      await store.update(state => ({ ...state, mode: state.mode === 'api-key' ? null : state.mode, apiKey: null }))
      await sync()
      return success({ ok: true })
    }
    if (endpoint === 'quota/refresh') {
      return success({ quota: await readQuota(true, signal) })
    }
    if (endpoint === 'egress/probe') {
      try {
        await egress.refresh(signal, true)
      } catch (error) {
        if (signal?.aborted === true) throw error
        return failure('operation-error', `探测出口失败：${messageOf(error)}`)
      }
      return success({ egress: await egressState() })
    }
    if (endpoint === 'egress/pin') {
      const ip = typeof input.ip === 'string' ? input.ip.trim() : ''
      if (ip !== '' && !/^[0-9a-fA-F.:]{3,64}$/u.test(ip)) return failure('invalid-input', '这不像一个 IP 地址。')
      const saved = await store.update(state => ({
        ...state,
        preferences: { ...state.preferences, pinnedIp: ip },
      }))
      prefs = saved.preferences
      egress.invalidate()
      return success({ pinnedIp: saved.preferences.pinnedIp })
    }
    if (endpoint === 'egress/clear-pin') {
      const saved = await store.update(state => ({
        ...state,
        preferences: { ...state.preferences, pinnedIp: '' },
      }))
      prefs = saved.preferences
      return success({ pinnedIp: '' })
    }
    if (endpoint === 'providers') {
      // Which other model routes are actually wired in this profile. Read-only:
      // the page uses it to tell "configured" from "not configured yet", instead
      // of pretending it knows what the Models page holds.
      let listed = []
      try {
        listed = ctx.llm.listProviders()
          .filter(entry => entry.id !== PROVIDER && !String(entry.id).startsWith('deepseek'))
          .map(entry => ({ id: entry.id, name: entry.name }))
      } catch (error) {
        log('warn', 'provider listing failed:', messageOf(error))
      }
      return success({ providers: listed })
    }
    if (endpoint === 'risk/reset') {
      // The human says the account is sorted out (or accepts the risk); the
      // cooldown is theirs to clear.
      breaker.reset()
      return success({ risk: breaker.snapshot() })
    }
    if (endpoint === 'preferences/update') {
      let resumeChanged = false
      let egressChanged = false
      const saved = await store.update((state) => {
        const preferences = { ...state.preferences }
        if (['percent', 'bar', 'detailed'].includes(input.quotaDisplay)) preferences.quotaDisplay = input.quotaDisplay
        if ([0, 20, 50].includes(input.quotaWarnAt)) preferences.quotaWarnAt = input.quotaWarnAt
        if (RESUME_CAPS_MS.includes(input.resumeCapMs)) {
          resumeChanged = preferences.resumeCapMs !== input.resumeCapMs
          preferences.resumeCapMs = input.resumeCapMs
        }
        if (input.egressGuard === 'on' || input.egressGuard === 'off') {
          egressChanged ||= preferences.egressGuard !== input.egressGuard
          preferences.egressGuard = input.egressGuard
        }
        if (typeof input.probeUrl === 'string') {
          preferences.probeUrl = input.probeUrl.trim().slice(0, 400)
          egressChanged = true
        }
        if (Number.isFinite(input.minIntervalMs)) {
          preferences.minIntervalMs = Math.max(0, Math.min(60_000, Math.round(input.minIntervalMs)))
        }
        return { ...state, preferences }
      })
      prefs = saved.preferences
      if (egressChanged) egress.invalidate()
      // The retry policy is captured when the route is registered, so a changed
      // wait ceiling only takes effect after the route is re-registered.
      if (resumeChanged && adapterHandle !== null) {
        try {
          adapterHandle.replace([PROVIDER])
        } catch (error) {
          log('warn', 'retry policy re-registration failed:', messageOf(error))
        }
      }
      return success({ preferences: saved.preferences })
    }
    if (endpoint === 'models') {
      return success({
        source: catalogMeta.source,
        at: catalogMeta.at,
        models: advertisedModels(discovered).map(entry => ({
          id: entry.id,
          name: entry.name,
          description: entry.description,
          contextWindow: entry.contextWindow,
          maxOutputTokens: entry.maxOutputTokens,
          reasoning: entry.reasoning !== '',
          baked: isBakedLevel(entry.id),
        })),
      })
    }
    if (endpoint === 'models/refresh') {
      const state = await store.read()
      if (state.mode === 'oauth' && state.oauth !== null) {
        try {
          const resolved = await resolveCredential(signal)
          const models = await fetchAvailableModels(resolved, signal)
          if (models.length === 0) return success({ models: 0, reason: '账号没有返回模型目录；稍后可再试一次刷新。' })
          await applyCatalog(models, 'account')
          return success({ models: models.length, reason: '' })
        } catch (error) {
          if (signal?.aborted === true) throw error
          return failure('operation-error', messageOf(error))
        }
      }
      if (state.mode === 'api-key' && state.apiKey !== null) {
        try {
          const models = await listApiKeyModels(state.apiKey, signal)
          await applyCatalog(models, 'apikey')
          return success({ models: models.length, reason: '' })
        } catch (error) {
          if (signal?.aborted === true) throw error
          return failure('operation-error', messageOf(error))
        }
      }
      return success({ models: 0, reason: '先登录或填入 API Key。' })
    }
    if (endpoint === 'default-model/select') {
      const id = typeof input.id === 'string' ? input.id.trim() : ''
      if (id === '') return failure('invalid-input', '缺少模型 id。')
      const saved = await store.update(state => ({ ...state, defaultModel: id }))
      return success({ defaultModel: saved.defaultModel })
    }
    if (endpoint === 'models/probe') {
      const id = typeof input.id === 'string' ? input.id.trim() : ''
      if (id === '') return failure('invalid-input', '缺少模型 id。')
      try {
        const resolved = await resolveCredential(signal)
        const text = await probeModel(resolved, id, signal)
        return success({ text })
      } catch (error) {
        if (signal?.aborted === true) throw error
        return failure('operation-error', messageOf(error))
      }
    }
    return failure('not-found', `未知端点：${endpoint}`)
  }

  /**
   * The retry policy this route publishes. `QUOTA` joins the retryable set only
   * while waiting is enabled, so an exhausted account either waits for its
   * window and resumes the same step, or fails immediately with no wasted
   * requests.
   */
  const retryPolicy = () => {
    const cap = prefs?.resumeCapMs ?? 10 * 60 * 1000
    const transient = ['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE']
    if (cap <= 0) {
      return {
        mode: 'normal',
        maxRetries: 2,
        retryableCodes: transient,
        backoff: { initialDelayMs: 1000, maxDelayMs: 15000, jitterRatio: 0.2 },
      }
    }
    return {
      mode: 'normal',
      maxRetries: 3,
      retryableCodes: ['QUOTA', ...transient],
      // The provider delay equals the wait for the window, so it must fit here.
      backoff: { initialDelayMs: 2000, maxDelayMs: cap + 5000, jitterRatio: 0.15 },
    }
  }

  /** Ask the quota planner what to do about an exhausted account. */
  const decideResume = async ({ model, signal }) => {
    let state = await store.read()
    let buckets = state.quota?.buckets ?? []
    if (buckets.length === 0 || state.quota === null || Date.now() - state.quota.at > QUOTA_FRESH_MS) {
      try {
        const quota = await readQuota(true, signal)
        buckets = quota.buckets ?? []
      } catch (error) {
        if (signal?.aborted === true) throw error
        log('warn', 'quota read before resume failed:', messageOf(error))
      }
      state = await store.read()
    }
    const plan = planResume({ quota: { buckets }, model, capMs: state.preferences.resumeCapMs })
    // Do not fire at the exact instant the window reopens: a request burst on the
    // reset second is a pattern no human produces.
    if (Number.isFinite(plan.waitMs)) {
      return { ...plan, waitMs: plan.waitMs + resetEtiquette() }
    }
    return plan
  }

  /** The stored API key as a continuation credential, when relaying is allowed. */
  const relayCredential = async (signal, model) => {
    const state = await store.read()
    if (state.mode !== 'oauth' || state.apiKey === null) return null
    await store.update(current => ({ ...current, relay: { at: Date.now(), model: model ?? '' } }))
    return { mode: 'api-key', apiKey: state.apiKey, projectId: '', accessToken: '', email: '' }
  }

  /** Fold this request's quota drop into the spending ledger, off the answer path. */
  const noteStream = ({ model }) => {
    void (async () => {
      try {
        await new Promise(resolve => setTimeout(resolve, 1200))
        const state = await store.read()
        const before = overallOf(state.quota?.buckets)
        const quota = await readQuota(true, undefined)
        if (quota.available !== true) return
        const after = overallOf(quota.buckets)
        await store.update(current => ({
          ...current,
          ledger: recordSpend(current.ledger, { before, after, now: Date.now() }),
        }))
      } catch (error) {
        log('warn', 'spending ledger update failed:', messageOf(error), model)
      }
    })()
  }

  const adapter = createGeminiAdapter({
    peekCredential,
    resolveCredential,
    discovered: getDiscovered,
    retryPolicy,
    planResume: decideResume,
    relayCredential,
    afterStream: noteStream,
    /** Account trouble the breaker should know about. */
    onRisk: (event) => {
      const state = breaker.record(event)
      log('warn', `risk event ${event.kind} (status ${event.status})`, state.tripped ? 'breaker open' : '')
    },
    /** Wait for a paced slot before a request starts; the release is mandatory. */
    pace: async (signal) => {
      const risk = breaker.snapshot()
      if (risk.tripped) {
        // The account already asked us to stop; a retry here is the worst answer.
        const minutes = Math.max(1, Math.ceil(risk.remainingMs / 60_000))
        throw new GeminiRequestError(
          `风控冷却中（还剩约 ${minutes} 分钟）：${risk.reason}`,
          'AUTH',
          {},
        )
      }
      const gate = await egress.gate('request', signal)
      const release = await pacer.acquire({
        intervalMs: gate.minIntervalMs ?? 0,
        maxConcurrent: gate.maxConcurrent ?? 2,
        signal,
      })
      return {
        release,
        penalize: () => pacer.penalize(),
        reward: () => pacer.reward(),
      }
    },
  })

  let adapterHandle = null
  ctx.effect(() => {
    adapterHandle = ctx.llm.registerAdapter([PROVIDER], adapter)
    return () => {
      adapterHandle = null
      adapterHandle?.()
    }
  }, 'gemini-guard: provider route')

  // Measure the exit on a schedule: a timestamp alone must never read as "stable",
  // and an outage has to become visible to both the page and the guard. It stays
  // silent until an account exists, so no periodic request runs for a plugin that
  // was never connected.
  ctx.effect(() => egress.monitor({
    intervalMs: 45_000,
    // No periodic request for a plugin that was never connected, and none while
    // the guard is off — then the reading is display-only.
    enabled: () => credential !== null && (prefs?.egressGuard ?? 'on') !== 'off',
  }), 'gemini-guard: egress monitoring')

  // Restore the persisted account before the first request; the adapter reports
  // MISSING_CREDENTIAL until then, which is the same answer an empty profile gets.
  // The retry policy is captured at registration, which happens before the stored
  // preferences are known, so the route is re-registered once they load.
  void sync().then(() => {
    try {
      adapterHandle?.replace([PROVIDER])
    } catch (error) {
      log('warn', 'initial retry policy re-registration failed:', messageOf(error))
    }
  }).catch((error) => { log('warn', 'state load failed:', messageOf(error)) })

  ctx.effect(() => () => coordinator.dispose(), 'gemini-guard: sign-in attempts')

  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scoped) => {
      scoped.effect(() => registerTransport(scoped.connection, (endpoint, payload, signal) => handle(endpoint, payload, signal)), 'gemini-guard: settings RPC')
    })
  }

  log('info', `mounted (route ${PROVIDER}, plugin ${VERSION})`)
}

/**
 * Register one authenticated POST route per endpoint under `/api/...`, the same
 * bridge DSH's own settings surfaces use. Replies carry only account markers.
 * @param connection - the client connection service
 * @param handler - endpoint dispatcher
 */
function registerTransport(connection, handler) {
  const disposers = []
  try {
    for (const endpoint of RPC_ENDPOINTS) {
      const method = `${CHANNEL}/${endpoint}`
      disposers.push(connection.fetch.register({
        path: `/api/${method}`,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          const type = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
          if (type !== 'application/json') return new Response('content type must be application/json', { status: 415 })
          let body
          try {
            body = await request.json()
          } catch {
            return new Response('invalid JSON', { status: 400 })
          }
          const envelope = typeof body === 'object' && body !== null ? body : {}
          if (envelope.type !== 'client-request' || envelope.method !== method || typeof envelope.rpcId !== 'string') {
            return new Response('invalid RPC envelope', { status: 400 })
          }
          let result
          try {
            result = await handler(endpoint, envelope.payload, request.signal)
          } catch (error) {
            if (request.signal.aborted) throw error
            result = failure('internal', messageOf(error))
          }
          return Response.json({ type: 'server-response', rpcId: envelope.rpcId, result })
        },
      }))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
