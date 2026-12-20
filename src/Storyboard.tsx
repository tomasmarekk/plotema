import { useId, useCallback, useMemo, useRef, useState, useLayoutEffect, type ReactNode } from "react"
import { Button, Tabs } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Clapperboard,
  Copy,
  Download,
  Ellipsis,
  Film,
  Images,
  List,
  Merge,
  Minus,
  Pencil,
  Plus,
  Scissors,
  Slice,
  SlidersHorizontal,
  SquareSplitHorizontal,
  TimerReset,
  Trash2,
  TriangleAlert,
} from "lucide-react"
import { useT } from "./i18n"
import { renderTab, tabPanel, Icon, Menu, Popup, type Item } from "./ui"
import { type Scene, type Shot, type Project, number } from "./model"
import type { cueRows } from "./TimingCues"
import { formatClock, type TimingPlan } from "./timing"
import {
  withShots,
  splicePanel,
  trim,
  roll,
  revise,
  validSpan,
  shotLimit,
  panelLimit,
  maximumMs,
  type Frame,
  type Track,
  type Revision,
} from "./pictureTrack"
import { ShotEditor } from "./ShotEditor"
import type { PagedLibrary } from "./ShotLibrary"
import { picturePool } from "./picturePool"
import { mediaUrl } from "./media"
import { LookAhead, ShotRail, ShotTable, Stage, slate, type Sources } from "./ShotViews"
import { PictureStrip } from "./PictureStrip"
import { DraftRange, StoryboardReport } from "./StoryboardReport"
import "./storyboard.css"

type Props = {
  library?: PagedLibrary
  project: Project
  scene: Scene
  selected: string
  track: Track
  plan: TimingPlan
  position: number
  playing: boolean
  change: (next: Project, key?: string) => void
  go: (id: string, b?: string) => void
  mode: (board: boolean, id?: string) => void
  pause: () => void
  seek: (n: number) => void
  transport: ReactNode
  active: number[]
  rows: ReturnType<typeof cueRows>
}
type Dialog = "new" | "append" | "edit" | "draft" | "export" | "removePanel" | "removeShot" | "join"
type View = "sbPreview" | "sbList" | "details"
export function Storyboard({
  library,
  project,
  scene,
  selected,
  track,
  plan,
  position,
  playing,
  change,
  go,
  mode,
  pause,
  seek,
  transport,
  active,
  rows,
}: Props) {
  const t = useT(),
    viewId = useId(),
    shots = scene.shots ?? [],
    frame = track.at(position)
  const [dialog, open] = useState<Dialog>(),
    [view, show] = useState<View>("sbPreview"),
    [grouped, group] = useState(false)
  const nextPanel = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!nextPanel.current) return
    const target = track.byId.get(nextPanel.current)
    nextPanel.current = undefined
    seek(target?.start ?? Math.min(position, track.duration))
  }, [track])
  const pool = useMemo(() => picturePool(mediaUrl, (url) => URL.revokeObjectURL(url)), [])
  const sources = useMemo<Sources>(() => {
    const images = new Map(project.assets?.filter((a) => a.mime.startsWith("image/")).map((a) => [a.id, a]))
    const cast = new Map(project.characters.map((c) => [c.id, c]))
    const lines = new Map(scene.blocks.map((b, i) => [b.id, i]))
    const issues = new Set<string>()
    for (const f of track.frames) {
      const p = f.panel
      if (
        (p.lineId && !lines.has(p.lineId)) ||
        (p.imageId && !images.has(p.imageId)) ||
        f.shot.castIds.some((id) => !cast.has(id))
      )
        issues.add(p.id)
    }
    return { images, cast, lines, issues, pool }
  }, [track, project.assets, project.characters, scene.blocks, pool])
  const jump = useCallback(
    (ms: number) => {
      pause()
      seek(ms)
    },
    [pause, seek],
  )
  const pick = useCallback((f: Frame) => jump(f.start), [jump])
  function edit(d: Dialog) {
    pause()
    open(d)
  }
  function close() {
    open(undefined)
  }
  function save(next: Project, id?: string, key?: string) {
    pause()
    close()
    if (next === project) return
    nextPanel.current = id
    change(next, key)
  }
  function update(next: Shot[], id?: string, key?: string) {
    if (next !== shots) save(withShots(project, scene, next), id, key)
  }
  function reviseCut(op: Revision) {
    if (!frame) return
    const next = revise(shots, frame, op)
    const target =
      op === "clone"
        ? next[frame.s + 1]?.panels[frame.p].id
        : op === "removeShot"
          ? next[Math.min(frame.s, next.length - 1)]?.panels[0].id
          : op === "removePanel"
            ? next[frame.s]?.panels[Math.min(frame.p, frame.shot.panels.length - 2)]?.id
            : frame.panel.id
    update(next, target)
  }
  function resize(f: Frame, ms: number) {
    update(trim(shots, f, ms), f.panel.id, "panel:" + scene.id + ":" + f.panel.id)
  }
  const panel = frame?.panel,
    shot = frame?.shot
  const link = panel?.lineId ? sources.lines.get(panel.lineId) : undefined
  const cue = link !== undefined ? rows[link] : undefined
  const drift = cue && frame && cue.cue.startMs !== frame.start
  const full = track.frames.length >= panelLimit,
    noShot = shots.length >= shotLimit || full
  const actions: Item[] =
    frame && shot && panel
      ? [
          { id: "earlier", label: t("sbEarlier"), icon: <ArrowUp />, disabled: frame.s === 0 },
          { id: "later", label: t("sbLater"), icon: <ArrowDown />, disabled: frame.s === shots.length - 1 },
          { id: "panelLeft", label: t("sbPanelLeft"), disabled: !frame.p },
          { id: "panelRight", label: t("sbPanelRight"), disabled: frame.p === shot.panels.length - 1 },
          {
            id: "newShot",
            label: t("sbSeparate"),
            icon: <SquareSplitHorizontal />,
            disabled: !frame.p || shots.length >= shotLimit,
          },
          { id: "join", label: t("sbJoin"), icon: <Merge />, disabled: frame.s === 0 },
          {
            id: "clone",
            label: t("sbClone"),
            icon: <Copy />,
            disabled: noShot || track.frames.length + shot.panels.length > panelLimit,
          },
          { id: "removePanel", label: t("sbRemovePanel"), danger: true, disabled: shot.panels.length === 1 },
          { id: "removeShot", label: t("sbRemoveShot"), icon: <Trash2 />, danger: true },
        ]
      : []
  const split = () => {
    if (!frame) return
    const next = splicePanel(shots, frame, position)
    update(next, next[frame.s]?.panels[frame.p + 1]?.id)
  }
  const showIssues = () => {
    const next =
      track.frames.find((f) => f.index > (frame?.index ?? -1) && sources.issues.has(f.panel.id)) ??
      track.frames.find((f) => sources.issues.has(f.panel.id))
    if (next) pick(next)
  }
  return (
    <div className="sb" data-view={view}>
      <div className="sb-bar row">
        <Tabs selectedKey={view} onSelectionChange={(id) => show(id as View)}>
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("view")}>
              {(["sbPreview", "sbList", "details"] as const).map((k) => (
                <Tabs.Tab
                  className={k === "details" ? "sb-compact-tab" : undefined}
                  key={k}
                  id={k}
                  render={renderTab(viewId, k)}
                  aria-label={t(k)}
                >
                  {k === "sbPreview" ? <Film /> : k === "sbList" ? <List /> : <SlidersHorizontal />}
                  <span>{t(k)}</span>
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        {sources.issues.size > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="sb-issue"
            aria-label={t("sbIssues")}
            onPress={showIssues}
          >
            <TriangleAlert />
            {sources.issues.size}
          </Button>
        )}
        <span className="spacer" />
        <Button
          size="sm"
          aria-label={t("sbExport")}
          variant="ghost"
          onPress={() => edit("export")}
          isDisabled={!frame && !project.scenes.some((s) => s.shots?.length)}
        >
          <Download />
          <span>{t("sbExport")}</span>
        </Button>
        <Button
          size="sm"
          aria-label={t("sbDraft")}
          variant="tertiary"
          onPress={() => edit("draft")}
          isDisabled={noShot || !plan.cues.length}
        >
          <Images />
          <span>{t("sbDraft")}</span>
        </Button>
        <Button size="sm" aria-label={t("seNewShot")} onPress={() => edit("new")} isDisabled={noShot}>
          <Plus />
          <span>{t("seNewShot")}</span>
        </Button>
      </div>
      {noShot && <small className="sb-issue">{t("sbCapacity")}</small>}
      {frame && shot && panel ? (
        <div className="sb-body" {...tabPanel(viewId, view)}>
          {view === "sbList" ? (
            <ShotTable {...{ track, frame, sources, pick, grouped, group }} />
          ) : (
            <>
              <LookAhead {...{ track, frame, sources }} />
              <ShotRail {...{ track, frame, sources, pick }} />
              <Stage
                {...{ frame, sources, active, rows }}
                hold={position >= track.duration && plan.durationMs > track.duration}
              />
            </>
          )}
          <aside className="sb-inspector" aria-label={t("sbEditor")}>
            <div className="sb-heading row">
              <strong className="ellipsis">
                {t("seShot")} {number(frame.s)} · {t("sePanel")} {number(frame.p)}
              </strong>
              <span className="spacer" />
              <Icon label={t("seEdit")} run={() => edit("edit")}>
                <Pencil />
              </Icon>
              <Menu
                label={t("sbMore")}
                items={actions}
                select={(id) => {
                  if (id === "removeShot" || id === "removePanel" || id === "join") edit(id)
                  else reviseCut(id as Revision)
                }}
              >
                <Ellipsis />
              </Menu>
            </div>
            <div className="sb-fields" key={panel.id}>
              <h2 dir="auto">{shot.title || t("seShot") + " " + number(frame.s)}</h2>
              <div className="sb-buttons row">
                <Button size="sm" variant="tertiary" onPress={() => edit("append")} isDisabled={full}>
                  <Plus />
                  {t("seAddPanel")}
                </Button>
                <Icon
                  label={t("sbSplice")}
                  disabled={full || position <= frame.start || position >= frame.end}
                  run={split}
                >
                  <Scissors />
                </Icon>
                <Icon label={t("sbEarlier")} disabled={!frame.s} run={() => reviseCut("earlier")}>
                  <ArrowUp />
                </Icon>
                <Icon
                  label={t("sbLater")}
                  disabled={frame.s === shots.length - 1}
                  run={() => reviseCut("later")}
                >
                  <ArrowDown />
                </Icon>
              </div>
              <div className="sb-length row">
                <small>{t("tmSpan")}</small>
                <span className="spacer" />
                <Icon
                  label={t("sbShort")}
                  disabled={panel.durationMs === 1}
                  run={() => resize(frame, Math.max(1, panel.durationMs - 100))}
                >
                  <Minus />
                </Icon>
                <time>{formatClock(panel.durationMs)}</time>
                <Icon
                  label={t("sbLong")}
                  disabled={panel.durationMs === maximumMs}
                  run={() => resize(frame, Math.min(maximumMs, panel.durationMs + 100))}
                >
                  <Plus />
                </Icon>
              </div>
              {frame.index === track.frames.length - 1 &&
                plan.durationMs !== track.duration &&
                validSpan(plan.durationMs - frame.start) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => resize(frame, plan.durationMs - frame.start)}
                  >
                    <TimerReset />
                    {t("sbFitEnd")}
                  </Button>
                )}
              {panel.action && <p dir="auto">{panel.action}</p>}
              {panel.imageId && !sources.images.has(panel.imageId) && (
                <small className="sb-issue">{t("sbMissingImage")}</small>
              )}
              <dl>
                {(
                  [
                    ["seFraming", shot.framing],
                    ["seMovement", shot.movement],
                    ["seLens", shot.lens],
                    [
                      "seCast",
                      shot.castIds.map((id) => sources.cast.get(id)?.name || t("sbMissingCast")).join(", "),
                    ],
                    ["seSetup", shot.setup],
                    ["sbCrew", shot.minutes || ""],
                  ] as const
                ).map(
                  ([label, value]) =>
                    value !== "" && (
                      <div key={label}>
                        <dt>{t(label)}</dt>
                        <dd dir="auto">{value}</dd>
                      </div>
                    ),
                )}
              </dl>
              {cue ? (
                <section className="sb-linked">
                  <div className="row">
                    <strong className="ellipsis">
                      {number(cue.i)} · {cue.person?.name || t(cue.block.kind)}
                    </strong>
                    <span className="spacer" />
                    <Icon label={t("sbCue")} run={() => mode(false, cue.block.id)}>
                      <SlidersHorizontal />
                    </Icon>
                    <Icon label={t("bdShow")} run={() => go(scene.id, cue.block.id)}>
                      <ArrowUpRight />
                    </Icon>
                  </div>
                  <p dir="auto">{cue.cue.text || t("emptyBlock")}</p>
                  {drift && (
                    <small>
                      {t("sbDrift")} {formatClock(cue.cue.startMs)}
                    </small>
                  )}
                  {drift &&
                    frame.index > 0 &&
                    validSpan(cue.cue.startMs - track.frames[frame.index - 1].start) &&
                    validSpan(frame.end - cue.cue.startMs) && (
                      <Button
                        size="sm"
                        variant="tertiary"
                        onPress={() => update(roll(shots, track, frame, cue.cue.startMs), panel.id)}
                      >
                        <Slice />
                        {t("sbAlign")}
                      </Button>
                    )}
                </section>
              ) : (
                <small className={panel.lineId ? "sb-issue" : ""}>
                  {t(panel.lineId ? "sbMissingLine" : "sbUnlinked")}
                </small>
              )}
              {shot.notes && (
                <section className="sb-linked">
                  <small>{t("seNotes")}</small>
                  <p dir="auto">{shot.notes}</p>
                </section>
              )}
              <small>{t("sbDrag")}</small>
            </div>
          </aside>
        </div>
      ) : (
        <div className="sb-empty" {...tabPanel(viewId, view)}>
          <Clapperboard size={34} />
          <h2>{t("sbEmpty")}</h2>
          <p>{t("sbStart")}</p>
        </div>
      )}
      {transport}
      {!!frame && <PictureStrip {...{ track, plan, position, playing, pause }} trim={resize} seek={jump} />}
      {dialog === "draft" && (
        <DraftRange
          {...{ scene, plan, track, close }}
          append={(items) => update([...shots, ...items], items[0].panels[0].id)}
        />
      )}
      {dialog === "export" && <StoryboardReport {...{ project, scene, grouped, close }} sceneNumber={library && library.position + 1} />}
      {(dialog === "new" || dialog === "edit" || dialog === "append") && (
        <ShotEditor
          {...{ project, scene, plan, save, close, library }}
          shot={dialog === "new" ? undefined : shot}
          panel={dialog === "edit" ? panel : undefined}
          lineId={dialog === "new" && sources.lines.has(selected) ? selected : undefined}
        />
      )}
      {(dialog === "join" || dialog === "removePanel" || dialog === "removeShot") && frame && (
        <Popup
          title={t(
            ({ join: "sbJoin", removeShot: "sbRemoveShot", removePanel: "sbRemovePanel" } as const)[dialog],
          )}
          close={close}
          button={t(dialog === "join" ? "sbJoin" : "delete")}
          danger
          submit={() => reviseCut(dialog)}
        >
          <p>
            {slate(frame)} · {shot?.title || panel?.action || t("seShot")}
          </p>
          {dialog === "join" && <p>{t("sbReplace")}</p>}
          {dialog === "removeShot" && (
            <strong>
              {t("sbPanels")} · {shot?.panels.length}
            </strong>
          )}
        </Popup>
      )}
    </div>
  )
}
