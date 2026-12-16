import { invoke } from "@tauri-apps/api/core"
import { desktop } from "./api"

export type CaptureFile = {
  name: string
  live: boolean
  read: () => Promise<string | null>
  close: () => void
}

type Pick = (options: {
  types: { description: string; accept: Record<string, string[]> }[]
  multiple: false
}) => Promise<{ name: string; getFile: () => Promise<File> }[]>

const picker = (window as Window & { showOpenFilePicker?: Pick }).showOpenFilePicker
export const canWatch = desktop || !!picker
const limit = 6 * 1024 * 1024

// A fresh File is needed after each write. Do not decode half a UTF-8
// character at the end of a record still being written by the runtime.
function browserFile(name: string, get: () => Promise<File>, live: boolean): CaptureFile {
  let size = -1
  return {
    name,
    live,
    close: () => {},
    async read() {
      const file = await get()
      if (file.size < size || file.size > limit) throw Error()
      if (file.size === size) return null
      const bytes = new Uint8Array(await file.arrayBuffer())
      size = bytes.length
      const end = bytes.lastIndexOf(10)
      if (end < 0) {
        if (live && !size) return null
        throw Error()
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end + 1))
    },
  }
}

export function snapshot(file: File) {
  return browserFile(file.name, async () => file, false)
}

export async function watchFile(): Promise<CaptureFile | null> {
  if (desktop) {
    const chosen = await invoke<{ id: string; name: string } | null>("capture_file", {
      request: { kind: "open" },
    })
    if (!chosen) return null
    const { id, name } = chosen
    return {
      name,
      live: true,
      read: () => invoke<string | null>("capture_file", { request: { kind: "read", id } }),
      close: () => {
        void invoke("capture_file", { request: { kind: "close", id } }).catch(() => {})
      },
    }
  }
  if (!picker) return null
  const [handle] = await picker.call(window, {
    types: [{ description: "Plotema", accept: { "application/octet-stream": [".plotema-live"] } }],
    multiple: false,
  })
  return browserFile(handle.name, () => handle.getFile(), true)
}
