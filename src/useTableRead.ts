import { useEffectEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import { mediaUrl } from "./media"
import type { Project, Scene } from "./model"
import { localVoices, narration, readIndex, type Anchor, type ReadPlan } from "./tableRead"
import { playTake, speakLocal } from "./tableSound"

function service() {
  try {
    return window.speechSynthesis
  } catch {
    return undefined
  }
}

export type ReaderControls = ReturnType<typeof useTableRead>
export function useTableRead(project: Project, order: Scene[], current: number) {
  const [options, change] = useState({ ...narration, locale: "" })
  const [attempt, retry] = useState(0)
  const [error, fail] = useState<unknown>()
  const [plan, receive] = useState<ReadPlan>()
  const [cursor, seek] = useState(0)
  const anchor = useRef<Anchor>({ index: current, block: -1 })
  const [mode, play] = useState<"pause" | "play" | "end">("pause")
  const [mine, act] = useState("")
  const [hidden, hide] = useState(true)
  const [revealed, reveal] = useState(false)
  const [clips, listen] = useState(true)
  const [hold, wait] = useState(false)
  const [loop, repeat] = useState(false)
  const [rate, speed] = useState(1)
  const [voices, show] = useState(() => localVoices(service()))
  const [casting, assign] = useState(new Map<string, string>())
  const [audition, auditionAs] = useState<string>()
  const [warn, report] = useState<"trClipError" | "trVoiceError">()
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c])), [project.characters])
  const index = useMemo(() => plan && readIndex(plan, order), [order, plan])
  const part = useMemo(() => index?.at(cursor), [cursor, index])
  const turn = !!mine && mine === part?.role && mode !== "end"
  const clip = clips && !options.locale && part?.block?.timing?.audioId ? part.block.timing : undefined
  const synth = service()
  const role = part?.role || ""
  const selected = (id: string) => casting.get(id) ?? casting.get("*") ?? "-"
  const voice = selected(role)

  useEffect(() => {
    function refresh() {
      show(localVoices(synth))
    }
    synth?.addEventListener("voiceschanged", refresh)
    refresh()
    return () => synth?.removeEventListener("voiceschanged", refresh)
  }, [synth])

  useEffect(() => {
    let cancelled = false
    fail(undefined)
    receive(undefined)
    call<ReadPlan>("tableRead", { project, sceneIds: order.map((s) => s.id), ...options })
      .then((value) => {
        if (cancelled) return
        receive(value)
      })
      .catch((e) => {
        if (!cancelled) fail(e)
      })
    return () => {
      cancelled = true
    }
  }, [project, order, options, attempt])

  useLayoutEffect(() => {
    if (index) seek(index.position(anchor.current))
  }, [index])

  function pause() {
    play("pause")
    auditionAs(undefined)
    report(undefined)
  }
  function move(n: number | undefined) {
    if (n === undefined || !plan || n < 0 || n >= plan.total) return
    pause()
    seek(n)
    reveal(false)
  }
  function configure(update: Partial<typeof options>) {
    if (part) anchor.current = { index: part.index, block: part.cue.block ?? -1 }
    pause()
    reveal(false)
    receive(undefined)
    change({ ...options, ...update })
  }
  function setRole(id: string) {
    pause()
    act(id)
    reveal(false)
  }
  function choose(id: string, value: string) {
    pause()
    const next = new Map(casting)
    if (value === "+") next.delete(id)
    else next.set(id, value)
    assign(next)
  }
  function advance() {
    if (!part || !plan || !index) return
    reveal(false)
    const next = index.at(cursor + 1)
    if (loop && next?.visit !== part.visit) {
      seek(plan.visits[part.visit].first)
      play("play")
    } else if (!next) play("end")
    else {
      seek(cursor + 1)
      play((hold && part.visit !== next.visit) || (mine && mine === next.role) ? "pause" : "play")
    }
  }
  function toggle() {
    if (!part || !index) return
    pause()
    if (mode === "end") {
      seek(0)
      reveal(false)
      if (!mine || index.at(0)?.role !== mine) play("play")
    } else if (turn) advance()
    else if (mode !== "play") play("play")
  }

  // Every audible cue belongs to one effect lifetime. Unmount, seeking,
  // auditioning, or changing the reading options invalidates that lifetime.
  const source = clip?.audioId ? assets.get(clip.audioId) : undefined
  const [cycle, restart] = useState(0)
  const completed = useEffectEvent(() => {
    if (!plan || !part) return
    if (loop && plan.pages[plan.visits[part.visit].page].cues.length === 1) restart((n) => n + 1)
    advance()
  })
  useLayoutEffect(() => {
    if (mode !== "play" || !part || !plan || !index) return
    if (turn) {
      play("pause")
      return
    }
    const finish = (failed?: boolean) => {
      if (failed) {
        play("pause")
        report(clip ? "trClipError" : "trVoiceError")
        return
      }
      // A one-cue scene can loop without changing the cursor.
      completed()
    }
    if (clip && source)
      return playTake(() => mediaUrl(source.hash), clip.offsetMs ?? 0, part.cue.ms, rate, finish)
    if (voice !== "-") return speakLocal(synth, voice, part.cue.text, rate, finish)
    const timer = setTimeout(() => finish(), part.cue.ms / rate)
    return () => clearTimeout(timer)
  }, [mode, part, clip, source, rate, synth, voice, turn, plan, index, cycle])

  useLayoutEffect(() => {
    if (audition === undefined || !plan || !index) return
    const sample = audition === "" ? project.title : cast.get(audition)?.name
    if (!sample) {
      auditionAs(undefined)
      return
    }
    return speakLocal(synth, selected(audition), sample, rate, (failed) => {
      auditionAs(undefined)
      if (failed) report("trVoiceError")
    })
  }, [audition, casting, cast, synth, plan, index, rate, part, project.title])

  return {
    options,
    configure,
    plan,
    index,
    error,
    retry: () => retry((n) => n + 1),
    cast,
    assets,
    cursor,
    part,
    turn,
    move,
    mode,
    toggle,
    pause,
    mine,
    setRole,
    hidden,
    hide,
    revealed,
    reveal,
    clips,
    listen,
    hold,
    wait,
    loop,
    repeat,
    rate,
    speed,
    voices,
    casting,
    choose,
    selected,
    audition,
    preview: (id: string) => {
      pause()
      if (id !== audition) auditionAs(id)
    },
    warn,
    clip,
    voice,
  }
}
