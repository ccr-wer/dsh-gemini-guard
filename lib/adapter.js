/**
 * The Gemini provider adapter.
 *
 * One adapter serves both access paths because both speak `GenerateContent`:
 * only the endpoint, headers and envelope come from the credential.
 *
 * Two behaviours here exist because a subscription is not an API key:
 *
 * - **quota continuation**: a step that hits exhausted quota asks the host
 *   whether the window reopens soon enough to wait for; if so the failure
 *   carries a provider delay, the agent loop waits, and the same step re-runs in
 *   the same turn instead of dying;
 * - **key relay**: when an API key is stored and the subscription rejects the
 *   request before any content was emitted, the same request is retried once on
 *   the key path, so a turn survives the quota line without human intervention.
 *
 * The translation keeps the harness contract: blocks are opened and closed in
 * stream order, tool arguments stay raw JSON, usage precedes the terminal
 * finish, and nothing follows it. Gemini sends whole `functionCall` parts, so a
 * tool block is opened, filled and closed in one step — and its thought
 * signature, when the model sends one, is replayed with the block.
 *
 * @module dsh-gemini-guard/adapter
 */

import { GeminiRequestError, sseEvents } from './http.js'
import { buildStreamRequest } from './gemini.js'
import { EFFORTS, advertisedModels, resolveCatalogModel } from './catalog.js'

/** JSON-Schema keywords Gemini's function-declaration dialect rejects. */
const DROPPED_SCHEMA_KEYS = new Set([
  '$schema', '$id', '$ref', '$comment', 'additionalProperties', 'default', 'title',
  'examples', 'definitions', '$defs', 'const', 'patternProperties', 'dependencies',
])

function sanitizeSchema(value) {
  if (Array.isArray(value)) return value.map(sanitizeSchema)
  if (typeof value !== 'object' || value === null) return value
  const out = {}
  for (const [key, entry] of Object.entries(value)) {
    if (DROPPED_SCHEMA_KEYS.has(key)) continue
    out[key] = sanitizeSchema(entry)
  }
  return out
}

function textOf(blocks) {
  return blocks
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
}

/** One user-side content entry, merged with the previous turn when it is also user. */
function pushUser(contents, parts) {
  if (parts.length === 0) return
  const last = contents[contents.length - 1]
  if (last !== undefined && last.role === 'user') {
    last.parts.push(...parts)
    return
  }
  contents.push({ role: 'user', parts })
}

/** Emitted blocks that carry replay metadata, in emission order. */
function replayBlocksOf(message) {
  const blocks = message?.source?.replayState?.blocks
  return Array.isArray(blocks) ? blocks : null
}

/** Convert harness messages into a `GenerateContent` conversation. */
function convertMessages(messages, explicitSystem) {
  const systemTexts = []
  if (typeof explicitSystem === 'string' && explicitSystem.trim() !== '') systemTexts.push(explicitSystem)
  const contents = []
  const nameByCallId = new Map()
  let leading = true
  for (const message of messages) {
    const blocks = Array.isArray(message?.content) ? message.content : []
    if (message?.role === 'system') {
      const text = textOf(blocks)
      if (leading) {
        if (text !== '') systemTexts.push(text)
      } else if (text !== '') {
        // A later system message must not rewrite the cached prefix, so it
        // travels as a user-role reminder instead of a new system prompt.
        pushUser(contents, [{ text: `<system-reminder>\n${text}\n</system-reminder>` }])
      }
      continue
    }
    leading = false
    if (message?.role === 'assistant') {
      const parts = []
      const replay = replayBlocksOf(message)
      let emitted = 0
      for (const block of blocks) {
        if (block?.type === 'text' || block?.type === 'reasoning' || block?.type === 'tool-call') {
          const meta = replay?.[emitted]
          emitted += 1
          if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
            parts.push({ text: block.text })
          } else if (block.type === 'tool-call') {
            if (typeof block.name === 'string' && typeof block.id === 'string') nameByCallId.set(block.id, block.name)
            let args = {}
            try {
              const parsed = JSON.parse(typeof block.arguments === 'string' ? block.arguments : '{}')
              if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) args = parsed
            } catch {
              args = {}
            }
            const part = { functionCall: { name: String(block.name ?? ''), args } }
            // Replaying the signature is what keeps a multi-step tool round from
            // being rejected once the model started producing signed parts.
            if (typeof meta?.signature === 'string' && meta.signature !== '') part.thoughtSignature = meta.signature
            parts.push(part)
          }
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts })
      continue
    }
    if (message?.role === 'tool') {
      const callId = typeof message?.source?.callId === 'string' ? message.source.callId : ''
      const name = nameByCallId.get(callId) ?? ''
      if (name === '') {
        // A tool result whose declaration is no longer in the window cannot be
        // addressed by name; keep the text rather than dropping the answer.
        pushUser(contents, [{ text: textOf(blocks) }])
        continue
      }
      pushUser(contents, [{
        functionResponse: {
          name,
          response: { result: textOf(blocks) },
        },
      }])
      continue
    }
    const parts = []
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text !== '') parts.push({ text: block.text })
      else if (block?.type === 'image' || block?.type === 'file') parts.push({ text: '[附件：本路由只接收文本]' })
    }
    pushUser(contents, parts)
  }
  return {
    contents,
    systemInstruction: systemTexts.length === 0 ? undefined : { parts: systemTexts.map(text => ({ text })) },
  }
}

function usageOf(meta) {
  if (typeof meta !== 'object' || meta === null) return undefined
  const num = value => (Number.isFinite(value) ? Number(value) : 0)
  const prompt = num(meta.promptTokenCount)
  const cached = num(meta.cachedContentTokenCount)
  const output = num(meta.candidatesTokenCount) + num(meta.thoughtsTokenCount)
  const total = Number.isFinite(meta.totalTokenCount) ? Number(meta.totalTokenCount) : undefined
  return {
    inputTokens: Math.max(0, prompt - cached),
    outputTokens: output,
    ...(cached > 0 ? { cacheReadTokens: cached } : {}),
    ...(num(meta.thoughtsTokenCount) > 0 ? { reasoningTokens: num(meta.thoughtsTokenCount) } : {}),
    ...(total === undefined ? {} : { totalTokens: total }),
  }
}

const REFUSAL_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY'])

function finishOf(reason, sawToolCall, sawContent) {
  if (sawToolCall) return { kind: 'tool-calls' }
  if (typeof reason === 'string' && REFUSAL_REASONS.has(reason)) {
    return {
      kind: 'error',
      failure: { code: 'CONTENT_REFUSED', message: `Gemini 因内容安全策略中止了回复（${reason}）。` },
    }
  }
  if (reason === 'MAX_TOKENS') return { kind: 'max-tokens' }
  if (reason === 'MALFORMED_FUNCTION_CALL') {
    return {
      kind: 'error',
      failure: { code: 'MALFORMED_RESPONSE', message: 'Gemini 生成了无法解析的函数调用。' },
    }
  }
  if (!sawContent) {
    return { kind: 'error', failure: { code: 'EMPTY_RESPONSE', message: 'Gemini 没有返回任何内容。' } }
  }
  return { kind: 'stop' }
}

function* ensureOpen(state, kind) {
  if (state.open !== null && state.open.kind === kind) return
  yield* closeOpen(state)
  state.open = { index: state.blocks.length, kind, text: '' }
  yield { type: 'block-start', index: state.open.index, blockType: kind }
}

function* closeOpen(state) {
  if (state.open === null) return
  const { index, kind, text } = state.open
  state.open = null
  state.blocks.push({ kind })
  state.replay.push({ type: kind })
  yield { type: 'block-end', index, block: { type: kind, text } }
}

/** True when a failure means "this account or key has no quota right now". */
function isQuotaFailure(error) {
  return error instanceof GeminiRequestError && (error.code === 'QUOTA' || error.code === 'HTTP_429')
}

/**
 * Build the provider adapter object for `ctx.llm.registerAdapter`.
 * @param options - credential, quota and bookkeeping readers owned by the host
 */
export function createGeminiAdapter(options) {
  const effortOf = id => EFFORTS.find(entry => entry.id === id)

  const modelInfo = (provider, entry) => ({
    provider,
    id: entry.id,
    name: entry.name,
    ...(entry.description === '' ? {} : { description: entry.description }),
    inputModalities: ['text'],
    badge: {
      text: options.peekCredential()?.mode === 'api-key' ? { en: 'API key', zh: 'API Key' } : { en: 'Subscription', zh: '订阅' },
      tone: 'info',
    },
  })

  const resolvedInfo = (provider, entry) => ({
    ...modelInfo(provider, entry),
    context: { contextWindow: entry.contextWindow },
    defaultMaxTokens: entry.maxOutputTokens,
    ...(entry.reasoning === '' ? {} : {
      reasoning: {
        efforts: EFFORTS.map(effort => ({ id: effort.id, name: effort.name })),
        defaultEffort: 'medium',
      },
    }),
  })

  /** One streaming attempt over one credential. */
  async function* attempt(request, credential, state) {
    const entry = resolveCatalogModel(request.model, options.discovered())
    const { contents, systemInstruction } = convertMessages(request.messages, request.system)
    if (contents.length === 0) throw new GeminiRequestError('这次请求没有可发送的消息。', 'INVALID_REQUEST', {})
    const generationConfig = {}
    if (Number.isFinite(request.temperature)) generationConfig.temperature = request.temperature
    if (Number.isFinite(request.maxTokens)) generationConfig.maxOutputTokens = request.maxTokens
    const effort = typeof request.reasoningEffort === 'string' ? effortOf(request.reasoningEffort) : undefined
    if (effort !== undefined && entry.reasoning === 'budget') {
      generationConfig.thinkingConfig = { thinkingBudget: effort.budget, includeThoughts: true }
    } else if (effort !== undefined && entry.reasoning === 'level') {
      generationConfig.thinkingConfig = { thinkingLevel: effort.level, includeThoughts: true }
    }
    const body = {
      contents,
      ...(systemInstruction === undefined ? {} : { systemInstruction }),
      ...(Array.isArray(request.tools) && request.tools.length > 0
        ? {
            tools: [{
              functionDeclarations: request.tools.map(tool => ({
                name: tool.name,
                description: tool.description,
                parameters: sanitizeSchema(tool.parameters ?? { type: 'object', properties: {} }),
              })),
            }],
          }
        : {}),
      ...(Object.keys(generationConfig).length === 0 ? {} : { generationConfig }),
    }
    const wire = buildStreamRequest(credential, request.model, body)
    let usage
    let reason
    for await (const raw of sseEvents(wire.url, { method: 'POST', headers: wire.headers, body: wire.body }, request.signal)) {
      const event = typeof raw === 'object' && raw !== null && raw.response !== undefined ? raw.response : raw
      const blocked = event?.promptFeedback?.blockReason
      if (typeof blocked === 'string' && blocked !== '') {
        throw new GeminiRequestError(`Gemini 因内容安全策略拒绝了这次请求（${blocked}）。`, 'CONTENT_REFUSED', {})
      }
      const candidate = Array.isArray(event?.candidates) ? event.candidates[0] : undefined
      const parts = candidate?.content?.parts
      if (Array.isArray(parts)) {
        for (const part of parts) {
          if (part === null || typeof part !== 'object') continue
          if (typeof part.text === 'string' && part.text !== '') {
            const kind = part.thought === true ? 'reasoning' : 'text'
            yield* ensureOpen(state, kind)
            state.open.text += part.text
            state.emitted = true
            yield kind === 'text'
              ? { type: 'text-delta', index: state.open.index, text: part.text }
              : { type: 'reasoning-delta', index: state.open.index, text: part.text }
          }
          if (typeof part.functionCall === 'object' && part.functionCall !== null) {
            yield* closeOpen(state)
            const name = String(part.functionCall.name ?? '')
            if (name === '') continue
            const args = typeof part.functionCall.args === 'object' && part.functionCall.args !== null ? part.functionCall.args : {}
            const json = JSON.stringify(args)
            const index = state.blocks.length
            const id = `gemini-call-${++state.calls}-${Math.random().toString(36).slice(2, 8)}`
            state.sawToolCall = true
            state.emitted = true
            yield { type: 'block-start', index, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index, id, name, argumentsDelta: json }
            state.blocks.push({ kind: 'tool-call' })
            state.replay.push({
              type: 'tool-call',
              ...(typeof part.thoughtSignature === 'string' && part.thoughtSignature !== ''
                ? { signature: part.thoughtSignature }
                : {}),
            })
            yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: json } }
          }
        }
      }
      const next = usageOf(event?.usageMetadata)
      if (next !== undefined) usage = next
      if (typeof candidate?.finishReason === 'string' && candidate.finishReason !== '') reason = candidate.finishReason
    }
    yield* closeOpen(state)
    const sawContent = state.blocks.length > 0
    const finishReason = finishOf(reason, state.sawToolCall, sawContent)
    if (usage !== undefined) yield { type: 'usage', usage }
    yield {
      type: 'finish',
      reason: finishReason,
      ...(state.replay.some(entry => typeof entry?.signature === 'string')
        ? { replayState: { response: { model: request.model }, blocks: state.replay } }
        : {}),
    }
  }

  async function* streamGemini(request) {
    // One paced slot per request: a start gap and a concurrency ceiling that the
    // egress guard tightens while the exit address is still fresh.
    const slot = options.pace === undefined ? undefined : await options.pace(request.signal)
    let settled = false
    try {
      let credential = await options.resolveCredential(request.signal)
      let relayed = false
      for (;;) {
        const state = { blocks: [], open: null, calls: 0, sawToolCall: false, emitted: false, replay: [] }
        try {
          yield* attempt(request, credential, state)
          // Bookkeeping after a settled stream: the host reads the window again so
          // the spending ledger reflects this request, without delaying the answer.
          options.afterStream?.({ model: request.model, credential })
          settled = true
          return
        } catch (error) {
          if (request.signal?.aborted === true) throw error
          // Report account trouble before deciding how to recover: the host turns
          // these into a cooldown instead of letting the agent retry into it.
          const risk = error?.risk
          if (risk !== null && risk !== undefined && risk.kind !== 'none' && risk.kind !== 'ratelimit') {
            options.onRisk?.({
              kind: risk.kind,
              status: Number.isFinite(error?.status) ? error.status : 0,
              message: error?.message ?? '',
              cooldownMs: risk.cooldownMs ?? 0,
              advice: risk.advice ?? '',
              url: risk.url ?? '',
            })
          }
          if (!isQuotaFailure(error)) throw error
          // 1) An API key continues the same request, but only before any content
          //    was emitted, so a relayed answer can never duplicate text.
          if (!relayed && !state.emitted) {
            const relay = await options.relayCredential?.(request.signal, request.model)
            if (relay !== null && relay !== undefined) {
              relayed = true
              credential = relay
              continue
            }
          }
          // 2) Otherwise ask whether the window reopens soon enough to wait for.
          const plan = await options.planResume?.({ model: request.model, signal: request.signal })
          if (plan !== null && plan !== undefined && Number.isFinite(plan.waitMs)) {
            throw new GeminiRequestError(
              `Gemini 订阅额度已用尽，正在等待额度重置（约 ${Math.ceil(plan.waitMs / 60000)} 分钟）后自动续跑这一步。`,
              'QUOTA',
              { providerRetryAfterMs: plan.waitMs },
            )
          }
          throw new GeminiRequestError(
            plan?.message ?? 'Gemini 的额度已用尽。',
            plan?.code ?? 'ACCOUNT_QUOTA',
            {},
          )
        }
      }
    } catch (error) {
      // An authentication refusal is the signal a risk check reacted, so the next
      // request keeps a wider gap instead of repeating the mistake immediately.
      if (!settled && error instanceof GeminiRequestError && error.code === 'AUTH') slot?.penalize()
      throw error
    } finally {
      if (settled) slot?.reward()
      slot?.release()
    }
  }

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: 'Gemini' }
    },
    providerRetryPolicy(provider) {
      const policy = options.retryPolicy()
      return policy === undefined ? undefined : { ...policy, mode: 'normal' }
    },
    async listModels(provider) {
      return advertisedModels(options.discovered()).map(entry => modelInfo(provider, entry))
    },
    async resolveModel(provider, model) {
      return resolvedInfo(provider, resolveCatalogModel(model, options.discovered()))
    },
    async prepareCall(provider, model) {
      return {
        model: resolvedInfo(provider, resolveCatalogModel(model, options.discovered())),
        stream: request => streamGemini(request),
      }
    },
    stream(request) {
      return streamGemini(request)
    },
  }
  return adapter
}
