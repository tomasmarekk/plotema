import { memo, useLayoutEffect, useRef, useState } from "react"
import { Button, Table, Pagination, Spinner } from "@heroui/react"
import { Aperture, Clapperboard, ImageOff, Captions, CaptionsOff, TriangleAlert } from "lucide-react"
import type { picturePool } from "./picturePool"
import { type Asset, type Character, number } from "./model"
import type { Frame, Track } from "./pictureTrack"
import { useT } from "./i18n"
import { Icon, SelectionMark } from "./ui"
import { formatClock } from "./timing"
import type { cueRows } from "./TimingCues"

export const slate = (f: Frame) => number(f.s) + "." + String(f.p + 1).padStart(2, "0")
export type Sources = {
  pool: ReturnType<typeof picturePool>
  images: Map<string, Asset>
  cast: Map<string, Character>
  lines: Map<string, number>
  issues: Set<string>
}
type Props = { track: Track; sources: Sources; frame: Frame; pick: (f: Frame) => void }
function Still({ asset, pool }: { asset: Asset; pool: Sources["pool"] }) {
  const t = useT()
  const [url, set] = useState<string>()
  useLayoutEffect(() => pool.watch(asset.hash, set), [pool, asset.hash])
  if (url === undefined) return <Spinner size="sm" />
  if (!url) return <small>{t("mediaMissing")}</small>
  return <img alt={asset.name} src={url} draggable={false} onError={() => set("")} />
}
// Keep a small window warm even when the thumbnail rail is collapsed.
export function LookAhead({ track, frame, sources }: Pick<Props, "track" | "frame" | "sources">) {
  const hashes = track.frames
    .slice(Math.max(0, frame.index - 1), frame.index + 3)
    .map((f) => sources.images.get(f.panel.imageId ?? "")?.hash)
  useLayoutEffect(() => {
    const releases = hashes.map((hash) => (hash ? sources.pool.watch(hash, () => {}) : undefined))
    return () => releases.forEach((release) => release?.())
  }, [track, frame, sources])
  return null
}
export const ShotRail = memo(function ShotRail({ track, frame, sources, pick }: Props) {
  const t = useT(),
    ref = useRef<HTMLDivElement>(null)
  const [top, scroll] = useState(0),
    [height, resize] = useState(600)
  const size = 86,
    start = Math.max(0, Math.floor(top / size) - 2)
  useLayoutEffect(() => {
    const node = ref.current!
    const observer = new ResizeObserver(() => resize(node.clientHeight))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = ref.current!
    if (frame.index * size < el.scrollTop) el.scrollTop = frame.index * size
    else if ((frame.index + 1) * size > el.scrollTop + el.clientHeight)
      el.scrollTop = (frame.index + 1) * size - el.clientHeight
  }, [frame.index, height])
  return (
    <aside className="sb-rail">
      <div className="sb-heading row">
        <strong>{t("sbCut")}</strong>
        <span className="spacer" />
        <small>
          {track.frames.length} {t("sbPanels")}
        </small>
      </div>
      <div
        ref={ref}
        className="sb-rows"
        onScroll={(e) => scroll(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return
          e.preventDefault()
          const next = track.frames[frame.index + (e.key === "ArrowUp" ? -1 : 1)]
          if (next) {
            pick(next)
            requestAnimationFrame(() =>
              ref.current
                ?.querySelector<HTMLButtonElement>("[aria-pressed=true]")
                ?.focus({ preventScroll: true }),
            )
          }
        }}
      >
        <div style={{ height: size * track.frames.length, position: "relative" }}>
          {track.frames.slice(start, start + Math.ceil(height / size) + 5).map((f) => {
            const image = sources.images.get(f.panel.imageId ?? "")
            return (
              <Button
                key={f.panel.id}
                size="sm"
                variant="ghost"
                className="sb-entry"
                style={{ top: f.index * size, height: size }}
                aria-pressed={f === frame}
                excludeFromTabOrder={frame !== f}
                onPress={() => pick(f)}
              >
                <span className="sb-thumbnail">
                  {image ? <Still key={image.hash} asset={image} pool={sources.pool} /> : <Aperture />}
                  <b>{slate(f)}</b>
                </span>
                <span>
                  <strong className="ellipsis">
                    {f.shot.title || f.shot.framing || t("seShot") + " " + number(f.s)}
                  </strong>
                  <span className="ellipsis">{f.panel.action || f.shot.movement || f.shot.setup || "—"}</span>
                  <time>
                    {formatClock(f.panel.durationMs)}{" "}
                    {sources.issues.has(f.panel.id) && <TriangleAlert size={12} />}
                  </time>
                </span>
              </Button>
            )
          })}
        </div>
      </div>
    </aside>
  )
})
export function Stage({
  frame,
  sources,
  rows,
  active,
  hold,
}: {
  frame: Frame
  sources: Sources
  rows: ReturnType<typeof cueRows>
  active: number[]
  hold: boolean
}) {
  const t = useT(),
    [subtitles, show] = useState(true)
  const image = sources.images.get(frame.panel.imageId ?? "")
  const captions = active.map((i) => rows[i]).filter((r) => r.block.kind === "dialogue")
  return (
    <section className="sb-stage" aria-label={t("sbPreview")}>
      <div className="sb-stage-title row">
        <Clapperboard size={15} />
        <strong>{slate(frame)}</strong>
        <span className="ellipsis">{frame.shot.title || frame.shot.framing}</span>
        <span className="spacer" />
        {hold && <small className="ellipsis">{t("sbHoldNow")}</small>}
        <Icon label={t("sbCaption")} run={() => show(!subtitles)}>
          {subtitles ? <Captions /> : <CaptionsOff />}
        </Icon>
      </div>
      <div className="sb-screen">
        {image ? (
          <Still key={image.hash} asset={image} pool={sources.pool} />
        ) : (
          <div className="sb-slate">
            {frame.panel.imageId ? (
              <>
                <ImageOff />
                <strong>{t("sbMissingImage")}</strong>
              </>
            ) : (
              <Aperture size={28} />
            )}
            <p dir="auto">{frame.panel.action || frame.shot.title || t("sbNoImage")}</p>
            <small>
              {[frame.shot.framing, frame.shot.lens, frame.shot.movement].filter(Boolean).join("  /  ")}
            </small>
          </div>
        )}
        {subtitles && captions.length > 0 && (
          <div className="sb-captions">
            {captions.map(({ person, cue }) => (
              <p key={cue.lineId} dir="auto">
                <b>
                  {person?.name}
                  {cue.missing ? " · " + t("tmMissing") : ""}
                </b>{" "}
                {cue.text}
              </p>
            ))}
          </div>
        )}
      </div>
      <div className="sb-stage-footer row">
        <time>
          {formatClock(frame.start)} — {formatClock(frame.end)}
        </time>
        <span className="spacer" />
        <span className="ellipsis">{frame.shot.framing}</span>
      </div>
    </section>
  )
}

export const ShotTable = memo(function ShotTable({
  track,
  frame,
  sources,
  pick,
  grouped,
  group,
}: { grouped: boolean; group: (v: boolean) => void } & Props) {
  const t = useT(),
    size = 36
  const frames = grouped ? track.bySetup : track.frames
  const [offset, set] = useState(() => Math.floor(frames.indexOf(frame) / size))
  const pages = Math.ceil(frames.length / size),
    page = Math.min(offset, pages - 1)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => set(Math.floor(frames.indexOf(frame) / size)), [frame, frames])
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = 0
  }, [page, grouped])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const follow = () => {
      const row = el.querySelector<HTMLElement>('[data-current="true"]')
      if (!row) return
      const header = el.querySelector("thead")?.clientHeight ?? 0
      const top = row.getBoundingClientRect().top - el.getBoundingClientRect().top
      if (top < header || row.clientHeight > el.clientHeight - header) el.scrollTop += top - header
      else if (top + row.clientHeight > el.clientHeight)
        el.scrollTop += top + row.clientHeight - el.clientHeight
    }
    const id = requestAnimationFrame(follow)
    const observer = new ResizeObserver(follow)
    observer.observe(el)
    return () => {
      cancelAnimationFrame(id)
      observer.disconnect()
    }
  }, [frame, page, grouped])
  return (
    <div className="sb-table">
      <div className="sb-table-head row">
        <SelectionMark caption checked={grouped} set={group} label={t("sbBySetup")} />
        <span>
          {t("sbShots")} · {track.starts.length}
        </span>
        <span>
          {t("sbCrew")} · {track.minutes}
        </span>
        <span className="spacer" />
        {pages > 1 && (
          <Pagination aria-label={t("sbList")} size="sm">
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  aria-label={t("previous")}
                  onPress={() => set(page - 1)}
                  isDisabled={page === 0}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                {page + 1} / {pages}
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  aria-label={t("next")}
                  onPress={() => set(page + 1)}
                  isDisabled={page + 1 === pages}
                >
                  <Pagination.NextIcon />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination>
        )}
      </div>
      <Table variant="secondary" className="sb-grid">
        <Table.ScrollContainer ref={ref}>
          <Table.Content
            aria-label={t("sbList")}
            key={String(grouped) + page}
            onRowAction={(id) => {
              const f = track.byId.get(String(id))
              if (f) pick(f)
            }}
          >
            <Table.Header>
              {(
                [
                  "seShot",
                  "seSetup",
                  "sbAt",
                  "sbOut",
                  "seAction",
                  "seFraming",
                  "seLens",
                  "seMovement",
                  "seCast",
                  "seMinutes",
                ] as const
              ).map((k, i) => (
                <Table.Column
                  id={k}
                  key={k}
                  isRowHeader={i === 0}
                  style={{ width: [160, 145, 98, 98, 216, 148, 90, 160, 154, 122][i] }}
                >
                  {t(k)}
                </Table.Column>
              ))}
            </Table.Header>
            <Table.Body>
              {frames.slice(page * size, (page + 1) * size).map((f) => {
                const s = f.shot
                const people = s.castIds
                  .map((id) => sources.cast.get(id)?.name || t("sbMissingCast"))
                  .join(", ")
                return (
                  <Table.Row
                    key={f.panel.id}
                    id={f.panel.id}
                    textValue={slate(f) + " " + s.title}
                    data-current={frame === f}
                  >
                    <Table.Cell>
                      <strong>
                        {slate(f)}　{s.title}
                      </strong>
                    </Table.Cell>
                    <Table.Cell>{s.setup || t("sbUnassigned")}</Table.Cell>
                    <Table.Cell>
                      <time>{formatClock(f.start)}</time>
                    </Table.Cell>
                    <Table.Cell>
                      <time>{formatClock(f.end)}</time>
                    </Table.Cell>
                    <Table.Cell>{f.panel.action || "—"}</Table.Cell>
                    <Table.Cell>{s.framing || "—"}</Table.Cell>
                    <Table.Cell>{s.lens || "—"}</Table.Cell>
                    <Table.Cell>{s.movement || "—"}</Table.Cell>
                    <Table.Cell>{people || "—"}</Table.Cell>
                    <Table.Cell>{f.p ? "—" : s.minutes}</Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
    </div>
  )
})
