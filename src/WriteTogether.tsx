import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { Button, Checkbox, Label, Modal, Spinner, TextArea } from "@heroui/react"
import { Check, Download, PencilLine, RefreshCw, Redo2, Undo2, Users, WifiOff } from "lucide-react"
import { call, download, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid } from "./model"
import { Icon } from "./ui"
import { PeerCaret } from "./SharedCursors"
import { CombineWording } from "./CombineWording"
import type { Wording as ComparisonInput } from "./combinedWording"
import "./scene-activity.css"
import {
  LocalGestures,
  receiveWording,
  shiftSelection,
  type Wording,
  type Offer,
  type Snapshot,
} from "./writingDraft"
import "./write-together.css"

export type WritingTarget = {
  id: string
  sceneId: string
  lineId: string
  position: number
  revision: number
  title: string
  line: number
  text: string
}

function exceedsLimit(text: string) {
  return text.length > 16384 && new TextEncoder().encode(text).length > 65536
}

type Props = {
  target: WritingTarget
  available: boolean
  close: () => void
  apply: (text: string) => void
  denied?: () => void
}

export function WriteTogether({ target, available, close, apply, denied }: Props) {
  const t = useT()
  const [where] = useState(() => ({
    id: target.id,
    sceneId: target.sceneId,
    lineId: target.lineId,
    revision: target.revision,
    tab: uid(),
  }))
  const [joining, join] = useState(false)
  const [confirm, ask] = useState(false)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [words, setWords] = useState<Wording>({ local: target.text, shared: target.text })
  const [offline, disconnect] = useState(false)
  const [problem, fail] = useState<unknown>()
  const [sending, send] = useState(false)
  const [tooLong, limit] = useState(() => exceedsLimit(target.text))
  const [pointing, point] = useState(false)
  const showCursor = useRef(false)
  const [checking, check] = useState(false)
  const [advanced, warn] = useState(false)
  const adoption = useRef<number | undefined>(undefined)
  const [review, compare] = useState<{ version: number; input: ComparisonInput }>()
  const approval = useRef<number | undefined>(undefined)
  const finish = useEffectEvent((value: string) => {
    if (available) apply(value)
  })
  const gestures = useRef(new LocalGestures())
  const live = useRef(words)
  const input = useRef<HTMLTextAreaElement>(null)
  const selection = useRef<
    | {
        range: readonly [number, number]
        direction: HTMLTextAreaElement["selectionDirection"]
        scroll: number
      }
    | undefined
  >(undefined)
  const composing = useRef(false)
  const wake = useRef<((immediate?: boolean) => void) | undefined>(undefined)
  const onDenied = useRef(denied)
  useLayoutEffect(() => {
    onDenied.current = denied
  }, [denied])

  function render(next: Wording) {
    live.current = next
    setWords(next)
    limit(exceedsLimit(next.local))
  }
  function replace(next: Wording, steps = [next.local]) {
    const el = input.current
    if (el && document.activeElement === el && el.value !== next.local) {
      let before = el.value
      let range: readonly [number, number] = [el.selectionStart, el.selectionEnd]
      for (const after of steps) {
        range = shiftSelection(before, after, ...range)
        before = after
      }
      selection.current = {
        range,
        direction: el.selectionDirection,
        scroll: el.scrollTop,
      }
    }
    render(next)
  }
  useLayoutEffect(() => {
    const mark = selection.current,
      el = input.current
    selection.current = undefined
    if (mark && el && document.activeElement === el) {
      el.setSelectionRange(...mark.range, mark.direction)
      el.scrollTop = mark.scroll
    }
  }, [words])

  useEffect(() => {
    if (!joining) return
    let active = true,
      busy = false,
      timer = 0,
      serial = 0,
      last = 0
    let room: Snapshot | undefined
    let pending: Offer | undefined
    const request = (op: object) => call<Snapshot>("writeTogether", { ...where, op })
    const leave = (id: number) => void request({ kind: "leave", room: id }).catch(() => {})
    function schedule(immediate = false) {
      if (!active || busy || composing.current || document.hidden) return
      clearTimeout(timer)
      timer = window.setTimeout(sync, immediate ? 0 : Math.max(0, last + 120 - performance.now()))
    }
    async function sync() {
      if (!active || busy || document.hidden || composing.current) return
      clearTimeout(timer)
      busy = true
      last = performance.now()
      let delay = 450
      try {
        const { local, shared, conflict } = live.current
        // Keep an ambiguous offer intact until its acknowledgement comes back.
        if (room && !pending && conflict === undefined && local !== shared && !exceedsLimit(local)) {
          pending = { number: ++serial, text: local }
          send(true)
        }
        const expected = adoption.current
        const el = input.current
        const pointing = showCursor.current
        const offset =
          pointing && !pending && shared === local && el && document.activeElement === el
            ? el.selectionDirection === "backward"
              ? el.selectionStart
              : el.selectionEnd
            : undefined
        const reply = await request(
          room
            ? {
                kind: "sync",
                room: room.room,
                version: approval.current ?? room.version,
                edit: pending,
                pointing,
                offset,
              }
            : { kind: "join", position: target.position },
        )
        if (!active) {
          if (!room) leave(reply.room)
          return
        }
        // Let the input method finish composing before inspecting local text.
        // Replaying the same request is safe, even after a lost response.
        if (composing.current) return
        const steps: string[] = []
        // A resolution is an explicit decision about one version, not a
        // fresh keystroke. A poll can finish between approval and submission.
        // Never silently rebase that choice onto another writer's newer text.
        const confirmed = approval.current
        const stale =
          confirmed !== undefined && reply.version !== confirmed && pending?.number !== reply.accepted
        const previous = live.current
        const next =
          stale && reply.text !== undefined && reply.text !== previous.local
            ? { local: previous.local, shared: reply.text, conflict: previous.shared }
            : receiveWording(previous, pending, reply, steps)
        if (confirmed !== undefined && (pending || stale || next.local === next.shared)) {
          approval.current = undefined
          if (stale && next.conflict !== undefined) warn(true)
        }
        if (previous.conflict !== undefined && next.conflict === undefined) compare(undefined)
        pending = undefined
        room = reply
        for (const text of steps) gestures.current.receive(text)
        if (
          next.local !== live.current.local ||
          next.shared !== live.current.shared ||
          next.conflict !== live.current.conflict
        )
          replace(next, steps)
        setSnapshot((old) =>
          old &&
          old.version === reply.version &&
          old.revision === reply.revision &&
          JSON.stringify(old.people) === JSON.stringify(reply.people) &&
          JSON.stringify(old.cursors) === JSON.stringify(reply.cursors)
            ? old
            : reply,
        )
        send(false)
        disconnect(false)
        // Adoption checks membership and the exact wording the writer reviewed.
        // A response to an older heartbeat cannot authorize the transfer.
        if (expected !== undefined) {
          adoption.current = undefined
          check(false)
          if (expected === reply.version && next.local === next.shared) finish(next.local)
          else warn(true)
        }
        if (next.conflict === undefined && next.local !== next.shared && !exceedsLimit(next.local))
          delay = 120
        else if (Object.keys(reply.people).length < 2) delay = 900
        else delay = 260
      } catch (error) {
        if (!active) return
        adoption.current = undefined
        check(false)
        const code = (error as Failure)?.code
        if (code && ["forbidden", "conflict", "invalid", "not_found", "unauthorized"].includes(code)) {
          active = false
          fail(error)
          send(false)
          disconnect(false)
          if (code === "forbidden") onDenied.current?.()
          return
        }
        disconnect(true)
        delay = 2200
      } finally {
        busy = false
        if (active && !document.hidden && !composing.current)
          timer = window.setTimeout(sync, adoption.current === undefined ? delay : 0)
      }
    }
    function resume() {
      schedule(true)
    }
    function guard(event: BeforeUnloadEvent) {
      if (live.current.local !== target.text) event.preventDefault()
    }
    wake.current = schedule
    window.addEventListener("beforeunload", guard)
    document.addEventListener("visibilitychange", resume)
    window.addEventListener("online", resume)
    void sync()
    return () => {
      active = false
      wake.current = undefined
      clearTimeout(timer)
      window.removeEventListener("beforeunload", guard)
      document.removeEventListener("visibilitychange", resume)
      window.removeEventListener("online", resume)
      if (room) leave(room.room)
    }
  }, [joining, where, target.position, target.text])

  const conflict = words.conflict !== undefined
  const pending = sending || words.local !== words.shared
  const changed = words.local !== target.text
  const ready = available && !!snapshot && !offline && !pending && !problem && !conflict
  const readonly = conflict || !!problem || confirm || checking || approval.current !== undefined
  function travel(redo: boolean) {
    if (readonly || composing.current) return
    const local = gestures.current.travel(live.current.local, redo)
    if (local === undefined) return
    replace({ ...live.current, local })
    wake.current?.()
    input.current?.focus()
  }
  const history = useEffectEvent(travel)
  const entered = !!snapshot
  useEffect(() => {
    const el = input.current
    if (!entered || !el) return
    function before(event: InputEvent) {
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        event.preventDefault()
        history(event.inputType === "historyRedo")
      }
    }
    el.addEventListener("beforeinput", before)
    return () => el.removeEventListener("beforeinput", before)
  }, [entered])
  const dismiss = () => {
    if (checking) return
    if (confirm) ask(false)
    else if (changed) ask(true)
    else close()
  }
  const people = Object.entries(snapshot?.people ?? {})
  function openComparison() {
    if (!snapshot || words.conflict === undefined) return
    compare({
      version: snapshot.version,
      input: { base: words.conflict, local: words.local, latest: words.shared },
    })
  }
  function choose(text: string, version = snapshot?.version) {
    if (offline || problem || version === undefined || version !== snapshot?.version) return
    compare(undefined)
    warn(false)
    approval.current = text === words.shared ? undefined : version
    gestures.current = new LocalGestures()
    gestures.current.record(words.shared, text, "resolution", performance.now())
    replace({ local: text, shared: words.shared })
    wake.current?.(true)
    input.current?.focus()
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      onOpenChange={(v) => {
        if (!v) dismiss()
      }}
    >
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog aria-label={t("wtTitle")} className="wt-dialog">
          <Modal.Header>
            <Modal.Heading>
              <Users size={18} />
              {t("wtTitle")}
            </Modal.Heading>
            <p className="wt-sub">
              {target.title} · {t("line")} {target.line} · #{target.revision}
            </p>
          </Modal.Header>
          <Modal.Body>
            {!snapshot && (
              <>
                <blockquote>{target.text || "—"}</blockquote>
                <p>{t("wtConsent")}</p>
              </>
            )}
            {snapshot && (
              <>
                <div className="wt-people">
                  {people.map(([id, name]) => (
                    <span key={id} title={"@" + id}>
                      <i />
                      <bdi>{name || id}</bdi>
                    </span>
                  ))}
                  <span className="wt-history">
                    <Icon
                      label={t("undo")}
                      disabled={readonly || gestures.current.preview(words.local, false) === undefined}
                      run={() => travel(false)}
                    >
                      <Undo2 />
                    </Icon>
                    <Icon
                      label={t("redo")}
                      disabled={readonly || gestures.current.preview(words.local, true) === undefined}
                      run={() => travel(true)}
                    >
                      <Redo2 />
                    </Icon>
                  </span>
                </div>
                <div className="wt-field">
                  <TextArea
                    ref={input}
                    className="wt-text"
                    aria-label={t("wtDraft")}
                    rows={5}
                    value={words.local}
                    onKeyDown={(e) => {
                      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.nativeEvent.isComposing) return
                      const key = e.key.toLowerCase()
                      if (key === "s") e.preventDefault()
                      if (key === "z" || key === "y") {
                        e.preventDefault()
                        travel(e.shiftKey || key === "y")
                      }
                    }}
                    readOnly={readonly}
                    onSelect={() => {
                      if (showCursor.current) wake.current?.()
                    }}
                    onCompositionStart={() => {
                      composing.current = true
                    }}
                    onCompositionEnd={() => {
                      composing.current = false
                      wake.current?.()
                    }}
                    onChange={(event) => {
                      warn(false)
                      gestures.current.record(
                        live.current.local,
                        event.currentTarget.value,
                        (event.nativeEvent as InputEvent).inputType || "type",
                        performance.now(),
                      )
                      render({ ...live.current, local: event.currentTarget.value })
                      wake.current?.()
                    }}
                  />
                  {pointing && ready && snapshot && (
                    <div className="sa-cursors" aria-hidden="true">
                      {Object.entries(snapshot.cursors).map(([name, offset]) => (
                        <PeerCaret key={name} name={name} input={input} value={words.local} offset={offset} />
                      ))}
                    </div>
                  )}
                </div>
                {advanced && <p role="alert">{t("wtNewer")}</p>}
                <div className="wt-controls">
                  <Checkbox
                    slot={null}
                    isSelected={pointing}
                    isDisabled={!!problem}
                    onChange={(v) => {
                      showCursor.current = v
                      point(v)
                      wake.current?.(true)
                    }}
                  >
                    <Checkbox.Content>
                      <Checkbox.Control>
                        <Checkbox.Indicator />
                      </Checkbox.Control>
                      <Label>{t("saCursor")}</Label>
                    </Checkbox.Content>
                  </Checkbox>
                  {ready && (
                    <div className="wt-status">
                      <Check size={15} />
                      {t("wtSynced")}
                    </div>
                  )}
                  {pending && !offline && !conflict && !problem && !tooLong && (
                    <div className="wt-status">
                      <PencilLine size={14} />
                      {t("wtSync")}
                    </div>
                  )}
                </div>
                {conflict && (
                  <section className="wt-choice">
                    <strong>{t("wtOverlap")}</strong>
                    <blockquote>{words.shared || "—"}</blockquote>
                    <div>
                      <Button size="sm" isDisabled={offline || !!problem || tooLong} onPress={openComparison}>
                        {t("mwCombine")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={offline || !!problem || tooLong}
                        onPress={() => choose(words.local)}
                      >
                        {t("mergePickMine")}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={offline || !!problem}
                        onPress={() => choose(words.shared)}
                      >
                        {t("mergePickLatest")}
                      </Button>
                    </div>
                  </section>
                )}
                {snapshot.revision !== target.revision && (
                  <p role="status">
                    {t("revision")} {snapshot.revision} · {t("saIncoming")}
                  </p>
                )}
              </>
            )}
            {offline && (
              <div className="wt-status" role="status">
                <WifiOff size={16} />
                {t("wtRetry")}
                <Icon label={t("retry")} run={() => wake.current?.(true)}>
                  <RefreshCw />
                </Icon>
              </div>
            )}
            {tooLong && <p role="alert">{t("wtLimit")}</p>}
            {!available && <p role="alert">{t("wtSave")}</p>}
            {!!problem && <p role="alert">{failure(t, problem)}</p>}
            {confirm && <p role="alert">{t("wtLeave")}</p>}
          </Modal.Body>
          <Modal.Footer>
            {snapshot && (
              <Icon
                label={t("export")}
                run={() => void download(target.title + " - " + target.line, "txt", words.local)}
              >
                <Download />
              </Icon>
            )}
            {confirm ? (
              <>
                <Button variant="secondary" onPress={() => ask(false)}>
                  {t("cancel")}
                </Button>
                <Button variant="danger" onPress={close}>
                  {t("close")}
                </Button>
              </>
            ) : (
              <>
                <Button variant="secondary" onPress={dismiss}>
                  {t("close")}
                </Button>
                {!joining ? (
                  <Button isDisabled={!available || tooLong} onPress={() => join(true)}>
                    {t("wtJoin")}
                  </Button>
                ) : !snapshot ? (
                  !problem && <Spinner size="sm" />
                ) : (
                  <Button
                    isDisabled={!ready || !changed || checking}
                    onPress={() => {
                      warn(false)
                      check(true)
                      adoption.current = snapshot.version
                      wake.current?.(true)
                    }}
                  >
                    {checking && <Spinner size="sm" />}
                    {t("wtUse")}
                  </Button>
                )}
              </>
            )}
          </Modal.Footer>
          {review && conflict && snapshot && (
            <CombineWording
              projectId={target.id}
              input={review.input}
              replace={false}
              session={{
                changed: review.version !== snapshot.version,
                blocked: offline || !!problem,
                refresh: openComparison,
                tooLong: exceedsLimit,
              }}
              apply={(text) => choose(text, review.version)}
              close={() => compare(undefined)}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
