/**
 * Minimal HTTP transport for the Google endpoints.
 *
 * Node's global `fetch` ignores proxy environment variables, and this plugin is
 * used where reaching Google often needs one. When `HTTPS_PROXY`/`ALL_PROXY` is
 * set and the bundled `undici` package is resolvable, its `ProxyAgent` is used;
 * otherwise the platform fetch is used unchanged. Failures are mapped to the
 * harness failure vocabulary (`AUTH`, `QUOTA`, `RATE_LIMIT`, `HTTP_<status>`)
 * so the agent loop and the settings page can both read them.
 *
 * @module dsh-gemini-guard/http
 */

import { classifyRisk } from './risk.js'

/** A failure carrying the harness vocabulary, readable across bundle boundaries. */
export class GeminiRequestError extends Error {
  /**
   * @param message - human-readable, already redacted summary
   * @param code - harness failure code
   * @param options - optional provider facts
   */
  constructor(message, code, options = {}) {
    super(message)
    this.name = 'GeminiRequestError'
    this.code = code
    // `normalizeLlmFailure` trusts an own `failure` snapshot whose code matches
    // the own `code`, which is what makes this error readable by LlmRuntime
    // without importing the harness' error classes into a profile plugin.
    this.failure = {
      message,
      code,
      ...(options.status === undefined ? {} : { status: options.status }),
      ...(options.providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs: options.providerRetryAfterMs }),
    }
  }
}

const proxyUrl = () => process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.ALL_PROXY ?? process.env.all_proxy ?? ''

let transportPromise
/** Resolve the fetch implementation once: proxied undici when available. */
function transport() {
  transportPromise ??= (async () => {
    const proxy = proxyUrl().trim()
    if (proxy === '') return { fetch: (input, init) => globalThis.fetch(input, init), proxy: '' }
    try {
      const undici = await import('undici')
      const agent = new undici.ProxyAgent(proxy)
      return {
        fetch: (input, init) => undici.fetch(input, { ...init, dispatcher: agent }),
        proxy,
      }
    } catch {
      // No undici (or an unusable proxy URL): stay on the direct transport and
      // let the failure surface as a network error the page can explain.
      return { fetch: (input, init) => globalThis.fetch(input, init), proxy: '' }
    }
  })()
  return transportPromise
}

/** The proxy URL currently in effect, or `''`. */
export async function activeProxy() {
  return (await transport()).proxy
}

const RETRY_AFTER = /retry[- ]?after["':\s]+(\d+)/i

/** Read a bounded slice of a failure body without letting it blow up a message. */
async function failureBody(response) {
  try {
    const text = await response.text()
    return text.length > 600 ? `${text.slice(0, 600)}…` : text
  } catch {
    return ''
  }
}

/** Map a non-2xx response onto the harness failure vocabulary. */
export async function responseFailure(response) {
  const status = response.status
  const body = await failureBody(response)
  const retryAfter = RETRY_AFTER.exec(body)
  const providerRetryAfterMs = retryAfter === null ? undefined : Number(retryAfter[1]) * 1000
  const risk = classifyRisk({ status, body })
  const build = (message, code, options = {}) => {
    const error = new GeminiRequestError(message, code, { status, ...options })
    // Carried so the adapter can record the event and the breaker can open,
    // without re-reading the response body.
    error.risk = risk
    error.status = status
    return error
  }
  if (status === 401 || status === 403) {
    return build(
      risk.advice !== ''
        ? risk.advice
        : `Gemini rejected the credential (HTTP ${status}). Sign in again, or replace the API key.`,
      'AUTH',
    )
  }
  if (status === 429) {
    return build(
      'Gemini reported no remaining quota for this account or key.',
      'QUOTA',
      providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs },
    )
  }
  if (status === 400 || status === 404) {
    return build(`Gemini rejected the request (HTTP ${status})${body === '' ? '' : `: ${body}`}`, `HTTP_${status}`)
  }
  if (status >= 500) {
    return build(`Gemini is unavailable (HTTP ${status}).`, `HTTP_${status}`)
  }
  return build(`Gemini request failed (HTTP ${status})${body === '' ? '' : `: ${body}`}`, `HTTP_${status}`)
}

/**
 * POST or GET JSON and decode the reply.
 * @returns the decoded JSON value
 */
export async function requestJson(url, init, signal) {
  const { fetch } = await transport()
  let response
  try {
    response = await fetch(url, { ...init, signal })
  } catch (error) {
    if (signal?.aborted === true) throw error
    throw new GeminiRequestError(
      `Cannot reach ${new URL(url).host}. Check the network or HTTPS_PROXY, then retry.`,
      'UNKNOWN',
      {},
    )
  }
  if (!response.ok) throw await responseFailure(response)
  const text = await response.text()
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new GeminiRequestError('Gemini returned a reply that is not JSON.', 'MALFORMED_RESPONSE', {})
  }
}

/**
 * Fetch a small text resource, for probes whose reply is plain text.
 * @returns the decoded body
 */
export async function fetchText(url, init, signal) {
  const { fetch } = await transport()
  let response
  try {
    response = await fetch(url, { ...init, signal })
  } catch (error) {
    if (signal?.aborted === true) throw error
    throw new GeminiRequestError(
      `Cannot reach ${new URL(url).host}. Check the network or HTTPS_PROXY, then retry.`,
      'UNKNOWN',
      {},
    )
  }
  if (!response.ok) throw await responseFailure(response)
  return response.text()
}

/**
 * Open a streaming request and yield decoded Server-Sent Events.
 * @param url - absolute endpoint
 * @param init - fetch options; `body` must already be serialized
 * @param signal - cancellation
 */
export async function* sseEvents(url, init, signal) {
  const { fetch } = await transport()
  let response
  try {
    response = await fetch(url, { ...init, signal })
  } catch (error) {
    if (signal?.aborted === true) throw error
    throw new GeminiRequestError(
      `Cannot reach ${new URL(url).host}. Check the network or HTTPS_PROXY, then retry.`,
      'UNKNOWN',
      {},
    )
  }
  if (!response.ok) throw await responseFailure(response)
  if (response.body === null) throw new GeminiRequestError('Gemini returned an empty stream.', 'STREAM_CLOSED', {})
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let done = false
  try {
    while (!done) {
      const chunk = await reader.read()
      if (chunk.done === true) break
      buffer += decoder.decode(chunk.value, { stream: true })
      let boundary = buffer.indexOf('\n')
      while (boundary >= 0) {
        const line = buffer.slice(0, boundary).replace(/\r$/u, '')
        buffer = buffer.slice(boundary + 1)
        boundary = buffer.indexOf('\n')
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '') continue
        if (data === '[DONE]') {
          done = true
          break
        }
        try {
          yield JSON.parse(data)
        } catch {
          throw new GeminiRequestError('Gemini sent a stream event that is not JSON.', 'MALFORMED_RESPONSE', {})
        }
      }
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* the connection is already gone */
    }
  }
}
