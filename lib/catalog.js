/**
 * The Gemini model catalog this plugin advertises.
 *
 * There is deliberately **no built-in list**. Google's catalog moves faster than
 * any hard-coded table, and a guessed entry is worse than no entry: the menu would
 * offer a model the account may not hold, and the failure would only surface after
 * a turn had started. So the catalog is exactly what was discovered:
 *
 * - the account's own catalog, read from the backend after sign-in;
 * - the API key's `/models` listing, when that is the access path;
 * - nothing at all before either exists, which is why the model menu stays empty
 *   until the account is connected.
 *
 * A request for an id the catalog never described still resolves to conservative
 * defaults, so an advanced user can type an id by hand without the plugin guessing
 * capability facts.
 *
 * @module dsh-gemini-guard/catalog
 */

const DEFAULT_CONTEXT = 1048576
const DEFAULT_MAX_OUTPUT = 65536

/** Effort ids this plugin exposes, least to most thinking. */
export const EFFORTS = Object.freeze([
  { id: 'low', name: '低', budget: 1024, level: 'low' },
  { id: 'medium', name: '中', budget: 8192, level: 'high' },
  { id: 'high', name: '高', budget: 24576, level: 'high' },
])

/** Suffix a catalog uses when it bakes the thinking intensity into the id. */
const BAKED_LEVEL = /[-_](high|medium|low)$/iu

/** Ids the backend lists for its own completions/embeddings, not for chat. */
const INTERNAL_ID = /^(chat[_-]|tab[_-]|aqa[_-]|embedding|text-embedding|imagen|veo|gemma)/iu

/**
 * Whether an id is an internal entry that must not appear in the model menu.
 * @param id - candidate model id
 */
export function isInternalModelId(id) {
  return typeof id === 'string' && INTERNAL_ID.test(id)
}

/**
 * Whether the id already names its thinking intensity (`...-high`).
 * Such a model must not also receive a thinking config, which would either be
 * ignored or rejected.
 * @param id - model id
 */
export function isBakedLevel(id) {
  return typeof id === 'string' && BAKED_LEVEL.test(id)
}

/**
 * Look one model up in the discovered catalog.
 * @param id - model id
 * @param discovered - entries learned from the account or an API key
 */
export function resolveCatalogModel(id, discovered = []) {
  const found = discovered.find(entry => entry.id === id)
  if (found !== undefined) return normalize(found)
  return normalize({ id, name: id })
}

function normalize(entry) {
  const id = String(entry.id)
  const baked = isBakedLevel(id)
  // A baked level wins over any inference: the id already selects the intensity.
  const reasoning = baked
    ? ''
    : (typeof entry.reasoning === 'string'
        ? entry.reasoning
        : (/pro|thinking/iu.test(id) ? 'budget' : ''))
  return {
    id,
    name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : id,
    description: typeof entry.description === 'string' ? entry.description : '',
    contextWindow: Number.isFinite(entry.contextWindow) && entry.contextWindow > 0 ? entry.contextWindow : DEFAULT_CONTEXT,
    maxOutputTokens: Number.isFinite(entry.maxOutputTokens) && entry.maxOutputTokens > 0 ? entry.maxOutputTokens : DEFAULT_MAX_OUTPUT,
    reasoning,
  }
}

/**
 * The advertised entries: exactly what was discovered, filtered.
 *
 * An empty result is meaningful and expected before the account is connected —
 * the model menu then offers nothing from this route rather than a guess.
 * @param discovered - entries from the account backend or an API key
 */
export function advertisedModels(discovered = []) {
  const seen = new Set()
  const out = []
  for (const entry of discovered) {
    if (seen.has(entry.id) || isInternalModelId(entry.id)) continue
    seen.add(entry.id)
    out.push(normalize(entry))
  }
  return out
}
