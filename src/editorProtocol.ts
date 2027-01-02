import type { Page } from "./project.js"

export type EditorState =
  | { available: false }
  | {
      available: true
      id: string
      revision: number
      title: string
      busy: boolean
      page: Page
      sceneId: string
      lineId: string
      paged?: boolean
    }
export type Destination = { id: string; revision: number; sceneId?: string; page?: Page; lineId?: string }

export type ControlQuery = { query?: string; offset?: number; limit?: number; textOffset?: number }
export type Control = {
  ref: string
  role: string
  label: string
  value?: string
  disabled?: boolean
  checked?: boolean
  expanded?: boolean
  selected?: boolean
  focused?: boolean
  accept?: string
  multiple?: boolean
  hidden?: boolean
  options?: { label: string; value: string; disabled: boolean }[]
  x: number
  y: number
}
export type Controls = {
  title: string
  width: number
  height: number
  total: number
  offset: number
  controls: Control[]
  text: string
  textLength: number
}
export type Interaction =
  | { kind: "click" | "doubleClick"; ref: string; ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean }
  | { kind: "focus" | "reveal"; ref: string }
  | { kind: "fill"; ref: string; value: string }
  | { kind: "selectText"; ref: string; start: number; end: number }
  | { kind: "key"; ref?: string; key: string; ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean }
  | { kind: "scroll"; ref?: string; x?: number; y: number }
  | { kind: "drag"; ref: string; x: number; y: number }
export type ChooseFiles = { kind: "files"; ref: string; files: { name: string; mime: string; base64: string }[] }

export const nativeCommands = [
  "workspace_backup",
  "media_library",
  "paged_script",
  "draft_recovery",
  "download",
  "capture_file",
] as const
export type NativeCommand = (typeof nativeCommands)[number]
