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

// Short takes can spend more time waiting for the browser to start a read
// than hashing the audio. Limit both open handles and outstanding input bytes.
// A single file larger than the batch budget is read on its own.
const maxReads = 16
const batchBytes = 4 * 1024 * 1024

async function fileHash(file: File, signal: AbortSignal) {
  try {
    const data = await file.arrayBuffer()
    signal.throwIfAborted()
    const digest = await crypto.subtle.digest("SHA-256", data)
    return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("")
  } catch {
    signal.throwIfAborted()
    return undefined
  }
}

// A pause keeps the browser selection and completed hashes in this scan.
// Cancelling also wakes a suspended scan so it can release both immediately.
export function createFileScan() {
  const controller = new AbortController()
  let hold: Promise<void> | undefined
  let release: (() => void) | undefined
  function setPaused(paused: boolean) {
    if (paused && !controller.signal.aborted) {
      hold ??= new Promise<void>((resolve) => {
        release = resolve
      })
    } else {
      release?.()
      hold = release = undefined
    }
  }
  return {
    signal: controller.signal,
    setPaused,
    waiting: () => hold,
    abort() {
      controller.abort()
      setPaused(false)
    },
  }
}

// Only the user-selected files are inspected. Local paths and bytes never
// enter a project, a server request or the persistent draft journal.
export async function checkFiles(
  items: CatalogItem[],
  files: ArrayLike<File>,
  signal: AbortSignal,
  progress: (done: number) => void,
  waiting?: () => Promise<void> | undefined,
) {
  const comparison = createComparison(items, signal, progress, waiting)
  await comparison.addFiles(files)
  return comparison.finish()
}

export type FileDigest = { name: string; size: number; hash: string | null }

// Native batches and browser files share the same bounded match index.
// Never reset pending names or duplicate counts at a directory boundary.
export function createComparison(
  items: CatalogItem[],
  signal: AbortSignal,
  progress: (done: number) => void,
  waiting?: () => Promise<void> | undefined,
) {
  const sizes = new Set(items.map((a) => a.bytes))
  // Bound the match index by the project, even when a selected directory
  // has many unrelated files of the same size as a take.
  const byName = new Map<string, boolean>()
  const unreadable = new Set<number>()
  const byHash = new Map<string, { first: string; pending: Set<string>; count: number }>()
  for (const asset of items) {
    const name = key(asset.name)
    byName.set(name, false)
    const group = byHash.get(asset.hash) ?? { first: "", pending: new Set<string>(), count: 0 }
    group.pending.add(name)
    byHash.set(asset.hash, group)
  }
  let failed = 0
  let inspected = 0
  function record(file: Pick<File, "name" | "size">, hash?: string | null) {
    const name = key(file.name)
    if (byName.has(name)) byName.set(name, true)
    if (!sizes.has(file.size)) return
    if (!hash) {
      unreadable.add(file.size)
      failed++
      return
    }
    const hit = byHash.get(hash)
    if (hit) {
      if (!hit.count) hit.first = file.name
      hit.pending.delete(name)
      hit.count++
    }
  }
  // Finish only the reads already in flight. Never start the next batch
  // or publish a partial comparison while paused, even on the last file.
  async function checkpoint(done = inspected) {
    signal.throwIfAborted()
    if (!waiting?.()) return
    progress(done)
    while (waiting()) await waiting()
    signal.throwIfAborted()
  }

  async function addDigests(files: FileDigest[]) {
    signal.throwIfAborted()
    for (const file of files) record(file, file.hash)
    inspected += files.length
    progress(inspected)
    await checkpoint()
  }

  async function addFiles(files: ArrayLike<File>) {
    let skipped = 0
    const total = files.length
    const batch: File[] = []
    let bytes = 0
    async function collect(done: number) {
      const hashes = await Promise.all(batch.map((file) => fileHash(file, signal)))
      signal.throwIfAborted()
      // Keep the first matching name in selection order even on a slow disk.
      for (const [i, hash] of hashes.entries()) {
        const file = batch[i]
        record(file, hash)
      }
      batch.length = 0
      bytes = 0
      if (waiting?.()) await checkpoint(inspected + done)
    }

    for (let n = 0; n < total; n++) {
      signal.throwIfAborted()
      const file = files[n]
      // An exact copy always has the same length. Skip unrelated large files.
      if (sizes.has(file.size)) {
        skipped = 0
        if (batch.length && bytes + file.size > batchBytes) await collect(n)
        batch.push(file)
        bytes += file.size
      } else {
        record(file)
        skipped++
      }
      const report = (n + 1) % 32 === 0 || n + 1 === total
      if (batch.length && (report || batch.length === maxReads)) await collect(n + 1)
      if (report) progress(inspected + n + 1)
      // Skipped files have no asynchronous read. Give Cancel and progress
      // a turn even when the entire selection is unrelated.
      if (skipped === 2048 && n + 1 < total) {
        skipped = 0
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        if (waiting?.()) await checkpoint(inspected + n + 1)
      }
    }

    inspected += total
  }

  function finish() {
    signal.throwIfAborted()
    const matches = new Map<string, FileMatch>()
    for (const asset of items) {
      const name = key(asset.name)
      const match = byHash.get(asset.hash)!
      const state = match.count
        ? match.pending.has(name)
          ? "mcRenamed"
          : "mcMatch"
        : unreadable.has(asset.bytes)
          ? "mcUnknown"
          : byName.get(name)
            ? "mcChanged"
            : "mcMissing"
      matches.set(asset.id, {
        state,
        name: state === "mcRenamed" ? match.first : undefined,
        copies: match.count,
      })
    }
    return { matches, failed, files: inspected }
  }

  return { sizes, addDigests, addFiles, checkpoint, finish }
}
