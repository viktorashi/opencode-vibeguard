import test from "node:test"
import assert from "node:assert/strict"
import { createDisplayPreprocessor } from "../src/display.js"

const token = "__VG_" + "API_KEY_123456789abc__"
const flush = () => new Promise((resolve) => setImmediate(resolve))
function signal(initial) {
  let value = initial
  return [() => value, (fn) => { value = fn(value) }]
}
function harness(options = {}) {
  const calls = []
  let place = { directory: "/one" }
  let version = 0
  const display = createDisplayPreprocessor({
    signal: (initial) => {
      const [get, set] = signal(initial)
      return [get, (fn) => { set(fn); version++ }]
    },
    location: () => place,
    call: (input, options) => new Promise((resolve, reject) => calls.push({ input, options, resolve, reject })),
    ...options,
  })
  return { ...display, calls, setPlace: (value) => { place = value }, version: () => version }
}

test("display waits for RPC and updates only the exact session, location and text", async () => {
  const h = harness()
  const text = `before ${token}`
  assert.equal(h.preprocess(text, { sessionID: "a" }), undefined)
  assert.equal(h.preprocess(text, { sessionID: "a" }), undefined)
  await flush()
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].input, { sessionID: "a", text })
  assert.equal(h.preprocess(`${text} later`, { sessionID: "a", streaming: true }), undefined)
  assert.equal(h.preprocess(text, { sessionID: "b" }), undefined)
  await flush()
  h.calls[1].resolve("later result")
  await flush()
  h.calls[0].resolve("before restored")
  await flush()
  assert.equal(h.version(), 2)
  assert.equal(h.preprocess(text, { sessionID: "a" }), "before restored")
  assert.equal(h.preprocess(`${text} later`, { sessionID: "a" }), "later result")
  assert.equal(h.preprocess(text, { sessionID: "b" }), undefined)
  h.calls[2].resolve(text)
  await flush()
  assert.equal(h.preprocess(text, { sessionID: "b" }), text)
  h.setPlace({ directory: "/two" })
  assert.equal(h.preprocess(text, { sessionID: "a" }), undefined)
  await flush()
  assert.deepEqual(h.calls[3].options.location, { directory: "/two" })
  h.dispose()
})

test("partial placeholders and absent sessions do not call RPC", async () => {
  const h = harness()
  assert.equal(h.preprocess(token.slice(0, -2), { sessionID: "a", streaming: true }), undefined)
  assert.equal(h.preprocess(token, {}), undefined)
  assert.equal(h.preprocess(token, { sessionID: "" }), undefined)
  await flush()
  assert.equal(h.calls.length, 0)
  h.preprocess(token, { sessionID: "a", streaming: true })
  await flush()
  assert.equal(h.calls.length, 1)
  h.dispose()
})

test("eviction, expiry, failures and disposal reject stale completions", async () => {
  const h = harness({ maxEntries: 1, ttlMs: 20 })
  h.preprocess(token, { sessionID: "a" })
  await flush()
  h.preprocess(`${token}!`, { sessionID: "a" })
  await flush()
  assert.equal(h.calls[0].options.signal.aborted, true)
  h.calls[0].resolve("stale")
  await flush()
  assert.equal(h.version(), 0)
  h.calls[1].reject(new Error("do not log"))
  await flush()
  h.preprocess(token, { sessionID: "a" })
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 35))
  assert.equal(h.calls[2].options.signal.aborted, true)
  h.calls[2].resolve("expired")
  await flush()
  assert.equal(h.version(), 0)
  h.preprocess(token, { sessionID: "a" })
  await flush()
  h.dispose()
  assert.equal(h.calls[3].options.signal.aborted, true)
  h.calls[3].resolve("disposed")
  await flush()
  assert.equal(h.version(), 0)
  assert.equal(h.preprocess(token, { sessionID: "a" }), undefined)
})

test("oversized results are not cached", async () => {
  const h = harness()
  h.preprocess(token, { sessionID: "a" })
  await flush()
  h.calls[0].resolve("x".repeat(65537))
  await flush()
  assert.equal(h.version(), 0)
  assert.equal(h.preprocess(token, { sessionID: "a" }), undefined)
  h.dispose()
})

test("dispose before scheduling prevents RPC", async () => {
  const h = harness()
  h.preprocess(token, { sessionID: "a" })
  h.dispose()
  await flush()
  assert.equal(h.calls.length, 0)
})
