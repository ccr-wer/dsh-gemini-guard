/**
 * The Gemini endpoints behind both access paths.
 *
 * - Subscription path: `cloudcode-pa.googleapis.com/v1internal:*`, the backend
 *   the Gemini CLI uses for a Google account's Code Assist entitlement. It
 *   reports the account tier, the project the account is provisioned into, the
 *   quota buckets and a streaming `generateContent`.
 * - API-key path: `generativelanguage.googleapis.com/v1beta`, where the key is
 *   the credential and `/models` is the catalog.
 *
 * Both paths speak the same `GenerateContent` request body, so the adapter
 * builds one request and only the URL, headers and envelope differ.
 *
 * @module dsh-gemini-guard/gemini
 */

import { randomUUID } from 'node:crypto'
import { GeminiRequestError, requestJson } from './http.js'
import { PLUGIN_METADATA } from './identity.js'
import { isInternalModelId } from './catalog.js'

/**
 * The Antigravity gateway. Note the `daily-` prefix: it is a distinct host from
 * the production Code Assist one, and sending Antigravity tokens to the
 * production host (or the wrong headers to either) answers 403.
 */
export const ANTIGRAVITY_ORIGIN = 'https://daily-cloudcode-pa.googleapis.com'
export const GENERATIVE_ORIGIN = 'https://generativelanguage.googleapis.com'
export const API_VERSION = 'v1beta'

/** The Antigravity release the gateway expects the client to be. */
const ANTIGRAVITY_VERSION = '1.11.5'

/**
 * Headers for the Antigravity `daily-cloudcode-pa` backend. All three identity
 * headers are part of the request contract that backend checks; missing any one
 * answers 403 before the request reaches the model.
 * @param token - OAuth access token
 */
export function antigravityHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    'x-goog-api-client': 'google-cloud-sdk vscode_cloudshelleditor/0.1',
    'client-metadata': JSON.stringify({
      ideType: 'IDE_UNSPECIFIED',
      platform: 'PLATFORM_UNSPECIFIED',
      pluginType: 'GEMINI',
    }),
    'user-agent': `antigravity/${ANTIGRAVITY_VERSION} ${process.platform === 'darwin' ? 'darwin' : process.platform}/amd64`,
  }
}

/**
 * The streaming request for one credential: same `GenerateContent` body on both
 * paths, different endpoint, headers and envelope.
 * @param credential - resolved credential snapshot
 * @param model - model id
 * @param body - `GenerateContent` request body
 */
export function buildStreamRequest(credential, model, body) {
  if (credential.mode === 'api-key') {
    return {
      url: `${GENERATIVE_ORIGIN}/${API_VERSION}/models/${encodeURIComponent(model)}:streamGenerateContent`
        + `?alt=sse&key=${encodeURIComponent(credential.apiKey)}`,
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify(body),
    }
  }
  // The Antigravity gateway wraps the real GenerateContent body in an envelope:
  // project and model live at the top level, the actual payload under `request`,
  // and `userAgent` names the client family. `contents` roles must be
  // `user`/`model` and `systemInstruction` must be a parts-bearing object — both
  // are normalized in the adapter before this point.
  return {
    url: `${ANTIGRAVITY_ORIGIN}/v1internal:streamGenerateContent?alt=sse`,
    headers: { ...antigravityHeaders(credential.accessToken), accept: 'text/event-stream' },
    body: JSON.stringify({
      project: credential.projectId,
      model,
      request: body,
      userAgent: 'antigravity',
      requestId: `agent/${randomUUID().slice(0, 12)}`,
    }),
  }
}

/** Accept either a project id string or the `{ id }` object form. */
function projectIdOf(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null && typeof value.id === 'string') return value.id
  if (typeof value === 'object' && value !== null && typeof value.projectId === 'string') return value.projectId
  return ''
}

/**
 * The gateway's public default project, used when `loadCodeAssist` does not
 * name one — a failed lookup must not disable the whole channel.
 */
export const DEFAULT_PROJECT_ID = 'rising-fact-p41fc'

/** Ask which tier this account holds and which project carries it. */
export async function loadCodeAssist(token, signal) {
  const reply = await requestJson(`${ANTIGRAVITY_ORIGIN}/v1internal:loadCodeAssist`, {
    method: 'POST',
    headers: antigravityHeaders(token),
    body: JSON.stringify({
      metadata: PLUGIN_METADATA,
    }),
  }, signal)
  const tier = typeof reply?.currentTier === 'object' && reply.currentTier !== null ? reply.currentTier : {}
  const ineligible = Array.isArray(reply?.ineligibleTiers) && reply.ineligibleTiers.length > 0
    ? String(reply.ineligibleTiers[0]?.reasonMessage ?? reply.ineligibleTiers[0]?.reasonCode ?? '账号不符合订阅条件')
    : ''
  return {
    // The project may arrive as a string, `{ id }` or `{ projectId }`; when the
    // probe fails entirely, fall through to the gateway's public default rather
    // than letting one failed lookup disable the whole channel.
    projectId: projectIdOf(reply?.cloudaicompanionProject) || DEFAULT_PROJECT_ID,
    tierId: typeof tier.id === 'string' ? tier.id : '',
    tierName: typeof tier.name === 'string' ? tier.name : '',
    ineligible,
    allowedTiers: Array.isArray(reply?.allowedTiers)
      ? reply.allowedTiers.map(entry => ({ id: String(entry?.id ?? ''), name: String(entry?.name ?? '') })).filter(entry => entry.id !== '')
      : [],
    raw: reply,
  }
}

/**
 * Provision the account into its tier's project. Free tier provisioning is a
 * long-running operation, so the reply is polled a bounded number of times.
 */
export async function onboardUser(token, tierId, signal) {
  let operation = await requestJson(`${ANTIGRAVITY_ORIGIN}/v1internal:onboardUser`, {
    method: 'POST',
    headers: antigravityHeaders(token),
    body: JSON.stringify({
      tierId,
      metadata: PLUGIN_METADATA,
    }),
  }, signal)
  for (let attempt = 0; attempt < 10 && operation?.done !== true; attempt += 1) {
    const name = typeof operation?.name === 'string' ? operation.name : ''
    if (name === '') break
    await new Promise(resolve => setTimeout(resolve, 2000))
    signal?.throwIfAborted()
    operation = await requestJson(`${ANTIGRAVITY_ORIGIN}/v1internal/${name}`, {
      method: 'GET',
      headers: antigravityHeaders(token),
    }, signal)
  }
  return projectIdOf(operation?.response?.cloudaicompanionProject)
}

/**
 * Resolve the project quota is reported against, provisioning one when the
 * account has none yet, and persist what was learned.
 * @param credential - stored OAuth credential (mutated by the caller's save)
 * @param persist - receives the refreshed credential
 */
export async function ensureAccount(credential, persist, signal) {
  const assist = await loadCodeAssist(credential.accessToken, signal)
  const next = { ...credential, tierId: assist.tierId, tierName: assist.tierName, ineligible: assist.ineligible }
  // An ineligible tier outranks the default-project fallback: provisioning or
  // chatting with a project the account was refused answers #3501 forever, so
  // keep the project empty and let the UI show Google's own reason.
  next.projectId = assist.ineligible === '' ? assist.projectId : projectIdOf(assist.raw?.cloudaicompanionProject)
  if (next.projectId === '' && assist.ineligible === '') {
    const tierId = assist.tierId !== '' ? assist.tierId : (assist.allowedTiers.find(entry => /free/iu.test(entry.id))?.id ?? 'free-tier')
    try {
      next.projectId = await onboardUser(credential.accessToken, tierId, signal)
    } catch (error) {
      if (signal?.aborted === true) throw error
      if (error instanceof GeminiRequestError && error.code === 'AUTH') throw error
      // Provisioning is best-effort: quota and chat both report a clearer
      // failure on their own than an onboarding timeout would.
    }
  }
  await persist(next)
  return next
}

/**
 * Collect quota buckets from either backend reply shape.
 *
 * `retrieveUserQuota` answers `{ buckets: [...] }`, while the summary endpoint
 * nests per-group windows under names that change between releases. Walking the
 * reply for anything carrying a `remainingFraction` keeps both working without
 * pinning a fragile schema.
 * @param reply - decoded provider reply
 */
function collectBuckets(reply) {
  const found = []
  const seen = new Set()
  const visit = (value, depth) => {
    if (depth > 6 || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1)
      return
    }
    const raw = value.remainingFraction
    const fraction = typeof raw === 'number' ? raw : Number(raw)
    if (Number.isFinite(fraction)) {
      const modelId = [value.modelId, value.model, value.group, value.name, value.label, value.id]
        .find(entry => typeof entry === 'string' && entry !== '') ?? ''
      const resetTime = [value.resetTime, value.refreshesAt, value.expiryTime, value.resetAt]
        .find(entry => typeof entry === 'string' && entry !== '') ?? ''
      const key = `${modelId}|${resetTime}|${fraction}`
      if (modelId !== '' && !seen.has(key)) {
        seen.add(key)
        found.push({
          modelId,
          tokenType: typeof value.tokenType === 'string' ? value.tokenType : '',
          // Some releases report 0–100 instead of 0–1; normalise either.
          remainingFraction: Math.max(0, Math.min(1, fraction > 1 ? fraction / 100 : fraction)),
          resetTime,
        })
      }
    }
    for (const entry of Object.values(value)) visit(entry, depth + 1)
  }
  visit(reply, 0)
  return found
}

/**
 * Read the account's quota windows.
 * @returns normalized buckets with a remaining fraction in `[0, 1]`
 */
export async function retrieveQuota(credential, signal) {
  if (credential.projectId === '') {
    throw new GeminiRequestError(
      '还没有拿到账号项目（通常意味着该账号没有 Antigravity 订阅许可）。请先在账号页确认订阅状态；也可以改用 API Key 路径。',
      'ACCOUNT_QUOTA',
      {},
    )
  }
  // The older call reports per-model buckets and is still what most accounts
  // answer; the summary call is tried when it yields nothing.
  let lastError
  for (const method of ['retrieveUserQuota', 'retrieveUserQuotaSummary']) {
    try {
      const reply = await requestJson(`${ANTIGRAVITY_ORIGIN}/v1internal:${method}`, {
        method: 'POST',
        headers: antigravityHeaders(credential.accessToken),
        body: JSON.stringify({ project: credential.projectId }),
      }, signal)
      const buckets = collectBuckets(reply)
      if (buckets.length > 0) return { at: Date.now(), project: credential.projectId, buckets }
    } catch (error) {
      if (signal?.aborted === true) throw error
      lastError = error
      if (error instanceof GeminiRequestError && error.code === 'AUTH') throw error
    }
  }
  if (lastError instanceof GeminiRequestError && ['HTTP_429', 'QUOTA'].includes(lastError.code)) throw lastError
  return { at: Date.now(), project: credential.projectId, buckets: [] }
}

/**
 * The models an API key may call.
 * @returns `{ id, name, contextWindow, maxOutputTokens, description }` entries
 */
export async function listApiKeyModels(apiKey, signal) {
  const url = `${GENERATIVE_ORIGIN}/${API_VERSION}/models?pageSize=1000&key=${encodeURIComponent(apiKey)}`
  const reply = await requestJson(url, { method: 'GET', headers: { accept: 'application/json' } }, signal)
  const models = Array.isArray(reply?.models) ? reply.models : []
  return models
    .filter(model => Array.isArray(model?.supportedGenerationMethods) && model.supportedGenerationMethods.includes('generateContent'))
    .map((model) => {
      const id = String(model?.name ?? '').replace(/^models\//u, '')
      return {
        id,
        name: typeof model?.displayName === 'string' && model.displayName !== '' ? model.displayName : id,
        description: typeof model?.description === 'string' ? model.description : '',
        contextWindow: Number.isFinite(model?.inputTokenLimit) ? Number(model.inputTokenLimit) : undefined,
        maxOutputTokens: Number.isFinite(model?.outputTokenLimit) ? Number(model.outputTokenLimit) : undefined,
      }
    })
    .filter(model => model.id !== '')
}

/**
 * Read the models this account may actually call.
 *
 * The subscription backend answers `fetchAvailableModels` with a map keyed by id
 * (older releases use an array), and the per-entry field names have moved between
 * releases. The parser therefore accepts either shape and both spellings rather
 * than pinning one release's schema.
 *
 * @returns `{ id, name, description, contextWindow, maxOutputTokens }` entries
 */
export async function fetchAvailableModels(credential, signal) {
  if (credential.projectId === '') {
    throw new GeminiRequestError('还没有账号项目，无法读取账号模型目录。', 'ACCOUNT_QUOTA', {})
  }
  const reply = await requestJson(`${ANTIGRAVITY_ORIGIN}/v1internal:fetchAvailableModels`, {
    method: 'POST',
    headers: antigravityHeaders(credential.accessToken),
    body: JSON.stringify({ project: credential.projectId }),
  }, signal)
  const raw = reply?.models ?? reply?.availableModels ?? reply?.response?.models
  const entries = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (entry !== null && typeof entry === 'object') entries.push({ entry, key: '' })
    }
  } else if (raw !== null && typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw)) {
      if (value !== null && typeof value === 'object') entries.push({ entry: value, key })
    }
  }
  const models = []
  for (const { entry, key } of entries) {
    const id = String(entry.id ?? entry.modelId ?? entry.name ?? key ?? '').replace(/^models\//u, '').trim()
    if (id === '') continue
    // Internal and disabled entries are not callable chat models; listing them
    // would only hand the user ids that 400 at call time.
    if (entry.disabled === true || entry.isDisabled === true) continue
    if (entry.isInternal === true || entry.internal === true) continue
    if (isInternalModelId(id)) continue
    const contextWindow = [entry.maxTokens, entry.inputTokenLimit, entry.contextWindow, entry.maxInputTokens]
      .find(value => Number.isFinite(value) && value > 0)
    const maxOutputTokens = [entry.maxOutputTokens, entry.outputTokenLimit, entry.maxOutputTokenCount]
      .find(value => Number.isFinite(value) && value > 0)
    const name = typeof entry.displayName === 'string' && entry.displayName !== ''
      ? entry.displayName
      : (typeof entry.label === 'string' && entry.label !== '' ? entry.label : id)
    models.push({
      id,
      name,
      description: typeof entry.description === 'string' ? entry.description : '',
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    })
  }
  return models
}

/**
 * Send one tiny request to prove the current credential, project and model work.
 * @returns the model's first visible characters, for the page to show
 */
export async function probeModel(credential, model, signal) {
  const body = {
    contents: [{ role: 'user', parts: [{ text: 'Reply with the single word: ok' }] }],
    generationConfig: { maxOutputTokens: 64, temperature: 0 },
  }
  if (credential.mode === 'api-key') {
    const url = `${GENERATIVE_ORIGIN}/${API_VERSION}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(credential.apiKey)}`
    const reply = await requestJson(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, signal)
    return firstText(reply)
  }
  const reply = await requestJson(`${ANTIGRAVITY_ORIGIN}/v1internal:generateContent`, {
    method: 'POST',
    headers: antigravityHeaders(credential.accessToken),
    body: JSON.stringify({
      project: credential.projectId,
      model,
      request: body,
      userAgent: 'antigravity',
      requestId: `agent/${randomUUID().slice(0, 12)}`,
    }),
  }, signal)
  return firstText(reply?.response ?? reply)
}

function firstText(reply) {
  const parts = reply?.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) {
    const reason = reply?.promptFeedback?.blockReason
    if (typeof reason === 'string') throw new GeminiRequestError(`Gemini 拒绝了这次探针请求（${reason}）。`, 'CONTENT_REFUSED', {})
    throw new GeminiRequestError('Gemini 的回复里没有内容。', 'EMPTY_RESPONSE', {})
  }
  const text = parts.filter(part => typeof part?.text === 'string' && part.thought !== true).map(part => part.text).join('').trim()
  if (text === '') throw new GeminiRequestError('Gemini 的回复里没有可见文本。', 'EMPTY_RESPONSE', {})
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}
