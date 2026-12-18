import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react"
import { anchoredNames } from "./beatAnchors"
import type { DualLayout } from "./dualDialogue"
import { useT } from "./i18n"
import { factBlockUses } from "./knowledgeModel"
import type { Block, Project, Scene } from "./model"
import { editLine, lineAllowed, type LineCommand, type LineEdit } from "./referenceSceneModel"
import { ParagraphRemoval } from "./ParagraphRemoval"
import { type Item, Popup } from "./ui"
import { trackBlockUses } from "./worldTrackModel"

export type ParagraphTools = { items: Item[]; select: (action: string) => void }

export function useReferenceLines(
  scene: Scene,
  project: Project | undefined,
  cast: ReadonlyMap<string, unknown>,
  layout: DualLayout,
  prefix: string,
  initial: number,
  apply?: (edit: LineEdit) => void,
) {
  const t = useT()
  const { blocks } = scene
  const [{ index }, reveal] = useState({ index: initial })
  const [cut, confirm] = useState<{ block: Block; index: number; beats: string[]; knowledge: number; tracks: number }>()
  const previous = useRef(blocks)
  const pending = useRef<{ id: string; offset?: number; afterMenu?: boolean } | undefined>(undefined)
  const focused = useRef({ id: "", at: -1 })
  const field = (id: string) => prefix + (id ? "-block-" + id : "-heading")

  function go(id: string, rows: Block[], offset?: number, afterMenu = false) {
    pending.current = { id, offset, afterMenu }
    reveal({ index: rows.findIndex((b) => b.id === id) })
  }

  // Follow the edited paragraph through pagination and through structural
  // undo, without stealing focus from a writer working in the other pane.
  useLayoutEffect(() => {
    const old = previous.current
    previous.current = blocks
    const { id, at: was } = focused.current
    const active = document.activeElement
    if (!pending.current && old !== blocks && id && old[was]?.id === id &&
        (old.length !== blocks.length || blocks[was]?.id !== id) &&
        (active?.id === field(id) || active === document.body)) {
      const now = blocks.findIndex((b) => b.id === id)
      if (blocks.length === old.length + 1) {
        const at = blocks.findIndex((b, i) => old[i]?.id !== b.id)
        if (at === was || at === was + 1) go(blocks[at].id, blocks)
      } else if (now !== was) {
        go(now < 0 ? blocks[Math.max(0, was - 1)]?.id ?? "" : id, blocks)
      }
    }
    const target = pending.current
    if (!target) return
    if (!apply || (target.id && !blocks.some((b) => b.id === target.id))) {
      pending.current = undefined
      return
    }
    const input = document.getElementById(field(target.id))
    if (!(input instanceof HTMLTextAreaElement)) return
    pending.current = undefined
    const focus = () => {
      if (!input.isConnected || previous.current !== blocks) return
      focused.current = { id: target.id, at: blocks.findIndex((b) => b.id === target.id) }
      input.focus({ preventScroll: true })
      const at = target.offset ?? input.value.length
      input.setSelectionRange(at, at)
      input.scrollIntoView({ block: "nearest", inline: "nearest" })
    }
    // A closing dropdown restores its trigger after onAction has run.
    if (target.afterMenu) requestAnimationFrame(focus)
    else focus()
  })

  function run(i: number, op: LineCommand, afterMenu = false, confirmed = false) {
    if (!apply) return
    const edit = editLine(scene, layout, cast, i, op)
    if (!edit) return
    const block = blocks[i]
    if (op === "delete" && project && !confirmed) {
      const ids = new Set([block.id])
      const beats = anchoredNames(project, "line", ids)
      const knowledge = factBlockUses(project, ids)
      const tracks = trackBlockUses(project, ids)
      if (beats.length || knowledge || tracks) return confirm({ block, index: i, beats, knowledge, tracks })
    }
    go(edit.active, edit.blocks, edit.offset, afterMenu)
    apply(edit)
  }

  function keys(e: KeyboardEvent<HTMLTextAreaElement>, i: number) {
    if (!apply || e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 ||
        e.shiftKey || e.ctrlKey || e.metaKey) return
    const { selectionStart: start, selectionEnd: end } = e.currentTarget
    const b = blocks[i]
    if (e.altKey) {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return
      run(i, e.key === "ArrowUp" ? "up" : "down")
    } else if (e.key === "Enter") run(i, { start, end })
    else if (e.key === "Backspace" && !b.text && blocks.length > 1) run(i, "delete")
    else if (e.key === "ArrowUp" && !end && i > 0) go(blocks[i - 1].id, blocks)
    else if (e.key === "ArrowDown" && start === b.text.length && blocks[i + 1]) go(blocks[i + 1].id, blocks, 0)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  function tools(i: number): ParagraphTools | undefined {
    if (!apply) return
    const allowed = (action: LineCommand) => lineAllowed(layout, blocks.length, i, action)
    return {
      items: [
        { id: "add", label: t("paragraph"), icon: <Plus />, disabled: !allowed("add") },
        { id: "up", label: t("up"), icon: <ArrowUp />, disabled: !allowed("up") },
        { id: "down", label: t("down"), icon: <ArrowDown />, disabled: !allowed("down") },
        { id: "delete", label: t("delete"), icon: <Trash2 />, danger: true, disabled: !allowed("delete") },
      ],
      select: (action) => {
        if (action === "add" || action === "up" || action === "down" || action === "delete") run(i, action, true)
      },
    }
  }

  return {
    tools,
    keys,
    focus: (id: string, at: number) => { focused.current = { id, at } },
    cursor: { index, select: (first: Block) => reveal({ index: blocks.indexOf(first) }) },
    add: () => run(-1, "add"),
    warning: cut && (
      <Popup
        title={t("delete")}
        close={() => confirm(undefined)}
        button={t("delete")}
        danger
        submit={() => {
          const i = blocks.findIndex((b) => b.id === cut.block.id)
          if (i !== -1) run(i, "delete", true, true)
          confirm(undefined)
        }}
      >
        <ParagraphRemoval
          items={[{ scene: scene.title, block: cut.block, index: cut.index }]}
          impact={{ beats: cut.beats.length, titles: cut.beats.slice(0, 8), knowledge: cut.knowledge, tracks: cut.tracks }}
        />
      </Popup>
    ),
  }
}
