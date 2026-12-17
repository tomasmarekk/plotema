import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, ColorSwatchPicker, Label, NumberField, Spinner } from "@heroui/react"
import { Download, Link2, Trash2, Unlink } from "lucide-react"
import { call, download, type Failure } from "./api"
import { anchorKey, beatOptions } from "./beatAnchors"
import { parseBeatLines } from "./beatSequenceModel"
import type { SceneContent } from "./draftJournal"
import { failure, useT } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { palette, type Beat, type Storyline, type Status } from "./model"
import { validTitle } from "./outline"
import type { UnsentEdits } from "./sceneDraft"
import { SceneLookup, type SceneRow } from "./SceneLookup"
import { Field, Icon, Picker, Popup } from "./ui"

export type Track = Pick<Storyline, "id" | "title" | "color" | "status"> & {
  count: number
  placed: number
  here: boolean
}
export type BeatRow = { beat: Beat; index: number; used: boolean }
export type StoryEdit =
  | { kind: "storyline"; story?: Track }
  | { kind: "beat"; story: Track; row?: BeatRow; scene?: SceneRow }
  | { kind: "outline"; story: Track }
export type StoryReceipt = {
  revision: number
  updatedAt: number
  storylineId: string | null
  beatId: string | null
}

type Props = {
  id: string
  revision: number
  current: SceneRow
  edit: StoryEdit
  color: string
  summary: string
  references: number
  unsentEdits?: UnsentEdits
  saved: (receipt: StoryReceipt) => void
  close: (stale: boolean) => void
}

function initial(edit: StoryEdit, summary: string, color: string) {
  const row = edit.kind === "beat" ? edit.row : undefined
  const story = edit.kind === "storyline" ? edit.story : undefined
  return {
    title: story?.title ?? row?.beat.title ?? "",
    description: story ? summary : (row?.beat.description ?? ""),
    color: story?.color ?? color,
    status: (story?.status ?? row?.beat.status ?? "draft") as Status,
    sceneId: edit.kind === "beat" ? edit.scene?.id : undefined,
    anchor: row?.beat.anchor,
    index: row?.index ?? edit.story?.count ?? 0,
    text: "",
  }
}

export function ScriptStoryForm({
  id,
  revision,
  current,
  edit,
  color,
  summary,
  references,
  unsentEdits,
  saved,
  close,
}: Props) {
  const t = useT()
  const { story, kind } = edit
  const row = edit.kind === "beat" ? edit.row : undefined
  const existing = kind === "storyline" ? !!story : !!row
  const [base] = useState(() => initial(edit, summary, color))
  const [draft, set] = useState(base)
  const [scene, place] = useState(edit.kind === "beat" ? edit.scene : undefined)
  const [picking, pick] = useState(false)
  const [confirm, ask] = useState<"delete" | "discard">()
  const [error, fail] = useState<unknown>()
  const [busy, wait] = useState(false)
  const saving = useRef(false)
  const [content, load] = useState<SceneContent>()
  const [attempt, retry] = useState(0)
  const stale = (error as Failure)?.code === "conflict"
  const { title, description, status, anchor, sceneId, index, text } = draft
  const patch = (change: Partial<typeof draft>) => set((prev) => ({ ...prev, ...change }))
  const name = t(
    kind === "storyline"
      ? story
        ? "arcEdit"
        : "arcNew"
      : kind === "beat"
        ? row
          ? "arcEditBeat"
          : "arcAddBeat"
        : "bsPaste",
  )
  const outline = useMemo(() => parseBeatLines(text, story?.id ?? ""), [text, story?.id])
  const limit = (story?.count ?? 0) + (row ? 0 : 1)
  const invalid =
    kind === "outline"
      ? !outline.parts.length
      : !validTitle(title) || (kind === "beat" && (!Number.isInteger(index) || index < 0 || index >= limit))
  const fields = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(draft)
          .filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(Reflect.get(base, k)))
          .map(([k, v]) => [kind === "storyline" && k === "description" ? "summary" : k, v ?? null]),
      ),
    [draft, base, kind],
  )
  const dirty = Object.keys(fields).length > 0
  const backup = () =>
    JSON.stringify({ id, revision, kind, storylineId: story?.id, beatId: row?.beat.id, fields }, null, 2)
  function leave() {
    if (saving.current) return
    if (dirty) {
      pick(false)
      ask("discard")
    } else close(stale)
  }
  useLayoutEffect(() => {
    if (!dirty && !busy) return
    const previous = unsentEdits?.current
    if (unsentEdits && dirty) unsentEdits.current = backup
    function guard(e: Event) {
      e.preventDefault()
      if (e.type === "plotema:before-close") leave()
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      if (unsentEdits) unsentEdits.current = previous
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  })
  useEffect(() => {
    if (!scene) return
    let live = true
    load(undefined)
    call<SceneContent>("scriptScene", { id, revision, sceneId: scene.id, position: scene.position })
      .then((result) => {
        if (live) load(result)
      })
      .catch((e) => {
        if (live) fail(e)
      })
    return () => {
      live = false
    }
  }, [id, revision, scene, attempt])
  const options = useMemo(() => {
    if (!content || content.scene.id !== sceneId) return []
    return beatOptions(content.scene, new Map(Object.entries(content.speakers)), t).map((o) => ({
      ...o,
      id: anchorKey(o.anchor),
    }))
  }, [content, sceneId, t])
  function assign(next?: SceneRow) {
    if (next?.id !== sceneId) {
      place(next)
      patch({ sceneId: next?.id, anchor: undefined })
    }
    pick(false)
  }
  async function submit(remove = false) {
    if (stale || saving.current) return
    saving.current = true
    wait(true)
    const beatId = row?.beat.id
    const change = remove
      ? row
        ? { kind: "removeBeat", beatId }
        : { kind: "removeStoryline" }
      : kind === "storyline"
        ? { kind, title: title.trim(), summary: description, status, color: draft.color }
        : kind === "outline"
          ? { kind, cards: outline.parts.map(({ title, description }) => ({ title, description })) }
          : { kind, beatId, title: title.trim(), description, status, sceneId, anchor, index }
    try {
      const result = await call<StoryReceipt>("saveScriptStoryline", {
        id,
        revision,
        storylineId: story?.id,
        change,
      })
      saved(result)
    } catch (e) {
      fail(e)
      ask(undefined)
    } finally {
      wait(false)
      saving.current = false
    }
  }
  if (picking)
    return (
      <Popup title={t("arcLink")} close={() => pick(false)}>
        <SceneLookup
          id={id}
          revision={revision}
          start={sceneId ?? current.id}
          selected={sceneId}
          label={t("arcLinked")}
          pick={assign}
          fail={(e) => {
            fail(e)
            pick(false)
          }}
        />
      </Popup>
    )
  if (confirm)
    return (
      <Popup
        title={confirm === "discard" ? t("unsaved") : (row?.beat.title ?? story!.title)}
        danger
        close={() => ask(undefined)}
        button={t(confirm === "discard" ? "recDrop" : "delete")}
        submit={() => (confirm === "discard" ? close(stale) : submit(true))}
      >
        {t(confirm === "discard" ? "lfDiscard" : row ? "arcDeleteBeat" : "arcDelete")}
      </Popup>
    )
  const locked = !!row?.used || (kind === "storyline" && !!story && (story.count > 0 || references > 0))
  return (
    <Popup
      title={name}
      close={leave}
      submit={() => submit()}
      button={t(busy ? "saving" : existing ? "save" : kind === "outline" ? "add" : "create")}
      disabled={invalid || busy || stale}
      wide
      leading={
        stale && dirty ? (
          <Button variant="secondary" onPress={() => void download(name, "txt", backup()).catch(fail)}>
            <Download size={14} />
            {t("export")}
          </Button>
        ) : existing && !locked ? (
          <Icon label={t("delete")} className="danger" disabled={busy || stale} run={() => ask("delete")}>
            <Trash2 />
          </Icon>
        ) : undefined
      }
    >
      <div className="psl-form" inert={busy}>
        {kind === "outline" ? (
          <>
            <Field multi focus label={t("arcBeats")} value={text} change={(text) => patch({ text })} />
            <small>{t("bsFormat")}</small>
            {outline.error ? (
              <p role="alert">
                {t("bsInvalid")} {outline.error}
              </p>
            ) : (
              <strong>
                {story?.title} · {outline.parts.length}
              </strong>
            )}
          </>
        ) : (
          <>
            <Field label={t("title")} focus required value={title} change={(title) => patch({ title })} />
            <Field
              multi
              label={t(kind === "storyline" ? "synopsis" : "description")}
              value={description}
              change={(description) => patch({ description })}
            />
            {kind === "beat" && (
              <>
                <div className="psl-link">
                  <Button variant="secondary" isDisabled={stale} onPress={() => pick(true)}>
                    <Link2 size={15} />
                    <span className="ellipsis">
                      {scene ? (scene.number || scene.position + 1) + " · " + scene.title : t("arcLink")}
                    </span>
                  </Button>
                  {scene ? (
                    <Icon label={t("arcUnlink")} disabled={stale} run={() => assign()}>
                      <Unlink />
                    </Icon>
                  ) : (
                    <Button size="sm" variant="ghost" isDisabled={stale} onPress={() => assign(current)}>
                      {t("saScene")}
                    </Button>
                  )}
                </div>
                {scene && (
                  <>
                    {options.length > 0 ? (
                      <Lookup
                        label={t("baAt")}
                        rows={[{ id: "+", label: t("bdScene") }, ...options]}
                        selected={anchorKey(anchor)}
                        choose={(id) => patch({ anchor: options.find((o) => o.id === id)?.anchor })}
                      />
                    ) : !content && !error ? (
                      <Spinner size="sm" aria-label={t("loading")} />
                    ) : null}
                    {anchor && <small>{options.find((o) => o.id === anchorKey(anchor))?.detail}</small>}
                    {scene.omitted && <small>{t("spOmitted")}</small>}
                  </>
                )}
              </>
            )}
            <div className="psl-fields">
              <Picker
                label={t("status")}
                value={status}
                options={{ draft: t("draft"), review: t("review"), final: t("final") }}
                change={(v) => patch({ status: v as Status })}
              />
              {kind === "storyline" ? (
                <ColorSwatchPicker
                  aria-label={t("color")}
                  value={draft.color}
                  onChange={(v) => patch({ color: v.toString("hex") })}
                >
                  {[...new Set([...palette, draft.color.toLowerCase()])].map((c) => (
                    <ColorSwatchPicker.Item color={c} key={c}>
                      <ColorSwatchPicker.Swatch />
                      <ColorSwatchPicker.Indicator />
                    </ColorSwatchPicker.Item>
                  ))}
                </ColorSwatchPicker>
              ) : (
                <NumberField
                  fullWidth
                  minValue={1}
                  maxValue={limit}
                  value={index + 1}
                  onChange={(v) => patch({ index: v - 1 })}
                >
                  <Label>{t("arcPosition")}</Label>
                  <NumberField.Group>
                    <NumberField.DecrementButton />
                    <NumberField.Input />
                    <NumberField.IncrementButton />
                  </NumberField.Group>
                </NumberField>
              )}
            </div>
            {kind === "beat" && <small>{t("arcReorderHint")}</small>}
            {locked && (
              <small>
                {row
                  ? t("seSetup")
                  : t("refPane") + " · " + references + " · " + t("arcBeats") + " " + story?.count}
              </small>
            )}
          </>
        )}
        {!!error && <p role="alert">{stale ? t("pgChanged") : failure(t, error)}</p>}
        {!!error && !stale && scene && !content && (
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              fail(undefined)
              retry((n) => n + 1)
            }}
          >
            {t("retry")}
          </Button>
        )}
      </div>
    </Popup>
  )
}
