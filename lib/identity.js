/**
 * One client identity, used everywhere a request or a handshake names itself.
 *
 * A risk system compares what a client *claims* to be across calls: the
 * user-agent on the request, the `x-goog-api-client` version, and the
 * `pluginType`/`pluginVersion` sent during account setup. When those disagree —
 * or drift between releases — the mismatch is itself a signal. So the values live
 * here and nowhere else, and the self-test asserts this version equals
 * `package.json`.
 *
 * @module dsh-gemini-guard/identity
 */

/** This plugin's version; kept equal to package.json by the self-test. */
export const PLUGIN_VERSION = '0.2.5'

/** Desktop-client family the backend expects; not a claim about the official CLI. */
const CLIENT_FAMILY = 'GeminiCLI'

/** The user-agent every request carries. Stable across a session by design. */
export const CLIENT_USER_AGENT = `${CLIENT_FAMILY}/${PLUGIN_VERSION} (dsh-gemini-guard)`

/** The `x-goog-api-client` header value, derived from the running Node major. */
export function apiClientHeader() {
  const major = process.versions.node.split('.')[0] ?? '22'
  return `gl-node/${major}`
}

/**
 * Metadata sent with account setup, so it agrees with the request headers.
 *
 * These are protobuf-JSON enums, not free-form strings: the backend rejects any
 * value outside its allowlist with `400 INVALID_ARGUMENT` naming the field. The
 * official CLI sends exactly `ideType: IDE_UNSPECIFIED`,
 * `platform: PLATFORM_UNSPECIFIED` and `pluginType: GEMINI`; an earlier release
 * of this plugin sent `pluginType: GEMINI_CLI`, which is not a member of the
 * enum, so every quota read failed before it reached the account.
 */
export const PLUGIN_METADATA = Object.freeze({
  ideType: 'IDE_UNSPECIFIED',
  platform: 'PLATFORM_UNSPECIFIED',
  pluginType: 'GEMINI',
  pluginVersion: PLUGIN_VERSION,
})
