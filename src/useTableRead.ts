import { useEffectEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call, type Failure } from "./api"
import type { SavedVisit } from "./reading"
import { collectPathRehearsal, collectRehearsal, checkPerformance, type CuePage } from "./scriptRehearsal"
import { mediaUrl } from "./media"
import type { Project, Scene } from "./model"
import {
  localVoices,
  narration,
  readIndex,
  type Anchor,
  type ReadPlan,
  type SavedPlan,
  type Performance,
} from "./tableRead"
import { playTake, speakLocal } from "./tableSound"

function service() {
  try {
    return window.speechSynthesis
  } catch {
    return undefined
  }
}

export type ReaderControls = ReturnType<typeof useTableRead>
export function useTableRead(
  project: Project,
  order: Scene[],
  current: number,
  start: number,
  denied?: () => void,
  path?: SavedVisit[],
) {
  const { id, revision } = project
  const paged = !!project.paged
  const lost = useEffectEvent(() => denied?.())
  const [options, change] = useState({ ...narration, locale: "" })
  const [attempt, retry] = useState(0)
  const [error, fail] = useState<unknown>()
  const [session, receive] = useState<{ plan: ReadPlan | SavedPlan; index: ReturnType<typeof readIndex> }>()
  const plan = session?.plan
  const index = session?.index
  const [performance, present] = useState<{ plan: SavedPlan; page: Performance }>()
  const [readingError, reject] = useState<unknown>()
  const [readAttempt, reread] = useState(0)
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
  const saved = plan && "characters" in plan ? plan : undefined
  const actors = saved?.characters ?? project.characters
  const cast = useMemo(() => new Map(actors.map((c) => [c.id, c])), [actors])
  const point = index?.mark(cursor)
  const sceneId = point?.scene.id
  const position = point && (path ? path[point.index].position : start + point.index)
  const marks = point && saved?.pages[point.page].cues
  const active =
    performance && performance.plan === saved && performance.page.sceneId === sceneId
      ? performance.page
      : undefined
  const assets = useMemo(() => {
    const map = new Map((saved?.assets ?? project.assets)?.map((a) => [a.id, a]))
    for (const asset of active?.assets ?? []) map.set(asset.id, asset)
    return map
  }, [saved, project.assets, active])
  const part = useMemo(() => index?.at(cursor, active), [cursor, index, active])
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
    const task = new AbortController()
    const { signal } = task
    fail(undefined)
    reject(undefined)
    receive(undefined)
    present(undefined)
    function marks(offset: number, visits?: SavedVisit[]) {
      signal.throwIfAborted()
      const end = visits ? offset + visits.length : start + order.length
      return call<CuePage>("scriptTableRead", { id, revision, offset, end, visits, options }, signal)
    }
    const request = !paged
      ? call<ReadPlan>("tableRead", { project, sceneIds: order.map((s) => s.id), ...options }, signal)
      : path
        ? collectPathRehearsal(id, revision, order, path, marks)
        : collectRehearsal(id, revision, start, order, marks)
    request
      .then((value) => {
        if (signal.aborted) return
        // Publish the cursor with its index. Otherwise a rehearsal starting
        // late in the script can briefly request text for the first visit.
        const index = readIndex(value, order)
        seek(index.position(anchor.current))
        receive({ plan: value, index })
      })
      .catch((e) => {
        if (signal.aborted) return
        if (paged && (e as Failure)?.code === "forbidden") lost()
        else fail(e)
      })
    return () => task.abort()
  }, [project, paged, id, revision, start, order, path, options, attempt])

  useEffect(() => {
    if (!saved || position === undefined || !sceneId || !marks) return
    const task = new AbortController()
    const { signal } = task
    reject(undefined)
    present(undefined)
    void call<Performance>(
      "scriptTableRead",
      {
        id,
        revision,
        offset: position,
        end: position + 1,
        sceneId,
        options,
      },
      signal,
    )
      .then((value) => {
        if (signal.aborted) return
        const page = checkPerformance(value, id, revision, sceneId, marks, !!options.locale)
        present({ plan: saved, page })
      })
      .catch((e) => {
        if (signal.aborted) return
        play("pause")
        if ((e as Failure)?.code === "forbidden") lost()
        else reject(e)
      })
    return () => task.abort()
  }, [id, revision, position, sceneId, marks, saved, options, readAttempt])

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
    if (point) anchor.current = { index: point.index, block: point.block ?? -1 }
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
    const next = index.mark(cursor + 1)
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
      if (!mine || index.mark(0)?.role !== mine) play("play")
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
    error: error ?? readingError,
    retry: () => (readingError ? reread((n) => n + 1) : retry((n) => n + 1)),
    languages: saved?.languages,
    at: (n: number) => index?.at(n, active),
    sceneIndex: point?.index,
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
