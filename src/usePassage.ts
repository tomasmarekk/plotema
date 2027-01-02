import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import { call } from "./api"
import { activeOverlay } from "./overlays"
import {
  cueRange,
  fits,
  nextRange,
  nudge,
  selectRange,
  type Action,
  type ApplyRange,
  type Edit,
  type Preview,
  type Selection,
} from "./passageModel"
import type { CutEditor, SaveCut } from "./cutModel"
import type { Project, Scene } from "./model"

export type FocusTarget = { blocks: Scene["blocks"]; id: string; offset: number }
export type PassageFocus = RefObject<FocusTarget | null>
export type PassageProps = {
  cuts: CutEditor
  passageFocus: PassageFocus
  scene: Scene
  active: string
  set: (id: string) => void
  go: (scene: string, block: string) => void
  focus: (id: string, offset?: number) => void
  flush: () => Promise<Project>
  applyRange: ApplyRange
}
export type Snapshot = { project: Project; scene: Scene; range: Selection }
export type Handoff = { text: string; pasteable: boolean }
export function exportText({ project, scene, range }: Snapshot, format: "plain" | "fountain") {
  return call<Handoff>("passageExport", {
    id: project.id,
    revision: project.revision,
    sceneId: scene.id,
    blockIds: range.blockIds,
    format,
  })
}
export function preview({ project }: Snapshot, edit: Edit) {
  return call<Preview>("rangePreview", { id: project.id, revision: project.revision, ...edit })
}
export type Task =
  | { kind: "save"; data: Snapshot; remove: boolean }
  | { kind: "copy"; data: Snapshot; manual?: Handoff }
  | { kind: "edit"; data: Snapshot; edit: Edit; check?: Preview; caret?: number }
  | { kind: "error"; error: unknown }

export type Passage = ReturnType<typeof usePassage>

export function usePassage({
  scene,
  active,
  set,
  go,
  focus,
  flush,
  applyRange,
  passageFocus,
  cuts,
}: PassageProps) {
  const { blocks } = scene
  const [selection, select] = useState<Selection>()
  const [task, open] = useState<Task>()
  const [busy, wait] = useState(false)
  const [copied, mark] = useState(false)
  // A move can replace the keyed Script component. Retain the request in its
  // parent until the saved scene and the correct virtual row are both mounted.
  useLayoutEffect(() => {
    const target = passageFocus.current
    if (!target || target.blocks !== blocks || task || busy || active !== target.id) return
    const frame = requestAnimationFrame(() => {
      if (passageFocus.current !== target) return
      passageFocus.current = null
      const input = target.id
        ? document.getElementById("b-" + target.id)
        : document.querySelector(".script-pane .slug")
      if (!(input instanceof HTMLTextAreaElement)) return
      input.focus()
      input.setSelectionRange(target.offset, target.offset)
    })
    return () => cancelAnimationFrame(frame)
  }, [active, blocks, passageFocus, task, busy])
  const available = useRef(false)
  const pending = useRef(false)
  const range = selection && fits(blocks, selection) ? selection : undefined
  useLayoutEffect(() => {
    available.current = true
    return () => {
      available.current = false
    }
  }, [])
  useLayoutEffect(() => {
    if (selection && (!range || active !== blocks[range.cursor].id)) {
      select(undefined)
      mark(false)
    }
  }, [active, blocks, range, selection])
  const reveal = (i: number) =>
    requestAnimationFrame(() => {
      if (!available.current) return
      const el = document.getElementById("passage-" + i)
      if (!el) return
      el.focus({ preventScroll: true })
      const pane = el.closest(".page-scroll")!
      const a = el.getBoundingClientRect(),
        p = pane.getBoundingClientRect()
      if (a.top < p.top + 10 || a.bottom > p.bottom - 10)
        pane.scrollTop += a.top - p.top - Math.max(12, (p.height - a.height) / 2)
    })
  // Transfer keyboard focus as soon as the text field becomes a passage.
  // Keep the frame for scrolling and for virtual rows that mount later.
  useLayoutEffect(() => {
    if (!range || task || busy) return
    document.getElementById("passage-" + range.cursor)?.focus({ preventScroll: true })
    const frame = reveal(range.cursor)
    return () => cancelAnimationFrame(frame)
  }, [range, task, busy])
  // A lingering hover tooltip can intercept Escape at document capture.
  // Limit this shortcut to the selection itself, outside any dialog.
  useLayoutEffect(() => {
    if (!range || task || busy) return
    function escape(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      if (!(e.target instanceof Element) || !e.target.closest(".passage-tools, .passage-line")) return
      if (activeOverlay('[role="dialog"], [role="menu"]')) return
      e.preventDefault()
      e.stopPropagation()
      finish()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [range, task, busy, active])
  function choose(r: Selection, list = blocks) {
    select(r)
    mark(false)
    set(list[r.cursor].id)
  }
  function begin(i: number, last?: number) {
    if (blocks[i]) choose(last === undefined ? cueRange(blocks, i) : selectRange(blocks, i, last))
  }
  function finish(restore = true) {
    select(undefined)
    mark(false)
    if (restore) focus(active)
  }
  function close() {
    open(undefined)
    if (!range && task?.kind === "edit" && task.caret !== undefined) focus(active, task.caret)
  }
  async function start(r: Selection, job: (data: Snapshot) => Promise<void> | void) {
    if (task || pending.current) return
    pending.current = true
    wait(true)
    mark(false)
    try {
      const project = await flush()
      const saved = project.scenes.find((s) => s.id === scene.id)
      if (!saved || !fits(saved.blocks, r) || saved.blocks !== blocks) throw { code: "staleEdit" }
      if (available.current) await job({ project, scene: saved, range: r })
    } catch (error) {
      open({ kind: "error", error })
    } finally {
      pending.current = false
      wait(false)
    }
  }
  async function commit(data: Snapshot, edit: Edit, check: Preview, caret?: number) {
    const saved = await applyRange(data.project.revision, {
      ...edit,
      acknowledge: check.requiresConfirmation,
    })
    if (!available.current) return
    open(undefined)
    const target = saved.scenes.find((s) => s.id === (edit.destination?.sceneId ?? scene.id))!
    if (edit.action === "delete" || target.id !== scene.id || caret !== undefined) {
      const id = target.blocks[Math.min(check.index, target.blocks.length - 1)]?.id ?? ""
      passageFocus.current = { blocks: target.blocks, id, offset: caret ?? 0 }
      select(undefined)
      if (target.id === scene.id) set(id)
      else go(target.id, id)
    } else choose(nextRange(target, data.range, check.index), target.blocks)
  }
  function move(delta: -1 | 1, r = range, caret?: number) {
    if (!r) return
    const edit = nudge(scene, r, delta)
    if (edit)
      void start(r, async (data) => {
        const check = await preview(data, edit)
        if (!available.current) return
        if (!check.requiresConfirmation) return commit(data, edit, check, caret)
        open({ kind: "edit", data, edit, check, caret })
      })
  }
  async function save(data: Snapshot, request: SaveCut) {
    const saved = await cuts.save(data.project.revision, request)
    if (!available.current) return
    const list = saved.scenes.find((s) => s.id === scene.id)!.blocks
    const index = request.remove ? data.range.start : data.range.cursor
    const id = list[Math.min(index, list.length - 1)]?.id ?? ""
    passageFocus.current = { blocks: list, id, offset: 0 }
    set(id)
    select(undefined)
    open(undefined)
    cuts.open(request.cutId)
  }
  function show(action: Action | "copy" | "save", direct = false) {
    if (!range) return
    void start(range, async (data) => {
      if (action === "save") return open({ kind: "save", data, remove: direct })
      if (action === "copy") {
        if (!direct) return open({ kind: "copy", data })
        const handoff = await exportText(data, "fountain")
        if (!available.current) return
        if (!handoff.pasteable) return open({ kind: "copy", data })
        try {
          await navigator.clipboard.writeText(handoff.text)
          mark(true)
        } catch {
          open({ kind: "copy", data, manual: handoff })
        }
        return
      }
      const edit: Edit = { sceneId: scene.id, blockIds: range.blockIds, action }
      if (action !== "delete") edit.destination = { sceneId: scene.id, beforeId: blocks[range.end + 1]?.id }
      open({ kind: "edit", data, edit })
    })
  }
  function all() {
    choose(selectRange(blocks, 0, blocks.length - 1))
  }
  function keys(e: KeyboardEvent<HTMLElement>, index?: number) {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || task) return false
    const delta = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0
    const stop = () => {
      e.preventDefault()
      e.stopPropagation()
      return true
    }
    const cmd = e.ctrlKey || e.metaKey
    if (busy) return stop()
    const clamp = (i: number) => Math.max(0, Math.min(blocks.length - 1, i))
    if (index !== undefined) {
      if (!e.altKey || !delta || cmd || e.getModifierState("AltGraph")) return false
      const input = e.currentTarget as HTMLTextAreaElement
      if (!e.repeat) {
        if (e.shiftKey) choose(selectRange(blocks, index, clamp(index + delta)))
        else if (input.selectionStart === input.selectionEnd)
          move(delta, selectRange(blocks, index), input.selectionStart)
        else return false
      }
      return stop()
    }
    if (!range) return false
    if (e.key === "Escape") finish()
    else if (cmd && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "a") all()
    else if (cmd && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "c") show("copy", true)
    else if (cmd && !e.altKey && e.shiftKey && e.key.toLowerCase() === "x") show("save", true)
    else if (cmd) return false
    else if (e.altKey && delta && !e.shiftKey) {
      if (!e.repeat) move(delta)
    } else if (delta || e.key === "Home" || e.key === "End") {
      const i = delta ? clamp(range.cursor + delta) : e.key === "Home" ? 0 : blocks.length - 1
      choose(selectRange(blocks, e.shiftKey ? range.anchor : i, i))
    } else if (e.key === "Delete" || e.key === "Backspace") show("delete")
    else return false
    return stop()
  }
  function extend(i: number) {
    if (range && !busy) choose(selectRange(blocks, range.anchor, i))
  }
  return {
    save,
    named: cuts.named,
    begin,
    all,
    finish,
    range,
    keys,
    move,
    show,
    extend,
    task,
    close,
    commit,
    busy,
    copied,
  }
}
