import { useMemo, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Pencil,
  Plus,
  TriangleAlert,
  Waypoints,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { Lookup } from "./KnowledgeEditor"
import type { Project, Scene } from "./model"
import { differs } from "./lineReadingModel"
import { LineSource, useLineReading, type ReadingProps } from "./LineReading"
import type { ReadingRow } from "./worldReading"
import { trackIndex, summary } from "./worldReading"
import { useWorldAt } from "./useWorldReading"
import { State } from "./WorldTrackProof"
import { TrackForm, type Form } from "./WorldTrackForms"
import { trackEventCount, trackEventLimit, trackLimit } from "./worldTrackModel"
import "./worldContinuity.css"

type Props = ReadingProps & {
  project: Project
  scene: Scene
  initialBlock?: string
  open?: (entryId?: string, trackId?: string, blockId?: string) => void
  change?: (p: Project) => void
}

export default function WorldAtLine(props: Props) {
  const { project, scene, initialBlock, close, open, change } = props
  const t = useT()
  const index = useMemo(() => trackIndex(project), [project])
  const [chosen, pick] = useState(initialBlock)
  const block = scene.blocks.find((b) => b.id === chosen) ?? scene.blocks[0]
  const [form, edit] = useState<Form>()
  const [query, search] = useState(""),
    [only, filter] = useState(false)
  const reading = useLineReading(scene, block?.id, props)
  const requestId = !reading.skip && !reading.blocked && index.tracks.length ? block?.id : undefined
  const { data, error, waiting } = useWorldAt(project, requestId, reading.route)
  const second = useWorldAt(project, reading.compare ? requestId : undefined)
  const snapshots = new Map(data?.rows.map((r) => [r.trackId, r]))
  const outline = new Map(second.data?.rows.map((r) => [r.trackId, r]))
  const different = new Set(
    data?.rows.filter((r) => differs(r, outline.get(r.trackId))).map((r) => r.trackId),
  )
  const lines = useMemo(
    () =>
      scene.blocks.map((b, i) => ({
        id: b.id,
        label: i + 1 + " · " + (b.text.slice(0, 128) || t(b.kind)),
        detail: b.id,
      })),
    [scene],
  )
  const linked = new Set<string>()
  const tracks = index.tracks
    .filter((item) => {
      const here = item.rows.some((x) => x.event.blockId === block?.id)
      if (here) linked.add(item.track.id)
      return (
        (!only || here) &&
        (!reading.differences || different.has(item.track.id)) &&
        item.search.includes(query.trim().toLowerCase())
      )
    })
    .sort((a, b) => Number(linked.has(b.track.id)) - Number(linked.has(a.track.id)))
  const count = trackEventCount(project)
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="ke-shell">
        <Modal.Dialog className="ke-editor wct-ledger" aria-label={t("wctLine")}>
          <div className="ke-head">
            <Waypoints />
            <Modal.Heading>{t("wctLine")}</Modal.Heading>
            <span className="ellipsis">{scene.title}</span>
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </div>
          <Modal.Body>
            {reading.selector}
            <div className="wct-line-head">
              <Lookup
                label={reading.selector ? t("knFindLine") : reading.title}
                rows={lines}
                selected={block?.id ?? ""}
                choose={pick}
              />
              {block && <p dir="auto">{block.text}</p>}
              <div className="wct-row">
                <WorldSearch label={t("wctFind")} value={query} update={search} />
                <Button size="sm" variant="tertiary" aria-pressed={only} onPress={() => filter(!only)}>
                  {t("knLinked")} · {linked.size}
                </Button>
              </div>
            </div>
            {reading.skip && <p>{t("knOmit")}</p>}
            {(error || second.error) && <p role="alert">{error || second.error}</p>}
            {(waiting || second.waiting) && <Spinner size="sm" />}
            {!tracks.length && !error && !second.error && !waiting && !second.waiting && !reading.blocked && (
              <p>
                {t(
                  index.tracks.length ? "noResults" : project.world?.entries.length ? "wctGuide" : "wctEmpty",
                )}
              </p>
            )}
            <Windowed
              key={JSON.stringify([block?.id, query, only, reading.mode, reading.at, reading.differences])}
              label={t("wctTracks")}
              size={8}
              items={tracks}
            >
              {(item) => {
                const { track, states } = item
                const events = item.rows.filter((x) => x.event.blockId === block?.id)
                function column(snapshot: ReadingRow | undefined, linear: boolean) {
                  const source = snapshot?.origin && item.byId.get(snapshot.origin.eventId)?.anchor
                  const viaPath = !linear && !!reading.route
                  const readings = new Map(snapshot?.events.map((x) => [x.eventId, x]))
                  return (
                    <div className="lr-column" data-reading={viaPath ? "path" : "outline"}>
                      {reading.compare && (
                        <strong className="lr-reading">{t(linear ? "ctOutline" : "knOnPath")}</strong>
                      )}
                      {snapshot && (
                        <>
                          <div className="wct-compare">
                            <div>
                              <small>{t("knBefore")}</small>
                              <State value={states.get(snapshot.before)} photo />
                            </div>
                            <ArrowRight />
                            <div>
                              <small>{t("knAfter")}</small>
                              <State
                                value={states.get(snapshot.after)}
                                photo={snapshot.before !== snapshot.after}
                              />
                            </div>
                          </div>

                          <LineSource
                            anchor={source}
                            initial={t("wctInitial") + " · " + states.get(track.initial)?.label}
                            step={viaPath ? snapshot.origin?.step : undefined}
                            reading={reading}
                          />
                        </>
                      )}
                      <Windowed items={events} label={t("wctEvents")} size={12}>
                        {({ event, position }) => {
                          const visit = readings.get(event.id)
                          return (
                            <div
                              key={event.id}
                              className="wct-row wct-inspection"
                              data-warn={visit && !visit.passed}
                            >
                              {visit && (visit.passed ? <CheckCircle2 /> : <TriangleAlert />)}
                              <div>
                                <strong>
                                  {position} · {summary(track, event, t)}
                                </strong>
                                {visit && !visit.passed && (
                                  <small>
                                    {t("wctActual")} · {states.get(visit.before)?.label}
                                  </small>
                                )}
                                {event.note && <p dir="auto">{event.note}</p>}
                              </div>
                              {!linear && change && (
                                <Icon
                                  label={t("keEditEvent") + " · " + track.title + " · " + position}
                                  run={() => edit({ kind: "event", track, event })}
                                >
                                  <Pencil />
                                </Icon>
                              )}
                            </div>
                          )
                        }}
                      </Windowed>
                    </div>
                  )
                }
                return (
                  <article key={track.id}>
                    <div className="wct-row">
                      <h3 dir="auto">
                        {item.entry.name} · {track.title}
                      </h3>
                      {different.has(track.id) && <span className="lr-different">{t("lrDiff")}</span>}
                      <span className="spacer" />
                      {open && (
                        <Icon
                          label={t("wctTitle") + " · " + track.title}
                          run={() => open(track.entryId, track.id, block?.id)}
                        >
                          <ArrowUpRight />
                        </Icon>
                      )}
                      {change && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t("knAddAt") + " · " + track.title}
                          isDisabled={!block || count >= trackEventLimit}
                          onPress={() => edit({ kind: "event", track, blockId: block?.id })}
                        >
                          <Plus />
                          {t("knAddAt")}
                        </Button>
                      )}
                    </div>
                    <div className="lr-columns" data-compare={reading.compare}>
                      {column(snapshots.get(track.id), false)}
                      {reading.compare && column(outline.get(track.id), true)}
                    </div>
                  </article>
                )
              }}
            </Windowed>
          </Modal.Body>
          {change && (
            <div className="ke-foot">
              <Button size="sm" variant="tertiary" onPress={() => open?.(undefined, undefined, block?.id)}>
                {t("wctTitle")}
                <ArrowUpRight />
              </Button>
              {project.world?.entries.length ? (
                <Button
                  size="sm"
                  isDisabled={index.tracks.length >= trackLimit}
                  onPress={() => edit({ kind: "track" })}
                >
                  <Plus />
                  {t("wctNew")}
                </Button>
              ) : null}
            </div>
          )}
          {form && change && (
            <TrackForm
              project={project}
              index={index}
              form={form}
              close={() => edit(undefined)}
              commit={(next, saved) => {
                change(next)
                edit(undefined)
                filter(false)
                search("")
                if (form.kind === "track" && saved && block)
                  edit({ kind: "event", track: saved, blockId: block.id })
              }}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
