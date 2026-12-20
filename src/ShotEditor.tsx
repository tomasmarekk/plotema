import { useContext, useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Label, Modal, TextArea, TextField } from "@heroui/react"
import { Clapperboard, History, Image, Link2Off, TimerReset, Upload, X } from "lucide-react"
import { AssetMedia } from "./Assets"
import { Language, useT, failure, type Translate } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { uploadMedia } from "./media"
import { number, uid, type Panel, type Project, type Scene, type Shot } from "./model"
import { characterOptions } from "./pasteModel"
import { validSpan } from "./pictureTrack"
import {
  castLimit,
  cueDuration,
  savePanel,
  setupMinutes,
  shotNumber,
  shotRoom,
  shotText,
  validShot,
  type ShotFields,
} from "./shotModel"
import { formatClock, type TimingPlan } from "./timing"
import { ShotLibrary, type PagedLibrary } from "./ShotLibrary"
import { Icon, Menu } from "./ui"
import "./shot-editor.css"

type Props = {
  project: Project
  library?: PagedLibrary
  scene: Scene
  shot?: Shot
  panel?: Panel
  lineId?: string
  plan: TimingPlan
  save: (project: Project, panelId: string) => void
  close: () => void
}

function blankShot(): ShotFields {
  return {
    id: uid(),
    title: "",
    framing: "",
    movement: "",
    lens: "",
    setup: "",
    minutes: 0,
    notes: "",
    castIds: [],
  }
}

function Text({
  label,
  value,
  change,
  multi = false,
  focus,
  history,
}: {
  label: string
  value: string
  change: (value: string) => void
  multi?: boolean
  focus?: boolean
  history?: string[]
}) {
  const t = useT()
  const valid = shotText(value, multi)
  return (
    <div className="se-text">
      <TextField fullWidth autoFocus={focus} value={value} onChange={change} isInvalid={!valid}>
        <Label>{label}</Label>
        {multi ? <TextArea rows={3} dir="auto" /> : <Input dir="auto" autoComplete="off" />}
      </TextField>
      {!!history?.length && (
        <Menu
          style="tool se-recent"
          label={t("seRecent") + " · " + label}
          items={history.map((text, i) => ({ id: String(i), label: text }))}
          select={(key) => change(history[Number(key)])}
        >
          <History />
        </Menu>
      )}
      {!valid && <p role="alert">{t(multi ? "seTextLimit" : "seLength")}</p>}
    </div>
  )
}

function Measure({
  label,
  value,
  change,
  error,
}: {
  label: string
  value: string
  change: (value: string) => void
  error?: string
}) {
  return (
    <div>
      <TextField fullWidth value={value} onChange={change} isInvalid={!!error}>
        <Label>{label}</Label>
        <Input inputMode="numeric" autoComplete="off" onFocus={(e) => e.currentTarget.select()} />
      </TextField>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

function Participants({
  project,
  scene,
  ids,
  browse,
  change,
}: {
  project: Project
  scene: Scene
  ids: string[]
  browse?: () => void
  change: (ids: string[]) => void
}) {
  const t = useT()
  const cast = useMemo(() => {
    const known = [...(scene.castIds ?? []), ...scene.blocks.map((b) => b.speaker)]
    return characterOptions(project.characters, known, "")
  }, [project.characters, scene])
  const people = useMemo(() => new Map(cast.map((c) => [c.id, c])), [cast])
  const full = ids.length >= castLimit
  const rows = useMemo(() => {
    const selected = new Set(ids)
    return full
      ? []
      : cast
          .filter((c) => !selected.has(c.id))
          .map((c) => ({
            id: c.id,
            label: c.name,
            detail: c.profile?.aliases || c.id,
          }))
  }, [ids, full, cast])
  if (!browse && !cast.length && !ids.length) return null
  return (
    <div>
      {browse ? (
        <Button size="sm" variant="secondary" onPress={browse} isDisabled={full}>{t("seCast")}</Button>
      ) : (
        <Lookup
          key={ids.length}
          label={t("seCast")}
          selected=""
          rows={rows}
          choose={(id) => change([...ids, id])}
        />
      )}
      {full && <p>{t("seCastLimit")}</p>}
      {!!ids.length && (
        <div className="se-cast">
          {ids.map((id) => {
            const person = people.get(id)
            const name = person?.name ?? t("seMissing") + " · " + id
            return (
              <Button
                key={id}
                size="sm"
                variant="tertiary"
                data-missing={!person}
                aria-label={t("detach") + " · " + name}
                onPress={() => change(ids.filter((key) => key !== id))}
              >
                <i style={{ background: person?.color }} />
                <span className="ellipsis" dir="auto" title={name}>
                  {name}
                </span>
                <X />
              </Button>
            )
          })}
        </div>
      )}
    </div>
  )
}

type Option = { id: string; label: string; detail?: string }
function referenceRows(rows: Option[], id: string | undefined, t: Translate) {
  const none = { id: "+", label: t("none") }
  if (id && !rows.some((row) => row.id === id))
    return [none, { id, label: t("seMissing") + " · " + id }, ...rows]
  return [none, ...rows]
}

function PanelImage({
  project,
  scene,
  imageId,
  browse,
  file,
  select,
  stage,
}: {
  project: Project
  scene: Scene
  imageId?: string
  browse?: () => void
  file?: File
  select: (id?: string) => void
  stage: (file?: File) => void
}) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  const [url, preview] = useState("")
  const [invalid, warn] = useState(false)
  const images = useMemo(() => {
    const attached = new Set(scene.assetIds)
    return (project.assets ?? [])
      .filter((a) => a.mime.startsWith("image/"))
      .sort((a, b) => Number(attached.has(b.id)) - Number(attached.has(a.id)))
  }, [scene.assetIds, project.assets])
  const asset = images.find((a) => a.id === imageId)
  function upload(value?: File) {
    if (!value) return
    const image =
      /^image\/(png|jpeg|webp)$/.test(value.type) ||
      (!value.type.startsWith("audio/") && /\.(jpe?g|png|webp)$/i.test(value.name))
    if (!image || !value.size || value.size > 6 * 1024 * 1024) {
      warn(true)
      return
    }
    warn(false)
    stage(value)
  }
  useEffect(() => {
    if (!file) return
    const src = URL.createObjectURL(file)
    preview(src)
    return () => URL.revokeObjectURL(src)
  }, [file])
  return (
    <div>
      <div className="se-frame">
        {file ? (
          <img
            alt={file.name}
            src={url || undefined}
            onError={() => {
              stage()
              warn(true)
            }}
          />
        ) : asset ? (
          <AssetMedia key={asset.id} asset={asset} />
        ) : (
          <>
            <Image />
            <small data-missing={!!imageId}>{t(imageId ? "seMissing" : "seUntitled")}</small>
          </>
        )}
      </div>
      <div className="se-ref">
        {file ? (
          <div className="se-staged">
            <strong className="ellipsis" title={file.name}>
              {file.name}
            </strong>
            <Icon label={t("detach") + " · " + file.name} run={() => stage()}>
              <X />
            </Icon>
          </div>
        ) : browse ? (
          <div className="se-staged">
            <Button size="sm" variant="secondary" aria-label={t("seImage")} onPress={browse}>
              <Image /><span className="ellipsis" dir="auto">{asset?.name || t("seImage")}</span>
            </Button>
            {imageId && <Icon label={t("detach") + " · " + t("seImage")} run={() => select()}>
              <X />
            </Icon>}
          </div>
        ) : (
          <Lookup
            label={t("seImage")}
            selected={imageId || "+"}
            rows={referenceRows(
              images.map((a) => ({ id: a.id, label: a.name, detail: a.description })),
              imageId,
              t,
            )}
            choose={(key) => {
              warn(false)
              select(key === "+" ? undefined : key)
            }}
          />
        )}
        <Input
          ref={input}
          hidden
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label={t("chooseFile")}
          onChange={(e) => {
            upload(e.currentTarget.files?.[0])
            e.currentTarget.value = ""
          }}
        />
        <Icon label={t("seUpload")} run={() => input.current?.click()}>
          <Upload />
        </Icon>
      </div>
      {invalid && <p role="alert">{t("seImageHint")}</p>}
    </div>
  )
}

type CameraKey = "framing" | "movement" | "lens" | "setup"
const cameraFields = {
  framing: "seFraming",
  movement: "seMovement",
  lens: "seLens",
  setup: "seSetup",
} as const

export function ShotEditor({ project: source, library, scene, shot, panel, lineId, plan, save, close }: Props) {
  const [local, extend] = useState(source)
  const project = library ? local : source
  const [browse, show] = useState<"image" | "cast">()
  const t = useT(),
    language = useContext(Language)
  const mode = !shot ? "create" : !panel ? "append" : "edit"
  const [meta, setShot] = useState<ShotFields>(() => shot ?? blankShot())
  const [frame, setFrame] = useState<Panel>(
    () =>
      panel ?? {
        id: uid(),
        action: "",
        lineId,
        durationMs: cueDuration(plan.cues.find((c) => c.lineId === lineId)) ?? 2000,
      },
  )
  const [minutes, setMinutes] = useState(String(meta.minutes))
  const [duration, setDuration] = useState(String(frame.durationMs))
  const [pending, stage] = useState<File>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState("")
  const shots = scene.shots ?? []
  const updateShot = (patch: Partial<ShotFields>) => setShot((old) => ({ ...old, ...patch }))
  const updatePanel = (patch: Partial<Panel>) => setFrame((old) => ({ ...old, ...patch }))
  const actor = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const rows = useMemo(() => {
    const lines = scene.blocks.map((b, i) => ({
      id: b.id,
      label: number(i) + " · " + (actor.get(b.speaker) ?? t(b.kind)),
      detail: b.text,
    }))
    return referenceRows(lines, frame.lineId, t)
  }, [scene.blocks, actor, language, frame.lineId])
  const line = useMemo(
    () => frame.lineId && scene.blocks.find((b) => b.id === frame.lineId),
    [scene.blocks, frame.lineId],
  )
  const cue = useMemo(() => plan.cues.find((c) => c.lineId === frame.lineId), [plan, frame.lineId])
  const span = cueDuration(cue)
  function camera(key: CameraKey) {
    const history = new Set<string>()
    for (let i = shots.length - 1; i >= 0 && history.size < 8; i--) {
      const text = shots[i][key]
      if (text.trim() && text !== meta[key]) history.add(text)
    }
    return (
      <Text
        label={t(cameraFields[key])}
        value={meta[key]}
        change={(v) => updateShot({ [key]: v })}
        history={Array.from(history)}
      />
    )
  }
  const details = { ...meta, minutes: shotNumber(minutes) }
  const next = { ...frame, durationMs: shotNumber(duration) }
  if (!next.lineId) delete next.lineId
  if (pending || !next.imageId) delete next.imageId
  const room = shotRoom(scene, mode)
  const disabled = busy || !room || !validShot(project, details, next)
  async function commit() {
    if (disabled) return
    fail("")
    wait(true)
    try {
      let updated = project
      // Preview locally. Cancelling the form never adds a file to the workspace.
      if (pending) {
        const uploaded = await uploadMedia(library ? { ...project, paged: true } : project, [pending])
        if (library) for (const id of uploaded.created) library.uploaded.add(id)
        updated = { ...project, assets: uploaded.next.assets }
        next.imageId = uploaded.attached[0]
      }
      const result = savePanel(updated, scene.id, mode, details, next)
      if (result === updated) throw { code: "invalid" }
      save(result, next.id)
    } catch (e) {
      if ((e as { code?: string })?.code === "forbidden") library?.denied()
      fail(failure(t, e))
    } finally {
      wait(false)
    }
  }
  const title = t(!shot ? "seNewShot" : panel ? "seEdit" : "seAddPanel")
  const shotNo = shot ? shots.findIndex((s) => s.id === shot.id) : shots.length
  const index = panel ? shot?.panels.findIndex((p) => p.id === panel.id) : shot?.panels.length
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="se-shell">
        <Modal.Dialog className="se-editor" aria-label={title}>
          <header className="se-head">
            <Clapperboard />
            <Modal.Heading>{title}</Modal.Heading>
            <span className="ellipsis" dir="auto" title={scene.title}>
              {scene.title}
            </span>
            <Icon label={t("close")} run={close} disabled={busy}>
              <X />
            </Icon>
          </header>
          <div
            className="se-body"
            inert={busy}
            onFocusCapture={(event) => {
              const body = event.currentTarget
              const field = event.target
              if (!body.contains(field) || !field.matches("textarea,input")) return
              // On narrow layouts autofocus can expose only the first line
              // of a multiline field above the fixed action bar.
              requestAnimationFrame(() => {
                if (field !== document.activeElement) return
                const bounds = body.getBoundingClientRect()
                const rect = field.getBoundingClientRect()
                if (rect.top < bounds.top + 16 || rect.bottom > bounds.bottom - 8)
                  body.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2
              })
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.defaultPrevented || disabled) return
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                if (e.target instanceof HTMLInputElement && e.target.getAttribute("aria-expanded") === "true")
                  return
                e.preventDefault()
                void commit()
              }
            }}
          >
            <div className="se-shot">
              <h3>
                {t("seShot")} <b>{number(shotNo)}</b>
              </h3>
              <Text
                label={t("title")}
                value={meta.title}
                focus={!shot}
                change={(title) => updateShot({ title })}
              />
              <div className="se-pair">
                {camera("framing")}
                {camera("movement")}
              </div>
              <div className="se-pair">
                {camera("lens")}
                {camera("setup")}
              </div>
              <Measure
                label={t("seMinutes")}
                value={minutes}
                change={setMinutes}
                error={setupMinutes(details.minutes) ? undefined : t("seMinutesHint")}
              />
              <Participants
                project={project}
                scene={scene}
                ids={meta.castIds}
                browse={library && (() => show("cast"))}
                change={(castIds) => updateShot({ castIds })}
              />
              <Text label={t("seNotes")} value={meta.notes} multi change={(notes) => updateShot({ notes })} />
            </div>
            <div className="se-panel">
              <h3>
                {t("sePanel")} <b>{number(index ?? 0)}</b>
                {validSpan(next.durationMs) && <time>{formatClock(next.durationMs)}</time>}
              </h3>
              <PanelImage
                project={project}
                scene={scene}
                imageId={frame.imageId}
                browse={library && (() => show("image"))}
                file={pending}
                select={(imageId) => updatePanel({ imageId })}
                stage={stage}
              />
              <Text
                label={t("seAction")}
                value={frame.action}
                change={(action) => updatePanel({ action })}
                multi
                focus={!!shot}
              />
              <div>
                <div className="se-ref">
                  <Lookup
                    label={t("seLine")}
                    rows={rows}
                    selected={frame.lineId || "+"}
                    choose={(key) => updatePanel({ lineId: key === "+" ? undefined : key })}
                  />
                  {frame.lineId && (
                    <Icon
                      label={t("detach") + " · " + t("seLine")}
                      run={() => updatePanel({ lineId: undefined })}
                    >
                      <Link2Off />
                    </Icon>
                  )}
                </div>
                {line ? (
                  <div className="se-context">
                    {cue && (
                      <time>
                        {formatClock(cue.startMs)} – {formatClock(cue.endMs)}
                      </time>
                    )}
                    <p dir="auto">{line.text}</p>
                  </div>
                ) : (
                  frame.lineId && <p data-missing>{t("seMissing")}</p>
                )}
              </div>
              <div className="se-time">
                <Measure
                  label={t("tmSpan")}
                  value={duration}
                  change={setDuration}
                  error={validSpan(next.durationMs) ? undefined : t("seDurationHint")}
                />
                {span !== undefined && (
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={next.durationMs === span}
                    onPress={() => setDuration(String(span))}
                  >
                    <TimerReset />
                    {t("seFit")}
                  </Button>
                )}
              </div>
            </div>
          </div>
          <div className="se-foot">
            {(!room || error) && <p role="alert">{room ? error : t("seLimit")}</p>}
            <Button size="sm" variant="secondary" isDisabled={busy} onPress={close}>
              {t("cancel")}
            </Button>
            <Button size="sm" isDisabled={disabled} isPending={busy} onPress={commit}>
              {t("save")}
            </Button>
          </div>
          {library && browse === "cast" && (
            <ShotLibrary kind="cast" project={project} library={library} close={() => show(undefined)}
              ids={meta.castIds} select={(person) => {
                if (!project.characters.some((c) => c.id === person.id))
                  extend({ ...project, characters: [...project.characters, person] })
                updateShot({ castIds: [...meta.castIds, person.id] })
                show(undefined)
              }} />
          )}
          {library && browse === "image" && (
            <ShotLibrary kind="image" project={project} library={library} close={() => show(undefined)}
              current={frame.imageId} select={(asset) => {
                if (!project.assets?.some((a) => a.id === asset.id))
                  extend({ ...project, assets: [...(project.assets ?? []), asset] })
                updatePanel({ imageId: asset.id })
                show(undefined)
              }} />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
