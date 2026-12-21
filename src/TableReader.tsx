import { Button, Modal, Slider, Spinner, Tooltip } from "@heroui/react"
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import {
  ArrowLeft,
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Eye,
  FastForward,
  List,
  Mic,
  Pause,
  Pencil,
  Play,
  Repeat,
  Rewind,
  RotateCcw,
  Settings2,
  SkipBack,
  SkipForward,
  VolumeX,
  X,
} from "lucide-react"
import { type Project, type Scene, number, sceneLabel } from "./model"
import type { SavedVisit } from "./reading"
import { type Moment } from "./tableRead"
import { formatClock } from "./timing"
import { type ReaderControls, useTableRead } from "./useTableRead"
import { ReadSetup, type Panel } from "./ReadSetup"
import { failure, useT } from "./i18n"
import { Icon, Menu } from "./ui"
import { Portrait } from "./CastPortrait"
import { Emphasized } from "./Emphasized"
import "./table-read.css"

type Props = {
  project: Project
  order: Scene[]
  current: number
  start: number
  visits: boolean
  path?: SavedVisit[]
  back: (index: number) => void
  jump: (id: string, block?: string) => void
  denied?: () => void
  refresh?: () => void
}

function Stage({ r, part }: { r: ReaderControls; part: Moment }) {
  const t = useT()
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = scroll.current
    const active = box?.querySelector<HTMLElement>("[aria-current=step]")
    if (!box || !active) return
    const center = () => {
      const offset = active.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
      box.scrollTop = offset - Math.max(8, (box.clientHeight - active.offsetHeight) * 0.46)
    }
    center()
    const observer = new ResizeObserver(center)
    observer.observe(box)
    observer.observe(active)
    return () => observer.disconnect()
  }, [r.cursor, r.revealed, r.hidden, r.mine, part])
  return (
    <div ref={scroll} className="tr-stage" tabIndex={0} role="region" aria-label={t("script")}>
      <div className="tr-page">
        {[-3, -2, -1, 0, 1, 2, 3].map((d) => {
          const n = r.cursor + d
          const m = r.at(n)
          if (!m || m.visit !== part.visit) return null
          const actor = r.cast.get(m.role)
          const kind = m.block?.kind ?? "heading"
          const title = actor?.name ?? (kind === "dialogue" ? t("noteUnassigned") : t(kind))
          const secret = !!r.mine && m.role === r.mine && r.hidden && (d !== 0 || !r.revealed)
          const timed = m.block?.timing?.audioId && !r.options.locale && r.clips
          return (
            <Button
              key={n}
              size="sm"
              variant="ghost"
              className={"tr-line tr-" + kind}
              aria-current={d === 0 ? "step" : undefined}
              data-far={Math.abs(d) > 1}
              style={{ "--tr-stripe": actor?.color } as React.CSSProperties}
              onPress={() => {
                r.move(n)
                scroll.current?.focus({ preventScroll: true })
              }}
            >
              <span className="tr-avatar">
                {actor ? <Portrait character={actor} assets={r.assets} /> : <span />}
              </span>
              <span className="tr-copy">
                <span className="row tr-cue">
                  <strong className="ellipsis">{title}</strong>
                  {m.cue.missing && <span className="tr-warning">{t("wlOriginal")}</span>}
                  {r.mine && m.role === r.mine ? (
                    <Mic size={14} aria-label={t("trMine")} />
                  ) : timed ? (
                    <AudioLines size={14} aria-label={t("tmClip")} />
                  ) : null}
                </span>
                {secret ? (
                  <span className="tr-hidden">{t("trHidden")}</span>
                ) : (
                  <span className="tr-words" dir="auto">
                    <Emphasized
                      text={m.cue.text}
                      emphasis={m.cue.text === m.block?.text ? m.block?.emphasis : undefined}
                    />
                  </span>
                )}
              </span>
              <span className="tr-clock">{formatClock(m.cue.ms).slice(0, -2)}</span>
            </Button>
          )
        })}
      </div>
    </div>
  )
}

function Transport({ r, open }: { r: ReaderControls; open: (tab: Panel) => void }) {
  const t = useT()
  const { plan, part, index, mode, turn, cursor, mine } = r
  if (!plan || !index || !part) return null
  const first = index.roleCue(mine, cursor, -1),
    next = index.roleCue(mine, cursor, 1)
  const rate = String(r.rate) + "×"
  const playing = mode === "play"
  const label = t(mode === "end" ? "restart" : turn ? "continue" : playing ? "tmPause" : "play")
  const output = r.clip
    ? t("tmClip")
    : r.voice === "-"
      ? t("trSilent")
      : (r.voices.get(r.voice)?.name ?? t("trUnavailable"))
  return (
    <div className="tr-foot" role="group" aria-label={t("playback")}>
      {r.warn && (
        <div role="alert" className="row tr-warning">
          {t(r.warn)}
          <Icon label={t("close")} run={r.pause}>
            <X />
          </Icon>
        </div>
      )}
      <div className="row tr-progress">
        <span>
          {t("tmCue")} {cursor + 1} / {plan.total}
        </span>
        <Slider
          aria-label={t("tmCue")}
          minValue={1}
          maxValue={Math.max(2, plan.total)}
          value={cursor + 1}
          isDisabled={plan.total === 1}
          step={1}
          onChange={(v) => r.move(Number(v) - 1)}
        >
          <Slider.Track>
            <Slider.Fill />
            <Slider.Thumb />
          </Slider.Track>
        </Slider>
        <span title={t("cbTime")}>≈ {formatClock(plan.durationMs / r.rate).split(".")[0]}</span>
      </div>
      <div className="tr-transport">
        <div className="row tr-output">
          <Button variant="ghost" size="sm" onPress={() => open("trVoices")} aria-label={t("trInfo")}>
            {turn ? <Mic /> : r.voice === "-" && !r.clip ? <VolumeX /> : <AudioLines />}
            <span className="ellipsis">{mode === "end" ? t("trEnd") : turn ? t("trTurn") : output}</span>
          </Button>
          {turn && r.hidden && !r.revealed && (
            <Button size="sm" variant="secondary" onPress={() => r.reveal(true)}>
              <Eye />
              {t("trReveal")}
            </Button>
          )}
        </div>
        <div className="row tr-controls">
          {mine ? (
            <Icon label={t("trPrevious")} disabled={first === undefined} run={() => r.move(first)}>
              <Rewind />
            </Icon>
          ) : (
            <Icon
              label={t("previous")}
              run={() => r.move(plan.visits[part.visit - 1]?.first)}
              disabled={!part.visit}
            >
              <SkipBack />
            </Icon>
          )}
          <Icon label={t("tmPrev")} run={() => r.move(cursor - 1)} disabled={!cursor}>
            <ChevronLeft />
          </Icon>
          <Tooltip delay={500}>
            <Button
              className="tr-play"
              size="sm"
              onPress={r.toggle}
              aria-label={label}
              aria-keyshortcuts="Space"
            >
              {mode === "end" ? <RotateCcw /> : playing ? <Pause /> : <Play />}
              {label}
            </Button>
            <Tooltip.Content>
              {label} · {t("trSpace")}
            </Tooltip.Content>
          </Tooltip>
          <Icon label={t("tmNext")} run={() => r.move(cursor + 1)} disabled={cursor === plan.total - 1}>
            <ChevronRight />
          </Icon>
          {mine ? (
            <Icon label={t("trNext")} disabled={next === undefined} run={() => r.move(next)}>
              <FastForward />
            </Icon>
          ) : (
            <Icon
              label={t("next")}
              run={() => r.move(plan.visits[part.visit + 1]?.first)}
              disabled={part.visit === plan.visits.length - 1}
            >
              <SkipForward />
            </Icon>
          )}
        </div>
        <div className="row tr-speed">
          <Icon label={t("restart")} run={() => r.move(0)}>
            <RotateCcw />
          </Icon>
          <Icon
            label={t(r.loop ? "tmLoopOff" : "tmLoop")}
            className={r.loop ? "chosen" : ""}
            run={() => {
              r.repeat(!r.loop)
              r.wait(false)
            }}
          >
            <Repeat />
          </Icon>
          <Menu
            label={t("tmSpeed")}
            items={[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => ({ id: String(n), label: n + "×" }))}
            select={(id) => {
              r.pause()
              r.speed(Number(id))
            }}
          >
            {rate}
          </Menu>
        </div>
      </div>
    </div>
  )
}

export function TableRead({ project, order, current, start, visits, path, back, jump, denied, refresh }: Props) {
  const t = useT()
  const r = useTableRead(project, order, current, start, denied, path)
  const stale = refresh && (r.error as { code?: string })?.code === "conflict"
  const { part } = r
  const [tab, switchTo] = useState<Panel>("playback")
  const [compact, narrow] = useState(() => matchMedia("(max-width: 869px)").matches)
  const [sidebar, show] = useState(!compact)
  function open(panel: Panel) {
    switchTo(panel)
    if (compact) r.pause()
    show(true)
  }
  function collapse() {
    if (compact) show(false)
  }
  useEffect(() => {
    const query = matchMedia("(max-width: 869px)")
    const resize = () => {
      narrow(query.matches)
      if (query.matches) show(false)
    }
    query.addEventListener("change", resize)
    return () => query.removeEventListener("change", resize)
  }, [])
  function keys(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isDefaultPrevented() || e.nativeEvent.isComposing) return
    if (
      (e.target as HTMLElement).closest("input,textarea,select,button,[role=menu],[role=listbox],.tr-setup")
    )
      return
    if (e.key === " ") {
      if (!e.repeat) r.toggle()
    } else if (e.key === "ArrowRight")
      r.move(e.shiftKey ? r.index?.roleCue(r.mine, r.cursor, 1) : r.cursor + 1)
    else if (e.key === "ArrowLeft") r.move(e.shiftKey ? r.index?.roleCue(r.mine, r.cursor, -1) : r.cursor - 1)
    else if (e.key === "Home") r.move(0)
    else if (e.key === "End") r.move((r.plan?.total ?? 1) - 1)
    else if (e.key === "Enter" && r.turn && r.hidden) r.reveal(true)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const leave = () => back(r.sceneIndex ?? current)
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="tr-reader" aria-label={t("trTitle")}>
          <div className="tr-top row">
            <Icon label={t("back")} run={leave}>
              <ArrowLeft />
            </Icon>
            <AudioLines size={17} />
            <strong>{t("trTitle")}</strong>
            <span className="ellipsis">{project.title}</span>
            <span className="spacer" />
            <Icon
              label={t("showOutline")}
              run={() => (sidebar && tab === "scenes" ? show(false) : open("scenes"))}
              className={sidebar && tab === "scenes" ? "chosen" : ""}
            >
              <List />
            </Icon>
            <Icon
              label={t("trInfo")}
              run={() => (sidebar && tab !== "scenes" ? show(false) : open("playback"))}
              className={sidebar && tab !== "scenes" ? "chosen" : ""}
            >
              <Settings2 />
            </Icon>
          </div>
          <div className="tr-body" onKeyDown={keys}>
            {sidebar && (
              <ReadSetup
                {...{ r, order, start, visits, tab, switchTo, collapse }}
                close={() => show(false)}
              />
            )}
            <div className="tr-main" inert={sidebar && compact}>
              {part ? (
                <>
                  <div className="tr-scene row">
                    <Button variant="ghost" size="sm" onPress={() => open("scenes")}>
                      <span>{visits ? number(part.index) : sceneLabel(part.scene, start + part.index)}</span>
                      <strong className="ellipsis">{part.scene.title}</strong>
                    </Button>
                    {part.scene.heading && <span className="ellipsis">{part.scene.heading}</span>}
                    <span className="spacer" />
                    <Icon label={t("noteGo")} run={() => jump(part.scene.id, part.block?.id)}>
                      <Pencil />
                    </Icon>
                  </div>
                  <Stage r={r} part={part} />
                  <Transport r={r} open={open} />
                </>
              ) : (
                <div className="tr-blank">
                  {r.error ? (
                    <>
                      <p role="alert">{stale ? t("pgChanged") : failure(t, r.error)}</p>
                      <Button size="sm" onPress={stale ? refresh : r.retry}>
                        {t(stale ? "latest" : "retry")}
                      </Button>
                    </>
                  ) : r.plan?.total === 0 ? (
                    <>
                      <p role="status">{t("trEmpty")}</p>
                      <Button size="sm" onPress={() => open("playback")}>
                        {t("settings")}
                      </Button>
                    </>
                  ) : (
                    <Spinner aria-label={t("loading")} />
                  )}
                </div>
              )}
            </div>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
