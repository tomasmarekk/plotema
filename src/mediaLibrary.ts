import { invoke } from "@tauri-apps/api/core"
import { desktop, mediaLibraryKey } from "./api"
import { createComparison, type CatalogItem, type createFileScan, type FileDigest } from "./mediaCheckModel"

type Folder = {
  kind: "directory"
  name: string
  requestPermission: (options: { mode: "read" }) => Promise<PermissionState>
  values: () => AsyncIterable<Folder | { kind: "file"; getFile(): Promise<File> }>
}
type Picker = { showDirectoryPicker?: (options: { mode: "read" }) => Promise<Folder> }
export type Library = { name: string; handle?: Folder }
type Scan = ReturnType<typeof createFileScan>

export function supportsLibraries() {
  return desktop || (typeof (window as Picker).showDirectoryPicker === "function" && "indexedDB" in window)
}

// Store only browser-granted directory handles, scoped to this origin,
// signed-in account and project. The project and draft stores stay portable.
async function directory(key: string, change?: Library | null): Promise<Library | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("plotema-media", 1)
    open.onupgradeneeded = () => open.result.createObjectStore("folders")
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("folders", change === undefined ? "readonly" : "readwrite")
      const store = tx.objectStore("folders")
      const request =
        change === undefined ? store.get(key) : change ? store.put(change, key) : store.delete(key)
      tx.oncomplete = () => resolve(change === undefined ? request.result : (change ?? undefined))
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

export function savedLibrary(id: string) {
  if (desktop) return invoke<Library | null>("media_library", { request: { kind: "status", id } })
  return directory(mediaLibraryKey(id))
}

export async function chooseLibrary(id: string) {
  if (desktop) return invoke<Library | null>("media_library", { request: { kind: "choose", id } })
  const key = mediaLibraryKey(id)
  try {
    const handle = await (window as Picker).showDirectoryPicker!({ mode: "read" })
    return await directory(key, { name: handle.name, handle })
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return null
    throw error
  }
}

export async function forgetLibrary(id: string) {
  if (desktop) await invoke("media_library", { request: { kind: "forget", id } })
  else await directory(mediaLibraryKey(id), null)
}

async function nativeScan(id: string, run: Scan, comparison: ReturnType<typeof createComparison>) {
  const token = crypto.randomUUID()
  const stop = () => invoke("media_library", { request: { kind: "stop", token } }).catch(() => {})
  const request = { kind: "start", id, token, sizes: [...comparison.sizes] }
  await invoke("media_library", { request })
  run.signal.addEventListener("abort", stop, { once: true })
  let done = false
  try {
    while (!done) {
      await comparison.checkpoint()
      const batch = await invoke<{ done: boolean; files: FileDigest[] }>("media_library", {
        request: { kind: "read", token },
      })
      done = batch.done
      await comparison.addDigests(batch.files)
    }
  } finally {
    run.signal.removeEventListener("abort", stop)
    if (!done) await stop()
  }
}

async function* entries(
  root: Folder,
  comparison: ReturnType<typeof createComparison>,
): AsyncGenerator<{ getFile(): Promise<File> }> {
  for await (const entry of root.values()) {
    await comparison.checkpoint()
    if (entry.kind === "directory") yield* entries(entry, comparison)
    else yield entry
  }
}

export async function checkLibrary(
  id: string,
  library: Library,
  items: CatalogItem[],
  run: Scan,
  progress: (done: number) => void,
) {
  const comparison = createComparison(items, run.signal, progress, run.waiting)
  if (desktop) {
    await nativeScan(id, run, comparison)
  } else {
    // Ask from the button gesture, never on project open or during restore.
    const handle = library.handle!
    if ((await handle.requestPermission({ mode: "read" })) !== "granted") throw new Error("Permission denied")
    await comparison.checkpoint()
    // Resolve only one batch of handles at a time, even in a deep library.
    const batch: { getFile(): Promise<File> }[] = []
    async function flush() {
      const files = await Promise.all(batch.map((entry) => entry.getFile()))
      await comparison.checkpoint()
      await comparison.addFiles(files)
      batch.length = 0
    }
    for await (const entry of entries(handle, comparison)) {
      batch.push(entry)
      if (batch.length === 16) await flush()
    }
    if (batch.length) await flush()
  }
  await comparison.checkpoint()
  return comparison.finish()
}
