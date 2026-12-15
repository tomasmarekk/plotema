// One cache per open storyboard. Loaded URLs are leased to the rail, monitor
// and lookahead independently. Drop unobserved loads before starting new work.
type Listener = (url: string) => void
type Request = { hash: string; listeners: Set<Listener>; state: "queued" | "loading" | "ready"; url: string }

export function picturePool(
  load: (hash: string) => Promise<string>,
  revoke: (url: string) => void,
  limit = 3,
) {
  const entries = new Map<string, Request>()
  let running = 0
  function remove(item: Request) {
    entries.delete(item.hash)
    if (item.url) revoke(item.url)
  }
  function pump() {
    while (running < limit) {
      const next = Array.from(entries.values()).find((i) => i.state === "queued")
      if (!next) return
      next.state = "loading"
      running++
      void load(next.hash).then(
        (url) => finish(next, url),
        () => finish(next, ""),
      )
    }
  }
  function finish(item: Request, url: string) {
    running--
    item.state = "ready"
    item.url = url
    if (!item.listeners.size) remove(item)
    else for (const listener of item.listeners) listener(url)
    pump()
  }
  return {
    watch(hash: string, listener: Listener) {
      const item: Request = entries.get(hash) ?? { hash, state: "queued", url: "", listeners: new Set() }
      entries.set(hash, item)
      item.listeners.add(listener)
      if (item.state === "ready") listener(item.url)
      pump()
      return () => {
        item.listeners.delete(listener)
        if (!item.listeners.size && item.state !== "loading" && entries.get(hash) === item) remove(item)
      }
    },
  }
}
