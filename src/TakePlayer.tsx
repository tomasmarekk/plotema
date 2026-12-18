import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Slider, Spinner, Tooltip } from "@heroui/react"
import { Check, ChevronDown, Pause, Play, Repeat, RotateCcw, Volume2, VolumeX } from "lucide-react"
import { call } from "./api"
import { useT } from "./i18n"
import type { Take } from "./recordingModel"
import { attachPreview, decibels, envelope, switchPosition, type TakePreview } from "./takePlayerModel"
import { formatClock } from "./timing"
import { Icon, Menu } from "./ui"
import "./take-player.css"

type Props = {
  id: string
  sessionId: string
  take: Take
  compare?: Take
  label: string
  compareLabel?: string
}
type AudioInfo = NonNullable<Take["audio"]>
type Preview = { ready: boolean; failed: boolean; peaks?: number[] }
const pending = { ready: false, failed: false }
const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2]

function usePreview(id: string, sessionId: string, takeId?: string) {
  const ref = useRef<HTMLAudioElement>(null)
  const [state, set] = useState<Preview>(pending)
  useLayoutEffect(() => {
    const audio = ref.current
    if (!takeId || !audio) return
    return attachPreview(
      audio,
      call<TakePreview>("recordingAudioGet", { id, sessionId, takeId, format: "preview" }),
      (peaks) => set({ ready: true, failed: false, peaks }),
      (peaks) => set({ ready: false, failed: true, peaks }),
    )
  }, [id, sessionId, takeId])
  const path = useMemo(() => envelope(state.peaks), [state.peaks])
  return { ...state, ref, path }
}

function Measurements({ info }: { info: AudioInfo }) {
  const t = useT()
  const channels =
    info.channels === 1
      ? t("waPlayMono")
      : info.channels === 2
        ? t("waPlayStereo")
        : t("waPlayChannels") + " " + info.channels
  return (
    <div className="wp-stats">
      <dl>
        <div>
          <dt>{t("waPlayPeak")}</dt>
          <dd>
            {decibels(info.peak)} <small>dBFS</small>
          </dd>
        </div>
        <div>
          <dt>RMS</dt>
          <dd>
            {decibels(info.rms)} <small>dBFS</small>
          </dd>
        </div>
        <div>
          <dt>{t("waPlayLead")}</dt>
          <dd>
            {info.leadingMs} <small>ms</small>
          </dd>
        </div>
        <div>
          <dt>{t("waPlayTail")}</dt>
          <dd>
            {info.trailingMs} <small>ms</small>
          </dd>
        </div>
      </dl>
      <div className="wp-format">
        <span>{t("waPlayOriginal")}</span>
        <bdi>
          {channels} · {info.sampleRate / 1000} kHz · {info.bits}-bit {info.float ? "Float" : "PCM"}
        </bdi>
      </div>
    </div>
  )
}

type Monitor = { volume: number; muted: boolean; loop: boolean; speed: number }

export function TakePlayer(props: Props) {
  const t = useT()
  const { id, sessionId, take, compare } = props
  const [monitor, setMonitor] = useState<Monitor>({ volume: 100, muted: false, loop: false, speed: 1 })
  const [retry, setRetry] = useState(0)
  if (!take.audio) return <small>{t("waPlayEmpty")}</small>
  const alternative = compare?.audio && compare.takeId !== take.takeId ? compare : undefined
  const owner = JSON.stringify([
    id,
    sessionId,
    take.takeId,
    take.audio.hash,
    alternative?.takeId,
    alternative?.audio?.hash,
    retry,
  ])
  return (
    <Audition
      key={owner}
      {...props}
      compare={alternative}
      monitor={monitor}
      settings={(patch) => setMonitor((v) => ({ ...v, ...patch }))}
      retry={() => setRetry((r) => r + 1)}
    />
  )
}

function Audition({
  id,
  sessionId,
  take,
  compare,
  label,
  compareLabel,
  monitor,
  settings,
  retry,
}: Props & {
  monitor: Monitor
  settings: (patch: Partial<Monitor>) => void
  retry: () => void
}) {
  const t = useT()
  const a = usePreview(id, sessionId, take.takeId)
  const b = usePreview(id, sessionId, compare?.takeId)
  const [alternate, choose] = useState(false)
  const [playing, listen] = useState(false)
  const [position, move] = useState(0)
  const [problem, fail] = useState(false)
  const hint = useId()
  const active = alternate ? b : a
  const info = (alternate && compare ? compare : take).audio!
  const duration = Math.max(1, info.durationMs)
  const { speed, loop, volume, muted } = monitor
  const currentLabel = alternate ? compareLabel || "B" : label

  // Both elements keep the same monitor settings. Only the active one plays.
  useLayoutEffect(() => {
    for (const ref of [a.ref, b.ref]) {
      const audio = ref.current
      if (!audio) continue
      audio.volume = volume / 100
      audio.muted = muted
      audio.loop = loop
      audio.playbackRate = speed
    }
  }, [a.ref, b.ref, a.ready, b.ready, volume, muted, loop, speed])

  useLayoutEffect(() => {
    const audio = active.ref.current
    if (!audio || !active.ready) {
      listen(false)
      return
    }
    let frame = 0
    function sync() {
      move(Math.min(duration, Math.round(audio!.currentTime * 1000)))
    }
    function tick() {
      sync()
      if (!audio!.paused) frame = requestAnimationFrame(tick)
    }
    function status() {
      cancelAnimationFrame(frame)
      listen(!audio!.paused)
      tick()
    }
    status()
    audio.addEventListener("play", status)
    audio.addEventListener("pause", status)
    audio.addEventListener("ended", status)
    audio.addEventListener("seeked", sync)
    return () => {
      cancelAnimationFrame(frame)
      audio.removeEventListener("play", status)
      audio.removeEventListener("pause", status)
      audio.removeEventListener("ended", status)
      audio.removeEventListener("seeked", sync)
    }
  }, [active.ref, active.ready, duration])

  function play(audio: HTMLAudioElement) {
    fail(false)
    void audio.play().catch((e) => {
      if ((e as Error).name !== "AbortError" && audio.isConnected) fail(true)
    })
  }
  function toggle() {
    const audio = active.ref.current
    if (!audio || !active.ready) return
    if (!audio.paused) audio.pause()
    else {
      if (audio.ended || audio.currentTime >= audio.duration) audio.currentTime = 0
      play(audio)
    }
  }
  function seek(ms: number) {
    const audio = active.ref.current
    if (!audio || !active.ready) return
    const value = Math.min(duration, Math.max(0, ms))
    audio.currentTime = value === duration ? audio.duration : value / 1000
    move(value)
  }
  function switchTake(next: boolean) {
    if (next === alternate) return
    const other = next ? b : a
    const audio = active.ref.current,
      target = other.ref.current
    if (!target || !other.ready) return
    const resume = audio && !audio.paused
    const seconds = switchPosition(audio?.ended ? 0 : (audio?.currentTime ?? 0), target.duration)
    audio?.pause()
    target.currentTime = seconds
    move(Math.round(seconds * 1000))
    fail(false)
    choose(next)
    if (resume) play(target)
  }
  function keys(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || !active.ready) return
    if (e.key === " ") {
      if (!e.repeat) toggle()
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      seek(position + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1000 : 100))
    } else return
    e.stopPropagation()
    e.preventDefault()
  }
  const progress = (100 * position) / duration
  const failure = (a.failed || b.failed) && (
    <div className="wp-error" role="alert">
      <span>
        {t("waPlayError")} <bdi>{a.failed ? label : compareLabel}</bdi>
      </span>
      <Button size="sm" variant="tertiary" onPress={retry}>
        {t("retry")}
      </Button>
    </div>
  )
  const bars = Math.min(512, active.peaks?.length || 1)
  return (
    <div className="wp-player" role="group" aria-label={t("playback")}>
      <audio hidden ref={a.ref} preload="metadata" />
      {compare && <audio hidden ref={b.ref} preload="metadata" />}
      {compare ? (
        <div className="wp-switch" role="group" aria-label={t("waPlaySwitch")}>
          {[a, b].map((side, i) => {
            const letter = i ? "B" : "A",
              name = i ? compareLabel : label
            const caption = name ? letter + " · " + name : letter
            return (
              <Button
                key={letter}
                variant="ghost"
                size="sm"
                aria-pressed={alternate === !!i}
                isDisabled={!side.ready}
                aria-label={caption}
                onPress={() => switchTake(!!i)}
              >
                <b>{letter}</b>
                <span title={caption} dir="auto">
                  {name}
                </span>
                {!side.ready && !side.failed && <Spinner size="sm" />}
              </Button>
            )
          })}
        </div>
      ) : (
        <strong className="wp-label" dir="auto">
          {label}
        </strong>
      )}
      {!active.failed && failure}
      {active.failed ? (
        <div className="wp-wave">{failure}</div>
      ) : (
        <div className="wp-wave" onKeyDownCapture={keys} title={t("waPlayHint")}>
          <span id={hint} hidden>
            {t("waPlayHint")}
          </span>
          <Slider
            aria-label={t("waPlayPosition")}
            aria-describedby={hint}
            minValue={0}
            maxValue={duration}
            value={position}
            isDisabled={!active.ready}
            step={1}
            onChange={(v) => seek(Number(v))}
          >
            <Slider.Track>
              <svg viewBox={"0 0 " + bars + " 510"} preserveAspectRatio="none" aria-hidden>
                <path className="wp-mid" d={"M0 255h" + bars} />
                <path d={active.path} />
                <path
                  className="wp-played"
                  d={active.path}
                  style={{ clipPath: "inset(0 " + (100 - progress) + "% 0 0)" }}
                />
              </svg>
              <Slider.Thumb aria-valuetext={formatClock(position)} />
            </Slider.Track>
          </Slider>
          {!active.ready && <Spinner size="sm" aria-label={t("loading")} />}
        </div>
      )}
      <div className="wp-transport">
        <Button
          size="sm"
          isIconOnly
          className="wp-play"
          aria-label={t(playing ? "waPlayPause" : "waPlayStart")}
          isDisabled={!active.ready}
          onPress={toggle}
        >
          {playing ? <Pause /> : <Play />}
        </Button>
        <Icon
          label={t("tmBack")}
          disabled={!active.ready}
          run={() => {
            active.ref.current?.pause()
            seek(0)
          }}
        >
          <RotateCcw />
        </Icon>
        <Tooltip delay={400}>
          <Button
            size="sm"
            isIconOnly
            variant="ghost"
            aria-label={t("waPlayLoop")}
            aria-pressed={loop}
            className="wp-loop"
            onPress={() => settings({ loop: !loop })}
          >
            <Repeat />
          </Button>
          <Tooltip.Content>{t("waPlayLoop")}</Tooltip.Content>
        </Tooltip>
        <time>
          <bdi>{formatClock(position)}</bdi> <span>/ {formatClock(duration)}</span>
        </time>
        <div className="wp-level">
          <Menu
            label={t("tmSpeed")}
            style="wp-speed"
            select={(v) => settings({ speed: Number(v) })}
            items={speeds.map((v) => ({
              id: String(v),
              label: v + "×",
              icon: v === speed ? <Check /> : undefined,
            }))}
          >
            {speed}× <ChevronDown />
          </Menu>
          <Icon
            label={t(muted || !volume ? "tmUnmute" : "tmMute")}
            run={() =>
              settings({
                muted: !!volume && !muted,
                volume: volume || 100,
              })
            }
          >
            {muted || !volume ? <VolumeX /> : <Volume2 />}
          </Icon>
          <Slider
            className="wp-volume"
            aria-label={t("waPlayVolume")}
            minValue={0}
            maxValue={100}
            value={muted ? 0 : volume}
            formatOptions={{ style: "unit", unit: "percent" }}
            onChange={(v) => settings({ muted: false, volume: Number(v) })}
          >
            <Slider.Track>
              <Slider.Fill />
              <Slider.Thumb />
            </Slider.Track>
          </Slider>
        </div>
      </div>
      {problem && (
        <small role="alert">
          {t("tmAudioError")} <bdi>{currentLabel}</bdi>
        </small>
      )}
      <Measurements info={info} />
    </div>
  )
}
