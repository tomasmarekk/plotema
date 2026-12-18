import { accelerator } from "./shortcuts"
import { sceneMarks, type Moment } from "./scriptBeats"
import { anchorKey } from "./beatAnchors"
import type { CutEditor } from "./cutModel"
import { PassageDialog, PassageRow, PassageTools } from "./Passage"
import { usePassage, type PassageFocus } from "./usePassage"
import { selectRange, type ApplyRange } from "./passageModel"
import { Windowed } from "./Windowed"
import { ScriptRows } from "./ScriptRows"
import { SceneSplit } from "./SplitDialog"
import { useScriptEmphasis, EmphasisTools } from "./ScriptEmphasis"
import { clip, reword } from "./emphasis"
import { WriteTogether, type WritingTarget } from "./WriteTogether"
import { dualShortcut, DualPending, useDualDialogue } from "./DualRow"
import { pairChange, recastLine, recastSpeech, placeVoice, withExtension } from "./dualDialogue"
import { ReviewMark, ReviewContext } from "./ReviewMark"
import { selectedBlock } from "./reviewModel"
import { useContext, useLayoutEffect, useRef } from "react"
import { ScriptSheet, sceneStories } from "./ScriptSheet"
import { PathBoundary, PathDialog } from "./ScriptPath"
import type { PathControls } from "./useScriptPath"
import { ScriptFlow, FlowBar, FlowMenu } from "./ScriptFlow"
import { readingOrder, relevantLine, type ReadingControls } from "./collectionModel"
import { flowScope, type ScriptView } from "./scriptFlowModel"
import { useTypewriter } from "./useTypewriter"
import { CharacterDialog, type Preferences } from "./dialogs"
import { NextSpeaker, type PendingCue } from "./NextSpeaker"
import { nextParagraph, paragraphKinds, type ParagraphEdit, type WritingKeys } from "./writingKeys"
import { KeyHints } from "./WritingKeySettings"
import { WorldReferences } from "./WorldLinks"
import { setSceneFloor, setSceneLocation } from "./floorModel"
import { useEffect, useMemo, useState, type KeyboardEvent } from "react"
import { Breadcrumbs, Button, Input } from "@heroui/react"
import {
  MapPin,
  MessagesSquare,
  Target,
  CalendarRange,
  ClipboardPaste,
  Radio,
  Columns2,
  Unlink2,
  TextSelect,
  BookMarked,
  Brain,
  Waypoints,
  Tags,
  SlidersHorizontal,
  Clapperboard,
  FileCog,
  Printer,
  SeparatorHorizontal,
  History,
  Layers3,
  Check,
  BookOpen,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  CornerDownRight,
  Ellipsis,
  Focus,
  FolderInput,
  FolderTree,
  GitFork,
  GripVertical,
  Link2,
  Play,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  Keyboard,
  AlignLeft,
  MessageSquare,
  Parentheses,
  AlignRight,
  Pencil,
  UsersRound,
} from "lucide-react"
import { Branches } from "./Branches"
import { useWritingAssist } from "./WritingAssist"
import { SpeakerPicker } from "./SpeakerPicker"
import { speakerAfter } from "./speakerModel"
import { AlternateButton, useAlternateLinks } from "./AlternateLinks"
import { AssetPicker } from "./Assets"
import { useT } from "./i18n"
import { pathToScene, sceneLimit, sceneStart } from "./outline"
import { Icon, Menu, StatusIcon, WritingArea, Popup } from "./ui"
import {
  canSplitAfter,
  makeBlock,
  number,
  sceneLabel,
  type Character,
  type Scene,
  type Kind,
  type Project,
  type Block,
  type Choice,
  type Status,
} from "./model"
import "./script-path.css"

const kinds = paragraphKinds
const symbols = {
  action: AlignLeft,
  dialogue: MessageSquare,
  parenthetical: Parentheses,
  transition: AlignRight,
}
export type ScriptAction =
  | "storyboard"
  | "conversations"
  | "bdSceneTitle"
  | "bdTagLine"
  | "beAddScene"
  | "rsLink"
  | "knLine"
  | "wctLine"
  | "pasteScript"
  | "objectives"
  | "chronology"
  | "spSetup"
  | "spPages"
  | "read"
  | "up"
  | "down"
  | "rename"
  | "delete"
  | "play"
  | "focus"
  | "inspector"
  | "shortcuts"
export type ScriptProps = {
  leadIns: () => void
  selected: string
  pick: (id: string) => void
  scene: Scene
  project: Project
  update: (p: Partial<Scene>, key?: string) => void
  change: (p: Project, key?: string) => void
  showLocation: (id: string) => void
  showStory: (id: string) => void
  showBeats: (anchor?: Moment, jump?: boolean) => void
  showGroup: (id: string) => void
  moveScene: () => void
  lineHistory: (id: string, locale?: string) => void
  showTiming: (id: string) => void
  choice: (c?: Choice, insert?: boolean | "variant") => void
  character: (c?: Character, blockId?: string, attach?: boolean, initialName?: string) => void
  go: (id: string, block?: string) => void
}
function focusLine(id: string, offset?: number) {
  const input = document.getElementById("b-" + id)
  if (!(input instanceof HTMLTextAreaElement) || !input.closest(".manuscript")) return
  input.focus()
  const pos = offset ?? input.value.length
  input.setSelectionRange(pos, pos)
}

function useScenePath(project: Project, scene: Scene) {
  const { outline } = project
  return useMemo(() => (outline ? pathToScene(outline, scene.id) : []), [outline, scene.id])
}

export function Script({
  scene,
  project,
  canShare,
  change,
  showStory,
  showBeats,
  showGroup,
  showLocation,
  selected: active,
  pick: set,
  update,
  choice,
  lineHistory,
  showTiming,
  character,
  go,
  command,
  undo,
  canUndo,
  canRedo,
  focused,
  flush,
  applyRange,
  applySplit,
  passageFocus,
  writing,
  typewriter,
  writingKeys,
  keyHints,
  configureKeys,
  collections,
  path: route,
  beginPath,
  planPath,
  view,
  setView,
  cuts,
}: ScriptProps & {
  canShare?: boolean
  flush: () => Promise<Project>
  applyRange: ApplyRange
  applySplit: (base: Project, draft: Project) => Promise<Project>
  passageFocus: PassageFocus
  writing: string
  typewriter: Preferences["typewriter"]
  writingKeys: WritingKeys
  keyHints: boolean
  configureKeys: () => void
  collections: ReadingControls
  path?: PathControls
  beginPath: () => void
  planPath: () => void
  view: ScriptView
  setView: (v: ScriptView) => void
  cuts: CutEditor
  command: (action: ScriptAction, blockId?: string) => void
  undo: (redo?: boolean) => void
  canUndo: boolean
  canRedo: boolean
  focused: boolean
}) {
  const t = useT(),
    { blocks } = scene,
    index = project.scenes.indexOf(scene)

  // A keystroke must not rerender every neighbouring scene.
  const linkActions = useRef({ showStory, showLocation })
  useLayoutEffect(() => {
    linkActions.current = { showStory, showLocation }
  })
  const links = useMemo(
    () => ({
      storylines: project.storylines,
      locations: project.locations,
      showStory: (id: string) => linkActions.current.showStory(id),
      showLocation: (id: string) => linkActions.current.showLocation(id),
    }),
    [project.storylines, project.locations],
  )
  const { reading } = collections
  const selectedOrder = useMemo(
    () => (reading ? readingOrder(project.scenes, reading) : undefined),
    [reading, project.scenes],
  )
  const sequence = route?.sequence ?? selectedOrder
  const position = route?.position ?? (sequence ? sequence.indexOf(index) : index)
  const continuous = !!sequence || view !== "scene"
  const scope = sequence ? { start: 0, end: sequence.length } : flowScope(project, index, view)
  const root = useRef<HTMLElement>(null)
  useTypewriter(root, typewriter, scene.id)
  const reviews = useContext(ReviewContext)
  const alternates = useAlternateLinks()
  const [unplace, confirmDetach] = useState("")
  const tagged = useMemo(
    () => new Set(project.breakdown?.map((tag) => tag.anchor.blockId)),
    [project.breakdown],
  )
  const marks = useMemo(() => sceneMarks(project.storylines, scene.id), [project.storylines, scene.id])
  const marked = (id: string) => marks.get(anchorKey({ kind: "line", id }))
  const tracked = useMemo(
    () => new Set(project.worldTracks?.flatMap((track) => track.events.map((e) => e.blockId))),
    [project.worldTracks],
  )
  const knowledge = useMemo(() => {
    const ids = new Set<string>()
    for (const fact of project.facts ?? [])
      for (const event of fact.events) if (event.blockId) ids.add(event.blockId)
    return ids
  }, [project.facts])
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c])), [project.characters])
  const [picker, showPicker] = useState<{
    sceneId: string
    blockId: string
    source: Block[]
    whole?: boolean
    newName?: string
    anchor: HTMLElement
    start: number
    end: number
    direction: HTMLTextAreaElement["selectionDirection"]
  }>()
  const cueIndex =
    picker?.sceneId === scene.id && picker.source === blocks
      ? blocks.findIndex((b) => b.id === picker.blockId && b.kind === "dialogue")
      : -1
  const [nextCue, askSpeaker] = useState<PendingCue>()
  // A save acknowledgement keeps block identities. A replacement scene,
  // undo or external edit must not let an old cue replace the new text.
  useLayoutEffect(() => {
    if (nextCue && (nextCue.source.id !== scene.id || nextCue.source.blocks !== blocks)) askSpeaker(undefined)
    if (picker && cueIndex < 0) showPicker(undefined)
  }, [scene.id, blocks, nextCue, picker, cueIndex])
  const [cut, split] = useState("")
  const [together, shareLine] = useState<WritingTarget>()
  const path = useScenePath(project, scene)
  const sceneNumber = t("scene") + " " + sceneLabel(scene, index)
  const current = blocks.find((b) => b.id === active) ?? blocks[0]
  const kind = current?.kind ?? "action",
    Symbol = symbols[kind]
  const focus = (id: string, offset?: number) => requestAnimationFrame(() => focusLine(id, offset))
  // A fast typist can send the next character before the next animation
  // frame. Move to inserted lines in the commit that mounts their textarea.
  const pendingCaret = useRef<{
    id: string
    offset: number
    selection?: Pick<NonNullable<typeof picker>, "end" | "direction">
  } | null>(null)
  useLayoutEffect(() => {
    const target = pendingCaret.current
    pendingCaret.current = null
    // The speaker popover may still keep the editor inert until React
    // finishes unmounting it. Focus after cleanup but before another key.
    if (!target) return
    queueMicrotask(() => {
      if (!target.selection) return focusLine(target.id, target.offset)
      const input = document.getElementById("b-" + target.id)
      if (!(input instanceof HTMLTextAreaElement) || document.querySelector('[aria-modal="true"]')) return
      input.focus({ preventScroll: true })
      input.setSelectionRange(target.offset, target.selection.end, target.selection.direction)
    })
  }, [active, blocks, nextCue, picker])
  const passage = usePassage({ scene, active, set, go, focus, flush, applyRange, passageFocus, cuts })
  const dual = useDualDialogue(blocks, set, focus, patch)
  const speech = dual.layout.speeches[cueIndex]
  const whole = picker?.whole && speech && speech.count > 1 ? speech : undefined
  const formatting = useScriptEmphasis(current, patch, scene.id)
  const assist = useWritingAssist({
    project,
    scene,
    mode: writing,
    change,
    update,
    active: current,
    complete: formatting.complete,
    disabled: !!(passage.range || picker || nextCue || cut || unplace),
  })
  const currentIndex = blocks.indexOf(current)
  const pairing = pairChange(dual.layout, currentIndex)
  useEffect(() => {
    const el = active ? document.getElementById("b-" + active) : null
    if (el && document.activeElement !== el && !document.activeElement?.matches(".manuscript .slug")) {
      const pane = el.closest(".page-scroll")!
      const a = el.getBoundingClientRect(),
        p = pane.getBoundingClientRect()
      if (a.top < p.top + 35 || a.bottom > p.bottom - 8) pane.scrollTop += a.top - p.top - p.height * 0.36
    }
  }, [active])
  function patch(id: string, change: Partial<Block>, editing = false) {
    if (editing || change.speaker !== undefined || "pageBreakBefore" in change) dual.remember(id)
    update({ blocks: blocks.map((b) => (b.id === id ? { ...b, ...change } : b)) }, editing ? id : undefined)
  }
  function chooseSpeaker(b: Block, anchor: HTMLElement) {
    const input = document.getElementById("b-" + b.id) as HTMLTextAreaElement | null
    set(b.id)
    showPicker({
      sceneId: scene.id,
      blockId: b.id,
      source: blocks,
      anchor,
      start: input?.selectionStart ?? 0,
      end: input?.selectionEnd ?? 0,
      direction: input?.selectionDirection ?? "none",
    })
  }
  function restoreCue() {
    showPicker(undefined)
    if (!picker) return
    const { blockId, start, end, direction } = picker
    pendingCaret.current = { id: blockId, offset: start, selection: { end, direction } }
  }
  function changeKind(b: Block, kind: Kind) {
    patch(b.id, {
      kind,
      cueExtension: kind === "dialogue" ? b.cueExtension : undefined,
      speaker: kind === "dialogue" ? b.speaker || speakerAfter(scene, blocks.indexOf(b) - 1, cast) : "",
    })
    focus(b.id)
  }
  function insert(at: number, kind: Kind, left?: string, right = "") {
    const speaker = right ? blocks[at].speaker : kind === "dialogue" ? speakerAfter(scene, at, cast) : ""
    const b = makeBlock(kind, right, speaker)
    if (right && kind === "dialogue" && blocks[at].cueExtension) b.cueExtension = blocks[at].cueExtension
    const next = blocks.slice()
    if (left !== undefined) {
      const from = next[at]
      next[at] = { ...from, text: left, emphasis: clip(from.emphasis, 0, left.length) }
      if (from.emphasis) b.emphasis = clip(from.emphasis, from.text.length - right.length, from.text.length)
    }
    next.splice(at + 1, 0, b)
    writeParagraph({ blocks: next, active: b, offset: 0 })
  }
  function writeParagraph(edit: ParagraphEdit, created?: Character) {
    if (created) {
      change({
        ...project,
        characters: [...project.characters, created],
        scenes: project.scenes.map((s) => (s === scene ? { ...s, blocks: edit.blocks } : s)),
      })
    } else if (edit.blocks !== blocks) update({ blocks: edit.blocks })
    pendingCaret.current = { id: edit.active.id, offset: edit.offset }
    set(edit.active.id)
  }
  function remove(i: number, confirmed = false) {
    if (!blocks[i]) return
    if (!confirmed && (knowledge.has(blocks[i].id) || tracked.has(blocks[i].id) || marked(blocks[i].id)))
      return confirmDetach(blocks[i].id)
    const next = blocks.filter((_, idx) => idx !== i)
    update({ blocks: next })
    if (next.length) {
      const previous = next[Math.max(0, i - 1)].id
      set(previous)
      focus(previous)
    }
  }
  function returnTo(id: string, where: "start" | "end" | "keep") {
    requestAnimationFrame(() => {
      if (document.querySelector('[aria-modal="true"]')) return
      const input = id ? document.getElementById("b-" + id) : root.current?.querySelector(".manuscript .slug")
      if (!(input instanceof HTMLTextAreaElement) || !input.closest(".manuscript")) return
      input.focus({ preventScroll: true })
      if (where !== "keep") {
        const caret = where === "end" ? input.value.length : 0
        input.setSelectionRange(caret, caret)
      }
      // Avoid issuing a second scroll for a heading already positioned by
      // the scene jump. A native webview can restore a stale scroll offset.
      const pane = input.closest(".page-scroll")?.getBoundingClientRect()
      const box = input.getBoundingClientRect()
      if (!pane || box.top < pane.top || box.bottom > pane.bottom)
        input.scrollIntoView({ block: "nearest", inline: "nearest" })
    })
  }
  const lastField = useRef<HTMLTextAreaElement | null>(null)
  function back() {
    const field = lastField.current
    returnTo(field?.isConnected && field.matches(".manuscript .slug") ? "" : active, "keep")
  }
  function step(by: number, atEnd = false) {
    const next = position + by
    if (next < scope.start || next >= scope.end) return false
    const to = project.scenes[sequence?.[next] ?? next]
    const id = atEnd ? (to.blocks.at(-1)?.id ?? "") : ""
    if (route) route.visit(route.present[next].at, id)
    else go(to.id, id)
    returnTo(id, atEnd ? "end" : "start")
    return true
  }
  function edge(e: KeyboardEvent<HTMLTextAreaElement>, i: number) {
    if (
      e.nativeEvent.isComposing ||
      e.nativeEvent.keyCode === 229 ||
      e.defaultPrevented ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return false
    const input = e.currentTarget
    const start = input.selectionStart
    if (e.altKey && (e.key === "PageUp" || e.key === "PageDown")) {
      step(e.key === "PageUp" ? -1 : 1)
    } else if (e.altKey || input.selectionEnd !== start) return false
    else if (e.key === "ArrowUp" && !start && i === 0) returnTo("", "start")
    else if (e.key === "ArrowUp" && !start && i === -1) {
      if (!step(-1, true)) return false
    } else if (e.key === "ArrowDown" && start === input.value.length) {
      if (i === -1 && blocks.length) focus(blocks[0].id, 0)
      else if (i !== blocks.length - 1 || !step(1)) return false
    } else return false
    e.preventDefault()
    return true
  }
  function keys(e: KeyboardEvent<HTMLTextAreaElement>, i: number, b: Block) {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
      e.preventDefault()
      if (!e.repeat) showBeats({ kind: "line", id: b.id })
      return
    }
    if (formatting.shortcut(e) || passage.keys(e, i) || dual.shortcut(e, i)) return
    if (continuous && edge(e, i)) return
    const { selectionStart: start, selectionEnd: end } = e.currentTarget
    if ((e.key === "Tab" || e.key === "Enter") && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const stroke = e.key === "Tab" ? "tab" : "enter"
      const action = writingKeys[b.kind][stroke]
      if (action === "cycle") {
        e.preventDefault()
        changeKind(b, kinds[(kinds.indexOf(b.kind) + 1) % kinds.length])
        return
      }
      const plan = nextParagraph(scene, i, cast, action, stroke, start, end)
      if (plan) {
        e.preventDefault()
        // The picker mounts before this event reaches the document. Don't
        // let its focus scope process the same Tab a second time.
        e.stopPropagation()
        if (action === "speaker") askSpeaker({ source: scene, plan, anchor: e.currentTarget, offset: start })
        else writeParagraph(plan)
        return
      }
    }
    if (
      b.kind === "dialogue" &&
      !e.shiftKey &&
      !e.altKey &&
      ((e.key === "F2" && !e.ctrlKey && !e.metaKey) || (e.key === "2" && (e.ctrlKey || e.metaKey)))
    ) {
      const anchor = document.getElementById("cue-" + b.id) ?? e.currentTarget
      if (anchor) {
        e.preventDefault()
        chooseSpeaker(b, anchor)
      }
    } else if ((e.ctrlKey || e.metaKey) && /^[1-4]$/.test(e.key)) {
      e.preventDefault()
      changeKind(b, kinds[Number(e.key) - 1])
    } else if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      if (start === 0 && end === 0 && b.text) {
        // Insert above the existing line without moving its content to a new ID.
        insert(i - 1, "action")
        return
      }
      const next =
        end < b.text.length
          ? b.kind
          : b.kind === "parenthetical" || b.kind === "dialogue"
            ? "dialogue"
            : "action"
      insert(i, next, b.text.slice(0, start), b.text.slice(end))
    } else if (e.key === "Backspace" && !b.text && blocks.length > 1) {
      e.preventDefault()
      remove(i)
    } else if (e.key === "ArrowUp" && start === 0 && end === 0 && i > 0 && !e.shiftKey) {
      e.preventDefault()
      focus(blocks[i - 1].id)
    } else if (e.key === "ArrowDown" && start === b.text.length && i < blocks.length - 1 && !e.shiftKey) {
      e.preventDefault()
      focus(blocks[i + 1].id, 0)
    }
  }
  // Only the active sheet owns editing commands, dialogs and the selection.
  const manuscript = {
    header: (
      <>
        <div className="row scene-no">
          {path.length > 2 && (
            <Menu
              label={t("parentGroup")}
              style="script-ancestors"
              items={path.slice(0, -2).map((group) => ({
                id: group.id,
                label: group.title,
                icon: <FolderTree />,
              }))}
              select={showGroup}
            >
              <FolderTree />
            </Menu>
          )}
          {path.length ? (
            <Breadcrumbs aria-label={t("outline")} className="script-path">
              {path.slice(-2).map((group) => (
                <Breadcrumbs.Item key={group.id} onPress={() => showGroup(group.id)}>
                  <span className="ellipsis" title={group.title}>
                    {group.title}
                  </span>
                </Breadcrumbs.Item>
              ))}
              <Breadcrumbs.Item>{sceneNumber}</Breadcrumbs.Item>
            </Breadcrumbs>
          ) : (
            <>
              {!project.outline && scene.section && (
                <span className="ellipsis" title={scene.section}>
                  {scene.section} /
                </span>
              )}
              <span className="script-number">{sceneNumber}</span>
            </>
          )}
          <span className="spacer" />
          <ReviewMark kind="scene" id={scene.id} />
          {!passage.range && !continuous && (
            <FlowMenu view={view} set={setView} open={collections.open} beginPath={beginPath} planPath={planPath} />
          )}
          {!passage.range && assist.menu}
          <Menu
            label={t("sceneMenu")}
            style="tool"
            items={[
              { id: "cuts", label: t("cutTitle"), icon: <BookMarked /> },
              { id: "rename", label: t("rename"), icon: <Pencil /> },
              { id: "play", label: t("current"), icon: <Play /> },
              { id: "beats", label: t("cbBeats"), icon: <Layers3 /> },
              { id: "objectives", label: t("objScene"), icon: <Target /> },
              { id: "bdSceneTitle", label: t("bdSceneTitle"), icon: <Tags /> },
              { id: "beAddScene", label: t("beAddScene"), icon: <Plus /> },
              { id: "chronology", label: t("chronology"), icon: <CalendarRange /> },
              { id: "spSetup", label: t("spSetup"), icon: <FileCog /> },
              { id: "spPages", label: t("spPages"), icon: <Printer /> },
              { id: "up", label: t("up"), disabled: index === 0, icon: <ArrowUp /> },
              {
                id: "down",
                label: t("down"),
                disabled: index === project.scenes.length - 1,
                icon: <ArrowDown />,
              },
              {
                id: "delete",
                label: t("delete"),
                danger: true,
                disabled: project.scenes.length < 2,
                icon: <Trash2 />,
              },
            ]}
            select={(id) =>
              id === "cuts" ? cuts.open() : id === "beats" ? showBeats() : command(id as ScriptAction)
            }
          >
            <Ellipsis />
          </Menu>
        </div>
        <h1>
          <Button variant="ghost" className="scene-title" onPress={() => command("rename")}>
            {scene.title}
          </Button>
        </h1>
        {(scene.omitted || scene.pageBreakBefore) && (
          <div className="script-print-note">
            {scene.omitted && <span>{t("spOmitNotice")}</span>}
            {scene.pageBreakBefore && <span>{t("spManual")}</span>}
          </div>
        )}
      </>
    ),
    paper: { ...formatting.paper, ...assist.events },
    slug: (
      <WritingArea
        style="slug"
        focus={() => {
          if (passage.range) passage.finish(false)
        }}
        label={t("heading")}
        value={scene.heading}
        placeholder={t("heading")}
        change={(value) => update({ heading: value.replace(/[\r\n]+/g, " ") }, "heading")}
        keys={(e) => {
          if (continuous && edge(e, -1)) return
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault()
            if (blocks.length) focus(blocks[0].id, 0)
            else insert(-1, "action")
          }
        }}
      />
    ),
    rows: (
      <ScriptRows
        blocks={blocks}
        active={active}
        layout={dual.layout}
        split={passage.range ? undefined : (pair) => dual.toggle(pair.right)}
      >
        {(b, i) => {
          const range = dual.layout.speeches[i]
          const header = dual.layout.cueAt(i)
          const continuation = b.kind === "dialogue" && range && i !== range.first && !dual.layout.paired[i]
          const cue = continuation ? i : header
          const speaker = cue >= 0 ? cast.get(blocks[cue].speaker) : undefined
          const name = speaker && [speaker.name, blocks[cue].cueExtension].filter(Boolean).join(" ")
          const pairing = pairChange(dual.layout, i)
          if (passage.range)
            return (
              <PassageRow
                key={b.id}
                p={passage}
                b={b}
                i={i}
                cue={header >= 0}
                name={name}
                color={speaker?.color}
              />
            )
          return (
            <div
              key={b.id}
              data-alt-id={b.id}
              data-continuation={(range && range.start !== i) || undefined}
              data-speech-target={(whole && range === whole) || undefined}
              data-collection-hit={
                (reading?.ids.has(scene.id) && relevantLine(b, reading.settings)) || undefined
              }
              data-selected={active === b.id}
              className={"paragraph " + b.kind}
            >
              {b.pageBreakBefore && <div className="script-break">{t("spManual")}</div>}
              {dual.layout.paused(i) && <DualPending open={() => dual.explain(b.id)} />}
              <span
                className="lineno"
                {...alternates?.marker(b.id)}
                style={marked(b.id) ? { borderBottom: "2px solid " + marked(b.id)?.color } : undefined}
                title={marked(b.id)?.names.join("\n")}
              >
                {number(i)}
              </span>
              <ReviewMark kind="block" id={b.id} index={i} text={b.text} />
              <Menu
                label={t("more") + " " + (i + 1)}
                style="grip tool"
                items={[
                  { id: "add", label: t("paragraph"), icon: <Plus /> },
                  ...(pairing || b.kind === "dialogue" || b.kind === "parenthetical"
                    ? [
                        {
                          id: "dual",
                          label: t(pairing?.label ?? "dualTitle"),
                          icon: pairing?.label === "dualSplit" ? <Unlink2 /> : <Columns2 />,
                        },
                      ]
                    : []),
                  {
                    id: "beats",
                    label: t("cbBeats"),
                    icon: <Layers3 style={{ color: marked(b.id)?.color }} />,
                  },
                  { id: "bdTagLine", label: t("bdTagLine"), icon: <Tags /> },
                  { id: "knLine", label: t("knLine"), icon: <Brain /> },
                  { id: "wctLine", label: t("wctLine"), icon: <Waypoints /> },
                  ...(b.kind === "dialogue" ? [{ id: "rsLink", label: t("rsLink"), icon: <Radio /> }] : []),
                  { id: "passage", label: t("pgSelect"), icon: <TextSelect /> },
                  ...(range && range.end - range.start > 1
                    ? [{ id: "speech", label: t("spkSelectSpeech"), icon: <MessageSquare /> }]
                    : []),
                  { id: "pasteScript", label: t("pasteScript"), icon: <ClipboardPaste /> },
                  ...(alternates?.items ?? []),
                  { id: "history", label: t("revLine"), icon: <History /> },
                  { id: "storyboard", label: t("storyboard"), icon: <Clapperboard /> },
                  { id: "timing", label: t("tmTitle"), icon: <SlidersHorizontal /> },
                  {
                    id: "pageBreak",
                    label: t(b.pageBreakBefore ? "spJoin" : "spStartHere"),
                    icon: <SeparatorHorizontal />,
                  },
                  ...(reviews ? [{ id: "comment", label: t("noteAdd"), icon: <MessageSquare /> }] : []),
                  {
                    id: "split",
                    label: t("splitScene"),
                    icon: <GitFork />,
                    disabled: project.scenes.length >= sceneLimit || !canSplitAfter(blocks, i, dual.layout),
                  },
                  { id: "up", label: t("up"), disabled: i === 0, icon: <ArrowUp /> },
                  {
                    id: "down",
                    label: t("down"),
                    disabled: i === blocks.length - 1,
                    icon: <ArrowDown />,
                  },
                  { id: "delete", label: t("delete"), danger: true, icon: <Trash2 /> },
                ]}
                select={(id) => {
                  if (id === "beats") showBeats({ kind: "line", id: b.id })
                  else if (id === "delete") remove(i)
                  else if (id === "dual") dual.toggle(i)
                  else if (id === "passage") passage.begin(i)
                  else if (id === "speech" && range) passage.begin(range.start, range.end - 1)
                  else if (
                    id === "bdTagLine" ||
                    id === "knLine" ||
                    id === "wctLine" ||
                    id === "pasteScript" ||
                    id === "rsLink"
                  )
                    command(id, b.id)
                  else if (id === "alternates") alternates?.open(b.id)
                  else if (id === "history") lineHistory(b.id)
                  else if (id === "storyboard") command("storyboard", b.id)
                  else if (id === "timing") showTiming(b.id)
                  else if (id === "pageBreak")
                    patch(b.id, { pageBreakBefore: b.pageBreakBefore ? undefined : true })
                  else if (id === "comment") reviews?.start(selectedBlock(scene.id, b.id, b.text))
                  else if (id === "split") split(b.id)
                  else if (id === "add") insert(i, "action")
                  else passage.move(id === "up" ? -1 : 1, selectRange(blocks, i), b.text.length)
                }}
              >
                {marked(b.id) ? (
                  <Layers3 size={15} style={{ color: marked(b.id)?.color }} />
                ) : (
                  <GripVertical size={15} />
                )}
              </Menu>
              {cue >= 0 && (
                <Button
                  id={"cue-" + blocks[cue].id}
                  size="sm"
                  variant="ghost"
                  aria-label={t("speaker") + " " + (cue + 1)}
                  className={continuation ? "speech-more" : "speaker"}
                  aria-description={name}
                  aria-haspopup="dialog"
                  aria-expanded={cueIndex === cue}
                  onPress={(e) => {
                    if (e.target instanceof HTMLElement) chooseSpeaker(blocks[cue], e.target)
                  }}
                >
                  <span
                    title={t("spkQuick") + " · F2"}
                    style={{
                      color: speaker
                        ? "color-mix(in srgb, " + speaker.color + " 72%, var(--foreground))"
                        : undefined,
                    }}
                  >
                    {speaker?.name ?? t("speaker")}
                    {blocks[cue].cueExtension && (
                      <span className="voice-extension"> {blocks[cue].cueExtension}</span>
                    )}
                  </span>
                  {continuation ? <CornerDownRight size={14} /> : <ChevronDown size={13} />}
                </Button>
              )}
              <WritingArea
                key="entry"
                id={"b-" + b.id}
                label={t(b.kind) + " " + (i + 1)}
                placeholder={t(b.kind === "action" ? "write" : b.kind)}
                value={b.text}
                emphasis={b.emphasis ?? []}
                change={(text, input) => formatting.edit(b, text, input)}
                focus={() => set(b.id)}
                keys={(e) => keys(e, i, b)}
              />
            </div>
          )
        }}
      </ScriptRows>
    ),
    tail: (
      <>
        <Button
          variant="ghost"
          size="sm"
          className="append"
          onPress={() => {
            if (passage.range) passage.finish(false)
            insert(blocks.length - 1, "action")
          }}
        >
          <Plus />
          {t("paragraph")}
        </Button>
        <div className="branch-head row">
          <GitFork />
          {t("choices")}
          <span className="spacer" />
          <Icon label={t("chManage")} run={() => command("conversations")}>
            <MessagesSquare />
          </Icon>
          <Icon label={t("newChoice")} run={() => choice()}>
            <Plus />
          </Icon>
        </div>
        <Branches
          {...{ lineHistory, scene, project, change, choice, go, update, character, showBeats, marks }}
        />
        {nextCue && nextCue.source.id === scene.id && nextCue.source.blocks === blocks && (
          <NextSpeaker
            project={project}
            pending={nextCue}
            cast={cast}
            cancel={() => {
              askSpeaker(undefined)
              pendingCaret.current = { id: nextCue.anchor.id.slice(2), offset: nextCue.offset }
            }}
            commit={(speaker, created) => {
              askSpeaker(undefined)
              const { plan } = nextCue
              writeParagraph({ ...plan, blocks: recastLine(plan.blocks, plan.active.id, speaker) }, created)
            }}
          />
        )}
        {picker && cueIndex >= 0 && picker.newName !== undefined && whole && (
          <CharacterDialog
            project={project}
            initialName={picker.newName}
            close={restoreCue}
            save={(person) => {
              const lines = recastSpeech(blocks, whole, person.id)
              change({
                ...project,
                characters: [...project.characters, person],
                scenes: project.scenes.map((s) => (s === scene ? { ...s, blocks: lines } : s)),
              })
              restoreCue()
            }}
          />
        )}
        {picker && cueIndex >= 0 && picker.newName === undefined && (
          <SpeakerPicker
            key={picker.blockId}
            scene={scene}
            index={cueIndex}
            cast={cast}
            anchor={picker.anchor}
            cancel={restoreCue}
            paired={!!dual.layout.paired[cueIndex]}
            scope={
              speech && speech.count > 1
                ? {
                    speech,
                    whole: !!whole,
                    set: (whole) => showPicker({ ...picker, whole }),
                  }
                : undefined
            }
            extend={(value) => {
              if (value !== blocks[cueIndex].cueExtension) {
                dual.remember(picker.blockId)
                update({
                  blocks: whole
                    ? placeVoice(blocks, whole, value)
                    : withExtension(blocks, dual.layout.paired[cueIndex], cueIndex, value),
                })
              }
              restoreCue()
            }}
            choose={(speaker) => {
              if (speaker !== blocks[cueIndex].speaker) {
                dual.remember(picker.blockId)
                update({
                  blocks: whole
                    ? recastSpeech(blocks, whole, speaker)
                    : recastLine(blocks, picker.blockId, speaker),
                })
              }
              restoreCue()
            }}
            create={(name) => {
              if (whole) return showPicker({ ...picker, newName: name })
              showPicker(undefined)
              character(undefined, picker.blockId, false, name)
            }}
            profile={(person) => {
              showPicker(undefined)
              character(person)
            }}
          />
        )}
        {unplace && (
          <Popup
            title={t("delete")}
            close={() => confirmDetach("")}
            button={t("delete")}
            danger
            submit={() => {
              remove(
                blocks.findIndex((b) => b.id === unplace),
                true,
              )
              confirmDetach("")
            }}
          >
            {marked(unplace) && (
              <p>
                {t("baDetach")} {marked(unplace)?.names.join(", ")}
              </p>
            )}
            {knowledge.has(unplace) && <p>{t("knDetach")}</p>}
            {tracked.has(unplace) && <p>{t("wctDetachLine")}</p>}
          </Popup>
        )}
        {cut && (
          <SceneSplit {...{ project, scene, flush, applySplit }} after={cut} close={() => split("")} />
        )}
        {!scene.choices.length && <small>{t("end")}</small>}
      </>
    ),
  }
  return (
    <section
      className="script-pane"
      ref={root}
      onFocusCapture={(e) => {
        if (e.target instanceof HTMLTextAreaElement && e.target.closest(".screenplay"))
          lastField.current = e.target
      }}
    >
      <PassageDialog p={passage} />
      {route && route.desk !== undefined && <PathDialog project={project} controls={route} edit={choice} />}
      {assist.overlay}
      {dual.dialog}
      {passage.range ? (
        <PassageTools p={passage} blocks={blocks} />
      ) : (
        <div className="edit-tools row">
          <Icon label={t("undo")} run={() => undo()} disabled={!canUndo}>
            <Undo2 />
          </Icon>
          <Icon label={t("redo")} run={() => undo(true)} disabled={!canRedo}>
            <Redo2 />
          </Icon>
          <i className="divider" />
          <Menu
            label={t("block")}
            style="type-btn"
            items={kinds.map((id) => {
              const Glyph = symbols[id]
              return { id, label: t(id), icon: <Glyph /> }
            })}
            select={(k) => (current ? changeKind(current, k as Kind) : insert(-1, k as Kind))}
          >
            <Symbol />
            <span className="ellipsis">{t(kind)}</span>
            <ChevronDown size={13} />
          </Menu>
          <i className="divider" />
          {kinds.map((id, i) => {
            const Glyph = symbols[id]
            return (
              <Icon
                key={id}
                label={t(id) + " · " + accelerator(String(i + 1))}
                className={"tool-kind " + (kind === id ? "chosen" : "")}
                run={() => (current ? changeKind(current, id) : insert(-1, id))}
              >
                <Glyph />
              </Icon>
            )
          })}
          {current && (
            <Icon
              label={t(pairing?.label ?? "dualTitle") + " · " + dualShortcut}
              className={"dual-tool" + (pairing?.label === "dualSplit" ? " chosen" : "")}
              run={() => dual.toggle(currentIndex)}
            >
              <Columns2 />
            </Icon>
          )}
          {current && <EmphasisTools {...formatting.tools} />}
          <span className="spacer" />
          {current && (
            <Icon label={t("pgSelect")} run={() => passage.begin(blocks.indexOf(current))}>
              <TextSelect />
            </Icon>
          )}
          {current && canShare !== undefined && !scene.omitted && (
            <Icon
              label={t("wtTitle")}
              run={() =>
                shareLine({
                  id: project.id,
                  sceneId: scene.id,
                  lineId: current.id,
                  revision: project.revision,
                  position: index,
                  title: scene.title,
                  line: currentIndex + 1,
                  text: current.text,
                })
              }
            >
              <UsersRound />
            </Icon>
          )}
          {current && <AlternateButton place="toolbar" id={current.id} />}
          {current && (
            <Icon
              label={t("cbBeats") + " · " + t("line") + " " + (currentIndex + 1)}
              className={"story-beat-tool" + (marked(current.id) ? " chosen" : "")}
              run={() => showBeats({ kind: "line", id: current.id })}
            >
              <Layers3 />
            </Icon>
          )}
          <Icon
            label={t("bdTagLine")}
            className={current && tagged.has(current.id) ? "chosen" : ""}
            run={() => command("bdTagLine", current?.id)}
          >
            <Tags />
          </Icon>
          {current && (
            <Icon
              label={t("knLine")}
              className={knowledge.has(current.id) ? "chosen" : ""}
              run={() => command("knLine", current.id)}
            >
              <Brain />
            </Icon>
          )}
          {current && !!project.world?.entries.length && (
            <Icon
              label={t("wctLine")}
              className={tracked.has(current.id) ? "chosen" : ""}
              run={() => command("wctLine", current.id)}
            >
              <Waypoints />
            </Icon>
          )}
          <Menu
            style="tool script-overflow"
            label={t("more") + " · " + t("script")}
            items={[
              { id: "read", label: t("read"), icon: <BookOpen /> },
              { id: "shortcuts", label: t("shortcuts"), icon: <Keyboard /> },
              { id: "focus", label: t(focused ? "leaveFocus" : "focus"), icon: <Focus /> },
            ]}
            select={(action) => command(action as ScriptAction)}
          >
            <Ellipsis />
          </Menu>
          <Icon className="script-extra" label={t("read")} run={() => command("read")}>
            <BookOpen />
          </Icon>
          <Icon className="script-extra" label={t("shortcuts")} run={() => command("shortcuts")}>
            <Keyboard />
          </Icon>
          <Icon
            className="script-extra"
            label={t(focused ? "leaveFocus" : "focus")}
            run={() => command("focus")}
          >
            <Focus />
          </Icon>
        </div>
      )}
      {continuous && !passage.range && (
        <FlowBar
          {...{ project, index, position, scope, view, collections, beginPath, planPath, route }}
          set={setView}
          step={step}
          back={back}
        />
      )}
      <ScriptFlow
        {...{ project, sequence, scope, view }}
        visits={route?.present}
        go={(id, block, visit) => {
          if (route && visit !== undefined) route.visit(visit, block)
          else go(id, block)
        }}
        index={position}
      >
        {(n, activate) => {
          const i = sequence?.[n] ?? n
          const page = project.scenes[i]
          const skipped = !route && sequence && n > 0 ? i - sequence[n - 1] - 1 : 0
          const context = reading && !reading.ids.has(page.id)
          return (
            <>
              {(skipped > 0 || context) && (
                <div className="flow-skipped">
                  {skipped > 0 && (
                    <span>
                      {t("clSkipped")} · {skipped}
                    </span>
                  )}
                  {context && <span>{t("clAdjacent")}</span>}
                </div>
              )}
              <ScriptSheet
                scene={page}
                filter={context ? undefined : reading?.settings}
                index={i}
                active={n === position}
                visit={route?.present[n].at}
                {...{ cast, activate, links }}
                {...(n === position ? manuscript : {})}
              />
              {route && <PathBoundary project={project} controls={route} item={route.present[n]} />}
            </>
          )
        }}
      </ScriptFlow>
      {together && current && current.id === together.lineId && together.sceneId === scene.id && (
        <WriteTogether
          target={together}
          available={!!canShare && together.revision === project.revision && current.text === together.text}
          close={() => shareLine(undefined)}
          denied={() => shareLine(undefined)}
          apply={(text) => {
            patch(current.id, reword(current, text))
            shareLine(undefined)
          }}
        />
      )}
      {keyHints && current && !passage.range && (
        <KeyHints keys={writingKeys} kind={current.kind} open={configureKeys} />
      )}
    </section>
  )
}

function toggleId(ids: string[] = [], id: string) {
  return ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]
}

export function Inspector({
  brief,
  leadIns,
  scene,
  project,
  update,
  character,
  choice,
  go,
  change,
  showLocation,
  showStory,
  showBeats,
  moveScene,
}: ScriptProps & { brief?: React.ReactNode }) {
  const t = useT()
  const path = useScenePath(project, scene)
  const incoming = useMemo(
    () => project.scenes.filter((s) => s.choices.some((c) => c.target === scene.id)),
    [project.scenes, scene.id],
  )
  const cast = project.characters.filter(
    (c) =>
      scene.castIds?.includes(c.id) ||
      scene.blocks.some((b) => b.speaker === c.id || b.meta?.listener === c.id),
  )
  const stories = sceneStories(project, scene)
  const lines = useMemo(() => new Map(scene.blocks.map((b, i) => [b.id, i + 1])), [scene.blocks])
  const exits = useMemo(() => new Map(scene.choices.map((c, i) => [c.id, i + 1])), [scene.choices])
  const location = project.locations?.find((l) => l.id === scene.locationId)
  const floors = location && project.floors?.filter((floor) => floor.locationId === location.id)
  const currentFloor = floors?.find((floor) => floor.id === scene.floorId)
  const [move, confirmMove] = useState<{ from: Scene; to: Scene; label: string }>()
  function place({ locationId, floorId, pin }: Scene) {
    update({ locationId, floorId, pin })
  }
  function assign(to: Scene, label: string) {
    if (to === scene) return
    if (scene.pin) confirmMove({ from: scene, to, label })
    else place(to)
  }
  const status: Status[] = ["draft", "review", "final"]
  return (
    <div className="inspector">
      <h2>
        <span className="ordinal">{sceneLabel(scene, project.scenes.indexOf(scene))}</span>
        {scene.title}
      </h2>
      <section>
        <div className="row spread">
          <h3>{t("status")}</h3>
          <Menu
            label={t("status")}
            style="status-btn"
            select={(id) => update({ status: id as Status })}
            items={status.map((id) => ({ id, label: t(id), icon: <StatusIcon status={id} /> }))}
          >
            <StatusIcon status={scene.status} />
            {t(scene.status)}
            <ChevronDown size={14} />
          </Menu>
        </div>
        {brief}
        {project.outline ? (
          <>
            <h3>{t("outline")}</h3>
            <div className="row script-parent">
              <span className="ellipsis" title={path.map((group) => group.title).join(" / ")}>
                {path.at(-1)?.title ?? t("groupRoot")}
              </span>
              <Button size="sm" variant="tertiary" onPress={moveScene}>
                <FolderInput />
                {t("moveTo")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <h3>{t("section")}</h3>
            <Input
              fullWidth
              className="section-input"
              aria-label={t("section")}
              value={scene.section ?? ""}
              placeholder={t("none")}
              onChange={(e) => update({ section: e.target.value }, "section")}
            />
          </>
        )}
        <h3>{t("synopsis")}</h3>
        <WritingArea
          label={t("synopsis")}
          value={scene.synopsis}
          placeholder={t("synopsisHint")}
          change={(synopsis) => update({ synopsis }, "synopsis")}
        />
      </section>
      <section className="scene-resource">
        <div className="row spread">
          <h3>{t("storylines")}</h3>
          <Menu
            style="tool"
            label={t("attach") + " · " + t("storylines")}
            items={[
              { id: "+", label: t("storylines"), icon: <Layers3 /> },
              ...(project.storylines?.map((a) => ({
                id: a.id,
                label: a.title,
                icon: stories.includes(a) ? <Check /> : null,
                disabled: a.beats.some((b) => b.sceneId === scene.id) && !scene.storylineIds?.includes(a.id),
              })) ?? []),
            ]}
            select={(id) =>
              id === "+" ? showStory("") : update({ storylineIds: toggleId(scene.storylineIds, id) })
            }
          >
            <Plus />
          </Menu>
        </div>
        {stories.map((a) => (
          <div key={a.id}>
            <Button className="entry" variant="ghost" onPress={() => showStory(a.id)}>
              <i style={{ background: a.color }} />
              <span className="ellipsis">{a.title}</span>
              <ArrowUpRight />
            </Button>
            {a.beats
              .filter((b) => b.sceneId === scene.id)
              .map((b) => (
                <Button
                  variant="ghost"
                  size="sm"
                  className="scene-beat"
                  key={b.id}
                  aria-label={t(b.anchor ? "noteGo" : "cbBeats") + " · " + b.title + " · " + a.title}
                  onPress={() => showBeats(b.anchor, !!b.anchor)}
                >
                  <span className="ellipsis" dir="auto">
                    {b.title}
                  </span>
                  {b.anchor && (
                    <small>
                      {b.anchor.kind === "line"
                        ? t("line") + " " + (lines.get(b.anchor.id) ?? "")
                        : t("objChoice") + " " + (exits.get(b.anchor.id) ?? "")}
                    </small>
                  )}
                  {b.anchor ? <ArrowUpRight /> : <Layers3 />}
                </Button>
              ))}
          </div>
        ))}
        <div className="row spread">
          <h3>{t("location")}</h3>
          <Menu
            style="tool"
            label={t("attach") + " · " + t("location")}
            items={[
              { id: "+", label: t("locations"), icon: <MapPin /> },
              { id: "*", label: t("none") },
              ...(project.locations?.map((l) => ({
                id: l.id,
                label: l.name,
                icon: location?.id === l.id ? <Check /> : null,
              })) ?? []),
            ]}
            select={(id) => {
              if (id === "+") return showLocation("")
              const next = project.locations?.find((l) => l.id === id)
              assign(setSceneLocation(scene, next?.id), next?.name ?? t("none"))
            }}
          >
            <ChevronDown />
          </Menu>
        </div>
        {location && (
          <Button className="entry" variant="ghost" onPress={() => showLocation(location.id)}>
            <MapPin />
            <span className="ellipsis">{location.name}</span>
            <ArrowUpRight />
          </Button>
        )}
        {!!floors?.length && (
          <div className="row spread">
            <span className="ellipsis">{currentFloor?.name ?? t("atMain")}</span>
            <Menu
              style="tool"
              label={t("atFloor")}
              items={[
                { id: "*", label: t("atMain"), icon: !currentFloor && <Check /> },
                ...floors.map((floor) => ({
                  id: floor.id,
                  label: floor.name,
                  icon: floor === currentFloor && <Check />,
                })),
              ]}
              select={(id) => {
                const next = floors.find((floor) => floor.id === id)
                assign(setSceneFloor(scene, next?.id), next?.name ?? t("atMain"))
              }}
            >
              <ChevronDown />
            </Menu>
          </div>
        )}
        {move?.from === scene && (
          <Popup
            title={t("moveTo") + " · " + move.label}
            close={() => confirmMove(undefined)}
            button={t("confirm")}
            submit={() => {
              place(move.to)
              confirmMove(undefined)
            }}
          >
            {t("atMoveConfirm")}
          </Popup>
        )}
      </section>
      <section>
        <div className="row spread">
          <h3>{t("cast")}</h3>
          <Menu
            style="tool"
            label={t("sceneCast")}
            items={[
              { id: "+", label: t("newCharacter"), icon: <Plus /> },
              ...project.characters.map((c) => ({
                id: c.id,
                label: c.name,
                icon: cast.includes(c) ? <Check /> : null,
                disabled:
                  scene.blocks.some((b) => b.speaker === c.id || b.meta?.listener === c.id) &&
                  !scene.castIds?.includes(c.id),
              })),
            ]}
            select={(id) =>
              id === "+"
                ? character(undefined, undefined, true)
                : update({ castIds: toggleId(scene.castIds, id) })
            }
          >
            <Plus />
          </Menu>
        </div>
        {cast.length === 0 && <small>{t("noCast")}</small>}
        {cast.map((c) => (
          <Button variant="ghost" key={c.id} className="cast-row" onPress={() => character(c)}>
            <Initials c={c} />
            <span className="ellipsis">{c.name}</span>
          </Button>
        ))}
      </section>
      <section>
        <div className="row spread">
          <h3>{t("choices")}</h3>
          <Icon label={t("newChoice")} run={() => choice()}>
            <Plus />
          </Icon>
        </div>
        {scene.choices.map((c) => (
          <div className="inspector-link" key={c.id}>
            <Button variant="ghost" onPress={() => choice(c)}>
              <GitFork />
              <span className="ellipsis">{c.label || t("continue")}</span>
            </Button>
            <Button variant="ghost" onPress={() => go(c.target)}>
              <Link2 />
              <span className="ellipsis">{project.scenes.find((s) => s.id === c.target)?.title}</span>
            </Button>
          </div>
        ))}
        {!scene.choices.length && <small>{t("end")}</small>}
      </section>
      <section className="incoming">
        <div className="row spread">
          <h3>{t("incoming")}</h3>
          <Icon label={t("liTitle")} run={leadIns}>
            <Waypoints />
          </Icon>
        </div>
        <Windowed key={scene.id} items={incoming} size={20} label={t("incoming")}>
          {(s) => (
            <Button variant="ghost" key={s.id} onPress={() => go(s.id)}>
              <Link2 />
              {s.title}
            </Button>
          )}
        </Windowed>
        {!incoming.length && <small>{t(sceneStart(project) === scene.id ? "start" : "none")}</small>}
      </section>
      <WorldReferences kind="scene" id={scene.id} key={scene.id} />
      <section className="scene-resource">
        <h3>{t("assets")}</h3>
        <AssetPicker
          project={project}
          change={change}
          ids={scene.assetIds ?? []}
          apply={(p, assetIds) =>
            change({ ...p, scenes: p.scenes.map((s) => (s.id === scene.id ? { ...s, assetIds } : s)) })
          }
        />
      </section>
      <section>
        <h3>{t("notes")}</h3>
        <WritingArea
          label={t("notes")}
          value={scene.notes}
          placeholder={t("notesHint")}
          change={(notes) => update({ notes }, "notes")}
        />
      </section>
    </div>
  )
}
export function Initials({ c }: { c: Character }) {
  return (
    <span
      className="initials"
      style={{
        background: c.color + "28",
        color: "color-mix(in srgb, " + c.color + " 70%,var(--foreground))",
      }}
    >
      {c.name
        .split(/\s+/)
        .slice(0, 2)
        .map((s) => s[0])
        .join("")
        .toUpperCase()}
    </span>
  )
}
