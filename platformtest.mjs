/**
 * Cross-platform assumptions.
 *
 * `selftest.mjs` proves the logic; this file proves the filesystem behaviour the
 * plugin depends on, on whichever OS happens to run it. Each check targets
 * something that genuinely differs between Windows, macOS and Linux:
 *
 *   - a state path containing non-ASCII characters and a space
 *   - replacing an existing file through `rename` (Windows refuses this in some
 *     cases where POSIX silently succeeds)
 *   - POSIX permission bits, which Windows does not have at all
 *   - UTF-8 round-tripping of account data
 *   - JSON files written with CRLF line endings
 *
 * Run: `node platformtest.mjs`
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'

const report = []
const check = (name, fn) => {
  report.push({ name, fn })
}

/** A scratch harness home that exists for one check only. */
async function withHome(prefix, run) {
  const parent = await mkdtemp(join(tmpdir(), 'gem-platform-'))
  const home = join(parent, prefix)
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    return await run(home)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(parent, { recursive: true, force: true })
  }
}

const platform = `${process.platform}/${process.arch}`

/* ------------------------------------------------------- path construction */

check('state path stays inside DSH_HOME, with the OS separator', async () => {
  const { stateDirectory, stateFile } = await import('./lib/paths.js')
  await withHome('plain', async (home) => {
    assert.equal(stateDirectory(), join(home, 'state', 'gemini-guard'))
    assert.equal(stateFile(), join(stateDirectory(), 'state.json'))
    assert.ok(isAbsolute(stateFile()), 'state file path must be absolute')
    // A hardcoded separator would show up here on Windows.
    assert.ok(stateFile().includes(sep), 'path must use the platform separator')
    assert.ok(!/[\\/]{2}/u.test(stateFile().replace(/^[A-Za-z]:\\/u, '')), 'no doubled separators')
  })
})

check('no DSH_HOME falls back to a path under the home directory', async () => {
  const { dshHome } = await import('./lib/paths.js')
  const previous = process.env.DSH_HOME
  delete process.env.DSH_HOME
  try {
    assert.equal(dshHome(), join(homedir(), '.dsh'))
  } finally {
    if (previous !== undefined) process.env.DSH_HOME = previous
  }
})

/* ------------------------------------------------- non-ASCII and spaces */

check('a state directory with non-ASCII characters and a space round-trips', async () => {
  const { loadState, saveState } = await import('./lib/state.js')
  const { stateFile } = await import('./lib/paths.js')
  await withHome('测试 目录-ü', async () => {
    await saveState({ mode: 'oauth', oauth: { email: '测试@example.com', refreshToken: 'r' } })
    const back = await loadState()
    assert.equal(back.mode, 'oauth')
    assert.equal(back.oauth.email, '测试@example.com', 'UTF-8 must survive the write')
    const onDisk = await readFile(stateFile(), 'utf8')
    assert.ok(onDisk.includes('测试@example.com'), 'the file itself must be UTF-8, not escaped')
  })
})

/* ------------------------------------------ replacing an existing file */

check('saving twice replaces the previous file and leaves no temporary behind', async () => {
  const { loadState, saveState } = await import('./lib/state.js')
  const { stateDirectory } = await import('./lib/paths.js')
  await withHome('replace', async () => {
    await saveState({ mode: 'api-key', apiKey: 'first' })
    // The second write is the one that has to rename over an existing file.
    await saveState({ mode: 'api-key', apiKey: 'second' })
    assert.equal((await loadState()).apiKey, 'second')
    const entries = await readdir(stateDirectory())
    const leftovers = entries.filter(name => name.endsWith('.tmp'))
    assert.deepEqual(leftovers, [], `temporary files left behind: ${leftovers.join(', ')}`)
  })
})

check('a write still succeeds when the previous file is unreadable JSON', async () => {
  const { loadState, saveState } = await import('./lib/state.js')
  const { stateFile, stateDirectory } = await import('./lib/paths.js')
  await withHome('corrupt', async () => {
    await saveState({ mode: null })
    await writeFile(stateFile(), '{ not json', 'utf8')
    assert.equal((await loadState()).mode, null, 'a corrupt file must fall back to defaults')
    await saveState({ mode: 'oauth' })
    assert.equal((await loadState()).mode, 'oauth', 'and must be recoverable by writing again')
    const entries = await readdir(stateDirectory())
    assert.deepEqual(entries.filter(name => name.endsWith('.tmp')), [])
  })
})

/* ---------------------------------------------------------- permissions */

check('the state file is user-only where the platform has permission bits', async () => {
  const { saveState } = await import('./lib/state.js')
  const { stateFile } = await import('./lib/paths.js')
  const { stat } = await import('node:fs/promises')
  await withHome('mode', async () => {
    await saveState({ mode: null })
    const info = await stat(stateFile())
    if (process.platform === 'win32') {
      // Windows has no POSIX mode bits; the write must simply not fail.
      assert.ok(info.isFile(), 'the file must exist on Windows too')
      return
    }
    assert.equal(info.mode & 0o777, 0o600, `expected 0600, got ${(info.mode & 0o777).toString(8)}`)
  })
})

/* ------------------------------------------------------- CRLF tolerance */

check('a state file written with CRLF line endings still loads', async () => {
  const { loadState } = await import('./lib/state.js')
  const { stateFile, stateDirectory } = await import('./lib/paths.js')
  const { mkdir } = await import('node:fs/promises')
  await withHome('crlf', async () => {
    await mkdir(stateDirectory(), { recursive: true })
    const body = JSON.stringify({ mode: 'oauth', oauth: { refreshToken: 'r', email: 'crlf@example.com' } }, null, 2)
    await writeFile(stateFile(), `${body.replace(/\n/gu, '\r\n')}\r\n`, 'utf8')
    const back = await loadState()
    assert.equal(back.mode, 'oauth')
    assert.equal(back.oauth.email, 'crlf@example.com')
  })
})

/* -------------------------------------------------------------- running */

let failed = 0
for (const { name, fn } of report) {
  try {
    await fn()
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error instanceof Error ? error.message : String(error)}`)
  }
}

console.log('')
if (failed > 0) {
  console.log(`platform test failed: ${failed} of ${report.length} checks (${platform})`)
  process.exit(1)
}
console.log(`platform ok (${report.length} checks on ${platform}, node ${process.versions.node})`)
