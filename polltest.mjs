/**
 * The status poll: does it actually refresh, and does it stay out of the way?
 *
 * `smoke.mjs` renders the section once, so it cannot observe an interval — which
 * is exactly how the "every reading goes stale until you reload" bug survived.
 * This drives fake timers instead and asserts the behaviour the fix produces.
 *
 * Note the indirection: the registered `Section` closes over its own `rpc`, so
 * calls are intercepted at `connection.rpc.call`, the same seam the real page
 * uses.
 */

import assert from 'node:assert/strict'

/* --------------------------------------------------------- React stub */

let hookCursor = 0
let hookStates = []
let effects = []

function createReact() {
  return {
    createElement(type, props, ...children) {
      const merged = { ...(props ?? {}) }
      if (children.length > 0) merged.children = children.length === 1 ? children[0] : children
      return { type, props: merged }
    },
    useState(initial) {
      const index = hookCursor++
      if (!(index in hookStates)) hookStates[index] = typeof initial === 'function' ? initial() : initial
      const set = (value) => { hookStates[index] = typeof value === 'function' ? value(hookStates[index]) : value }
      return [hookStates[index], set]
    },
    useEffect(fn, deps) { effects.push({ fn, deps }) },
    useCallback(fn) { return fn },
    useRef(initial) { return { current: initial } },
    Fragment: 'Fragment',
  }
}

/* ------------------------------------------- load the bundle like the page does */

let factory
globalThis.window = { __ModuleLoader__: { load({ factory: loaded }) { factory = loaded } } }
globalThis.document = {
  visibilityState: 'visible',
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  head: { append() {} },
  addEventListener() {},
  removeEventListener() {},
}
await import(new URL('./client.js', import.meta.url).href)
assert.equal(typeof factory, 'function', 'client.js did not register a factory')

// Every RPC the page makes lands here, shaped like the host envelope.
const calls = []
let reply = (endpoint) => ({ ok: true, value: {} })

const sections = []
{
  const React = createReact()
  const t = (key) => (typeof key === 'string' ? key : '')
  factory((name) => {
    if (name === 'react') return React
    if (name === 'react/jsx-runtime') return { jsx: React.createElement, jsxs: React.createElement }
    throw new Error(`unexpected require: ${name}`)
  }).apply({
    effect: () => {},
    on: () => {},
    get: (name) => (name === 'connection'
      ? {
          rpc: {
            async call(_channel, endpoint, payload) {
              const name = String(endpoint).replace(/^gemini-guard\//u, '')
              calls.push({ name, payload })
              return reply(name)
            },
          },
        }
      : undefined),
    locale: { register: () => {}, bind: () => t },
    slots: { inject: (_name, fn) => fn(), register: (entry, component) => { sections.push({ entry, component }) } },
  })
}
assert.ok(sections.length >= 1, 'the module must register a settings section')

/**
 * Render the section, optionally seeding hook slots, and return its effects.
 *
 * Hook order: 0 tab, 1 status, 2 models, 3 catalog, 4 busy, 5 error, 6 login,
 * 7 probe, 8 apiKeyDraft, 9 pinDraft.
 *
 * `rerender()` is the same render but keeps hook state, like React does on a
 * state update inside one mount; `render()` always starts a fresh mount, like
 * reopening the page.
 */
function render(seed = {}) {
  hookStates = []
  return rerender(seed)
}

function rerender(seed = {}) {
  const t = (key) => (typeof key === 'string' ? key : '')
  hookCursor = 0
  for (const [index, value] of Object.entries(seed)) hookStates[Number(index)] = value
  effects = []
  // The registered slot is a thin wrapper: calling it yields the element for the
  // real component, and only rendering that element runs the hooks.
  const wrapper = sections[0].component({ t })
  const tree = wrapper.type(wrapper.props)
  return { tree, effects: [...effects] }
}

function runEffects(list) {
  for (const { fn } of list) fn()
}

/** Let the async work the effects started settle. */
const settle = () => new Promise(resolve => setImmediate(resolve))

/* ------------------------------------------------------------ fake timers */

const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
let intervals = []
globalThis.setInterval = (fn, ms) => { intervals.push({ fn, ms }); return intervals.length }
globalThis.clearInterval = () => {}

const statusCalls = () => calls.filter(entry => entry.name === 'status').length

reply = (endpoint) => {
  if (endpoint === 'status') return { ok: true, value: { mode: null, preferences: {}, egress: { phase: 'stable', ip: '1.2.3.4' } } }
  if (endpoint === 'models') return { ok: true, value: { models: [], source: 'none', at: 0 } }
  return { ok: true, value: {} }
}

/* --------------------------------------------------------------- the checks */

// 1. Mount reads the status once and schedules a poll.
intervals = []
calls.length = 0
const first = render()
assert.ok(first.tree, 'the section must render')
runEffects(first.effects)
await settle()
assert.equal(statusCalls(), 1, 'mount reads the status exactly once')

const poll = intervals.find(entry => entry.ms === 15_000)
assert.ok(poll, `expected a 15000ms poll, got: ${intervals.map(i => i.ms).join(', ') || 'none'}`)
console.log('ok   mount reads once and schedules a 15s poll')

// 2. A tick refreshes the status.
const before = statusCalls()
await poll.fn()
await settle()
assert.equal(statusCalls() - before, 1, 'a tick refreshes the status once')
console.log('ok   one tick refreshes the status once')

// 3. A hidden tab does not poll.
globalThis.document.visibilityState = 'hidden'
const hiddenBefore = statusCalls()
await poll.fn()
await settle()
assert.equal(statusCalls(), hiddenBefore, 'a hidden tab must not refresh')
console.log('ok   a hidden tab does not poll')

// 4. A visible tab refreshes again.
globalThis.document.visibilityState = 'visible'
const backBefore = statusCalls()
await poll.fn()
await settle()
assert.equal(statusCalls() - backBefore, 1, 'a visible tab refreshes again')
console.log('ok   returning to a visible tab refreshes again')

// 5. A failing refresh is swallowed: the poll must survive a dead network.
intervals = []
reply = () => ({ ok: false, error: { message: 'offline' } })
const second = render()
runEffects(second.effects)
await settle()
const failingPoll = intervals.find(entry => entry.ms === 15_000)
assert.ok(failingPoll, 'the failing mount still schedules a poll')
await failingPoll.fn()
await settle()
console.log('ok   a failing tick is swallowed, not surfaced as an error')

// 6. No status poll while a sign-in is in flight, so the two never race.
reply = () => ({ ok: true, value: {} })
intervals = []
const signingIn = render({ 6: { id: 'login-1', phase: 'waiting-browser' } })
runEffects(signingIn.effects)
await settle()
assert.equal(
  intervals.find(entry => entry.ms === 15_000),
  undefined,
  'no status poll may run while a sign-in is pending',
)
console.log('ok   no status poll while a sign-in is pending')

// 7. No status poll while an action is in flight.
intervals = []
const busyMount = render({ 4: 'login' })
runEffects(busyMount.effects)
await settle()
assert.equal(
  intervals.find(entry => entry.ms === 15_000),
  undefined,
  'no status poll may run while an action is busy',
)
console.log('ok   no status poll while an action is busy')

// 8. The pin draft refills from the stored preference when empty.
//    A remount used to wipe it, so a pin that was still in force showed an empty
//    input — the "the pin never sticks" report. Within one mount the refill runs
//    when `status` arrives and the `[storedPin]` effect re-fires, which here is
//    mount, settle, then `rerender` (state kept, like a real state update).
reply = () => ({
  ok: true,
  value: { mode: null, preferences: { pinnedIp: '203.0.113.9' }, egress: { phase: 'stable', ip: '203.0.113.9' } },
})
render({ 9: '' })
runEffects(effects)
await settle()
rerender()
runEffects(effects)
await settle()
assert.equal(hookStates[9], '203.0.113.9', 'an empty pin draft must refill from the stored pin')
console.log('ok   an empty pin draft refills from the stored pin')

// 9. The refill never overwrites typing: a non-empty draft stays as typed.
hookStates = []
render({ 9: '198.51.100.7' })
runEffects(effects)
await settle()
rerender()
runEffects(effects)
await settle()
assert.equal(hookStates[9], '198.51.100.7', 'the refill must not overwrite a draft being typed')
console.log('ok   the refill never overwrites a draft being typed')

// 10. No refill when the server has no pin (e.g. after a clear).
hookStates = []
reply = () => ({ ok: true, value: { mode: null, preferences: { pinnedIp: '' }, egress: { phase: 'stable', ip: '' } } })
render({ 9: '' })
runEffects(effects)
await settle()
rerender()
runEffects(effects)
await settle()
assert.equal(hookStates[9], '', 'no phantom refill after the pin is cleared')
console.log('ok   no phantom refill after the pin is cleared')

globalThis.setInterval = realSetInterval
globalThis.clearInterval = realClearInterval

console.log('')
console.log('status poll ok (10 checks)')
