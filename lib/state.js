/**
 * The plugin's one persisted document: sign-in markers and display preferences.
 *
 * OAuth tokens and API keys live in this file, which is created with owner-only
 * permissions where the platform supports it. It never leaves the host process:
 * the browser only ever receives the account summary, never a secret.
 *
 * @module dsh-gemini-guard/state
 */

import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { RESUME_CAPS_MS } from './resume.js'
import { normalizeEgressRecord } from './egress.js'
import { stateDirectory, stateFile } from './paths.js'

/** Display modes for the quota card. */
export const QUOTA_DISPLAYS = ['percent', 'bar', 'detailed']
/** Reminder thresholds, as a remaining percentage; `0` disables the reminder. */
export const QUOTA_WARN_LEVELS = [0, 20, 50]

const VERSION = 2

function defaults() {
  return {
    version: VERSION,
    mode: null,
    oauth: null,
    apiKey: null,
    preferences: {
      quotaDisplay: 'percent',
      quotaWarnAt: 20,
      // Waiting for a quota window to reopen is on by default for ten minutes:
      // it is the one recovery that must not need the human to re-send a turn.
      resumeCapMs: 10 * 60 * 1000,
      // The egress guard is on by default; it only ever delays sensitive actions.
      egressGuard: 'on',
      probeUrl: '',
      pinnedIp: '',
      minIntervalMs: 3000,
    },
    defaultModel: '',
    quota: null,
    ledger: { samples: [], requests: 0, lastUsed: null, updatedAt: 0 },
    relay: { at: 0, model: '' },
    egress: normalizeEgressRecord(undefined),
    // Discovered model catalog. `source` says whether it came from the account
    // backend or an API key listing; an empty list is the normal pre-login state.
    catalog: { source: 'none', at: 0, models: [] },
  }
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

/** Coerce one loaded document into the current shape, dropping unknown fields. */
function normalize(raw) {
  const base = defaults()
  if (typeof raw !== 'object' || raw === null) return base
  const oauth = raw.oauth
  const preferences = typeof raw.preferences === 'object' && raw.preferences !== null ? raw.preferences : {}
  const quota = raw.quota
  const ledger = typeof raw.ledger === 'object' && raw.ledger !== null ? raw.ledger : {}
  const relay = typeof raw.relay === 'object' && raw.relay !== null ? raw.relay : {}
  const egress = typeof raw.egress === 'object' && raw.egress !== null ? raw.egress : {}
  const catalog = typeof raw.catalog === 'object' && raw.catalog !== null ? raw.catalog : {}
  return {
    version: VERSION,
    mode: raw.mode === 'oauth' || raw.mode === 'api-key' ? raw.mode : null,
    oauth: typeof oauth === 'object' && oauth !== null && typeof oauth.refreshToken === 'string'
      ? {
          refreshToken: text(oauth.refreshToken),
          accessToken: text(oauth.accessToken),
          expiresAt: Number.isFinite(oauth.expiresAt) ? oauth.expiresAt : 0,
          email: text(oauth.email),
          projectId: text(oauth.projectId),
          tierId: text(oauth.tierId),
          tierName: text(oauth.tierName),
          ineligible: text(oauth.ineligible),
        }
      : null,
    apiKey: typeof raw.apiKey === 'string' && raw.apiKey.length > 0 ? raw.apiKey : null,
    preferences: {
      quotaDisplay: QUOTA_DISPLAYS.includes(preferences.quotaDisplay) ? preferences.quotaDisplay : base.preferences.quotaDisplay,
      quotaWarnAt: QUOTA_WARN_LEVELS.includes(preferences.quotaWarnAt) ? preferences.quotaWarnAt : base.preferences.quotaWarnAt,
      resumeCapMs: RESUME_CAPS_MS.includes(preferences.resumeCapMs) ? preferences.resumeCapMs : base.preferences.resumeCapMs,
      egressGuard: preferences.egressGuard === 'off' ? 'off' : 'on',
      probeUrl: typeof preferences.probeUrl === 'string' ? preferences.probeUrl.trim().slice(0, 400) : '',
      pinnedIp: typeof preferences.pinnedIp === 'string' ? preferences.pinnedIp.trim().slice(0, 64) : '',
      minIntervalMs: Number.isFinite(preferences.minIntervalMs)
        ? Math.max(0, Math.min(60_000, preferences.minIntervalMs))
        : base.preferences.minIntervalMs,
    },
    defaultModel: text(raw.defaultModel),
    quota: typeof quota === 'object' && quota !== null && Array.isArray(quota.buckets) && Number.isFinite(quota.at)
      ? { at: quota.at, buckets: quota.buckets }
      : null,
    ledger: {
      samples: Array.isArray(ledger.samples) ? ledger.samples.filter(value => typeof value === 'number' && value > 0 && value <= 1).slice(-50) : [],
      requests: Number.isSafeInteger(ledger.requests) && ledger.requests >= 0 ? ledger.requests : 0,
      lastUsed: typeof ledger.lastUsed === 'number' && ledger.lastUsed > 0 && ledger.lastUsed <= 1 ? ledger.lastUsed : null,
      updatedAt: Number.isFinite(ledger.updatedAt) ? ledger.updatedAt : 0,
    },
    relay: {
      at: Number.isFinite(relay.at) ? relay.at : 0,
      model: text(relay.model),
    },
    // Legacy records held one address and inflated drift counts by alternating
    // between IPv4/IPv6 probe answers. normalizeEgressRecord splits the families
    // and resets the bogus drift count to a fresh, honest stability clock.
    egress: normalizeEgressRecord(egress),
    catalog: {
      source: ['account', 'apikey'].includes(catalog.source) ? catalog.source : 'none',
      at: Number.isFinite(catalog.at) ? catalog.at : 0,
      models: Array.isArray(catalog.models)
        ? catalog.models
            .filter(entry => typeof entry?.id === 'string' && entry.id !== '')
            .slice(0, 500)
            .map(entry => ({
              id: entry.id,
              name: text(entry.name, entry.id),
              description: text(entry.description),
              ...(Number.isFinite(entry.contextWindow) && entry.contextWindow > 0 ? { contextWindow: entry.contextWindow } : {}),
              ...(Number.isFinite(entry.maxOutputTokens) && entry.maxOutputTokens > 0 ? { maxOutputTokens: entry.maxOutputTokens } : {}),
            }))
        : [],
    },
  }
}

/** Read the document, or a fresh default when it is absent or unreadable. */
export async function loadState() {
  try {
    const raw = JSON.parse(await readFile(stateFile(), 'utf8'))
    return normalize(raw)
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return defaults()
    throw error
  }
}

/** Write the document atomically, replacing it only once the new bytes are on disk. */
export async function saveState(state) {
  const next = normalize(state)
  await mkdir(stateDirectory(), { recursive: true })
  const target = stateFile()
  const temporary = `${target}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, target)
  try {
    await chmod(target, 0o600)
  } catch {
    /* Windows has no POSIX mode bits; the profile directory is already user-only. */
  }
  return next
}

/**
 * A caller-owned view of the document with serialized writes, so two concurrent
 * RPC calls cannot interleave a read-modify-write.
 * @returns read/save helpers bound to one queue.
 */
export function createStateStore() {
  let queue = Promise.resolve()
  const store = {
    /** Current document; awaits any write already queued. */
    read() {
      return queue.then(() => loadState())
    },
    /**
     * Apply one mutation and persist the result.
     * @param mutate - receives a copy of the current document, returns the next one.
     */
    update(mutate) {
      const run = queue.then(async () => {
        const current = await loadState()
        const next = await mutate(structuredClone(current))
        return saveState(next)
      })
      // Keep the queue alive even when this write rejects: the next writer must
      // still run, and its caller sees its own error.
      queue = run.then(() => undefined, () => undefined)
      return run
    },
  }
  return store
}
