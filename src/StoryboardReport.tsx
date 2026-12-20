import { useMemo, useState } from "react"
import { Lookup } from "./KnowledgeEditor"
import { Picker, Popup, SelectionMark } from "./ui"
import { call, download } from "./api"
import { useT } from "./i18n"
import { draftShots, panelLimit, shotLimit, type Track } from "./pictureTrack"
import { number, type Scene, type Shot, type Project } from "./model"
import type { TimingPlan } from "./timing"
import { formatClock } from "./timing"

export function DraftRange({
  scene,
  plan,
  track,
  append,
  close,
}: {
  scene: Scene
  plan: TimingPlan
  track: Track
  append: (shots: Shot[]) => void
  close: () => void
}) {
  const t = useT()
  const [from, start] = useState(0),
    [to, end] = useState(
      Math.min(plan.cues.length, shotLimit - track.starts.length, panelLimit - track.frames.length) - 1,
    )
  const options = useMemo(
    () =>
      plan.cues.map((cue, i) => ({
        id: String(i),
        label: number(i) + " · " + (cue.text.slice(0, 100) || t("emptyBlock")),
        detail: formatClock(cue.startMs),
      })),
    [plan, t],
  )
  const capacity =
    track.starts.length + to - from + 1 > shotLimit || track.frames.length + to - from + 1 > panelLimit
  const drafts = useMemo(() => draftShots(scene, plan, from, to), [scene, plan, from, to])
  return (
    <Popup
      title={t("sbDraft")}
      close={close}
      button={t("sbDraftAdd") + " · " + drafts.length}
      disabled={!drafts.length}
      submit={() => append(drafts)}
    >
      <p>{t("sbDraftHelp")}</p>
      <Lookup
        label={t("sbFrom")}
        rows={options}
        selected={String(from)}
        choose={(id) => {
          start(+id)
          if (+id > to) end(+id)
        }}
      />
      <Lookup label={t("sbTo")} rows={options} selected={String(to)} choose={(id) => end(+id)} />
      {drafts.length ? (
        <div className="row spread">
          <strong>
            {t("sbShots")} · {drafts.length}
          </strong>
          <time>
            {formatClock(track.duration)} →{" "}
            {formatClock(track.duration + drafts.reduce((n, x) => n + x.panels[0].durationMs, 0))}
          </time>
        </div>
      ) : (
        <p role="alert">{t(capacity ? "sbCapacity" : "sbRange")}</p>
      )}
    </Popup>
  )
}

const maxImageBytes = 48 * 1024 * 1024
// Only fill known Rust-generated image slots. Never interpolate title, action or note text into HTML.
async function illustrate(html: string, project: Project, include: boolean) {
  const doc = new DOMParser().parseFromString(html, "text/html")
  const images = Array.from(doc.querySelectorAll<HTMLImageElement>("img[data-image-id]"))
  const sources = new Map(project.assets?.map((a) => [a.id, a]))
  const urls = new Map<string, string>()
  let bytes = 0
  for (const image of images) {
    if (!include) {
      image.remove()
      continue
    }
    const asset = sources.get(image.dataset.imageId ?? "")
    if (!asset || !["image/png", "image/jpeg", "image/webp"].includes(asset.mime))
      throw { code: "mediaMissing" }
    bytes += asset.bytes
    if (bytes > maxImageBytes) throw { code: "sbBig" }
    if (!urls.has(asset.hash)) {
      const value = await call<{ mime: string; base64: string }>("getAsset", { hash: asset.hash })
      if (
        value.mime !== asset.mime ||
        value.base64.length !== 4 * Math.ceil(asset.bytes / 3) ||
        !/^[a-zA-Z0-9+/]+=*$/.test(value.base64)
      )
        throw { code: "mediaMissing" }
      urls.set(asset.hash, "data:" + asset.mime + ";base64," + value.base64)
    }
    image.setAttribute("src", urls.get(asset.hash)!)
  }
  return "<!doctype html>" + doc.documentElement.outerHTML
}
export function StoryboardReport({
  project,
  scene,
  grouped,
  sceneNumber,
  close,
}: {
  project: Project
  scene: Scene
  grouped: boolean
  sceneNumber?: number
  close: () => void
}) {
  const t = useT()
  const [scope, setScope] = useState(scene.shots?.length ? "scene" : "all")
  const [format, setFormat] = useState("sheets")
  const [images, showImages] = useState(false),
    [notes, showNotes] = useState(false),
    [bySetup, group] = useState(grouped)
  const [omitted, include] = useState(false)
  const scenes = (scope === "scene" ? [scene] : project.scenes.filter((s) => omitted || !s.omitted)).filter(
    (s) => s.shots?.length,
  )
  const panels = scenes.reduce(
    (n, s) => n + s.shots!.reduce((count, shot) => count + shot.panels.length, 0),
    0,
  )
  const hasArt = scenes.some((s) => s.shots!.some((shot) => shot.panels.some((p) => p.imageId)))
  return (
    <Popup
      title={t("sbExport")}
      close={close}
      button={t("export")}
      disabled={!panels}
      submit={async () => {
        const result = await call<{ count: number; content: string }>("storyboardReport", {
          project,
          sceneNumber,
          sceneIds: scenes.map((s) => s.id),
          format,
          notes,
          bySetup,
        })
        if (result.count !== panels) throw { code: "conflict" }
        const content = format === "csv" ? result.content : await illustrate(result.content, project, images)
        if (
          await download(project.title + " - " + t("storyboard"), format === "csv" ? "csv" : "html", content)
        )
          close()
      }}
    >
      {sceneNumber ? (
        <strong>{sceneNumber} · <bdi>{scene.title}</bdi></strong>
      ) : (
        <Picker
          label={t("sbScope")}
          value={scope}
          options={{ scene: t("sbSelected"), all: t("sbProject") }}
          change={setScope}
        />
      )}
      <Picker
        label={t("format")}
        value={format}
        options={{ sheets: t("sbPrint"), csv: t("sbCsv") }}
        change={setFormat}
      />
      <p>{t("sbNotice")}</p>
      <div className="row spread">
        <strong>
          {t("scenes")} · {scenes.length}
        </strong>
        <strong>
          {t("sbPanels")} · {panels}
        </strong>
      </div>
      {scope === "all" && <SelectionMark caption checked={omitted} set={include} label={t("bdOmitted")} />}
      {scope === "scene" && scene.omitted && <small>{t("spOmitted")}</small>}
      <SelectionMark caption checked={bySetup} set={group} label={t("sbBySetup")} />
      {format === "sheets" && hasArt && (
        <SelectionMark caption checked={images} set={showImages} label={t("sbWithImages")} />
      )}
      <SelectionMark caption checked={notes} set={showNotes} label={t("sbWithNotes")} />
    </Popup>
  )
}
