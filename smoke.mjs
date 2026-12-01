/**
 * Render smoke test for the client bundle.
 *
 * The client is a single hand-written module with no build step, so a removed
 * identifier or a stale prop name only surfaces when the page renders — as a
 * blank settings section, which is exactly the failure this catches. It stubs
 * React and the slot plumbing, then recursively invokes every component the
 * section returns, for both tabs and for several status shapes.
 */

import assert from 'node:assert/strict'

/** Minimal React: enough for createElement/useState/useEffect/useCallback. */
function createReactStub(options = {}) {
  let call = 0
  return {
    createElement(type, props, ...children) {
      const merged = { ...(props ?? {}) }
      if (children.length > 0) merged.children = children.length === 1 ? children[0] : children
      return { type, props: merged }
    },
    useState(initial) {
      const index = call
      call += 1
      // The section's hook order is stable, so tests override specific slots:
      // 0 is the tab, 1 is the loaded status.
      if (options.overrides !== undefined && index in options.overrides) {
        return [options.overrides[index], () => {}]
      }
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {},
    useCallback(fn) { return fn },
    useRef() { return { current: null } },
    Fragment: 'Fragment',
  }
}

/** Walk the element tree, invoking function components as React would. */
function renderTree(node, depth = 0) {
  assert.ok(depth < 40, 'render recursion is too deep')
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') return
  if (Array.isArray(node)) { for (const child of node) renderTree(child, depth + 1); return }
  if (typeof node.type === 'function') {
    renderTree(node.type({ ...node.props }), depth + 1)
    return
  }
  const children = node.props?.children
  if (children !== undefined) renderTree(children, depth + 1)
}

/** Run one case: a fresh React stub and slot registry over the same factory. */
function runCase(factory, options) {
  const sections = []
  const React = createReactStub(options)
  const t = (key) => (typeof key === 'string' ? key : '')
  const ctx = {
    effect: () => {},
    on: () => {},
    get: (name) => (name === 'connection' ? { rpc: { call: async () => ({ ok: true, value: {} }) } } : undefined),
    locale: { register: () => {}, bind: () => t },
    slots: {
      inject: (_name, fn) => fn(),
      register: (entry, component) => { sections.push({ entry, component }); return () => {} },
    },
  }
  const module = factory((name) => {
    if (name === 'react') return React
    if (name === 'react/jsx-runtime') return { jsx: React.createElement, jsxs: React.createElement }
    throw new Error(`unexpected require: ${name}`)
  })
  module.apply(ctx)
  return sections
}

const fakeDocument = {
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  head: { append() {} },
}
globalThis.document = fakeDocument

let factory
globalThis.window = {
  __ModuleLoader__: {
    load({ factory: loaded }) { factory = loaded },
  },
}
await import(new URL('./client.js', import.meta.url).href)
assert.equal(typeof factory, 'function', 'the client module did not register a factory')

const statusShapes = [
  undefined,
  {
    version: 'test', defaultModel: '', preferences: {}, account: {},
    quota: { available: false, reason: '', buckets: [] },
    egress: { phase: 'offline', ip: '203.0.113.9', loc: 'JP', remainingMs: 0, stableForMs: 0, measuredAgoMs: 5000, failures: 1, lastError: 'boom' },
    risk: { tripped: true, remainingMs: 60_000, reason: 'verify', recent: [{ kind: 'verify', status: 403, at: Date.now(), url: 'https://accounts.google.com/x' }] },
    catalog: { source: 'account', at: Date.now() }, runway: null, relay: { at: 0 },
  },
  {
    version: 'test', defaultModel: 'm1',
    preferences: { egressGuard: 'off', pinnedIp: '1.2.3.4', resumeCapMs: 600_000 },
    account: { signedIn: true, email: 'a@b.c', tierName: 'Pro', apiKeySet: true },
    quota: { available: true, buckets: [{ modelId: 'm1', remainingFraction: 0.12, resetTime: new Date().toISOString() }] },
    egress: { phase: 'stable', ip: '1.2.3.4', loc: 'US', remainingMs: 0, stableForMs: 600_000, measuredAgoMs: 30_000 },
    risk: { tripped: false, recent: [] },
    catalog: { source: 'apikey', at: Date.now() },
    runway: { requests: 3, average: 0.1 }, relay: { at: Date.now(), model: 'm1' },
  },
]

let renders = 0
for (const tab of ['start', 'models']) {
  for (const status of statusShapes) {
    const sections = runCase(factory, { overrides: { 0: tab, 1: status } })
    const section = sections.find(item => item.component !== undefined)
    assert.ok(section !== undefined, `the settings section was not registered (tab ${tab})`)
    renderTree(section.component({ rpc: async () => ({}) }))
    renders += 1
  }
}
console.log(`client smoke ok (${renders} renders: both tabs × ${statusShapes.length} statuses)`)
