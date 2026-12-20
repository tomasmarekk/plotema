import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Modal, Spinner, TextArea } from "@heroui/react"
import { AudioLines, ChevronDown, ChevronLeft, ChevronRight, Copy, Redo2, Save, Undo2, X } from "lucide-react"
import { call, latestScene, type Failure } from "./api"
import { failure, useT } from "./i18n"
import type { SceneContent } from "./draftJournal"
import type { Asset, Block, Project, Timing } from "./model"
import { sameDraft, type UnsentEdits } from "./sceneDraft"
import type { SavedParagraph } from "./ScriptRewrite"
import { SceneTiming } from "./SceneTiming"
import { SceneLookup, type ScenePage, type SceneRow } from "./SceneLookup"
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
  close: (sceneId: string, revision: number, target?: string) => void
  saved: (previous: number, receipt: SavedParagraph) => void
  denied: () => void
}
type Destination = Pick<SceneRow, "id" | "title" | "position">
type Visit = Destination & { revision: number; locate?: boolean }
type Source = { project: Project; previous: Destination | null; next: Destination | null }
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

async function openTiming(id: string, visit: Visit) {
  const { revision, id: sceneId } = visit
  let position = visit.position
  // An unrelated save can move the requested scene to a different directory page.
  if (visit.locate) {
    const page = await call<ScenePage>("scriptPage", { id, revision, locate: sceneId })
    const row = page.rows.find((row) => row.id === sceneId)
    if (!row || row.omitted || !row.blocks) throw { code: "conflict" }
    position = row.position
  }
  const data = await call<Source>("scriptTiming", { id, revision, position, sceneId, navigation: true })
  return { ...data, position }
}

export default function ScriptTiming({ id, position: start, current, focus, unsentEdits, close, saved, denied }: Props) {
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
  const [selected, select] = useState(() => scene.blocks.find((b) => b.id === focus)?.id ?? scene.blocks[0]?.id ?? "")
  const [back, undo] = useState<Step[]>([])
  const [ahead, redo] = useState<Step[]>([])
  const [clip, pick] = useState<Block>()
  const [error, fail] = useState<Failure>()
  const [saving, wait] = useState(false)
  const busy = saving || !!visit
  const [shortcut, requestSave] = useState(false)
  const [confirm, ask] = useState(false)
  const [copy, showCopy] = useState<"done" | "manual">()
  useEffect(() => {
    if (!visit) return
    let live = true
    openTiming(id, visit).then((source) => {
      if (!live) return
      const { blocks } = source.project.scenes[0]
      const prior = places.current.get(visit.id) ?? (visit.id === current.scene.id ? focus : undefined)
      select(blocks.find((b) => b.id === prior)?.id ?? blocks[0]?.id ?? "")
      setBase(source)
      load(source.project)
      undo([])
      redo([])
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
  }, [id, visit, current.scene.id, focus])
  useLayoutEffect(() => {
    if (busy || !restore.current) return
    restore.current = false
    trigger.current?.focus({ preventScroll: true })
  }, [busy])
  useLayoutEffect(() => {
    if (error?.code === "forbidden") denied()
  }, [error, denied])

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
    retry(undefined)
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
    if (busy || !dirty || !base || !project || error?.code === "conflict") return
    prompt(undefined)
    retry(undefined)
    wait(true)
    fail(undefined)
    const finish = (receipt: SavedParagraph & { position?: number }) => {
      saved(revision, receipt)
      if (!next) return close(sceneId, receipt.revision, selected)
      // The write is durable even if opening the next scene fails or is cancelled.
      const committed = { ...project, revision: receipt.revision, updatedAt: receipt.updatedAt }
      setBase({ ...base, project: committed, position: receipt.position ?? position })
      load(committed)
      undo([])
      redo([])
      navigate({ ...next, revision: receipt.revision, locate: !!receipt.reconciledFrom })
    }
    try {
      const result = await call<SavedParagraph>("saveScriptTiming", payload)
      finish(result)
    } catch (e) {
      // A transport failure may follow a commit. Never repeat the write
      // automatically. Check the same scene under current access first.
      if (e instanceof Error && draft) {
        const latest = await latestScene(id, sceneId).catch(() => undefined)
        if (latest && latest.revision === revision + 1 && latest.scene.blocks.length === draft.blocks.length &&
          (revision !== current.revision || sceneId !== current.scene.id || sameDraft(current.scene, latest.scene)) &&
          draft.blocks.every((b, i) => {
            const row = latest.scene.blocks[i]
            return row.id === b.id && row.kind === b.kind && row.speaker === b.speaker &&
              row.text === b.text && sameTiming(b.timing, row.timing)
          })) {
          finish({ ...latest, id })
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
    <Modal.Backdrop isOpen isDismissable={false} isKeyboardDismissDisabled={saving}
      onOpenChange={(open) => { if (!open) cancel() }}>
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="pg-timing" aria-label={t("tmTitle")}>
          <header className="row">
            <div className="pg-timing-scenes row">
              <Icon label={t("previous")} disabled={busy || !base?.previous}
                run={() => { if (base?.previous) chooseScene(base.previous) }}>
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
              <Icon label={t("next")} disabled={busy || !base?.next}
                run={() => { if (base?.next) chooseScene(base.next) }}>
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
          {error && (
            <div className="pg-cue-warning" role="alert">
              {error.code === "conflict" ? t("pgChanged") : failure(t, error)}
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
                change={(next) => {
                  const blocks = next.scenes[0].blocks
                  const index = blocks.findIndex((b, i) => b !== draft.blocks[i])
                  if (index >= 0) change(index, blocks[index].timing)
                }}
                board={false}
                pickAudio={pick}
                suspended={busy || !!clip || confirm || lookup || !!destination}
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
          {lookup && (
            <Popup title={t("bdPickScene")} close={() => browse(false)}>
              <div className="pg-order pg-timing-lookup">
                <SceneLookup id={id} revision={revision} start={sceneId} selected={sceneId}
                  label={t("bdPickScene")} skipOmitted skipEmpty showCount pick={chooseScene} />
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
            <Popup title={t("unsaved")} close={() => ask(false)} submit={() => close(sceneId, revision, selected)} button={t("recDrop")} danger>
              <Button variant="secondary" onPress={() => ask(false)}>{t("wcKeep")}</Button>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
