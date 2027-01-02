import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { ChevronDown, ChevronLeft, ChevronRight, Copy, Redo2, Save, Undo2, X } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import type { SceneContent } from "./draftJournal"
import { uid, type Asset, type Block, type Project, type Timing } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedParagraph } from "./ScriptRewrite"
import { SceneTiming } from "./SceneTiming"
import { SceneLookup, type ScenePage, type SceneRow } from "./SceneLookup"
import { TimingClipPicker } from "./TimingClipPicker"
import { patchTiming, sameTiming } from "./timing"
import { storyboardEdit } from "./shotModel"
import { saveShortcut } from "./shortcuts"
import { Icon, Popup } from "./ui"
import "./script-timing.css"

type SavedTiming = (SavedParagraph | Omit<SavedParagraph, "scene">) & { position?: number }

type Props = {
  id: string
  position: number
  current: SceneContent
  focus?: string
  panel?: string
  initialBoard?: boolean
  unsentEdits?: UnsentEdits
  close: (sceneId: string, revision: number | undefined, target?: string) => void
  saved: (previous: number, receipt: SavedTiming, label: "tmTitle" | "storyboard") => void
  denied: () => void
}
type Destination = Pick<SceneRow, "id" | "title" | "position">
type Visit = Destination & { revision: number; locate?: boolean }
type Source = {
  project: Project
  previous: Destination | null
  next: Destination | null
  previousBoard: Destination | null
  nextBoard: Destination | null
}
// Edits share all unchanged scene, media and line objects. A step can restore
// its exact picture references even after another shot changed or was removed.
type Step = { before: Project; after: Project; line?: string; key?: string }

async function openTiming(id: string, visit: Visit) {
  const { revision, id: sceneId } = visit
  let position = visit.position
  // An unrelated save can move the requested scene to a different directory page.
  if (visit.locate) {
    const page = await call<ScenePage>("scriptPage", { id, revision, locate: sceneId })
    const row = page.rows.find((row) => row.id === sceneId)
    if (!row || row.omitted) throw { code: "conflict" }
    position = row.position
  }
  const data = await call<Source>("scriptTiming", { id, revision, position, sceneId, navigation: true, storyboard: true })
  return { ...data, position }
}

export default function ScriptTiming({ id, position: start, current, focus, panel, initialBoard, unsentEdits, close, saved, denied }: Props) {
  const t = useT()
  const [base, setBase] = useState<Source & { position: number }>()
  const [visit, move] = useState<Visit | undefined>(() => ({
    id: current.scene.id, title: current.scene.title, position: start, revision: current.revision,
  }))
  const [failedVisit, retry] = useState<Visit>()
  const [lookup, browse] = useState(false)
  const [destination, prompt] = useState<Destination>()
  const trigger = useRef<HTMLButtonElement>(null)
  const places = useRef(new Map<string, string>())
  const restore = useRef(false)
  const scene = base?.project.scenes[0] ?? current.scene
  const revision = base?.project.revision ?? current.revision
  const position = base?.position ?? start
  const sceneId = scene.id
  const [project, load] = useState<Project>()
  const [board, setBoard] = useState(!!initialBoard || !!panel || !current.scene.blocks.length)
  const [initialPanel, targetPanel] = useState(panel)
  const previous = board ? base?.previousBoard : base?.previous
  const next = board ? base?.nextBoard : base?.next
  const uploaded = useRef(new Set<string>())
  const [selected, select] = useState(() => scene.blocks.find((b) => b.id === focus)?.id ?? scene.blocks[0]?.id ?? "")
  const [back, undo] = useState<Step[]>([])
  const [ahead, redo] = useState<Step[]>([])
  const [clip, pick] = useState<Block>()
  const [error, fail] = useState<Failure>()
  const [saving, wait] = useState(false)
  const [editor] = useState(uid)
  const sequence = useRef(0)
  const [pending, verify] = useState<{ number: number; next?: Destination }>()
  const [missed, notSaved] = useState(false)
  const busy = saving || !!visit || !!pending
  const [shortcut, requestSave] = useState(false)
  const [confirm, ask] = useState(false)
  const [copy, showCopy] = useState<"done" | "manual">()
  useEffect(() => {
    if (!visit) return
    let live = true
    openTiming(id, visit).then((source) => {
      if (!live) return
      const { blocks } = source.project.scenes[0]
      const linked = visit.id === current.scene.id && panel
        ? current.scene.shots?.flatMap((shot) => shot.panels).find((p) => p.id === panel)?.lineId
        : undefined
      const prior = places.current.get(visit.id) ?? linked ?? (visit.id === current.scene.id ? focus : undefined)
      if (visit.id !== current.scene.id) targetPanel(undefined)
      select(blocks.find((b) => b.id === prior)?.id ?? blocks[0]?.id ?? "")
      if (!blocks.length) setBoard(true)
      uploaded.current.clear()
      setBase(source)
      load(source.project)
      undo([])
      redo([])
      notSaved(false)
      showCopy(undefined)
      fail(undefined)
      move(undefined)
    }).catch((error) => {
      if (!live) return
      fail(error)
      retry(visit)
      move(undefined)
    })
    return () => { live = false }
  }, [id, visit, current.scene, focus, panel])
  useLayoutEffect(() => {
    if (busy || !restore.current) return
    restore.current = false
    trigger.current?.focus({ preventScroll: true })
  }, [busy])
  useLayoutEffect(() => {
    if (error?.code === "forbidden") denied()
  }, [error, denied])

  const draft = project?.scenes[0]
  // Never send the playback document back as a replacement scene.
  const payload = useMemo(() => {
    const changes = []
    if (draft) for (const [i, block] of draft.blocks.entries()) {
      if (!sameTiming(block.timing, scene.blocks[i].timing))
        changes.push({ lineId: block.id, timing: block.timing ?? null })
    }
    const storyboard = project && storyboardEdit(scene, project, uploaded.current)
    return { id, revision, sceneId, position, reconcile: true, changes, storyboard }
  }, [project, draft, scene, id, revision, sceneId, position])
  const dirty = payload.changes.length > 0 || !!payload.storyboard
  useLayoutEffect(() => {
    if (!dirty || !unsentEdits) return
    unsentEdits.current = () => JSON.stringify(payload, null, 2)
    return () => { unsentEdits.current = undefined }
  }, [dirty, payload, unsentEdits])
  useEffect(() => {
    if (!dirty && !saving) return
    function guard(event: Event) {
      event.preventDefault()
      if (!busy && !destination && event.type === "plotema:before-close") ask(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [busy, dirty, saving, destination])
  function apply(next: Project) {
    load(next)
    showCopy(undefined)
    retry(undefined)
    if (error?.code !== "conflict") fail(undefined)
  }
  function record(after: Project, line?: string, key?: string) {
    if (busy || !project || project === after) return
    const prior = back.at(-1)
    // Coalesce consecutive drag events on the same panel.
    if (key && prior?.key === key && !ahead.length)
      undo([...back.slice(0, -1), { ...prior, after }])
    else undo([...back.slice(-99), { before: project, after, line, key }])
    redo([])
    apply(after)
  }
  function change(index: number, timing?: Timing, asset?: Asset) {
    if (busy || !project || !draft || index < 0 || sameTiming(draft.blocks[index].timing, timing)) return
    const blocks = draft.blocks.slice()
    blocks[index] = { ...blocks[index], timing }
    const linked = new Set(blocks.map((b) => b.timing?.audioId))
    const assets = (project.assets ?? []).filter((a) => linked.has(a.id) || a.mime.startsWith("image/"))
    record({
      ...project,
      assets: asset && !assets.some((a) => a.id === asset.id) ? [...assets, asset] : assets,
      scenes: [{ ...draft, blocks }],
    }, blocks[index].id)
  }
  function travel(forward: boolean) {
    const steps = forward ? ahead : back
    const step = steps.at(-1)
    if (!step || !draft || busy) return
    undo(forward ? [...back, step] : back.slice(0, -1))
    redo(forward ? ahead.slice(0, -1) : [...ahead, step])
    if (step.line) select(step.line)
    setBoard(!step.line)
    apply(forward ? step.after : step.before)
  }
  function navigate(next: Visit) {
    // Keep the live draft and its undo stack until the target actually opens.
    places.current.delete(sceneId)
    places.current.set(sceneId, selected)
    if (places.current.size > 64) places.current.delete(places.current.keys().next().value!)
    restore.current = true
    prompt(undefined)
    fail(undefined)
    retry(undefined)
    move(next)
  }
  function chooseScene(next: Destination) {
    browse(false)
    if (next.id === sceneId || busy) return
    if (dirty) prompt(next)
    else navigate({ ...next, revision })
  }
  function cancel(target?: string) {
    if (saving) return
    if (visit && base) move(undefined)
    else if (dirty) ask(true)
    else close(sceneId, revision, target ?? (sceneId !== current.scene.id ? selected : undefined))
  }
  async function submit(next?: Destination) {
    if (saving || visit || !dirty || !base || !project || (!pending && error?.code === "conflict")) return
    const attempt = { editor, number: pending?.number ?? ++sequence.current }
    const destination = pending?.next ?? next
    notSaved(false)
    prompt(undefined)
    retry(undefined)
    wait(true)
    fail(undefined)
    const finish = (receipt: SavedTiming) => {
      saved(revision, receipt, payload.storyboard ? "storyboard" : "tmTitle")
      if (!destination) return close(sceneId, receipt.revision, selected)
      // The write is durable even if opening the next scene fails or is cancelled.
      const published = new Set(payload.storyboard?.images?.map((a) => a.id))
      const assets = project.assets?.filter((a) => !uploaded.current.has(a.id) || published.has(a.id))
      const committed = { ...project, assets, revision: receipt.revision, updatedAt: receipt.updatedAt }
      setBase({ ...base, project: committed, position: receipt.position ?? position })
      uploaded.current.clear()
      load(committed)
      undo([])
      redo([])
      navigate({ ...destination, revision: receipt.revision, locate: !!receipt.reconciledFrom })
    }
    try {
      if (!pending) {
        // A long picture track can dwarf its patch. The reader reloads on close.
        const receipt = await call<SavedTiming>("saveScriptTiming", {
          ...payload, attempt, receiptOnly: payload.storyboard || scene.shots?.length ? true : undefined,
        }).catch((e) => {
          if (!(e instanceof Error)) throw e
          verify({ number: attempt.number, next })
        })
        if (receipt) return finish(receipt)
      }
      // This authenticated lookup either recovers our exact revision or
      // cancels a late delivery. Matching cue values alone cannot prove ownership.
      const result = await call<{ saved: true; receipt: SavedTiming } | { saved: false }>(
        "checkScriptSceneSave", { id, sceneId, position, revision, attempt },
      )
      verify(undefined)
      if (result.saved) finish(result.receipt)
      else notSaved(true)
    } catch (e) {
      fail(e as Failure)
    } finally {
      wait(false)
    }
  }
  async function copyChanges() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2))
      showCopy("done")
    } catch {
      showCopy("manual")
    }
  }
  useEffect(() => {
    if (!shortcut) return
    requestSave(false)
    void submit()
  }, [shortcut])
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || e.altKey || !(e.ctrlKey || e.metaKey) ||
        !(e.target instanceof Element) || !e.target.closest('[role="dialog"]')?.classList.contains("pg-timing")) return
      const key = e.key.toLowerCase()
      if (key === "s" && !e.shiftKey) {
        e.preventDefault()
        // NumberField commits on blur. Submit from the next render so the
        // just-entered value is included even on the first edit.
        if (e.target instanceof HTMLInputElement) e.target.blur()
        if (!e.repeat) requestSave(true)
      } else if ((key === "z" || key === "y") && !e.target.closest("input,textarea")) {
        e.preventDefault()
        travel(key === "y" || e.shiftKey)
      }
    }
    window.addEventListener("keydown", keydown)
    return () => window.removeEventListener("keydown", keydown)
  })
  return (
    <Modal.Backdrop isOpen isDismissable={false} isKeyboardDismissDisabled={saving}
      onOpenChange={(open) => { if (!open) cancel() }}>
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="pg-timing" aria-label={t("tmTitle")}>
          <header className="row">
            <div className="pg-timing-scenes row">
              <Icon label={t("previous")} disabled={busy || !previous}
                run={() => { if (previous) chooseScene(previous) }}>
                <ChevronLeft />
              </Icon>
              <Button
                variant="ghost"
                size="sm"
                ref={trigger}
                className="pg-timing-title"
                aria-label={t("bdPickScene") + " · " + (position + 1) + " · " + scene.title}
                isDisabled={busy || !base}
                onPress={() => browse(true)}
              >
                <span className="ellipsis" title={scene.title}>{position + 1} · <bdi dir="auto">{scene.title}</bdi></span>
                <ChevronDown size={14} />
              </Button>
              <Icon label={t("next")} disabled={busy || !next}
                run={() => { if (next) chooseScene(next) }}>
                <ChevronRight />
              </Icon>
            </div>
            <small>{t("revision")} {revision}</small>
            <span className="spacer" />
            <Icon label={t("undo")} disabled={busy || !back.length} run={() => travel(false)}><Undo2 /></Icon>
            <Icon label={t("redo")} disabled={busy || !ahead.length} run={() => travel(true)}><Redo2 /></Icon>
            <Button
              size="sm"
              className="pg-timing-save"
              ref={saveShortcut}
              isDisabled={busy || !dirty || error?.code === "conflict"}
              aria-label={t("save")}
              onPress={() => void submit()}
            >
              {saving ? <Spinner size="sm" /> : <Save size={15} />}
              <span className="pg-timing-save-label">{t("save")}</span>
            </Button>
            <Icon label={t("close")} disabled={saving} run={() => cancel()}><X /></Icon>
          </header>
          {visit && base && (
            <div className="pg-cue-warning" role="status">
              <Spinner size="sm" aria-label={t("loading")} />
              <span className="ellipsis" dir="auto">{visit.title}</span>
              <Button variant="secondary" size="sm" onPress={() => move(undefined)}>{t("cancel")}</Button>
            </div>
          )}
          {(error || pending || (missed && dirty)) && (
            <div className="pg-cue-warning" role="alert">
              {pending ? (
                <>
                  <span>{t("swUnverified")}</span>
                  <Button size="sm" isDisabled={saving} onPress={() => void submit()}>{t("swCheckSave")}</Button>
                </>
              ) : missed && dirty ? t("swNotSaved") : null}
              {error && (error.code === "conflict" ? t("pgChanged") : failure(t, error))}
              {dirty && (
                <Button variant="secondary" size="sm" onPress={copyChanges}>
                  <Copy size={14} />{t(copy === "done" ? "refCopied" : "pgCopyChanges")}
                </Button>
              )}
              {copy === "manual" && <TextArea readOnly aria-label={t("pgCopyChanges")} value={JSON.stringify(payload, null, 2)} />}
              {failedVisit && <Button onPress={() => navigate(failedVisit)}>{t("retry")}</Button>}
            </div>
          )}
          {project && draft ? (
            <div className="pg-clock" inert={busy}>
              <SceneTiming
                project={project}
                scene={draft}
                selected={selected}
                choose={(_, id) => { if (id) select(id) }}
                go={(_, id) => cancel(id)}
                change={(next, key) => {
                  if (next.scenes[0].shots !== draft.shots) return record(next, undefined, key)
                  const blocks = next.scenes[0].blocks
                  const index = blocks.findIndex((b, i) => b !== draft.blocks[i])
                  if (index >= 0) change(index, blocks[index].timing)
                }}
                board={board}
                initialPanel={initialPanel}
                mode={(show, lineId) => {
                  targetPanel(undefined)
                  if (lineId) select(lineId)
                  setBoard(show)
                }}
                library={{ position, denied, uploaded: uploaded.current, storyboard: payload.storyboard }}
                pickAudio={pick}
                suspended={busy || !!clip || confirm || lookup || !!destination}
              />
            </div>
          ) : !error && <Spinner aria-label={t("loading")} />}
          {clip && project && draft && (
            <TimingClipPicker
              paged
              project={project}
              current={clip.timing?.audioId}
              denied={denied}
              close={() => pick(undefined)}
              choose={(asset) => {
                if (asset.id !== clip.timing?.audioId) {
                  const next = patchTiming(clip, { audioId: asset.id, offsetMs: undefined })
                  change(draft.blocks.indexOf(clip), next.timing, asset)
                }
                pick(undefined)
              }}
            />
          )}
          {lookup && (
            <Popup title={t("bdPickScene")} close={() => browse(false)}>
              <div className="pg-order pg-timing-lookup">
                <SceneLookup id={id} revision={revision} start={sceneId} selected={sceneId}
                  label={t("bdPickScene")} skipOmitted skipEmpty={!board} showCount pick={chooseScene} />
              </div>
            </Popup>
          )}
          {destination && (
            <Popup title={t("unsaved")} close={() => prompt(undefined)}>
              <dl className="pg-timing-route">
                <dt>{t("findHere")}</dt>
                <dd>{position + 1} · <bdi>{scene.title}</bdi></dd>
                <dt>{t("pgTo")}</dt>
                <dd>{destination.position + 1} · <bdi>{destination.title}</bdi></dd>
              </dl>
              <div className="pg-timing-choice">
                <Button isDisabled={error?.code === "conflict"} onPress={() => void submit(destination)}>
                  {t("tmSaveContinue")}
                </Button>
                <Button variant="secondary" onPress={() => prompt(undefined)}>{t("wcKeep")}</Button>
                <Button variant="danger-soft" onPress={() => navigate({ ...destination, revision })}>
                  {t("recDrop")}
                </Button>
              </div>
            </Popup>
          )}
          {confirm && (
            <Popup title={t("unsaved")} close={() => ask(false)} submit={() => close(sceneId, pending ? undefined : revision, selected)} button={t("recDrop")} danger>
              <Button variant="secondary" onPress={() => ask(false)}>{t("wcKeep")}</Button>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
