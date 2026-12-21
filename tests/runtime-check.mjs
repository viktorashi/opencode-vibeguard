// Optional integration check against a built OpenCode 2.0.32 source checkout:
// Run with Bun and --preload /path/to/backport/packages/tui/node_modules/@opentui/solid/scripts/preload.js
// and OPENCODE_V2_CHECKOUT=/path/to/backport.
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = process.env.OPENCODE_V2_CHECKOUT
if (!root) throw new Error("Set OPENCODE_V2_CHECKOUT to the OpenCode backport checkout")
const load = (path) => import(join(root, path))
const { Host } = await load("packages/plugin/src/host.ts")
const target = resolve(fileURLToPath(new URL("..", import.meta.url)))
const entries = Host.resolve({ directory: target })
assert.ok(entries.server && entries.tui && entries.rpc)

// Use the real OpenCode hook registry, Promise adapter, module loader and RPC
// schema machinery. The fixture isolates config, databases and filesystem state.
const { Effect, Layer } = await load("packages/core/node_modules/effect/dist/index.js")
const { Plugin } = await load("packages/core/src/plugin.ts")
const { PluginModule } = await load("packages/core/src/plugin/module.ts")
const { PluginHooks } = await load("packages/core/src/plugin/hooks.ts")
const { Rpc } = await load("packages/core/src/rpc.ts")
const { Watcher } = await load("packages/core/src/filesystem/watcher.ts")
const { AppNodeBuilder } = await load("packages/core/src/effect/app-node-builder.ts")
const { Npm } = await load("packages/util/src/npm.ts")
const { Global } = await load("packages/util/src/global.ts")
const { tempGlobalLayer } = await load("packages/core/test/fixture/global.ts")
const { PluginTestLayer } = await load("packages/core/test/plugin/fixture.ts")
await load("packages/tui/src/plugin/runtime-plugin-support.bun.ts")
const server = (await Host.load(entries.server)).default
const tui = (await Host.load(entries.tui)).default
assert.equal(server.id, "opencode-vibeguard")
assert.equal(tui.id, server.id)
assert.equal(tui.setup({ markdown: {} }), undefined)
const layer = Layer.mergeAll(
  PluginTestLayer,
  AppNodeBuilder.build(Npm.node, [Global.node.replace(tempGlobalLayer)]),
  Watcher.layer().pipe(Layer.provide(Watcher.nativeLayer)),
)
const temp = await mkdtemp(join(tmpdir(), "vibeguard-runtime-"))
const previous = process.env.OPENCODE_VIBEGUARD_CONFIG
const config = join(temp, "config.json")
await writeFile(config, JSON.stringify({ enabled: true, patterns: { keywords: [{ value: "RUNTIME-TEST-VALUE", category: "API_KEY" }] } }))
process.env.OPENCODE_VIBEGUARD_CONFIG = config
let redacted
try {
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const modules = yield* PluginModule.make()
    const plugins = yield* Plugin.Service
    const hooks = yield* PluginHooks.Service
    const rpc = yield* Rpc.Service
    const loaded = yield* modules.load({ type: "add", target, options: {} })
    assert.equal(loaded.id, "opencode-vibeguard")
    yield* plugins.activate([loaded])
    yield* plugins.awaitActivation
    const source = Object.freeze({ type: "text", text: "RUNTIME-TEST-VALUE" })
    const input = { sessionID: "runtime-session", system: [], messages: [{ role: "user", content: [source] }] }
    yield* hooks.trigger("session", "context", input)
    redacted = input.messages[0].content[0].text
    assert.notEqual(redacted, source.text)
    assert.equal(source.text, "RUNTIME-TEST-VALUE")
    assert.equal(yield* rpc.call("opencode-vibeguard.display", "restoreText", { sessionID: "runtime-session", text: redacted }), source.text)
    assert.equal(yield* rpc.call("opencode-vibeguard.display", "restoreText", { sessionID: "another-session", text: redacted }), redacted)
  }).pipe(Effect.provide(layer))))

  // Host-provided Solid must be the same reactive instance used by the TUI.
  const { createRoot, createMemo } = await load("packages/tui/node_modules/solid-js/dist/server.js")
  let preprocess, pending, clean, memo, disposeRoot
  clean = tui.setup({
    location: { directory: "/test" },
    client: { rpc: () => ({ restoreText: () => new Promise((resolve) => { pending = resolve }) }) },
    markdown: { registerPreprocessor: (callback) => { preprocess = callback; return () => { preprocess = undefined } } },
  })
  createRoot((dispose) => {
    disposeRoot = dispose
    memo = createMemo(() => preprocess(redacted, { sessionID: "runtime-session" }) ?? redacted)
  })
  assert.equal(memo(), redacted)
  await new Promise((resolve) => setImmediate(resolve))
  pending("RUNTIME-TEST-VALUE")
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(memo(), "RUNTIME-TEST-VALUE")
  clean()
  disposeRoot()
  assert.equal(preprocess, undefined)
  console.log("OpenCode 2.0.32 loader, RPC, redaction and Solid reactivity verified")
} finally {
  if (previous === undefined) delete process.env.OPENCODE_VIBEGUARD_CONFIG
  else process.env.OPENCODE_VIBEGUARD_CONFIG = previous
  await rm(temp, { recursive: true, force: true })
}
