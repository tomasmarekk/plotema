import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, ComboBox, Input, Label, ListBox, NumberField, Slider, Spinner } from "@heroui/react"
import { AudioLines, ChevronDown, Headphones, Pause, Play, RotateCcw, Unlink2 } from "lucide-react"
import { mediaUrl, type AssetWave } from "./media"
import { useT } from "./i18n"
import { call, type Failure } from "./api"
import type { Block, Project, Scene, Timing } from "./model"
import { formatClock, type TimingCue, type TimingPlan } from "./timing"
import { audioChoices, clipLabel, type AudioChoice, cueAudio, releaseAudio, remainingAudio, soundtrack, waveform } from "./timingSound"
import { Icon } from "./ui"
import "./timingAudio.css"

export function useTimingAudio(
  project: Project,
  scene: Scene,
  plan: TimingPlan,
  playing: boolean,
  position: number,
  muted: boolean,
  speed = 1,
) {
  const [failed, fail] = useState(false)
  const mix = useMemo(
    () => soundtrack(cueAudio(project.assets, scene.blocks, plan.cues), mediaUrl, () => fail(true)),
    [project.assets, scene.blocks, plan.cues],
  )
  const running = playing && !muted
  useLayoutEffect(() => {
    fail(false)
    return () => mix.stop()
  }, [mix, running])
  useLayoutEffect(() => {
    if (running) mix.seek(position, speed)
  }, [mix, position, running, speed])
  return failed
}

type Props = {
  project: Project
  block: Block
  cue: TimingCue
  edit: (patch: Partial<Timing>) => void
  playing?: boolean
  pickAudio: (block: Block) => void
  paged: boolean
  denied?: () => void
  language: string
}

// PCM measurements come from the verified file. For other encodings
// serialize low-rate browser decodes and play the original audio.
let decoding = Promise.resolve()
function peaks(bars: Float32Array) {
  const scale = 22 / Math.max(0.02, ...bars)
  return Array.from(bars, (level, i) => {
    const y = Math.max(0.4, Math.round(level * scale))
    return "M" + ((i + 0.5) * 144) / bars.length + " " + (24 - y) + "v" + 2 * y
  }).join("")
}

export function Audition({ hash, playing, target, access, onRetry }: {
  hash: string
  playing?: boolean
  target?: Pick<Props, "block" | "cue" | "edit"> & { dub?: boolean }
  access?: Pick<Project, "id" | "revision"> & { denied: () => void }
  onRetry?: () => void
}) {
  const t = useT()
  const sound = useRef<HTMLAudioElement | null>(null)
  const [loadError, fail] = useState(false)
  const [playError, failPlay] = useState(false)
  const [unplayable, disablePlayback] = useState(false)
  const [retry, reload] = useState(0)
  const [duration, size] = useState(0)
  const [path, draw] = useState<string>()
  const [position, setPosition] = useState(0)
  const [listening, listen] = useState(false)
  const offset = target?.dub ? 0 : target?.block.timing?.offsetMs ?? 0
  const span = target ? target.block.timing?.durationMs ?? target.cue.endMs - target.cue.startMs : 0
  const scope = useRef(access)
  useLayoutEffect(() => { scope.current = access }, [access])
  const fit = remainingAudio(duration, offset)
  const seek = (value: number) => {
    const audio = sound.current
    if (!audio || !duration) return
    const ms = Math.min(value, duration)
    if (audio.readyState && !audio.error) audio.currentTime = ms / 1000
    setPosition(ms)
  }
  useEffect(() => {
    let active = true,
      source = "",
      file: Blob | undefined,
      measured: AssetWave | undefined
    const audio = new Audio()
    sound.current = audio
    fail(false)
    failPlay(false)
    disablePlayback(false)
    size(0)
    draw(undefined)
    listen(false)
    audio.preload = "metadata"
    audio.onloadedmetadata = () => {
      if (measured) return
      const ms = Math.round(audio.duration * 1000)
      if (!Number.isFinite(ms) || ms < 1) {
        fail(true)
        return
      }
      size(ms)
      if (!file || ms > 300000) {
        draw("")
        return
      }
      const blob = file
      decoding = decoding
        .then(async () => {
          if (!active) return
          const bytes = await blob.arrayBuffer()
          if (!active) return
          const context = new OfflineAudioContext(1, 1, 8000)
          const buffer = await context.decodeAudioData(bytes)
          if (active) {
            const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
            draw(peaks(waveform(channels)))
          }
        })
        .catch(() => {
          if (active) draw("")
        })
    }
    audio.onerror = () => {
      listen(false)
      if (measured) disablePlayback(true)
      else fail(true)
    }
    audio.onpause = () => {
      listen(false)
      setPosition(Math.round(audio.currentTime * 1000))
    }
    audio.onended = () => {
      listen(false)
      setPosition(Math.round(audio.duration * 1000))
    }
    // Skip transient selections while stepping quickly through a long queue.
    const timer = setTimeout(() => {
      void mediaUrl(
        hash,
        (blob) => { file = blob },
        (info) => { measured = info },
      ).then(
        (url) => {
          if (!active) {
            URL.revokeObjectURL(url)
            return
          }
          // A WebView without a playback decoder can still fit the cue,
          // inspect the waveform and set the in-point to the millisecond.
          if (measured) {
            size(measured.durationMs)
            draw(peaks(waveform([Float32Array.from(measured.peaks, (peak) => peak / 255)])))
          }
          source = url
          audio.src = url
        },
        async (error) => {
          if (!active) return
          const project = scope.current
          if (project && error?.code === "not_found") {
            // A missing file and revoked access both produce a masked media
            // 404. Check the project before dismissing the timing desk.
            const { id, revision } = project
            try {
              await call("scriptAssets", { id, revision, hashes: [hash] })
            } catch (reason) {
              if (active && (reason as Failure)?.code === "forbidden") project.denied()
            }
          } else if (error?.code === "forbidden") project?.denied()
          if (active) fail(true)
        },
      )
    }, 80)
    return () => {
      active = false
      clearTimeout(timer)
      sound.current = null
      releaseAudio(audio)
      if (source) URL.revokeObjectURL(source)
    }
  }, [hash, retry])
  useEffect(() => {
    if (playing) sound.current?.pause()
  }, [playing])
  useEffect(() => {
    if (!duration || !sound.current) return
    const ms = Math.min(duration, offset)
    if (sound.current.readyState && !sound.current.error) sound.current.currentTime = ms / 1000
    setPosition(ms)
  }, [duration, offset])
  useEffect(() => {
    if (!listening) return
    let frame = 0
    function update() {
      if (!sound.current) return
      setPosition(Math.round(sound.current.currentTime * 1000))
      frame = requestAnimationFrame(update)
    }
    update()
    return () => cancelAnimationFrame(frame)
  }, [listening])
  async function toggle() {
    const audio = sound.current
    if (!audio || playing || unplayable) return
    failPlay(false)
    if (!audio.paused) {
      audio.pause()
      return
    }
    try {
      const start = position >= duration || audio.ended ? (offset < duration ? offset : 0) : position
      audio.currentTime = start / 1000
      await audio.play()
      if (sound.current === audio && !audio.paused) listen(true)
    } catch (e) {
      if (sound.current === audio && (e as Error)?.name !== "AbortError") failPlay(true)
    }
  }
  function tryAgain() {
    onRetry?.()
    reload(retry + 1)
  }
  function trim(offsetMs: number) {
    if (Number.isInteger(offsetMs) && offsetMs >= 0 && offsetMs <= 3600000 && offsetMs !== offset)
      target?.edit({ offsetMs })
  }
  const problem = playError && !unplayable
    ? t("tmAudioError")
    : target && duration > 0 && (offset >= duration ? t("tmOffsetError") : !fit ? t("tmFitHint") : "")
  return (
    <>
      {loadError ? (
        <div className="tim-audio-error">
          <small role="alert">{t("mediaMissing")}</small>
          <Button size="sm" variant="tertiary" onPress={tryAgain}>
            {t("retry")}
          </Button>
        </div>
      ) : duration ? (
        <div className="tim-audio-monitor">
          <Slider
            className="tim-audio-wave"
            aria-label={t("tmAudioPosition")}
            minValue={0}
            maxValue={duration}
            step={1}
            value={Math.min(duration, position)}
            onChange={(v) => seek(Number(v))}
          >
            <Slider.Track>
              <svg viewBox="0 0 144 48" preserveAspectRatio="none" aria-hidden>
                <path className="tim-audio-base" d="M0 24h144" />
                {path && <path d={path} />}
              </svg>
              {target && <span
                className="tim-audio-range"
                style={{
                  left: Math.min(100, (offset * 100) / duration) + "%",
                  right: Math.max(0, 100 - ((offset + span) * 100) / duration) + "%",
                }}
              />}
              <Slider.Thumb aria-valuetext={formatClock(position)} />
            </Slider.Track>
          </Slider>
          <div className="tim-audio-controls">
            <Icon
              label={t(listening ? "tmPause" : "tmPlayClip")}
              disabled={playing || unplayable}
              run={() => void toggle()}
            >
              {listening ? <Pause /> : <Play />}
            </Icon>
            <Icon
              label={t("tmBack")}
              run={() => {
                sound.current?.pause()
                seek(offset)
              }}
              disabled={offset >= duration}
            >
              <RotateCcw />
            </Icon>
            <time>
              {formatClock(position)} <span>/ {formatClock(duration)}</span>
            </time>
          </div>
          {unplayable && (
            <div className="tim-audio-error">
              <small role="alert">{t("tmAudioError")}</small>
              <Button size="sm" variant="tertiary" onPress={tryAgain}>
                {t("retry")}
              </Button>
            </div>
          )}
          {path === "" && <small>{t("tmWaveError")}</small>}
        </div>
      ) : (
        <Spinner size="sm" aria-label={t("loading")} />
      )}
      {target && !target.dub && (
        <div className="tim-audio-trim">
          <NumberField
            fullWidth
            minValue={0}
            maxValue={3600000}
            step={1}
            formatOptions={{ useGrouping: false }}
            value={offset}
            onChange={trim}
            isInvalid={duration > 0 && offset >= duration}
          >
            <Label>{t("tmOffset")}</Label>
            <NumberField.Group>
              <NumberField.DecrementButton />
              <NumberField.Input />
              <NumberField.IncrementButton />
            </NumberField.Group>
          </NumberField>
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={loadError || position === offset || position > 3600000 || position >= duration}
            onPress={() => trim(position)}
          >
            {t("tmSetIn")}
          </Button>
        </div>
      )}
      {target?.dub && !loadError && duration > 0 && (
        <div className="tim-dub-difference" role="status">
          {duration === span ? t("tmDubMatched") : (
            <div className={duration > span ? "row tc-warn" : "row"}>
              <span>{t(duration > span ? "tmDubCut" : "tmDubSilence")}</span>
              <time>{formatClock(Math.abs(duration - span))}</time>
            </div>
          )}
          <small>{t("tmDubShared")}</small>
        </div>
      )}
      {target && (!target.dub || (!loadError && duration > 0)) && (
        <Button
          className="tim-audio-fit"
          size="sm"
          variant="secondary"
          isDisabled={!fit || loadError || target.block.timing?.durationMs === fit}
          onPress={() => {
            if (fit) target.edit({ durationMs: fit })
          }}
        >
          {t(target.dub ? "tmFitDub" : "tmFitAudio")}{" "}
          {fit && <time>{formatClock(fit)}</time>}
        </Button>
      )}
      {problem && <small role="alert">{problem}</small>}
    </>
  )
}

export function TimingAudio(props: Props) {
  const t = useT()
  const { project, block, cue, edit, playing, denied, language } = props
  const toggle = useRef<HTMLButtonElement>(null)
  const [checking, check] = useState(false)
  const dub = checking && cue.dubHash
  return (
    <section className="tim-audio" aria-label={t("audio")}>
      {cue.dubHash !== undefined && (
        <div className="tim-dub-heading row">
          <strong className="ellipsis">{dub ? language : t("tmOriginalAudio")}</strong>
          {cue.dubHash && (
            <Button ref={toggle} size="sm" variant="tertiary" onPress={() => check(!checking)}>
              <Headphones size={14} />
              {t(dub ? "tmOriginalAudio" : "tmCheckDub")}
            </Button>
          )}
        </div>
      )}
      {dub ? (
        <Audition
          key={dub}
          hash={dub}
          target={{ block, cue, edit, dub: true }}
          playing={playing}
          access={denied ? { id: project.id, revision: project.revision, denied } : undefined}
          onRetry={() => toggle.current?.focus()}
        />
      ) : <SourceClip {...props} />}
    </section>
  )
}

function SourceClip({ project, block, cue, edit, playing, pickAudio, paged }: Props) {
  const t = useT()
  const options = useMemo(() => audioChoices(project.assets), [project.assets])
  const id = block.timing?.audioId
  const selected = id ? options.find((a) => a.id === id) : undefined
  return (
    <>
      <div className="tim-audio-select">
        {paged ? (
          <Button
            variant="secondary"
            size="sm"
            aria-label={selected ? t("tmClip") + " · " + selected.name : t("tmClip")}
            onPress={() => pickAudio(block)}
          >
            <AudioLines size={14} />
            <span className="ellipsis" dir="auto">{selected?.name ?? t("tmClip")}</span>
          </Button>
        ) : options.length ? (
          <ComboBox
            key={block.id}
            fullWidth
            defaultItems={options}
            value={selected?.id ?? null}
            onChange={(key) => {
              if (key && key !== id) edit({ audioId: String(key), offsetMs: undefined })
            }}
          >
            <Label>{t("tmClip")}</Label>
            <ComboBox.InputGroup>
              <Input placeholder={t("none")} />
              <ComboBox.Trigger>
                <ChevronDown size={16} />
              </ComboBox.Trigger>
            </ComboBox.InputGroup>
            <ComboBox.Popover>
              <ListBox<AudioChoice> renderEmptyState={() => t("noResults")}>
                {(a) => (
                  <ListBox.Item id={a.id} textValue={a.name}
                    aria-label={a.duplicate && a.description ? clipLabel(a) + " " + a.description : clipLabel(a)}>
                    <AudioLines size={14} />
                    <span className="tim-clip-name">
                      <span className="ellipsis" dir="auto" title={a.name}>{a.name}</span>
                      {a.duplicate && (
                        <small className="ellipsis" title={a.description}>
                          · #{a.position + 1} {a.description}
                        </small>
                      )}
                    </span>
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                )}
              </ListBox>
            </ComboBox.Popover>
          </ComboBox>
        ) : (
          <small>{t("tmAudioEmpty")}</small>
        )}
        {!paged && options.length > 0 && (
          <Icon label={t("tmBrowseClips")} run={() => pickAudio(block)}>
            <Headphones />
          </Icon>
        )}
        {id && (
          <Icon label={t("detach")} run={() => edit({ audioId: undefined, offsetMs: undefined })}>
            <Unlink2 />
          </Icon>
        )}
      </div>
      {selected ? (
        <Audition
          key={block.id + ":" + selected.hash}
          hash={selected.hash}
          target={{ block, cue, edit }}
          playing={playing}
        />
      ) : id ? (
        <small role="alert">{t("mediaMissing")}</small>
      ) : null}
    </>
  )
}
