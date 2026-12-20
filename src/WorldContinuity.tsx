import { useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Boxes,
  CheckCircle2,
  ChevronRight,
  Download,
  GitBranch,
  Layers,
  Pencil,
  Plus,
  RotateCw,
  TriangleAlert,
  Waypoints,
  X,
} from "lucide-react"
import { failure, useT } from "./i18n"
import { download } from "./api"
import { Icon, Popup } from "./ui"
import { useVisibleRecord } from "./useNavigation"
import { WorldSearch, useWorldRecords } from "./WorldLinks"
import { Windowed } from "./Windowed"
import { TrackForm, type Form } from "./WorldTrackForms"
import { Proof, State } from "./WorldTrackProof"
import { useWorldChecks } from "./useWorldReading"
import { trackIndex, results, problem, resultLabel, continuityCsv, type Item } from "./worldReading"
import { trackLimit, trackEventCount, trackEventLimit } from "./worldTrackModel"
import type { Reading } from "./continuityModel"
import "./worldContinuity.css"

type Props = {
  initial: { entryId?: string; trackId?: string; blockId?: string }
  go: (sceneId: string, blockId?: string) => void
  replay: (path: string[], name: string, worldBlock: string) => void
}
export default function WorldContinuity({ initial, go, replay }: Props) {
  const { project, change, open } = useWorldRecords()
  const t = useT()
  const [mode, read] = useState<Reading>(() =>
    project.scenes.some((s) => s.choices.length > 1) ? "paths" : "outline",
  )
  const [query, search] = useState(""),
    [only, filter] = useState(false)
  const [panel, show] = useState(initial.entryId || initial.trackId ? "events" : "tracks")
  const [entryId, scope] = useState(initial.entryId)
  const [id, select] = useState(initial.trackId)
  const [focus, choose] = useState<string>()
  const [form, edit] = useState<Form>()
  const [exporting, confirm] = useState(false),
    [busy, wait] = useState(false),
    [error, warn] = useState<unknown>()
  const index = useMemo(() => trackIndex(project), [project])
  const check = useWorldChecks(project, mode)
  const loading = check.all.waiting || check.one.waiting
  const checks = useMemo(() => results(check.all.data, check.one.data), [check.all.data, check.one.data])
  const issues = useMemo(
    () =>
      new Map(
        index.tracks.map((item) => [
          item.track.id,
          item.rows.filter((r) => problem(r, checks.get(r.event.id))).length,
        ]),
      ),
    [index, checks],
  )
  const term = query.trim().toLowerCase()
  const owner = entryId && index.targets.get("entry:" + entryId)
  const matches = index.tracks.filter(
    (item) => (!owner || item.entry.target === entryId) && item.search.includes(term),
  )
  const flagged = matches.filter((item) => issues.get(item.track.id))
  const tracks = only ? flagged : matches
  const item = tracks.find((x) => x.track.id === id) ?? tracks[0]
  const track = item?.track
  const current =
    item?.byId.get(focus ?? "") ??
    item?.rows.find((r) => !!initial.blockId && r.event.blockId === initial.blockId) ??
    item?.rows.find((r) => problem(r, checks.get(r.event.id))) ??
    item?.rows[0]
  const changeMode = (next: Reading) => {
    if (mode === next) return
    select(track?.id)
    choose(current?.event.id)
    read(next)
  }
  const result = current && checks.get(current.event.id)
  const count = useMemo(() => trackEventCount(project), [project])
  const selectItem = (x: Item) => {
    select(x.track.id)
    choose(undefined)
    show("events")
  }
  const reset = () => {
    scope(undefined)
    filter(false)
    search("")
  }
  const issue = check.one.error || check.all.error
  const visible = !!project.world?.entries.length
  const canExport =
    !!tracks.length && !loading && !issue && tracks.every((i) => i.rows.every((r) => checks.has(r.event.id)))
  const incomplete = item?.rows.some((r) => checks.get(r.event.id)?.result.complete === false)
  useVisibleRecord("world", "entry", track?.entryId ?? entryId)
  async function save() {
    if (busy || !canExport) return
    wait(true)
    warn(undefined)
    try {
      await download(project.title + " – " + t("wctTitle"), "csv", continuityCsv(tracks, mode, checks, t))
      confirm(false)
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="wct" aria-label={t("wctTitle")}>
      <header className="wct-top">
        <Icon label={t("world")} run={() => open("entry", track?.entryId ?? entryId ?? "")}>
          <ArrowLeft />
        </Icon>
        <h2>
          <Waypoints />
          {t("wctTitle")}
        </h2>
        <div className="wct-toggle" role="group" aria-label={t("wctTitle")}>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={mode === "outline"}
            onPress={() => changeMode("outline")}
          >
            <BookOpen />
            {t("ctOutline")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={mode === "paths"}
            onPress={() => changeMode("paths")}
          >
            <GitBranch />
            {t("ctPaths")}
          </Button>
        </div>
        <span className="spacer" />
        {loading ? (
          <Spinner size="sm" />
        ) : (
          <Icon label={t("wctAll")} run={() => check.retry()}>
            <RotateCw />
          </Icon>
        )}
        <Icon
          label={t("wctCsv")}
          disabled={!canExport}
          run={() => {
            warn(undefined)
            confirm(true)
          }}
        >
          <Download />
        </Icon>
        <Button
          size="sm"
          variant="secondary"
          isDisabled={!visible || index.tracks.length >= trackLimit}
          onPress={() => edit({ kind: "track", entryId: owner ? entryId : undefined })}
        >
          <Plus />
          {t("wctNew")}
        </Button>
      </header>
      {issue && (
        <p role="alert" className="wct-message">
          {issue}
        </p>
      )}
      {check.all.data && !check.all.data.complete && (
        <p role="status" className="wct-message">
          {t("ctLimit")}
        </p>
      )}
      {!visible ? (
        <div className="wct-empty">
          <Boxes />
          <h2>{t("wctEmpty")}</h2>
          <p>{t("wctGuide")}</p>
          <Button size="sm" onPress={() => open("entry", "")}>
            {t("world")}
          </Button>
        </div>
      ) : (
        <div className="wct-layout" data-panel={panel} data-events={!!current} data-track={!!track}>
          <aside className="wct-side">
            <div className="wct-search">
              <WorldSearch label={t("wctFind")} value={query} update={search} />
              {owner && (
                <Button size="sm" variant="tertiary" onPress={() => scope(undefined)}>
                  {owner.name}
                  <X />
                </Button>
              )}
              <div className="wct-toggle">
                <Button size="sm" variant="ghost" aria-pressed={!only} onPress={() => filter(false)}>
                  {t("all")} · {matches.length}
                </Button>
                <Button size="sm" variant="ghost" aria-pressed={only} onPress={() => filter(true)}>
                  {t("ctNeeds")} · {flagged.length}
                </Button>
              </div>
            </div>
            <div className="wct-list" key={JSON.stringify([query, only, entryId])}>
              {!tracks.length && (
                <div className="wct-empty">
                  <p>{index.tracks.length ? t("noResults") : t("wctGuide")}</p>
                  {(only || query || owner) && (
                    <Button size="sm" variant="tertiary" onPress={reset}>
                      {t("ctClear")}
                    </Button>
                  )}
                </div>
              )}
              <Windowed
                items={tracks}
                label={t("wctTracks")}
                size={20}
                cursor={{ index: tracks.indexOf(item), select: selectItem }}
              >
                {(x) => {
                  const n = issues.get(x.track.id)
                  return (
                    <Button
                      key={x.track.id}
                      className="wct-item"
                      variant="ghost"
                      size="sm"
                      aria-pressed={x === item}
                      aria-label={x.entry.name + " · " + x.track.title}
                      onPress={() => selectItem(x)}
                    >
                      <span>
                        <strong dir="auto">{x.entry.name}</strong>
                        <small dir="auto">{x.track.title}</small>
                      </span>
                      {n ? (
                        <span className="wct-warning">
                          <TriangleAlert />
                          {n}
                        </span>
                      ) : (
                        <small>{x.rows.length}</small>
                      )}
                      <ChevronRight />
                    </Button>
                  )
                }}
              </Windowed>
            </div>
            <div className="wct-tail">{t(mode === "paths" ? "wctPaths" : "knAsWritten")}</div>
          </aside>
          {item && track ? (
            <div className="wct-center">
              <header>
                <Button variant="ghost" className="wct-to-list" size="sm" onPress={() => show("tracks")}>
                  <ArrowLeft />
                  {t("wctTracks")}
                </Button>
                <div className="wct-row">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="wct-entry"
                    onPress={() => open("entry", item.entry.target)}
                  >
                    <Boxes />
                    {item.entry.name}
                    <ArrowUpRight />
                  </Button>
                  <span className="spacer" />
                  <Icon label={t("wctEdit")} run={() => edit({ kind: "track", track })}>
                    <Pencil />
                  </Icon>
                </div>
                <h2 dir="auto">{track.title}</h2>
                {track.notes && <p dir="auto">{track.notes}</p>}
                <div className="wct-start">
                  <small>{t("wctInitial")}</small>
                  <State value={item.states.get(track.initial)} open={open} />
                </div>
                <div className="wct-row wct-section">
                  <h3>
                    {t("knEvents")} · {track.events.length}
                  </h3>
                  <span className="spacer" />
                  {incomplete && (
                    <Button size="sm" variant="ghost" onPress={() => check.retry(track.id)}>
                      <RotateCw />
                      {t("wctOne")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="tertiary"
                    isDisabled={count >= trackEventLimit}
                    onPress={() => edit({ kind: "event", track, blockId: initial.blockId })}
                  >
                    <Plus />
                    {t("keNewEvent")}
                  </Button>
                </div>
              </header>
              <div className="wct-events" key={track.id}>
                {!item.rows.length && (
                  <div className="wct-empty">
                    <Layers />
                    <p>{t("wctAt")}</p>
                  </div>
                )}
                <Windowed
                  items={item.rows}
                  size={16}
                  label={t("wctEvents")}
                  cursor={{ index: item.rows.indexOf(current), select: (x) => choose(x.event.id) }}
                >
                  {(row) => {
                    const { anchor, event } = row
                    const c = checks.get(event.id)
                    const warning = problem(row, c)
                    const before = event.expected ? item.states.get(event.expected)?.label : t("wctAny")
                    const after = event.next ? item.states.get(event.next)?.label : t("knNoChange")
                    const text = anchor
                      ? anchor.label + " · " + anchor.scene.title + " / " + anchor.line + "." + row.position
                      : t("keUnplaced")
                    return (
                      <div
                        key={event.id}
                        className="wct-event-row"
                        data-current={row === current}
                        data-warn={warning}
                      >
                        <Button
                          size="sm"
                          className="wct-event"
                          variant="ghost"
                          aria-pressed={row === current}
                          onPress={() => {
                            choose(event.id)
                            show("proof")
                          }}
                        >
                          <span className="wct-marker">
                            {warning ? <TriangleAlert /> : c ? <CheckCircle2 /> : <Layers />}
                          </span>
                          <span className="wct-event-label">
                            <small>{text}</small>
                            <strong>
                              <bdi>{before}</bdi>
                              <ArrowRight />
                              <bdi>{after}</bdi>
                            </strong>
                            {warning && (
                              <small className="wct-warning">
                                {t(resultLabel(row, mode, c))}
                                {c?.result.actual && " · " + item.states.get(c.result.actual)?.label}
                              </small>
                            )}
                            {event.note && <span dir="auto">{event.note}</span>}
                          </span>
                        </Button>
                        <Icon
                          label={t("keEditEvent") + " · " + text}
                          run={() => edit({ kind: "event", track, event })}
                        >
                          <Pencil />
                        </Icon>
                      </div>
                    )
                  }}
                </Windowed>
              </div>
            </div>
          ) : (
            <div className="wct-empty">
              <Waypoints />
              <h2>{owner ? owner.name : t("wctTitle")}</h2>
              <p>{t("wctGuide")}</p>
            </div>
          )}
          {current && item && (
            <div className="wct-evidence" key={current.event.id + mode}>
              <Button variant="ghost" className="wct-to-events" size="sm" onPress={() => show("events")}>
                <ArrowLeft />
                {t("knEvents")}
              </Button>
              <Proof
                {...{ project, index, item, mode, open, go, replay }}
                row={current}
                check={result}
                busy={loading}
              />
            </div>
          )}
        </div>
      )}
      {form && (
        <TrackForm
          project={project}
          index={index}
          form={form}
          close={() => edit(undefined)}
          commit={(next, saved, event) => {
            change(next)
            edit(undefined)
            if (saved) {
              select(saved.id)
              choose(event?.id)
              search("")
              filter(false)
              show("events")
              if (saved.entryId !== entryId) scope(undefined)
            } else {
              select(undefined)
              choose(undefined)
              show("tracks")
            }
          }}
        />
      )}
      {exporting && (
        <Popup
          title={t("wctCsv")}
          button={t("export")}
          close={() => confirm(false)}
          submit={save}
          disabled={busy || !canExport}
        >
          <p>{t("wctCsvHelp")}</p>
          <small>
            {t(mode === "paths" ? "ctPaths" : "ctOutline")} · {t("wctTracks")} · {tracks.length}
          </small>
          {!!error && <p role="alert">{failure(t, error)}</p>}
        </Popup>
      )}
    </section>
  )
}
