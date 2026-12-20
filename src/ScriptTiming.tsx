import { useEffect, useLayoutEffect, useMemo, useState } from "react"
import { Button, Input, Modal, Spinner, TextArea } from "@heroui/react"
import { AudioLines, Copy, Redo2, Save, Undo2, X } from "lucide-react"
import { call, latestScene, type Failure } from "./api"
import { failure, useT } from "./i18n"
import type { SceneContent } from "./draftJournal"
import type { Asset, Block, Project, Timing } from "./model"
import { sameDraft, type UnsentEdits } from "./sceneDraft"
import type { SavedParagraph } from "./ScriptRewrite"
import { SceneTiming } from "./SceneTiming"
import { Pager } from "./ScriptRoster"
import { patchTiming, sameTiming } from "./timing"
import { saveShortcut } from "./shortcuts"
import { Icon, Popup } from "./ui"
import "./script-timing.css"

type Props = {
  id: string
  position: number
  current: SceneContent
  focus?: string
  unsentEdits?: UnsentEdits
  close: (target?: string) => void
  saved: (receipt: SavedParagraph, target: string) => void
}
type Step = {
  index: number
  before?: Timing
  after?: Timing
  previousClip?: Asset
  nextClip?: Asset
}
type Page = { rows: Omit<Asset, "description">[]; matches: number; pageSize: number }

function AudioPicker({ project, choose, close }: {
  project: Project
  choose: (asset: Asset) => void
  close: () => void
}) {
  const t = useT()
  const { id, revision } = project
  const [query, search] = useState("")
  const [offset, move] = useState(0)
  const [retry, again] = useState(0)
  const key = JSON.stringify([id, revision, query, offset, retry])
  const [result, receive] = useState<{ key: string; page?: Page; error?: Failure }>()
  const { page, error } = result?.key === key ? result : {}
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(() => {
      call<Page>("scriptAssets", { id, revision, query, offset, filter: "audio" })
        .then((page) => { if (live) receive({ key, page }) })
        .catch((error) => { if (live) receive({ key, error }) })
    }, query && !offset ? 160 : 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [key, id, revision, query, offset])
  return (
    <Popup title={t("tmClip")} close={close}>
      <Input
        autoFocus
        aria-label={t("arSearch")}
        placeholder={t("arSearch")}
        value={query}
        onChange={(e) => {
          search(Array.from(e.target.value).slice(0, 192).join(""))
          move(0)
        }}
      />
      {error ? (
        <div role="alert">
          {failure(t, error)}
          <Button size="sm" onPress={() => again(retry + 1)}>{t("retry")}</Button>
        </div>
      ) : page ? (
        <>
          <div className="pg-cue-audio" key={key}>
            {!page.rows.length && <small>{t("noResults")}</small>}
            {page.rows.map(({ id, hash, mime, name, bytes }) => (
              <Button key={id} variant="ghost" onPress={() => choose({ id, hash, mime, name, bytes, description: "" })}>
                <AudioLines size={15} />
                <span className="ellipsis" dir="auto">{name}</span>
              </Button>
            ))}
          </div>
          <Pager offset={offset} step={page.pageSize} count={page.matches} move={move} />
        </>
      ) : <Spinner size="sm" aria-label={t("loading")} />}
    </Popup>
  )
}

export default function ScriptTiming({ id, position, current, focus, unsentEdits, close, saved }: Props) {
  const t = useT()
  const { revision, scene } = current
  const sceneId = scene.id
  const [project, load] = useState<Project>()
  const [selected, select] = useState(() => scene.blocks.find((b) => b.id === focus)?.id ?? scene.blocks[0]?.id ?? "")
  const [back, undo] = useState<Step[]>([])
  const [ahead, redo] = useState<Step[]>([])
  const [clip, pick] = useState<Block>()
  const [error, fail] = useState<Failure>()
  const [retry, again] = useState(0)
  const [busy, wait] = useState(false)
  const [shortcut, requestSave] = useState(false)
  const [confirm, ask] = useState(false)
  const [copy, showCopy] = useState<"done" | "manual">()
  useEffect(() => {
    let live = true
    call<Project>("scriptTiming", { id, revision, position, sceneId })
      .then((data) => { if (live) load(data) })
      .catch((error) => { if (live) fail(error) })
    return () => { live = false }
  }, [id, revision, position, sceneId, retry])

  const draft = project?.scenes[0]
  // Only timing deltas cross the write boundary. The playback document has
  // no notes, private cast profiles, branches or unrelated project records.
  const payload = useMemo(() => {
    const changes = []
    if (draft) for (const [i, block] of draft.blocks.entries()) {
      if (!sameTiming(block.timing, scene.blocks[i].timing))
        changes.push({ lineId: block.id, timing: block.timing ?? null })
    }
    return { id, revision, sceneId, position, reconcile: true, changes }
  }, [draft, scene, id, revision, sceneId, position])
  const dirty = payload.changes.length > 0
  useLayoutEffect(() => {
    if (!dirty || !unsentEdits) return
    unsentEdits.current = () => JSON.stringify(payload, null, 2)
    return () => { unsentEdits.current = undefined }
  }, [dirty, payload, unsentEdits])
  useEffect(() => {
    if (!dirty && !busy) return
    function guard(event: Event) {
      event.preventDefault()
      if (!busy && event.type === "plotema:before-close") ask(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [busy, dirty])
  function apply(index: number, timing?: Timing, asset?: Asset) {
    if (!project || !draft) return
    const blocks = draft.blocks.slice()
    blocks[index] = { ...blocks[index], timing }
    // Bound every preview request to currently linked clips. Undo history
    // retains the metadata it needs without adding it to the preview.
    const linked = new Set(blocks.map((b) => b.timing?.audioId))
    const assets = (project.assets ?? []).filter((a) => linked.has(a.id) || draft.assetIds?.includes(a.id))
    load({
      ...project,
      assets: asset && !assets.some((a) => a.id === asset.id) ? [...assets, asset] : assets,
      scenes: [{ ...draft, blocks }],
    })
    showCopy(undefined)
    if (error?.code !== "conflict") fail(undefined)
  }
  function change(index: number, after?: Timing, asset?: Asset) {
    if (busy || !draft || index < 0) return
    const before = draft.blocks[index].timing
    if (sameTiming(before, after)) return
    const previousClip = project?.assets?.find((a) => a.id === before?.audioId)
    const nextClip = asset ?? project?.assets?.find((a) => a.id === after?.audioId)
    undo([...back.slice(-99), { index, before, after, previousClip, nextClip }])
    redo([])
    apply(index, after, asset)
  }
  function travel(forward: boolean) {
    const steps = forward ? ahead : back
    const step = steps.at(-1)
    if (!step || !draft || busy) return
    undo(forward ? [...back, step] : back.slice(0, -1))
    redo(forward ? ahead.slice(0, -1) : [...ahead, step])
    select(draft.blocks[step.index].id)
    apply(step.index, forward ? step.after : step.before, forward ? step.nextClip : step.previousClip)
  }
  function cancel(target?: string) {
    if (!busy) dirty ? ask(true) : close(target)
  }
  async function submit() {
    if (busy || !dirty || error?.code === "conflict") return
    wait(true)
    fail(undefined)
    try {
      const result = await call<SavedParagraph>("saveScriptTiming", payload)
      saved(result, selected)
    } catch (e) {
      // A transport failure may follow a commit. Never repeat the write
      // automatically. Check the same scene under current access first.
      if (e instanceof Error && draft) {
        const latest = await latestScene(id, sceneId).catch(() => undefined)
        if (latest && latest.revision === revision + 1 && sameDraft(scene, latest.scene) &&
          draft.blocks.every((b, i) => sameTiming(b.timing, latest.scene.blocks[i].timing))) {
          saved({ ...latest, id }, selected)
          return
        }
      }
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
    <Modal.Backdrop isOpen isDismissable={false} isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => { if (!open) cancel() }}>
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="pg-timing" aria-label={t("tmTitle")}>
          <header className="row">
            <strong className="ellipsis" dir="auto">{scene.title}</strong>
            <small>{t("revision")} {revision}</small>
            <span className="spacer" />
            <Icon label={t("undo")} disabled={busy || !back.length} run={() => travel(false)}><Undo2 /></Icon>
            <Icon label={t("redo")} disabled={busy || !ahead.length} run={() => travel(true)}><Redo2 /></Icon>
            <Button
              size="sm"
              ref={saveShortcut}
              isDisabled={busy || !dirty || error?.code === "conflict"}
              aria-label={t("save")}
              onPress={submit}
            >
              {busy ? <Spinner size="sm" /> : <Save size={15} />}
              <span>{t("save")}</span>
            </Button>
            <Icon label={t("close")} disabled={busy} run={() => cancel()}><X /></Icon>
          </header>
          {error && (
            <div className="pg-cue-warning" role="alert">
              {error.code === "conflict" ? t("pgChanged") : failure(t, error)}
              {dirty && (
                <Button variant="secondary" size="sm" onPress={copyChanges}>
                  <Copy size={14} />{t(copy === "done" ? "refCopied" : "pgCopyChanges")}
                </Button>
              )}
              {copy === "manual" && <TextArea readOnly aria-label={t("pgCopyChanges")} value={JSON.stringify(payload, null, 2)} />}
              {!project && <Button onPress={() => { fail(undefined); again(retry + 1) }}>{t("retry")}</Button>}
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
                change={(next) => {
                  const blocks = next.scenes[0].blocks
                  const index = blocks.findIndex((b, i) => b !== draft.blocks[i])
                  if (index >= 0) change(index, blocks[index].timing)
                }}
                board={false}
                pickAudio={pick}
                suspended={busy || !!clip || confirm}
              />
            </div>
          ) : !error && <Spinner aria-label={t("loading")} />}
          {clip && project && draft && (
            <AudioPicker
              project={project}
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
          {confirm && (
            <Popup title={t("unsaved")} close={() => ask(false)} submit={() => close()} button={t("recDrop")} danger>
              <Button variant="secondary" onPress={() => ask(false)}>{t("wcKeep")}</Button>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
