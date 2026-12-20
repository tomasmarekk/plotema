import { useEffect, useEffectEvent, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import type { PagedLibrary } from "./ShotLibrary"
import { Lookup } from "./KnowledgeEditor"
import { Picker, Popup, SelectionMark } from "./ui"
import { call, download, type Failure } from "./api"
import { useT, failure } from "./i18n"
import { draftShots, panelLimit, shotLimit, type Track } from "./pictureTrack"
import { number, type Scene, type Shot, type Project, type Asset } from "./model"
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

type ImageRef = Pick<Asset, "id" | "hash" | "mime" | "bytes">
const maxImageBytes = 48 * 1024 * 1024
// Only fill known Rust-generated image slots. Never interpolate title, action or note text into HTML.
async function illustrate(html: string, assets: ImageRef[], include: boolean) {
  // A text-only cut has no placeholders to fill. Avoid building a second
  // document tree for thousands of figures in that case.
  if (!html.includes("<img data-image-id=")) return html
  const doc = new DOMParser().parseFromString(html, "text/html")
  const images = Array.from(doc.querySelectorAll<HTMLImageElement>("img[data-image-id]"))
  const sources = new Map(assets.map((a) => [a.id, a]))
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
      const value = await call<{ mime: string; base64: string }>("getAsset", {
        hash: asset.hash,
      })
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
type Totals = {
  scenes: number
  panels: number
  hasArt: boolean
  imageBytes: number
}
type Summary = { included: Totals; omitted: Totals }
type Output = {
  format: string
  images: boolean
  notes: boolean
  bySetup: boolean
  omitted: boolean
}
type Cursor = { position: number; bytes: number }
type Sheet = { content: string; count: number }
type Part = Sheet & { next: Cursor | null; assets: ImageRef[] }
type Source = {
  id: string
  revision: number
  draft?: {
    position: number
    sceneId: string
    storyboard: PagedLibrary["storyboard"]
  }
}

function totals(data: Summary, omitted: boolean): Totals {
  const { included: a, omitted: b } = data
  return omitted
    ? {
        scenes: a.scenes + b.scenes,
        panels: a.panels + b.panels,
        hasArt: a.hasArt || b.hasArt,
        imageBytes: a.imageBytes + b.imageBytes,
      }
    : a
}

function countScenes(scenes: Scene[], project: Project): Totals {
  const sizes = new Map(project.assets?.map((a) => [a.id, a.bytes]))
  let panels = 0,
    imageBytes = 0,
    hasArt = false
  for (const scene of scenes)
    for (const shot of scene.shots ?? [])
      for (const panel of shot.panels) {
        panels++
        if (panel.imageId) {
          hasArt = true
          imageBytes += sizes.get(panel.imageId) ?? 0
        }
      }
  return { scenes: scenes.length, panels, imageBytes, hasArt }
}

async function pagedReport(source: Source, output: Output, expected: number, progress: (n: number) => void) {
  const chunks: string[] = []
  const assets = new Map<string, ImageRef>()
  let count = 0
  let cursor: Cursor | undefined
  for (;;) {
    const part: Part = await call("scriptStoryboard", {
      ...source,
      output,
      cursor,
    })
    count += part.count
    if (!Number.isSafeInteger(count) || count > expected || typeof part.content !== "string")
      throw { code: "conflict" }
    for (const a of part.assets) assets.set(a.id, a)
    chunks.push(part.content)
    progress(count)
    if (part.next === null) break
    if (
      !Number.isSafeInteger(part.next?.position) ||
      part.next.position <= (cursor?.position ?? 0) ||
      !Number.isSafeInteger(part.next.bytes) ||
      part.next.bytes <= (cursor?.bytes ?? 0) ||
      part.next.bytes > 64 * 1024 * 1024
    )
      throw { code: "invalid" }
    cursor = part.next
  }
  if (count !== expected) throw { code: "conflict" }
  return {
    content: chunks.join(""),
    count,
    assets: Array.from(assets.values()),
  }
}

export function StoryboardReport({
  project,
  scene,
  grouped,
  library,
  close,
}: {
  project: Project
  scene: Scene
  grouped: boolean
  library?: PagedLibrary
  close: () => void
}) {
  const t = useT()
  const [scope, setScope] = useState(scene.shots?.length ? "scene" : "all")
  const [format, setFormat] = useState("sheets")
  const [images, showImages] = useState(false),
    [notes, showNotes] = useState(false),
    [bySetup, group] = useState(grouped)
  const [omitted, include] = useState(false)
  const [exported, progress] = useState<number>()
  const position = library?.position
  const storyboard = library?.storyboard
  const source = useMemo<Source | undefined>(() => {
    if (position === undefined) return
    const draft = storyboard && { position, sceneId: scene.id, storyboard }
    return { id: project.id, revision: project.revision, draft }
  }, [project.id, project.revision, position, scene.id, storyboard])
  const [response, receive] = useState<{
    source: Source
    data?: Summary
    error?: unknown
  }>()
  const deny = useEffectEvent(() => library?.denied())
  const remote = scope === "all" ? source : undefined
  const current = response?.source === remote ? response : undefined
  useEffect(() => {
    if (!remote || current) return
    let live = true
    call<Summary>("scriptStoryboard", remote)
      .then((data) => {
        if (live) receive({ source: remote, data })
      })
      .catch((error) => {
        if (!live) return
        if (error?.code === "forbidden") deny()
        else receive({ source: remote, error })
      })
    return () => {
      live = false
    }
  }, [remote, current])

  const scenes = useMemo(() => {
    if (remote) return []
    const selected = scope === "scene" ? [scene] : project.scenes.filter((s) => omitted || !s.omitted)
    return selected.filter((s) => s.shots?.length)
  }, [project, scene, scope, omitted, remote])
  const stats = useMemo(() => {
    if (remote) return current?.data && totals(current.data, omitted)
    return countScenes(scenes, project)
  }, [remote, current, omitted, scenes, project])
  const embed = format === "sheets" && !!stats?.hasArt && images
  const oversized = embed && stats.imageBytes > maxImageBytes

  async function submit() {
    if (!stats?.panels || oversized) return
    const options = { format, notes, bySetup }
    try {
      if (remote) progress(0)
      const result = remote
        ? await pagedReport(remote, { ...options, omitted, images: embed }, stats.panels, progress)
        : {
            ...(await call<Sheet>("storyboardReport", {
              project,
              sceneNumber: position === undefined ? undefined : position + 1,
              sceneIds: scenes.map((s) => s.id),
              ...options,
            })),
            assets: project.assets ?? [],
          }
      if (result.count !== stats.panels) throw { code: "conflict" }
      const csv = format === "csv"
      const content = csv ? result.content : await illustrate(result.content, result.assets, embed)
      if (await download(project.title + " - " + t("storyboard"), csv ? "csv" : "html", content)) close()
    } catch (error) {
      if ((error as Failure)?.code === "forbidden") library?.denied()
      throw error
    } finally {
      progress(undefined)
    }
  }
  return (
    <Popup
      title={t("sbExport")}
      close={close}
      button={t("export")}
      disabled={!stats?.panels || oversized}
      submit={submit}
    >
      {exported !== undefined ? (
        <div className="row sb-report" role="status">
          <Spinner size="sm" aria-label={t("export")} />
          {t("sbPanels")} {exported} / {stats?.panels}
        </div>
      ) : (
        <>
          <Picker
            label={t("sbScope")}
            value={scope}
            options={{ scene: t("sbSelected"), all: t("sbProject") }}
            change={setScope}
          />
          {scope === "scene" && position !== undefined && (
            <strong>
              {position + 1} · <bdi>{scene.title}</bdi>
            </strong>
          )}
          <Picker
            label={t("format")}
            value={format}
            options={{ sheets: t("sbPrint"), csv: t("sbCsv") }}
            change={setFormat}
          />
          <p className="sb-report">{t("sbNotice")}</p>
          {stats ? (
            <div className="row spread" aria-live="polite">
              <strong>
                {t("scenes")} · {stats.scenes}
              </strong>
              <strong>
                {t("sbPanels")} · {stats.panels}
              </strong>
            </div>
          ) : current?.error ? (
            <div role="alert">
              <p>{failure(t, current.error)}</p>
              <Button variant="secondary" onPress={() => receive(undefined)}>
                {t("retry")}
              </Button>
            </div>
          ) : (
            <Spinner size="sm" aria-label={t("loading")} />
          )}
          {scope === "all" && (
            <SelectionMark caption checked={omitted} set={include} label={t("bdOmitted")} />
          )}
          {scope === "scene" && scene.omitted && <small>{t("spOmitted")}</small>}
          <SelectionMark caption checked={bySetup} set={group} label={t("sbBySetup")} />
          {format === "sheets" && stats?.hasArt && (
            <SelectionMark caption checked={images} set={showImages} label={t("sbWithImages")} />
          )}
          {oversized && <p role="alert">{t("sbBig")}</p>}
          <SelectionMark caption checked={notes} set={showNotes} label={t("sbWithNotes")} />
        </>
      )}
    </Popup>
  )
}
