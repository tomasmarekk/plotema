import type { Asset } from "./model"

export type CatalogItem = Omit<Asset, "description"> & {
  cue?: { label: string; detail?: string }
}
export type CheckState = "mcMatch" | "mcRenamed" | "mcChanged" | "mcMissing" | "mcUnknown"
export type FileMatch = {
  state: CheckState
  name?: string
  copies: number
}
const key = (name: string) => name.normalize("NFC").toLowerCase()

// Only the user-selected files are inspected. Local paths and bytes never
// enter a project, a server request or the persistent draft journal.
export async function checkFiles(
  items: CatalogItem[],
  files: File[],
  signal: AbortSignal,
  progress: (done: number) => void,
) {
  const sizes = new Set(items.map((a) => a.bytes))
  const byName = new Set<string>()
  const unreadable = new Set<number>()
  const byHash = new Map<string, { first: string; names: Set<string>; count: number }>()
  let failed = 0
  for (let n = 0; n < files.length; n++) {
    signal.throwIfAborted()
    const file = files[n]
    const name = key(file.name)
    byName.add(name)
    // An exact copy always has the same length. Skip unrelated large files.
    if (sizes.has(file.size)) {
      try {
        const data = await file.arrayBuffer()
        signal.throwIfAborted()
        const digest = await crypto.subtle.digest("SHA-256", data)
        const hash = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("")
        const hit = byHash.get(hash) ?? { first: file.name, names: new Set<string>(), count: 0 }
        hit.names.add(name)
        hit.count++
        byHash.set(hash, hit)
      } catch {
        signal.throwIfAborted()
        unreadable.add(file.size)
        failed++
      }
    }
    if ((n + 1) % 32 === 0 || n + 1 === files.length) progress(n + 1)
  }
  signal.throwIfAborted()
  const matches = new Map<string, FileMatch>()
  for (const asset of items) {
    const name = key(asset.name)
    const match = byHash.get(asset.hash)
    const state = match
      ? match.names.has(name)
        ? "mcMatch"
        : "mcRenamed"
      : unreadable.has(asset.bytes)
        ? "mcUnknown"
        : byName.has(name)
          ? "mcChanged"
          : "mcMissing"
    matches.set(asset.id, {
      state,
      name: state === "mcRenamed" ? match?.first : undefined,
      copies: match?.count ?? 0,
    })
  }
  return { matches, failed, files: files.length }
}
