import { useState, useRef, useMemo, useEffect, useLayoutEffect, useCallback, memo } from "react"
import { Button, ComboBox, Input, ListBox, Spinner, ToggleButton, ToggleButtonGroup } from "@heroui/react"
import {
  AudioLines,
  Captions,
  PanelsTopLeft,
  SlidersHorizontal,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  CornerUpLeft,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Rewind,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Languages,
} from "lucide-react"
import { call, type Failure } from "./api"
import { useT, failure, type Key } from "./i18n"
import { type Block, type Project, type Scene, type Timing, sceneLabel } from "./model"
import { Icon, Menu, Popup } from "./ui"
import { AssetMedia } from "./Assets"
import { dubPlan, formatClock, parseClock, indexTimes, patchTiming, subtitleLocales, timingSource, type TimingPlan } from "./timing"
import { CueList, Inspector, Monitor, cueRows } from "./TimingCues"
import { TimingTracks } from "./TimingTracks"
import { useTimingAudio } from "./TimingAudio"
import { TimingClipPicker } from "./TimingClipPicker"
import { SubtitleExport } from "./SubtitleExport"
import "./sceneTiming.css"
import { pictureTrack } from "./pictureTrack"
import { Storyboard } from "./Storyboard"

type Props = {
  project: Project
  scene: Scene
  selected: string
  choose: (id: string, b?: string) => void
  go: (id: string, b?: string) => void
  change: (next: Project, key?: string) => void
  suspended: boolean
  board: boolean
  initialPanel?: string
  mode: (board: boolean, lineId?: string) => void
  pickAudio?: (block: Block) => void
  library?: import("./ShotLibrary").PagedLibrary
}

const SceneSelector = memo(function SceneSelector({
  scenes,
  scene,
  choose,
}: Pick<Props, "scene" | "choose"> & { scenes: Scene[] }) {
  const t = useT(),
    index = scenes.indexOf(scene)
  const items = useMemo(
    () => scenes.map((s, i) => ({ id: s.id, name: sceneLabel(s, i) + " · " + s.title })),
    [scenes],
  )
  return (
    <div className="tc-nav row">
      <Icon label={t("previous")} run={() => choose(scenes[index - 1].id)} disabled={!index}>
        <ChevronLeft />
      </Icon>
      <ComboBox
        aria-label={t("scene")}
        fullWidth
        defaultItems={items}
        value={scene.id}
        onChange={(id) => {
          if (id && id !== scene.id) choose(String(id))
        }}
      >
        <ComboBox.InputGroup>
          <Input onFocus={(e) => e.target.select()} />
          <ComboBox.Trigger>
            <ChevronDown size={16} />
          </ComboBox.Trigger>
        </ComboBox.InputGroup>
        <ComboBox.Popover>
          <ListBox<{ id: string; name: string }>>
            {(item) => (
              <ListBox.Item id={item.id} textValue={item.name}>
                {item.name}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            )}
          </ListBox>
        </ComboBox.Popover>
      </ComboBox>
      <Icon label={t("next")} run={() => choose(scenes[index + 1].id)} disabled={index >= scenes.length - 1}>
        <ChevronRight />
      </Icon>
    </div>
  )
})

type Dubs = { spoken: number; dubs: Record<string, string> }
const silent = new Map<string, string>()

// Saved timing edits never change dubbing. Keep the read bound to the saved
// revision, even while the user trims a source clip or moves a panel.
function useDubs({ project, scene, library }: Props, dubLocale: string) {
  const [attempt, retry] = useState(0)
  const { id, revision } = project
  const sceneId = scene.id
  const position = library?.position
  // Trimming a cue replaces its block in Full. Keep the existing waveform
  // and playhead when the lines, translations and takes have not changed.
  const blocks = !library && dubLocale && !scene.omitted ? scene.blocks : undefined
  const [previous, remember] = useState(blocks)
  const dialogue = useMemo(() => {
    if (!blocks || !previous || blocks.length !== previous.length) return blocks
    return blocks.every((b, i) => {
      const a = previous[i]
      return a === b || (a.id === b.id && a.kind === b.kind && a.speaker === b.speaker &&
        a.text === b.text && a.meta === b.meta)
    }) ? previous : blocks
  }, [blocks, previous])
  useEffect(() => remember(dialogue), [dialogue])
  const request = useMemo(() => {
    if (!dubLocale || scene.omitted) return
    return position === undefined
      ? { action: "sceneTiming", payload: { project: timingSource(project, [scene], dubLocale, "dubs"), sceneId, dubLocale } }
      : { action: "scriptTiming", payload: { id, revision, position, sceneId, dubLocale } }
  }, [id, sceneId, scene.omitted, position, dubLocale, attempt, library ? revision : dialogue,
    library ? null : project.assets, library ? null : project.characters])
  const [result, receive] = useState<{
    request: typeof request
    hashes?: Map<string, string>
    spoken?: number
    error?: Failure
  }>()
  useEffect(() => {
    if (!request) {
      receive(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    call<Dubs>(request.action, request.payload, signal).then(({ spoken, dubs }) => {
      if (!signal.aborted) receive({ request, hashes: new Map(Object.entries(dubs)), spoken })
    }).catch((error) => {
      if (!signal.aborted) receive({ request, error })
    })
    return () => controller.abort()
  }, [request])
  const current = request && result?.request === request ? result : undefined
  const error = current?.error
  useLayoutEffect(() => {
    if (error?.code === "forbidden") library?.denied()
  }, [error, library?.denied])
  return {
    dubLocale,
    hashes: dubLocale ? current?.hashes ?? silent : undefined,
    coverage: current?.hashes && current.hashes.size + "/" + current.spoken,
    waiting: !!request && !current,
    error,
    retry: () => retry((n) => n + 1),
  }
}

export function SceneTiming(props: Props) {
  const t = useT(),
    { project, scene, choose, go, selected, mode } = props
  const [exporting, show] = useState(false),
    [language, set] = useState(""),
    [audio, setAudio] = useState("")
  const [limit, setLimit] = useState(17)
  // The scene clock restarts on navigation. The author's choice of pane stays.
  const [pane, setPane] = useState<Key>("tmMonitor")
  const options = useMemo(() => subtitleLocales(project.scenes), [project.scenes])
  // Each paged scene can carry a different spelling of the same language tag.
  const locale = options.find((tag) => tag.toLowerCase() === language.toLowerCase()) ?? ""
  // A scene without this language should stay silent until the author switches back.
  const dubLocale = options.find((tag) => tag.toLowerCase() === audio.toLowerCase()) ?? audio
  const dub = useDubs(props, dubLocale)
  const tracks = scene.omitted ? [] : options
  const coverage = scene.omitted ? t("spOmitted") : dub.coverage
  const dubLabel = dubLocale ? [dubLocale, coverage].filter(Boolean).join(" · ") : t("tmOriginalAudio")
  return (
    <section className="tc" aria-label={t(props.board ? "sbTitle" : "tmTitle")}>
      <div className="tc-head row">
        <strong className="row">
          <Clapperboard size={16} />
          {t(props.board ? "sbTitle" : "tmTitle")}
        </strong>
        {!props.library && <SceneSelector scenes={project.scenes} scene={scene} choose={choose} />}
        <Icon label={t("returnScript")} run={() => go(scene.id, selected)}>
          <CornerUpLeft />
        </Icon>
        <span className="spacer" />
        <Button
          size="sm"
          variant="tertiary"
          aria-label={t(props.board ? "timing" : "storyboard")}
          onPress={() => mode(!props.board)}
        >
          {props.board ? <SlidersHorizontal /> : <PanelsTopLeft />}
          <span>{t(props.board ? "timing" : "storyboard")}</span>
        </Button>
        {(tracks.length > 0 || dubLocale) && (
          <Menu
            label={t("tmAudioTrack")}
            style={"tc-language" + (dubLocale ? " tc-dub" : "")}
            valueLabel={dubLabel}
            items={[{ id: "+", label: t("tmOriginalAudio") }, ...tracks.map((id) => ({ id, label: id }))]}
            select={(v) => setAudio(v === "+" ? "" : v)}
          >
            <AudioLines />
            <span>{dubLocale || t("tmOriginalAudio")}</span>
            {coverage && <span className="tc-count">{coverage}</span>}
            <ChevronDown />
          </Menu>
        )}
        {options.length > 0 && (
          <Menu
            label={t("tmSubtitleTrack")}
            style="tc-language"
            valueLabel={locale || t("tmSource")}
            items={[{ id: "+", label: t("tmSource") }, ...options.map((id) => ({ id, label: id }))]}
            select={(v) => set(v === "+" ? "" : v)}
          >
            <Languages />
            <span>{locale || t("tmSource")}</span>
            <ChevronDown />
          </Menu>
        )}
        <Button size="sm" variant="tertiary" aria-label={t("tmSubtitles")} onPress={() => show(true)}>
          <Captions />
          <span>{t("tmSubtitles")}</span>
        </Button>
      </div>
      {dubLocale && (
        <div className="tc-dub-status" role="status">
          <span>{t("tmAudioTrack")} · {dubLocale}</span>
          {coverage}
        </div>
      )}
      {dub.error && (
        <div className="tc-dub-error row" role="alert">
          <span>{dub.error.code === "conflict" ? t("pgChanged") : failure(t, dub.error)}</span>
          {dub.error.code !== "conflict" && (
            <Button size="sm" variant="tertiary" onPress={dub.retry}>{t("retry")}</Button>
          )}
        </div>
      )}
      <Clock
        key={JSON.stringify([scene.id, props.board])}
        {...props}
        locale={locale}
        dub={dub}
        limit={limit}
        setLimit={setLimit}
        pane={pane}
        setPane={setPane}
        suspended={props.suspended || exporting}
      />
      {exporting && (
        <SubtitleExport project={project} scenes={[scene]} locale={locale} close={() => show(false)} />
      )}
    </section>
  )
}

type ClockProps = Props & {
  locale: string
  dub: ReturnType<typeof useDubs>
  limit: number
  setLimit: (n: number) => void
  pane: Key
  setPane: (key: Key) => void
}
function Clock(props: ClockProps) {
  const { project, scene, locale, go } = props
  const t = useT()
  const [data, set] = useState<{ scene: Scene; locale: string; plan: TimingPlan }>()
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    let active = true
    fail(null)
    call<TimingPlan>("sceneTiming", {
      project: timingSource(project, [scene], locale),
      sceneId: scene.id,
      locale,
    })
      .then((plan) => {
        if (active) set({ scene, locale, plan })
      })
      .catch((e) => {
        if (active) fail(e)
      })
    return () => {
      active = false
    }
  }, [scene.id, scene.blocks, locale, project.characters])
  const aligned = useMemo(
    () =>
      data &&
      data.plan.cues.length === scene.blocks.length &&
      data.plan.cues.every((c, i) => c.lineId === scene.blocks[i].id),
    [data, scene],
  )
  if (error)
    return (
      <div className="tc-empty" role="alert">
        {failure(t, error)}
      </div>
    )
  if (!data || !aligned)
    return (
      <div className="tc-empty">
        <Spinner aria-label={t("loading")} />
      </div>
    )
  if (!props.board && !data.plan.cues.length)
    return (
      <div className="tc-empty">
        <p>{t("emptyScene")}</p>
        <Button onPress={() => go(scene.id)}>{t("returnScript")}</Button>
      </div>
    )
  return (
    <Playback
      {...props}
      plan={data.plan}
      pending={props.dub.waiting || scene.blocks !== data.scene.blocks || locale !== data.locale}
    />
  )
}

type PlaybackProps = ClockProps & { plan: TimingPlan; pending: boolean }
function Playback({
  board,
  initialPanel,
  mode,
  project,
  scene,
  selected,
  change,
  choose,
  go,
  suspended: inactive,
  pickAudio,
  library,
  plan: source,
  dub,
  pending,
  limit,
  setLimit,
  pane,
  setPane,
}: PlaybackProps) {
  const t = useT()
  const plan = useMemo(() => dub.hashes ? dubPlan(source, scene.blocks, dub.hashes) : source,
    [source, scene.blocks, dub.hashes])
  const rows = useMemo(() => cueRows(project, scene, plan), [plan, scene, project.characters])
  const indices = useMemo(() => new Map(rows.map((r) => [r.cue.lineId, r.i])), [rows])
  const findActive = useMemo(() => indexTimes(plan.cues), [plan])
  const current = rows[indices.get(selected) ?? 0],
    cue = current?.cue
  const track = useMemo(() => pictureTrack(board ? (scene.shots ?? []) : []), [board, scene.shots])
  const duration = Math.max(plan.durationMs, track.duration)
  const [clock, seekTo] = useState(() =>
    board
      ? (track.byId.get(initialPanel ?? "")?.start ??
        track.frames.find((f) => f.panel.lineId === selected)?.start ??
        0)
      : cue.startMs,
  )
  const [target, setTarget] = useState<string>()
  const jump = target === undefined ? undefined : parseClock(target)
  const [running, run] = useState(false),
    [muted, mute] = useState(false),
    [speed, rate] = useState(1)
  const [loop, cycle] = useState<"tmLoopOff" | "tmLoop" | "tmLoopCue">("tmLoopOff")
  const [height, setHeight] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  const [relative, split] = useState(0.39)
  const position = Math.min(clock, duration)
  const panel = track.at(position)
  const [browsing, browse] = useState<string>()
  const browseLocal = useCallback((block: Block) => browse(block.id), [])
  const localPicker = !!browsing && browsing === cue?.lineId && !pickAudio
  const suspended = inactive || localPicker || !!dub.error
  const old = useRef({ cue, plan })
  const playing = running && !suspended && !pending && old.current.plan === plan
  const start = loop === "tmLoopCue" && cue ? cue.startMs : 0,
    end = loop === "tmLoopCue" && cue ? cue.endMs : duration
  const elapsed = useRef(position)
  const active = findActive(position)
  const playError = useTimingAudio(project, scene, plan, playing, position, muted, speed)
  const pause = useCallback(() => run(false), [])
  const seek = useCallback(
    (ms: number) => {
      const next = Math.max(0, Math.min(duration, Math.round(ms)))
      elapsed.current = next
      seekTo(next)
    },
    [duration],
  )
  useLayoutEffect(() => {
    if (suspended || pending) pause()
  }, [suspended, pending, pause])
  useLayoutEffect(() => {
    if (old.current.plan !== plan || old.current.cue?.lineId !== cue?.lineId) {
      const prior = old.current.cue
      pause()
      if (
        !board &&
        (prior.lineId !== cue.lineId || prior.startMs !== cue.startMs || prior.endMs !== cue.endMs)
      )
        seek(cue.startMs)
      else seek(elapsed.current)
    }
    old.current = { cue, plan }
  }, [plan, cue, seek, pause, board])
  useEffect(() => {
    if (!playing) return
    const base = performance.now(),
      from = elapsed.current >= end || elapsed.current < start ? start : elapsed.current
    let frame = 0
    function tick(now: number) {
      const next = from + Math.max(0, now - base) * speed
      if (next >= end && loop === "tmLoopOff") {
        seek(end)
        pause()
        return
      }
      if (next >= end) seek(start + ((next - start) % (end - start)))
      else seek(next)
      frame = requestAnimationFrame(tick)
    }
    tick(base)
    const hidden = () => {
      if (document.hidden) pause()
    }
    document.addEventListener("visibilitychange", hidden)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("visibilitychange", hidden)
    }
  }, [playing, start, end, speed, loop, seek, pause])
  function toggle() {
    if (!end) return
    if (playing) {
      pause()
      return
    }
    if (elapsed.current >= end || elapsed.current < start) seek(start)
    run(true)
  }
  const select = useCallback(
    (id: string) => {
      const n = indices.get(id)
      if (n === undefined) return
      pause()
      seek(plan.cues[n].startMs)
      choose(scene.id, id)
    },
    [indices, plan, choose, scene.id, pause, seek],
  )
  const open = useCallback((id: string) => go(scene.id, id), [go, scene.id])
  const openSelected = useCallback(() => open(cue.lineId), [open, cue?.lineId])
  const edit = useCallback(
    (id: string, patch: Partial<Timing>) => {
      const index = indices.get(id)
      if (index === undefined) return
      const orig = scene.blocks[index]
      const updated = patchTiming(orig, patch)
      if (orig === updated) return
      pause()
      const blocks = scene.blocks.slice()
      blocks[index] = updated
      const next = { ...scene, blocks }
      change({ ...project, scenes: project.scenes.map((s) => (s === scene ? next : s)) })
    },
    [indices, project, scene, change, pause],
  )
  const editCurrent = useCallback((patch: Partial<Timing>) => edit(cue.lineId, patch), [edit, cue?.lineId])
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (
        suspended ||
        pending ||
        event.isComposing ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return
      if (
        event.target instanceof Element &&
        !event.target.closest(".tt-body,.tt-ruler") &&
        event.target.closest(
          'input, textarea, button, [role="slider"], [role="listbox"],[role="menu"],[contenteditable]',
        )
      )
        return
      if (document.querySelector('[role="menu"]')) return
      const dialog = (event.target as Element)?.closest?.('[role="dialog"]')
      if (pickAudio ? dialog !== body.current?.closest('[role="dialog"]') : document.querySelector('[role="dialog"]')) return
      if (event.code === "Space") {
        event.preventDefault()
        if (!event.repeat) toggle()
      }
    }
    document.addEventListener("keydown", handle)
    return () => document.removeEventListener("keydown", handle)
  }, [suspended, pending, playing, start, end, seek, pause, pickAudio])
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const resize = () => setHeight(el.clientHeight)
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const reference = useMemo(
    () => project.assets?.find((a) => a.mime.startsWith("image/") && scene.assetIds?.includes(a.id)),
    [scene.assetIds, project.assets],
  )
  const tracksHeight = Math.round(Math.max(103, Math.min(height - 180, Math.max(167, relative * height))))
  const lanes = body.current
  const step = (delta: number) => {
    if (board) {
      const f = track.frames[(panel?.index ?? 0) + delta]
      if (f) {
        pause()
        seek(f.start)
      }
      return
    }
    const next = rows[current.i + delta]
    if (next) select(next.cue.lineId)
  }
  const transport = (
    <>
      {" "}
      <div className="tc-transport row">
        <div className="tc-display row">
          <Button
            size="sm"
            variant="ghost"
            className="tc-position"
            aria-label={t("tmGo") + " · " + formatClock(position)}
            onPress={() => {
              pause()
              setTarget(formatClock(position))
            }}
          >
            <time>{formatClock(position)}</time>
          </Button>
          <span>/</span>
          <time>{formatClock(duration)}</time>
          {pending && <Spinner size="sm" />}
        </div>
        <div className="tc-play row">
          <Icon
            label={t("tmBack")}
            run={() => {
              pause()
              seek(start)
            }}
          >
            <Rewind />
          </Icon>
          <Icon
            label={t(board ? "sbPrev" : "tmPrev")}
            run={() => step(-1)}
            disabled={board ? !panel?.index : current.i === 0}
          >
            <SkipBack />
          </Icon>
          <Button
            className="tc-toggle"
            size="sm"
            isIconOnly
            isDisabled={pending || !!dub.error || !duration}
            aria-label={t(playing ? "tmPause" : "play")}
            onPress={toggle}
          >
            {playing ? <Pause /> : <Play />}
          </Button>
          <Icon
            label={t(board ? "sbNext" : "tmNext")}
            run={() => step(1)}
            disabled={
              board ? !panel || panel.index === track.frames.length - 1 : current.i === rows.length - 1
            }
          >
            <SkipForward />
          </Icon>
          <Menu
            style={"tc-loop" + (loop === "tmLoopOff" ? "" : " chosen")}
            label={t(loop)}
            items={(board ? ["tmLoopOff", "tmLoop"] : ["tmLoopOff", "tmLoop", "tmLoopCue"]).map((id) => ({
              id,
              label: t(id as Key),
            }))}
            select={(id) => cycle(id as typeof loop)}
          >
            {loop === "tmLoopCue" ? <Repeat1 /> : <Repeat />}
          </Menu>
        </div>
        <div className="tc-controls row">
          {playError && (
            <small role="alert" className="tc-warn">
              {t("tmAudioError")}
            </small>
          )}
          <Menu
            label={t("tmSpeed")}
            style="tc-speed"
            valueLabel={speed + "×"}
            items={[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => ({ id: String(n), label: n + "×" }))}
            select={(v) => rate(Number(v))}
          >
            {speed}× <ChevronDown />
          </Menu>
          <Icon label={t(muted ? "tmUnmute" : "tmMute")} run={() => mute(!muted)}>
            {muted ? <VolumeX /> : <Volume2 />}
          </Icon>
        </div>
      </div>
      {target !== undefined && (
        <Popup
          title={t("tmGo")}
          close={() => setTarget(undefined)}
          button={t("tmGo")}
          disabled={jump === undefined || jump > duration}
          submit={() => {
            if (jump !== undefined && jump <= duration) {
              seek(jump)
              setTarget(undefined)
            }
          }}
        >
          <Input
            aria-label={t("tmGo")}
            autoFocus
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            onFocus={(e) => e.target.select()}
            maxLength={24}
          />
          <small>00:00.000 — {formatClock(duration)}</small>
        </Popup>
      )}{" "}
    </>
  )
  if (board)
    return (
      <Storyboard
        {...{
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
          library,
          pause,
          seek,
          transport,
          active,
          rows,
        }}
      />
    )
  return (
    <div ref={body} className="tc-deck" data-pane={pane}>
      {localPicker && (
        <TimingClipPicker
          project={project}
          current={current.block.timing?.audioId}
          close={() => browse(undefined)}
          choose={(asset) => {
            if (asset.id !== current.block.timing?.audioId) editCurrent({ audioId: asset.id, offsetMs: undefined })
            browse(undefined)
          }}
        />
      )}
      <div className="tc-panes">
        <ToggleButtonGroup
          size="sm"
          selectionMode="single"
          disallowEmptySelection
          aria-label={t("view")}
          selectedKeys={[pane]}
          onSelectionChange={(keys) => setPane(keys.values().next().value as Key)}
        >
          {(["tmCues", "tmMonitor", "details"] as const).map((key) => (
            <ToggleButton id={key} key={key}>{t(key)}</ToggleButton>
          ))}
        </ToggleButtonGroup>
      </div>
      <div className="tc-main">
        <CueList
          rows={rows}
          selected={selected}
          select={select}
          open={open}
          active={playing ? (rows[active.at(-1) ?? -1]?.cue.lineId ?? "") : ""}
          limit={limit}
        />
        <Monitor
          scene={scene}
          rows={rows}
          active={active}
          art={reference ? <AssetMedia asset={reference} className="tc-art" /> : null}
        />
        <Inspector
          project={project}
          row={current}
          audioLanguage={dub.dubLocale}
          denied={library?.denied}
          playing={playing || suspended}
          edit={editCurrent}
          pickAudio={pickAudio ?? browseLocal}
          paged={!!pickAudio}
          open={openSelected}
          limit={limit}
          setLimit={setLimit}
        />
      </div>
      <div
        role="separator"
        aria-label={t("ttTracks")}
        aria-orientation="horizontal"
        tabIndex={0}
        aria-valuenow={Math.round(100 * relative)}
        aria-valuemin={20}
        aria-valuemax={70}
        className="tc-divider"
        onDoubleClick={() => split(0.39)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault()
            split(Math.max(0.2, Math.min(0.7, relative + (e.key === "ArrowUp" ? 0.05 : -0.05))))
          }
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (lanes && e.currentTarget.hasPointerCapture(e.pointerId))
            split(
              Math.max(0.2, Math.min(0.7, (lanes.getBoundingClientRect().bottom - e.clientY - 45) / height)),
            )
        }}
      />
      {transport}
      <div className="tc-tracks" style={{ height: tracksHeight }}>
        <TimingTracks
          scene={scene}
          characters={project.characters}
          plan={plan}
          selected={selected}
          position={position}
          playing={playing}
          select={select}
          seek={(ms) => {
            pause()
            seek(ms)
          }}
          edit={edit}
          pause={pause}
        />
      </div>
    </div>
  )
}
