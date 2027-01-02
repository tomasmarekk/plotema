import { useEffect, useLayoutEffect } from "react"
import { flushSync } from "react-dom"
import { invoke } from "@tauri-apps/api/core"
import { call, desktop } from "./api"
import { activeOverlay, activeOverlays } from "./overlays"
import {
  nativeCommands,
  type ControlQuery,
  type Destination,
  type EditorState,
  type Interaction,
  type NativeCommand,
} from "./editorProtocol.ts"
import { pages, type Page, type Project, type Summary } from "./project.ts"
import type { ScriptEntry } from "./writingHistory"
type ScenePage = { rows: { id: string; position: number; omitted?: boolean }[] }

type Studio = {
  library: boolean
  paged: (entry: ScriptEntry) => void
  open: (project: Project, sceneId: string) => void
}
type Editor = {
  project: Project
  sceneId: string
  lineId: string
  page: Page
  ready: () => boolean
  navigate: (sceneId: string, page: Page, lineId?: string) => void
}
let studio: Studio | undefined
let active: Editor | undefined
type Reader = {
  state: Extract<EditorState, { available: true }>
  loaded: boolean
  navigate: (page: Page) => boolean
}
let reader: Reader | undefined

export function useActiveEditor(editor: Editor) {
  useLayoutEffect(() => {
    if (!desktop) return
    active = editor
    return () => {
      if (active === editor) active = undefined
    }
  })
}
export function useActiveReader(next: typeof reader) {
  useLayoutEffect(() => {
    if (!desktop) return
    reader = next
    return () => {
      if (reader === next) reader = undefined
    }
  })
}
function state(): EditorState {
  if (reader) return reader.state
  if (!active) return { available: false }
  const {
    project: { id, revision, title },
    sceneId,
    lineId,
    page,
    ready,
  } = active
  return { available: true, id, revision, title, sceneId, lineId, page, busy: !ready() }
}
function ready() {
  if (!studio) return false
  if (active) return !reader && active.ready()
  if (!studio.library || reader?.state.busy) return false
  // On startup the project library itself is the only dialog when the
  // most recent project is Paged. Its creation and recovery dialogs still block.
  const overlays = activeOverlays('[role="dialog"]:not(.script-browser), [role="alertdialog"]')
  return Array.from(overlays).every((el) => !!el.querySelector('[data-plotema-library="ready"]'))
}
async function show({ id, revision, sceneId, lineId, page = "script" }: Destination) {
  const start = active?.project
  const previous = state()
  if (!studio) return { error: "unavailable" }
  if (!ready()) return { error: "busy" }
  if (!id || !Number.isSafeInteger(revision) || !pages.includes(page) || (lineId && page !== "script"))
    return { error: "invalid" }
  // Check again after each read. A keystroke or a switch takes precedence
  // over a navigation request, even if the fetched revision is still current.
  const unchanged = () => ready() && active?.project === start && JSON.stringify(state()) === JSON.stringify(previous)
  const head = (await call<Summary[]>("list")).find((item) => item.id === id)
  if (!head) return { error: "not_found" }
  if (head.revision !== revision) return { error: "conflict" }
  const selected = sceneId ?? (previous.available && previous.id === id ? previous.sceneId : undefined)
  if (head.paged) {
    const result = await call<ScenePage>("scriptPage", { id, revision, locate: selected })
    const row = selected ? result.rows.find((row) => row.id === selected) : result.rows[0]
    if (!row) return { error: "not_found" }
    if (row.omitted && (lineId || ["map", "timing", "storyboard", "localization", "storyTests"].includes(page)))
      return { error: "invalid" }
    if (lineId) {
      const { scene } = await call<{ scene: Project["scenes"][number] }>("scriptScene", {
        id,
        revision,
        sceneId: row.id,
        position: row.position,
      })
      if (!scene.blocks.some((b) => b.id === lineId)) return { error: "not_found" }
    }
    if (!unchanged()) return { error: "busy" }
    flushSync(() =>
      studio!.paged({
        ...head,
        initialScene: row.id,
        initialVisit: {
          write: !!lineId,
          position: lineId ? { sceneId: row.id, blockId: lineId, start: 0, end: 0, direction: "none" } : undefined,
        },
      }),
    )
    // ScriptBrowser is lazy and loads a page and its scene independently.
    const until = performance.now() + 10_000
    let opening = false
    while (performance.now() < until) {
      const view = reader?.state
      if (reader?.loaded && view?.id === id && view.sceneId === row.id && view.revision === revision) {
        if (page === "script") {
          if (!lineId || (view.busy && view.lineId === lineId)) return state()
        } else if (!opening) {
          const selected = reader
          if (selected.state.busy || !flushSync(() => selected.navigate(page))) return { error: "busy" }
          // A lazy view can suspend its parent and temporarily unmount the
          // registration. Dispatch once and wait for the real dialog.
          opening = true
        } else if (
          view.page === page &&
          activeOverlay(
            // Story tests open inside the playback dialog after the first step loads.
            page === "storyTests" ? '[role="dialog"].script-tests' : '[role="dialog"]:not(.script-browser)',
          )
        ) {
          return state()
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    return { error: "unavailable" }
  }
  const next = await call<Project>("get", { id })
  if (next.revision !== revision) return { error: "conflict" }
  const target = selected ?? next.startSceneId ?? next.scenes[0].id
  const scene = next.scenes.find((s) => s.id === target)
  if (!scene || (lineId && !scene.blocks.some((b) => b.id === lineId))) return { error: "not_found" }
  if (!unchanged()) return { error: "busy" }
  if (start?.id !== id || start.revision !== revision) flushSync(() => studio!.open(next, target))
  const current = active
  if (current?.project.id !== id || current.project.revision !== revision) return { error: "busy" }
  flushSync(() => current.navigate(target, page, lineId))
  return state()
}

async function handle(action: string, payload: unknown) {
  switch (action) {
    case "editorState":
      return state()
    case "editorShow":
      return show(payload as Destination)
    case "editorControls":
      return (await import("./editorControls")).inspectControls(payload as ControlQuery)
    case "editorAct":
      return (await import("./editorControls")).interact(payload as Interaction)
    case "editorNative": {
      const { command, args } = payload as { command: NativeCommand; args: Record<string, unknown> }
      if (!nativeCommands.includes(command)) return { error: "invalid" }
      // Only the existing application commands are callable. Paths for file
      // operations still come from the OS picker owned by the main window.
      try {
        return { value: await invoke(command, args) }
      } catch (e) {
        return { failure: typeof e === "string" ? { code: e } : e }
      }
    }
    default:
      return { error: "invalid" }
  }
}

export function useDesktopControl(loaded: boolean, current: Studio) {
  useLayoutEffect(() => {
    if (!desktop) return
    studio = current
    return () => {
      studio = undefined
    }
  })
  useEffect(() => {
    if (!desktop || !loaded) return
    let cancelled = false
    // Older shells and recovery-only hosts may not have the optional SDK
    // command. Keep the editor usable and leave the control channel closed.
    const subscription = invoke<boolean>("sdk_enabled")
      .catch(() => false)
      .then(async (enabled) => {
        if (!enabled || cancelled) return
        const { emit, listen } = await import("@tauri-apps/api/event")
        type Request = { action: string; payload: unknown; reply: string }
        const off = await listen<Request>("plotema-sdk", async ({ payload: { action, payload, reply } }) => {
          if (cancelled || !/^plotema-sdk-[a-f0-9-]{36}$/.test(reply)) return
          const result = await handle(action, payload).catch((e) => ({ error: e?.code ?? "invalid" }))
          await emit(reply, result)
        })
        if (!cancelled) await emit("plotema-sdk-ready")
        return off
      })
    return () => {
      cancelled = true
      void subscription.then((off) => off?.())
    }
  }, [loaded])
}
