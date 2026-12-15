import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Label, Spinner, TextArea, TextField } from "@heroui/react"
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileAudio,
  FilePlus2,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { maxFile, fileBase64 } from "./media"
import { number, uid } from "./model"
import type { Session, TakeAudio } from "./recordingModel"
import { formatClock } from "./timing"
import { Icon, SelectionMark } from "./ui"
import { assignments, concerns, matchFilenames, sizeMiB, type ImportFile } from "./wav"
import { AudioDialog } from "./AudioDialog"
import { Windowed } from "./Windowed"

type Props = {
  id: string
  session: Session
  target?: { readId: string; takeId?: string }
  update: (session: Session) => void
  refresh: () => Promise<void>
  close: (focus?: { readId: string; takeId: string }) => void
}

export function WaveIntake({ id, session, target, update, refresh, close }: Props) {
  const t = useT()
  const [items, set] = useState<ImportFile[]>([])
  const [error, warn] = useState<unknown>()
  const [drag, over] = useState(false)
  const [checking, scan] = useState(0)
  const [running, wait] = useState(false)
  const [expanded, expand] = useState("")
  const [unconfirmed, reconcile] = useState<ImportFile>()
  const [last, remember] = useState<{ readId: string; takeId: string }>()
  const input = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  const stop = useRef(false)
  const lock = useRef(false)
  const busy = running || !!checking
  const { sessionId } = session.summary
  const entries = useMemo(() => assignments(session, items), [session, items])
  const ready = entries.filter((e) => e.include)
  const completed = items.filter((e) => e.done).length
  const options = useMemo(
    () =>
      session.packet.reads.map((row, i) => ({
        id: row.readId,
        label: number(i) + " · " + row.text.slice(0, 128) + (row.variant ? " · " + row.variant : ""),
        detail: row.filename,
      })),
    [session.packet],
  )
  const reads = useMemo(
    () => new Map(session.packet.reads.map((r, i) => [r.readId, { row: r, label: options[i].label }])),
    [session.packet, options],
  )
  useEffect(
    () => () => {
      generation.current++
      stop.current = true
    },
    [],
  )
  useEffect(() => {
    // If the server saved a take but its response was lost, verify both
    // identity and bytes against the refreshed log before counting it.
    if (!unconfirmed) return
    const { readId, info } = unconfirmed
    const takeId = unconfirmed.attach || unconfirmed.takeId
    const existing = session.logs[readId]?.takes.find((t) => t.takeId === takeId)
    if (!existing?.audio || existing.audio.hash !== info?.hash) return
    change(unconfirmed, { done: true })
    remember({ readId, takeId })
    reconcile(undefined)
  }, [unconfirmed, session.logs])
  const clear = () => {
    reconcile(undefined)
    generation.current++
    set([])
    expand("")
    warn(undefined)
    scan(0)
  }
  async function select(files: File[]) {
    if (!files.length || running) return
    if (files.length > 2000) {
      warn({ code: "waMax" })
      return
    }
    clear()
    const gen = generation.current
    const ids = matchFilenames(session.packet.reads, files)
    const batch: ImportFile[] = files.map((file, i) => ({
      file,
      readId: files.length === 1 && target && !ids[i] ? target.readId : ids[i],
      attach:
        files.length === 1 && target && (!ids[i] || ids[i] === target.readId) ? (target.takeId ?? "") : "",
      takeId: uid(),
      skip: false,
    }))
    set([...batch])
    for (let i = 0; i < batch.length; i++) {
      if (generation.current !== gen) return
      scan(i + 1)
      const f = { ...batch[i] }
      try {
        if (f.file.size > maxFile) f.error = "waLarge"
        else if (!f.file.size) f.error = "waBad"
        else f.info = await call<TakeAudio>("recordingAudioCheck", { id, base64: await fileBase64(f.file) })
      } catch (e) {
        if (generation.current !== gen) return
        if ((e as Failure)?.code === "invalid") f.error = "waBad"
        else {
          set([...batch])
          warn(e)
          scan(0)
          return
        }
      }
      if (generation.current !== gen) return
      batch[i] = f
      if ((i + 1) % 10 === 0 || i === batch.length - 1) set([...batch])
    }
    expand(batch.find((f) => !f.readId && !f.error)?.takeId ?? "")
    scan(0)
  }

  function change(file: ImportFile, patch: Partial<ImportFile>) {
    set((prev) => prev.map((f) => (f.takeId === file.takeId ? { ...f, ...patch } : f)))
  }
  // The recording log advances once per file. Keep completed items and the
  // original operation IDs so interruption never duplicates a performance.
  async function submit() {
    if (lock.current || busy || !ready.length) return
    lock.current = true
    wait(true)
    warn(undefined)
    stop.current = false
    let current = session
    let focus
    let pending: ImportFile | undefined
    try {
      for (const { f } of ready) {
        if (stop.current) break
        pending = f
        const takeId = f.attach || f.takeId
        current = await call<Session>("recordingAudioAdd", {
          id,
          sessionId,
          readId: f.readId,
          takeId,
          version: current.summary.version,
          ...(!f.attach && { actual: f.actual, note: f.note }),
          base64: await fileBase64(f.file),
        })
        change(f, { done: true })
        focus ??= { readId: f.readId, takeId }
        remember(focus)
        update(current)
      }
      if (!stop.current && completed + ready.length === items.length) close(focus)
    } catch (e) {
      reconcile(pending)
      const conflict = (e as Failure)?.code === "conflict"
      warn(conflict ? { code: "waChanged" } : e)
      await refresh()
    } finally {
      wait(false)
      lock.current = false
    }
  }
  const dismiss = () => {
    generation.current++
    close(last)
  }
  return (
    <AudioDialog
      title={t("waImport")}
      busy={running}
      close={dismiss}
      error={error ? failure(t, error) : undefined}
      footer={
        <>
          <small role="status">
            {checking
              ? t("waWaiting") + " · " + checking + " / " + items.length
              : completed
                ? t("waSaved") + " · " + completed + " / " + items.length
                : t("waSelected") + " · " + ready.length + " / " + items.length}
          </small>
          <span className="spacer" />
          {running ? (
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => {
                stop.current = true
              }}
            >
              {t("waPause")}
            </Button>
          ) : (
            <Button size="sm" variant="tertiary" onPress={dismiss}>
              {t(completed ? "close" : "cancel")}
            </Button>
          )}
          <Button size="sm" isDisabled={busy || !ready.length} onPress={() => void submit()}>
            {busy ? <Spinner size="sm" /> : <Upload />}
            {t("waAdd")} · {ready.length}
          </Button>
        </>
      }
    >
      <p>{t("waHint")}</p>
      <div
        className="wa-drop"
        data-over={drag}
        onDragOver={(e) => {
          e.preventDefault()
          if (!busy) over(true)
        }}
        onDragLeave={() => over(false)}
        onDrop={(e) => {
          e.preventDefault()
          over(false)
          if (!busy) void select(Array.from(e.dataTransfer.files))
        }}
      >
        <Input
          type="file"
          ref={input}
          hidden
          multiple={!target?.takeId}
          accept=".wav,audio/wav,audio/x-wav"
          aria-label={t("chooseFile")}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ""
            void select(files)
          }}
        />
        <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => input.current?.click()}>
          <FilePlus2 />
          {t("waDrop")}
        </Button>
        <small>{t("waFormats")}</small>
      </div>
      {!!items.length && (
        <div className="wa-row">
          <strong>
            {t("waAllFiles")} · {items.length}
          </strong>
          <span className="spacer" />
          <Icon label={t("waClear")} disabled={running} run={clear}>
            <X />
          </Icon>
        </div>
      )}
      <div className="wa-assign" inert={busy}>
        <Windowed key={items[0]?.takeId ?? ""} items={entries} size={8} label={t("waAllFiles")}>
          {({ f, problem, include }) => {
            const entry = reads.get(f.readId)
            const takes = session.logs[f.readId]?.takes ?? []
            const choices = takes.flatMap((v, i) =>
              v.audio
                ? []
                : [
                    {
                      id: v.takeId,
                      label: t("takeNumber") + " " + number(i),
                      detail: v.note || v.actual || t("takeAsWritten"),
                    },
                  ],
            )
            const open = f.takeId === expanded
            const issues = entry && f.info ? concerns(f.info, entry.row, session.packet.fps) : []
            return (
              <article
                key={f.takeId}
                data-state={f.done ? "done" : problem ? "problem" : include ? "ready" : "skip"}
              >
                <div className="wa-row">
                  {f.done ? (
                    <CheckCircle2 className="wa-ok" />
                  ) : f.error ? (
                    <TriangleAlert className="wa-warn" />
                  ) : (
                    <SelectionMark
                      label={t("waInclude") + " · " + f.file.name}
                      checked={include}
                      set={(v) => {
                        if (problem) expand(f.takeId)
                        change(f, { skip: !v })
                      }}
                    />
                  )}
                  <div className="wa-expand">
                    <strong className="ellipsis" title={f.file.name}>
                      {f.file.name}
                    </strong>
                    <small className="ellipsis" title={entry?.label}>
                      {entry?.label || t("waUnknown")}
                      {f.attach &&
                        " · " + t("takeNumber") + " " + number(takes.findIndex((a) => a.takeId === f.attach))}
                    </small>
                  </div>
                  <div className="wa-file">
                    {f.info && <span>{formatClock(f.info.durationMs)}</span>}
                    <small>
                      {f.info
                        ? f.info.sampleRate / 1000 + " kHz · " + f.info.bits + " bit"
                        : sizeMiB(f.file.size)}
                    </small>
                  </div>
                  {!f.done && !f.error && (
                    <Icon label={t("waEdit") + " · " + f.file.name} run={() => expand(open ? "" : f.takeId)}>
                      {open ? <ChevronUp /> : <ChevronDown />}
                    </Icon>
                  )}
                </div>
                {!f.done && problem && <p className="wa-warn">{t(problem)}</p>}
                {!f.done && issues.length > 0 && (
                  <small className="wa-warn">{issues.map((i) => t(i)).join(" · ")}</small>
                )}
                {open && !f.done && !f.error && (
                  <div className="wa-options">
                    <Lookup
                      label={t("waRead")}
                      rows={options}
                      selected={f.readId}
                      choose={(readId) => change(f, { readId, attach: "", skip: false })}
                    />
                    {entry && (
                      <Lookup
                        key={f.readId}
                        label={t("takeNumber")}
                        rows={[{ id: "+", label: t("waNew") }, ...choices]}
                        selected={f.attach || "+"}
                        choose={(key) => change(f, { attach: key === "+" ? "" : key, skip: false })}
                      />
                    )}
                    {entry && !f.attach && (
                      <>
                        <TextField
                          fullWidth
                          value={f.actual ?? ""}
                          onChange={(actual) => change(f, { actual })}
                        >
                          <Label>{t("takeActual")}</Label>
                          <TextArea rows={2} placeholder={t("takeActualHint")} dir="auto" />
                        </TextField>
                        <TextField fullWidth value={f.note ?? ""} onChange={(note) => change(f, { note })}>
                          <Label>{t("takeNote")}</Label>
                          <TextArea rows={2} placeholder={t("notesHint")} dir="auto" />
                        </TextField>
                      </>
                    )}
                  </div>
                )}
              </article>
            )
          }}
        </Windowed>
      </div>
      <small className="wa-row">
        <FileAudio />
        {t("waPrivate")}
      </small>
    </AudioDialog>
  )
}
