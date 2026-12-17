import { useMemo, useRef, useState, type CSSProperties } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  ChartSpline,
  ListChecks,
  Check,
  ChevronDown,
  Columns2,
  Download,
  FileText,
  FlaskConical,
  GitBranch,
  List,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  TriangleAlert,
  X,
} from "lucide-react"
import { useT, failure } from "./i18n"
import { download } from "./api"
import { type Project, type CharacterArc, type Asset, type ArcPoint } from "./model"
import { type ArcVisit, arcCsv, arcSequence, deleteArc, level, updateArc } from "./characterArc"
import { ArcReview } from "./ArcReview"
import { ArcChart } from "./ArcChart"
import { ArcLedger, ArcDetail } from "./ArcDetails"
import { type ArcPath, ArcPaths } from "./ArcPaths"
import { ArcEditor, type ArcDraft } from "./ArcEditor"
import { usePresence } from "./PresenceDesk"
import { type TestPlay, routeTo, reasons } from "./storyTests"
import { Portrait } from "./CastPortrait"
import { Icon, Menu, Popup } from "./ui"
import { Windowed } from "./Windowed"
import { fold } from "./navigation"
import "./character-arcs.css"

interface Props {
  project: Project
  selected: string
  initialArc?: string
  assets: Map<string, Asset>
  sceneId: string
  flush: () => Promise<Project>
  change: (p: Project) => void
  open: (id: string) => void
  showStory: (id: string) => void
  go: (id: string) => void
  writeArc: (path: import("./scriptPathModel").ScriptPath, person: string, visit: number) => void
  launch: (path: string[], name: string) => void
  replay: (test: TestPlay) => void
  viewTest: (id: string) => void
  close: () => void
}
type Dialog = "review" | "choose" | "compare" | "paths" | "csv"
function ArcPicker({
  project,
  assets,
  active,
  compare,
  select,
  close,
}: Pick<Props, "project" | "assets" | "close"> & {
  active?: CharacterArc
  compare: boolean
  select: (a: CharacterArc) => void
}) {
  const t = useT(),
    [query, search] = useState("")
  const people = useMemo(() => new Map(project.characters.map((c) => [c.id, c])), [project.characters])
  const q = fold(query.trim())
  const items =
    project.characterArcs?.filter(
      (a) =>
        (!compare || a !== active) &&
        (!q || fold(a.title + " " + people.get(a.characterId)?.name).includes(q)),
    ) ?? []
  return (
    <Popup title={t(compare ? "caOther" : "caChoose")} close={close}>
      <div className="cast-search search row">
        <Search size={14} />
        <Input
          autoFocus
          aria-label={t("caSearch")}
          placeholder={t("caSearch")}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div className="ca-pick">
        <Windowed
          items={items}
          key={q}
          size={20}
          label={t("caAll")}
          initialIndex={active ? items.indexOf(active) : 0}
        >
          {(a) => {
            const person = people.get(a.characterId)!
            return (
              <Button
                key={a.id}
                variant="ghost"
                onPress={() => select(a)}
                aria-current={a === active || undefined}
              >
                <Portrait character={person} assets={assets} />
                <span className="ca-names">
                  <strong className="ellipsis">{a.title}</strong>
                  <small className="ellipsis">
                    {person.name} · {a.points.length} {t("relTurns")}
                  </small>
                </span>
                {a === active && <Check />}
              </Button>
            )
          }}
        </Windowed>
        {!items.length && <p>{t("noResults")}</p>}
      </div>
    </Popup>
  )
}
export function ArcDesk({
  project,
  assets,
  selected,
  initialArc,
  sceneId,
  change,
  flush,
  close,
  open,
  go,
  showStory,
  launch,
  writeArc,
  viewTest,
  replay,
}: Props) {
  const t = useT()
  const arcs = project.characterArcs ?? []
  const [id, choose] = useState(() => initialArc || arcs.find((a) => a.characterId === selected)?.id || "")
  const [other, contrast] = useState("")
  const [dialog, show] = useState<Dialog>()
  const [editor, edit] = useState<ArcDraft>()
  const [pos, move] = useState<number>()
  const [zoom, magnify] = useState(76)
  const [witness, follow] = useState<ArcPath>()
  const viewport = useRef<HTMLDivElement>(null)
  const [omitted, include] = useState(false)
  const { suite, test, testId, pick, refresh, data, error } = usePresence(project, flush, true)
  const active = arcs.find((a) => a.id === id) ?? arcs.find((a) => a.characterId === selected)
  const peer = arcs.find((a) => a.id === other && a !== active)
  const character = project.characters.find((c) => c.id === (active?.characterId ?? selected))!
  const story = active && project.storylines?.find((s) => s.id === active.storylineId)
  const example =
    witness?.project.scenes === project.scenes &&
    witness.project.variables === project.variables &&
    witness.project.startSceneId === project.startSceneId
      ? witness
      : undefined
  const path = !!testId || !!example
  const visits = example?.visits ?? (testId ? (data?.visits ?? []) : undefined)
  const trace = useMemo(
    () => active && arcSequence(project, active, visits, omitted),
    [project, active, visits, omitted],
  )
  const second = useMemo(
    () => peer && arcSequence(project, peer, visits, omitted),
    [project, peer, visits, omitted],
  )
  const rows = trace?.rows ?? []
  const routeName = (at: ArcVisit) => active?.title + " · " + level(at.before) + " → " + at.scene.title
  const name =
    example && rows.length
      ? routeName(rows[rows.length - 1])
      : (test?.name ?? (testId ? t("storyTests") : t("scriptOrder")))
  const position = Math.max(
    0,
    Math.min(rows.length - 1, pos ?? rows.findIndex((v) => v.scene.id === sceneId)),
  )
  const current = rows[position]
  const defaultArc = () => edit({ kind: "arc", character: character.id })
  const dismiss = () => show(undefined)
  function point(v: ArcVisit) {
    if (active)
      edit({
        kind: "point",
        arc: active,
        point: v.point,
        sceneId: v.scene.id,
        before: v.before,
      })
  }
  function save(a: CharacterArc, p?: ArcPoint) {
    const target = p?.sceneId
    if (target && current?.scene.id !== target) {
      const step = rows.findIndex((v) => v.scene.id === target)
      if (step !== -1) move(step)
    }
    choose(a.id)
    edit(undefined)
    change(updateArc(project, a, p))
  }
  function remove(a: CharacterArc, p?: ArcPoint) {
    edit(undefined)
    change(deleteArc(project, a, p))
  }
  const action = active && trace && { project, arc: active, trace, current, path, choose: move, edit, point }
  const replayTo =
    example && current
      ? () => launch(example.path.slice(0, position), routeName(current))
      : test
        ? () => replay(routeTo(test, position))
        : undefined
  const actor = (a: CharacterArc) => project.characters.find((c) => c.id === a.characterId)?.name
  const order = (key: string) => {
    follow(undefined)
    if (key === "omitted") {
      include(!omitted)
      pick("")
    } else pick(key === "script" ? "" : key.slice(1))
    move(undefined)
  }
  if (dialog === "review")
    return (
      <ArcReview
        project={project}
        flush={flush}
        viewTest={viewTest}
        savedTest={refresh}
        change={change}
        close={dismiss}
        launch={launch}
        write={writeArc}
        follow={(arc, path) => {
          choose(arc.id)
          contrast("")
          pick("")
          follow({ project, visits: path.scenes, path: path.route.path })
          move(path.scenes.length - 1)
          dismiss()
        }}
      />
    )
  return (
    <section
      aria-label={t("caTitle")}
      className="ca-desk"
      style={{ "--ca-accent": character.color } as CSSProperties}
    >
      <header className="ca-toolbar row">
        <Icon label={t("back")} run={close}>
          <ArrowLeft />
        </Icon>
        <h2>{t("caTitle")}</h2>
        <Button
          variant="ghost"
          size="sm"
          isDisabled={!arcs.length}
          onPress={() => show("choose")}
          aria-label={t("caChoose")}
        >
          <List />
          <span>
            {t("caAll")} · {arcs.length}
          </span>
          <ChevronDown />
        </Button>
        <span className="spacer" />
        {!!arcs.length && (
          <Button variant="secondary" size="sm" aria-label={t("arReview")} onPress={() => show("review")}>
            <ListChecks />
            <span>{t("arReview")}</span>
          </Button>
        )}
        {active && (
          <>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("caOther")}
              isDisabled={arcs.length < 2}
              onPress={() => show("compare")}
            >
              <Columns2 />
              <span>{t("caOther")}</span>
            </Button>
            <Icon label={t("caReport")} run={() => show("csv")} disabled={!!testId && !data}>
              <Download />
            </Icon>
          </>
        )}
        <Button variant="primary" size="sm" aria-label={t("caNew")} onPress={defaultArc}>
          <Plus />
          <span>{t("caNew")}</span>
        </Button>
      </header>
      {editor && (
        <ArcEditor
          rows={rows}
          edit={editor}
          project={project}
          close={() => edit(undefined)}
          save={save}
          remove={remove}
        />
      )}
      {(dialog === "choose" || dialog === "compare") && (
        <ArcPicker
          project={project}
          assets={assets}
          active={active}
          compare={dialog === "compare"}
          close={dismiss}
          select={(a) => {
            if (dialog === "compare") contrast(a.id)
            else {
              choose(a.id)
              if (a.id === other) contrast("")
            }
            dismiss()
          }}
        />
      )}
      {active && trace && dialog === "csv" && (
        <Popup
          title={t("caReport")}
          button={t("export")}
          close={dismiss}
          submit={async () => {
            if (
              await download(
                active.title + " – " + character.name,
                "csv",
                arcCsv(project, active, trace, name, t),
              )
            )
              dismiss()
          }}
        >
          <strong>
            {character.name} · {active.title}
          </strong>
          <p>{t("caExportHint")}</p>
          <small>
            {name} · {trace.rows.length} {t("scenes")} · {trace.outside.length} {t("caLoose")}
          </small>
        </Popup>
      )}
      {active && current && dialog === "paths" && (
        <ArcPaths
          project={project}
          arc={active}
          at={current}
          launch={launch}
          close={dismiss}
          follow={(value) => {
            pick("")
            follow(value)
            move(value.visits.length - 1)
            dismiss()
          }}
        />
      )}
      {!active || !trace || !action ? (
        <div className="ca-blank">
          <ChartSpline size={36} />
          <h3>{character.name}</h3>
          <p>{t("caNewHint")}</p>
          <Button variant="secondary" size="sm" onPress={defaultArc}>
            <Plus />
            {t("create")}
          </Button>
        </div>
      ) : (
        <div ref={viewport} className="ca-content">
          <div className="ca-main">
            <div className="ca-info">
              <div className="row">
                <Portrait assets={assets} character={character} />
                <div className="ca-names">
                  <div className="row">
                    <Button variant="ghost" size="sm" onPress={() => open(character.id)}>
                      <span className="ellipsis">{character.name}</span>
                      <ArrowUpRight />
                    </Button>
                    {story && (
                      <Button variant="ghost" size="sm" onPress={() => showStory(story.id)}>
                        <i style={{ background: story.color }} />
                        <span className="ellipsis">{story.title}</span>
                      </Button>
                    )}
                  </div>
                  <h3 className="ellipsis" title={active.title}>
                    {active.title}
                  </h3>
                </div>
                <Icon
                  label={t("caEdit")}
                  run={() => edit({ kind: "arc", arc: active, character: character.id })}
                >
                  <Pencil />
                </Icon>
              </div>
              {active.description && <p title={active.description}>{active.description}</p>}
            </div>
            <div className="ca-nav row">
              <Menu
                label={t("caOrder")}
                style="ca-order"
                items={[
                  { id: "script", label: t("scriptOrder"), icon: <FileText /> },
                  {
                    id: "omitted",
                    label: t("bdOmitted"),
                    icon: omitted ? <Check /> : undefined,
                    disabled: path,
                  },
                  ...suite.map((s) => ({ id: "t" + s.testId, label: s.name, icon: <FlaskConical /> })),
                ]}
                select={order}
              >
                {example ? <GitBranch /> : testId ? <FlaskConical /> : <FileText />}
                <b className="ellipsis">{name}</b>
                <ChevronDown />
              </Menu>
              {example && (
                <Icon label={t("scriptOrder")} run={() => order("script")}>
                  <X />
                </Icon>
              )}
              <Icon label={t("cpRecheck")} run={refresh}>
                <RefreshCw />
              </Icon>
              <span className="spacer" />
              {trace.issues.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="ca-warn"
                  aria-label={t("caChecks")}
                  onPress={() => move(trace.issues.find((i) => i > position) ?? trace.issues[0])}
                >
                  <TriangleAlert />
                  {trace.issues.length}
                </Button>
              )}
              <Icon label={t("zoomOut")} disabled={zoom <= 48} run={() => magnify(zoom - 14)}>
                <Minus />
              </Icon>
              <Icon label={t("zoomIn")} disabled={zoom >= 132} run={() => magnify(zoom + 14)}>
                <Plus />
              </Icon>
            </div>
            {error ? (
              <div className="ca-message row" role="alert">
                {failure(t, error)}{" "}
                <Button size="sm" variant="ghost" onPress={refresh}>
                  {t("retry")}
                </Button>
              </div>
            ) : testId && !data ? (
              <Spinner aria-label={t("loading")} size="sm" />
            ) : data?.result && !data.result.passed && testId ? (
              <div className="ca-message ca-warn" role="status">
                {t("cpDiverged")} {data.result.first && t(reasons[data.result.first.code])}
              </div>
            ) : null}
            {!!current && (
              <>
                <div className="row ca-legend">
                  <span className="ellipsis" title={active.title}>
                    <i />
                    {peer ? active.title : [active.low || "−5", active.high || "+5"].join(" → ")} ·{" "}
                    <b>{level(current.after)}</b>
                  </span>
                  {peer && second && (
                    <>
                      <span className="ellipsis" title={peer.title}>
                        <i />
                        {actor(peer)} · {peer.title} · <b>{level(second.rows[position].after)}</b>
                      </span>
                      <Icon label={t("clear")} run={() => contrast("")}>
                        <X />
                      </Icon>
                    </>
                  )}
                </div>
                <ArcChart
                  rows={rows}
                  peer={second?.rows}
                  peerName={peer?.title}
                  position={position}
                  move={move}
                  edit={point}
                  zoom={zoom}
                  path={path}
                />
                {!path && <small className="ca-caution">{t("caCaution")}</small>}
              </>
            )}
            {current && (
              <Button
                size="sm"
                className="ca-jump"
                variant="tertiary"
                onPress={() =>
                  viewport.current?.querySelector(".ca-detail")?.scrollIntoView({ block: "start" })
                }
              >
                <span className="ellipsis">{current.scene.title}</span>
                <b>
                  {level(current.before)} → {level(current.after)}
                </b>
                <ChevronDown />
              </Button>
            )}
            <ArcLedger {...action} key={id + "/" + testId + "/" + (example?.path.join("/") ?? "")} />
          </div>
          <ArcDetail
            {...action}
            chart={() => viewport.current?.scrollTo({ top: 0 })}
            go={go}
            compare={() => show("paths")}
            replay={replayTo}
          />
        </div>
      )}
    </section>
  )
}
