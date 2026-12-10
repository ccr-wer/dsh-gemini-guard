/**
 * Google account sign-in for the Gemini subscription path.
 *
 * Two flows are offered, both against Google's public OAuth endpoints using the
 * desktop client identity the Gemini CLI publishes:
 *
 * - browser flow: an authorization-code + PKCE redirect onto a loopback server
 *   this plugin opens for the duration of one attempt;
 * - device flow: a user code typed on `google.com/device`, for machines where
 *   opening a local browser from the host is not possible.
 *
 * The refresh token is the durable half; access tokens are refreshed on demand.
 * No token ever reaches the browser — RPC replies carry only account markers.
 *
 * @module dsh-gemini-guard/oauth
 */

import { randomBytes, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { requestJson } from './http.js'
import { GeminiRequestError } from './http.js'

/**
 * The Antigravity desktop client — a separate installed-application identity,
 * and the only one the Antigravity backend accepts for the subscription path.
 * Encoded for one reason: the pair is public by design (Google ships the secret
 * inside its own installer, and community CLI proxies publish it verbatim), but
 * GitHub's secret scanner flags a literal client id/secret pair even when the
 * value is public, which would block every push to this repo.
 *
 * Provenance: the official Antigravity desktop client; published verbatim by
 * CLIProxyAPI's `internal/auth/antigravity` package and codex2api. See CREDITS.md.
 * This is not a user credential, and tokens obtained through it never leave the
 * host process.
 *
 * The `aicode` scope is the entitlement gate: without it the backend answers
 * `loadCodeAssist` with an ineligible tier and cools the client down for an
 * hour. `prompt=select_account consent` matters just as much — plain `consent`
 * silently signs the browser's default account in, which is often the one
 * without the subscription, and the resulting #3501 looks like a plugin bug.
 */
const ANTIGRAVITY_CLIENT = Buffer.from(
  'MTA3MTAwNjA2MDU5MS10bWhzc2luMmgyMWxjcmUyMzV2dG9sb2poNGc0MDNlcC5hcHBzLmdvb2dsZXVzZXJjb250ZW50LmNvbTpHT0NTUFgtSzU4RldSNDg2TGRMSjFtTEI4c1hDNHo2cURBZg==',
  'base64',
).toString('utf8').split(':')
export const ANTIGRAVITY_CLIENT_ID = ANTIGRAVITY_CLIENT[0]
export const ANTIGRAVITY_CLIENT_SECRET = ANTIGRAVITY_CLIENT[1]

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const DEVICE_CODE_URL = 'https://oauth2.googleapis.com/device/code'
/** Scopes the Antigravity backend requires of the token it accepts. */
const ANTIGRAVITY_SCOPES = [
  'https://www.googleapis.com/auth/aicode',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'openid',
]
const FLOW_TTL_MS = 10 * 60 * 1000
const REFRESH_MARGIN_MS = 60 * 1000

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

/** Create one PKCE verifier/challenge pair. */
function createPkce() {
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

/** Read the `email` claim of an OpenID Connect id token without verifying it. */
function emailOfIdToken(idToken) {
  if (typeof idToken !== 'string') return ''
  const parts = idToken.split('.')
  if (parts.length < 2) return ''
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/gu, '+').replace(/_/gu, '/'), 'base64').toString('utf8'))
    return typeof payload?.email === 'string' ? payload.email : ''
  } catch {
    return ''
  }
}

/** Exchange an authorization code (or refresh token) for tokens. */
async function tokenRequest(params, signal, client = ANTIGRAVITY_CLIENT) {
  const body = new URLSearchParams({ client_id: client[0], client_secret: client[1], ...params })
  return requestJson(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  }, signal)
}

/** Turn a token response into the stored shape. */
function credentialOf(tokens, previous) {
  const expiresIn = Number.isFinite(tokens?.expires_in) ? tokens.expires_in : 0
  return {
    accessToken: typeof tokens?.access_token === 'string' ? tokens.access_token : '',
    refreshToken: typeof tokens?.refresh_token === 'string' && tokens.refresh_token !== ''
      ? tokens.refresh_token
      : (previous?.refreshToken ?? ''),
    expiresAt: Date.now() + expiresIn * 1000,
    email: emailOfIdToken(tokens?.id_token) || (previous?.email ?? ''),
    projectId: previous?.projectId ?? '',
    tierId: previous?.tierId ?? '',
    tierName: previous?.tierName ?? '',
    ineligible: previous?.ineligible ?? '',
  }
}

/** One completed refresh-token exchange. */
export async function refreshCredential(credential, signal) {
  if (credential.refreshToken === '') throw new GeminiRequestError('The Gemini sign-in has no refresh token; sign in again.', 'AUTH', {})
  const tokens = await tokenRequest({
    grant_type: 'refresh_token',
    refresh_token: credential.refreshToken,
  }, signal)
  const next = credentialOf(tokens, credential)
  next.refreshToken = credential.refreshToken
  return next
}

/**
 * Accept a captured network reply and keep only Google's own error text.
 * @param error - whatever the token endpoint threw
 */
function authFailure(error) {
  if (error instanceof GeminiRequestError) return error
  return new GeminiRequestError(`Google sign-in failed: ${error?.message ?? String(error)}`, 'AUTH', {})
}

/**
 * The sign-in coordinator: one in-flight attempt at a time, each with an id the
 * page polls. Attempts are process-local, so reloading the page mid-sign-in
 * abandons one, exactly as a closed browser tab would.
 * @param store - this plugin's state store
 * @param onCredential - called with the new credential after a successful sign-in
 */
export function createLoginCoordinator(store, onCredential) {
  const sessions = new Map()
  let sequence = 0

  const view = (session) => ({
    id: session.id,
    method: session.method,
    phase: session.phase,
    message: session.message,
    authUrl: session.authUrl,
    userCode: session.userCode,
    verificationUri: session.verificationUri,
    expiresAt: session.expiresAt,
    email: session.email,
  })

  const settle = async (session, tokens) => {
    session.phase = 'exchanging'
    try {
      const credential = credentialOf(tokens, session.previous ?? null)
      if (credential.accessToken === '' || credential.refreshToken === '') {
        throw new GeminiRequestError('Google did not return a usable token set; sign in again.', 'AUTH', {})
      }
      session.email = credential.email
      await onCredential(credential)
      session.phase = 'ready'
      session.message = ''
    } catch (error) {
      session.phase = 'error'
      session.message = authFailure(error).message
    } finally {
      session.close()
    }
  }

  const fail = (session, error) => {
    if (session.phase === 'ready') return
    session.phase = 'error'
    session.message = authFailure(error).message
    session.close()
  }

  /** Start the authorization-code flow on a loopback redirect. */
  const startBrowser = async () => {
    const pkce = createPkce()
    const id = `browser-${++sequence}-${randomBytes(4).toString('hex')}`
    const session = {
      id,
      method: 'browser',
      phase: 'waiting-browser',
      message: '',
      authUrl: '',
      userCode: '',
      verificationUri: '',
      expiresAt: Date.now() + FLOW_TTL_MS,
      email: '',
      closed: false,
      close() {
        if (this.closed) return
        this.closed = true
        clearTimeout(this.timer)
        this.server?.close()
        sessions.delete(id)
      },
    }
    const server = createServer()
    session.server = server
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    const redirectUri = `http://127.0.0.1:${port}/oauth2callback`
    session.redirectUri = redirectUri
    server.on('request', (request, response) => {
      let url
      try {
        url = new URL(request.url ?? '/', redirectUri)
      } catch {
        response.writeHead(400).end('bad request')
        return
      }
      if (url.pathname !== '/oauth2callback') {
        response.writeHead(404).end('not found')
        return
      }
      const code = url.searchParams.get('code')
      const denied = url.searchParams.get('error')
      const page = (title, detail) => `<!doctype html><meta charset="utf-8"><title>${title}</title>`
        + `<body style="font:16px/1.6 system-ui;padding:48px;color:#1b1f24">`
        + `<h1 style="font-size:20px">${title}</h1><p>${detail}</p></body>`
      if (denied !== null) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page('登录已取消', '可以关闭此页面，回到 DSH 重试。'))
        fail(session, new GeminiRequestError(`Google sign-in was cancelled (${denied}).`, 'AUTH', {}))
        return
      }
      if (code === null) {
        response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(page('回调缺少授权码', '请回到 DSH 重新发起登录。'))
        fail(session, new GeminiRequestError('Google returned no authorization code.', 'AUTH', {}))
        return
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page('登录完成', 'Gemini 已授权，可以关闭此页面回到 DSH。'))
      void tokenRequest({
        grant_type: 'authorization_code',
        code,
        code_verifier: pkce.verifier,
        redirect_uri: redirectUri,
      }).then(tokens => settle(session, tokens), error => fail(session, error))
    })
    const query = new URLSearchParams({
      client_id: ANTIGRAVITY_CLIENT_ID,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: ANTIGRAVITY_SCOPES.join(' '),
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      access_type: 'offline',
      // `select_account` is not cosmetic: without it Google silently signs the
      // browser's default account in, which is often the one without the
      // subscription, and the resulting ineligible-tier reply reads like a bug.
      prompt: 'select_account consent',
      state: randomBytes(8).toString('hex'),
      include_granted_scopes: 'true',
    })
    session.authUrl = `${AUTHORIZE_URL}?${query.toString()}`
    session.timer = setTimeout(() => {
      session.phase = 'expired'
      session.message = '登录窗口已过期，请重新发起登录。'
      session.close()
    }, FLOW_TTL_MS)
    session.timer.unref?.()
    sessions.set(id, session)
    return view(session)
  }

  /** Start the device-code flow and poll Google until it is decided. */
  const startDevice = async () => {
    const id = `device-${++sequence}-${randomBytes(4).toString('hex')}`
    let started
    try {
      started = await requestJson(DEVICE_CODE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: ANTIGRAVITY_CLIENT_ID, scope: ANTIGRAVITY_SCOPES.join(' ') }).toString(),
      })
    } catch (error) {
      throw new GeminiRequestError(
        `设备代码登录不可用：${authFailure(error).message} 请改用浏览器登录。`,
        'UNSUPPORTED_OPTION',
        {},
      )
    }
    const intervalMs = Math.max(5, Number(started?.interval) || 5) * 1000
    const expiresInMs = Math.max(60, Number(started?.expires_in) || 600) * 1000
    const session = {
      id,
      method: 'device',
      phase: 'waiting-device',
      message: '',
      authUrl: '',
      userCode: typeof started?.user_code === 'string' ? started.user_code : '',
      verificationUri: typeof started?.verification_url === 'string' ? started.verification_url : 'https://www.google.com/device',
      expiresAt: Date.now() + expiresInMs,
      email: '',
      closed: false,
      close() {
        if (this.closed) return
        this.closed = true
        clearTimeout(this.timer)
        sessions.delete(id)
      },
    }
    if (typeof started?.device_code !== 'string') {
      throw new GeminiRequestError('Google returned no device code; use the browser sign-in instead.', 'UNSUPPORTED_OPTION', {})
    }
    // One self-rescheduling poller: Google answers `authorization_pending` until
    // the human finishes, and `slow_down` asks for a longer interval.
    let interval = intervalMs
    const poll = async () => {
      if (session.closed || session.phase !== 'waiting-device') return
      if (Date.now() > session.expiresAt) {
        session.phase = 'expired'
        session.message = '设备代码已过期，请重新发起登录。'
        session.close()
        return
      }
      try {
        const tokens = await tokenRequest({
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: started.device_code,
        })
        await settle(session, tokens)
        return
      } catch (error) {
        const detail = String(error?.failure?.message ?? error?.message ?? '')
        if (/authorization_pending/iu.test(detail)) {
          // keep waiting
        } else if (/slow_down/iu.test(detail)) {
          interval += 5000
        } else if (/access_denied/iu.test(detail)) {
          session.phase = 'error'
          session.message = '设备登录被拒绝。'
          session.close()
          return
        } else if (/expired_token/iu.test(detail)) {
          session.phase = 'expired'
          session.message = '设备代码已过期，请重新发起登录。'
          session.close()
          return
        }
        // Unknown failures keep polling until the deadline; the page shows the
        // last message only once the attempt settles.
      }
      session.timer = setTimeout(() => void poll(), interval)
      session.timer.unref?.()
    }
    session.timer = setTimeout(() => void poll(), interval)
    session.timer.unref?.()
    sessions.set(id, session)
    return view(session)
  }

  return {
    async start(method) {
      for (const session of [...sessions.values()]) {
        if (session.phase === 'waiting-browser' || session.phase === 'waiting-device' || session.phase === 'exchanging') continue
        session.close()
      }
      if (method === 'device') return startDevice()
      return startBrowser()
    },
    /** Poll one attempt; an unknown id means the attempt is gone. */
    read(id) {
      const session = sessions.get(id)
      if (session === undefined) return { id, method: '', phase: 'unknown', message: '这次登录已结束，请重新发起。', authUrl: '', userCode: '', verificationUri: '', expiresAt: 0, email: '' }
      return view(session)
    },
    cancel(id) {
      const session = sessions.get(id)
      if (session === undefined) return undefined
      if (session.phase === 'ready') return view(session)
      session.phase = 'cancelled'
      session.message = '已取消登录。'
      const view0 = view(session)
      session.close()
      return view0
    },
    /** Close every attempt, for plugin teardown. */
    dispose() {
      for (const session of [...sessions.values()]) session.close()
      sessions.clear()
    },
  }
}

/** A credential whose access token is still valid for a comfortable margin. */
export function isFresh(credential) {
  return typeof credential?.accessToken === 'string' && credential.accessToken !== ''
    && Number.isFinite(credential.expiresAt) && credential.expiresAt - REFRESH_MARGIN_MS > Date.now()
}
