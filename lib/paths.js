/**
 * Where this plugin keeps its own state.
 *
 * The plugin owns one small JSON document (account markers and preferences)
 * beside the harness state directory, so nothing here touches the profile's
 * `cordis.patch.yml` or DSH's own settings document.
 *
 * @module dsh-gemini-guard/paths
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

/** The harness home directory: `DSH_HOME` when set, else `~/.dsh`. */
export function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv
  return join(homedir(), '.dsh')
}

/** Directory holding this plugin's state document. */
export function stateDirectory() {
  return join(dshHome(), 'state', 'gemini-guard')
}

/** Absolute path of the state document. */
export function stateFile() {
  return join(stateDirectory(), 'state.json')
}
