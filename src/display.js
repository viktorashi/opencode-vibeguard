// The cache belongs exclusively to a TUI plugin instance. Nothing here changes
// messages or writes restored text to the conversation store.
export function createDisplayPreprocessor({ call, location, signal, maxEntries = 64, ttlMs = 30000 }) {
  const entries = new Map()
  let disposed = false

  function remove(key, entry) {
    if (entries.get(key) !== entry) return
    entries.delete(key)
    entry.result = undefined
    clearTimeout(entry.timer)
    entry.controller.abort()
  }

  function preprocess(text, input) {
    if (disposed || typeof text !== "string" || text.length > 65536 ||
        typeof input?.sessionID !== "string" || !input.sessionID || input.sessionID.length > 256 ||
        !/[a-f0-9]{12}(?:_\d+)?__/i.test(text)) return
    const current = location()
    const target = current ? {
      directory: current.directory,
      ...(current.workspaceID ? { workspaceID: current.workspaceID } : {}),
    } : undefined
    const key = JSON.stringify([target ?? null, input.sessionID, text])
    const cached = entries.get(key)
    if (cached) {
      entries.delete(key)
      entries.set(key, cached)
      cached.read()
      return cached.result
    }
    while (entries.size >= maxEntries) {
      const [oldKey, old] = entries.entries().next().value
      remove(oldKey, old)
    }
    // A separate signal avoids invalidating every other visible message when one
    // RPC completes, which would otherwise cause cache churn on long sessions.
    const [read, write] = signal(0)
    const entry = { controller: new AbortController(), read, write, result: undefined, timer: undefined }
    entries.set(key, entry)
    // Expiration also bounds pending calls, even if a transport never settles.
    entry.timer = setTimeout(() => remove(key, entry), ttlMs)
    entry.timer.unref?.()
    Promise.resolve().then(() => {
      if (disposed || entries.get(key) !== entry) return undefined
      return call({ sessionID: input.sessionID, text }, { location: target, signal: entry.controller.signal })
    })
      .then((result) => {
        if (disposed || entries.get(key) !== entry || typeof result !== "string" || result.length > 65536) return
        entry.result = result
        entry.write((value) => value + 1)
      }, () => {
        // Never log transport errors: they can contain sensitive request data.
        remove(key, entry)
      })
    entry.read()
    return entry.result
  }

  return {
    preprocess,
    dispose() {
      disposed = true
      for (const [key, entry] of entries) remove(key, entry)
    },
  }
}
