import { useLayoutEffect, useState } from "react"
import { Button } from "@heroui/react"
import {
  AudioLines,
  Circle,
  CheckCircle2,
  FileDown,
  FilePlus2,
  GitCompare,
  MoreHorizontal,
  Trash2,
  TriangleAlert,
} from "lucide-react"
import { call, download } from "./api"
import { useT } from "./i18n"
import { number } from "./model"
import type { Log, Row, Session, Take } from "./recordingModel"
import { TakePlayer } from "./TakePlayer"
import { formatClock } from "./timing"
import { Icon, Menu, Popup } from "./ui"
import { concerns, slot } from "./wav"
import { Windowed } from "./Windowed"

export type AudioPlace = { readId: string; focus?: string; other?: string }

type Props = {
  monitor?: AudioPlace
  remember: (place: AudioPlace) => void
  id: string
  session: Session
  row: Row
  log: Log
  initial?: string
  select: (id: string) => void
  attach: (takeId?: string) => void
  update: (s: Session) => void
  busy: boolean
  visible: boolean
}
export function ReadAudio({
  id,
  session,
  row,
  log,
  initial,
  monitor,
  remember,
  select,
  attach,
  update,
  busy,
  visible,
}: Props) {
  const t = useT()
  const { sessionId, version } = session.summary
  const files = log.takes.flatMap((take, i) =>
    take.audio ? [{ take, i, label: t("takeNumber") + " " + number(i) }] : [],
  )
  const [focus, show] = useState(initial || monitor?.focus || log.chosen)
  const [other, compare] = useState(initial ? undefined : monitor?.other)
  const [prompt, ask] = useState<{ take: Take; op: "remove" | "original" | "clean"; version: number }>()
  const a = files.find((v) => v.take.takeId === focus) ?? files[0]
  const b = files.find((v) => v.take.takeId === (other ?? files.find((v) => v !== a)?.take.takeId) && v !== a)
  const first = a?.take.takeId
  const second = b?.take.takeId
  useLayoutEffect(() => {
    remember({ readId: row.readId, focus: first, other: other === "" ? "" : second })
  }, [remember, row.readId, first, second, other])
  const windowMs = slot(row, session.plan.fps)
  const close = () => ask(undefined)
  async function confirm() {
    if (!prompt || !prompt.take.audio) return
    if (prompt.version !== version) throw { code: "waChanged" }
    const { takeId, audio } = prompt.take
    if (prompt.op === "remove") {
      const next = await call<Session>("recordingAudioRemove", {
        id,
        sessionId,
        version,
        takeId,
        hash: audio.hash,
      })
      update(next)
    } else {
      const { base64 } = await call<{ base64: string }>("recordingAudioGet", {
        id,
        sessionId,
        takeId,
        format: prompt.op,
      })
      const name =
        row.filename.slice(0, -4) +
        (prompt.op === "original"
          ? "_T" + number(log.takes.findIndex((t) => t.takeId === prompt.take.takeId))
          : "")
      if (!(await download(name, "wav", base64))) return
    }
    close()
  }
  return (
    <div className="wa-monitor">
      {log.pickup && (
        <p className="wa-warn">
          {t("pickup")} · {log.pickup}
        </p>
      )}
      {a ? (
        <>
          {visible && !prompt && (
            <TakePlayer
              id={id}
              sessionId={sessionId}
              take={a.take}
              label={a.label}
              compare={b?.take}
              compareLabel={b?.label}
            />
          )}
          <div className="wa-row wa-subhead">
            <strong>
              {t("waAudio")} · {files.length}
            </strong>
            <span className="spacer" />
            {windowMs > 0 && (
              <small>
                {t("waMinutes")} · {formatClock(windowMs)}
              </small>
            )}
            {files.length > 1 && (
              <Menu
                label={t("waCompare")}
                select={compare}
                items={[
                  { id: "", label: t("waNone") },
                  ...files.filter((v) => v !== a).map((v) => ({ id: v.take.takeId, label: v.label })),
                ]}
              >
                <GitCompare />
                {t("waCompare")} · {b?.label ?? "—"}
              </Menu>
            )}
          </div>
        </>
      ) : (
        <div className="wa-empty">
          <AudioLines />
          <span>{t("waEmpty")}</span>
          <Button size="sm" isDisabled={busy} onPress={() => attach()}>
            <FilePlus2 />
            {t("waImport")}
          </Button>
        </div>
      )}
      <div className="wa-performances">
        <Windowed items={log.takes} size={12} label={t("takeHeading")} initialIndex={a?.i}>
          {(take, i) => {
            const { takeId, audio } = take
            const marks = audio ? concerns(audio, row, session.plan.fps) : []
            const choice = log.chosen === takeId
            const label = t("takeNumber") + " " + number(i)
            const key = take === a?.take ? "A" : take === b?.take ? "B" : ""
            return (
              <article key={takeId} data-owner={key} data-picked={choice} className="wa-row">
                <Icon
                  label={t(choice ? "takeUnselect" : "takeSelect") + " " + (i + 1)}
                  disabled={busy}
                  run={() => select(choice ? "" : takeId)}
                >
                  {choice ? <CheckCircle2 className="wa-ok" /> : <Circle />}
                </Icon>
                <div className="wa-expand">
                  <div className="wa-row">
                    <strong>{label}</strong>
                    {audio ? (
                      <small>
                        {formatClock(audio.durationMs)} · {audio.sampleRate / 1000} kHz · {audio.bits} bit
                      </small>
                    ) : (
                      <small>{t("waNoAudio")}</small>
                    )}
                    {choice && <small className="wa-ok">{t("takeSelected")}</small>}
                  </div>
                  {!!marks.length && (
                    <small className="wa-warn">
                      <TriangleAlert />
                      {marks.map((v) => t(v)).join(" · ")}
                    </small>
                  )}
                  {take.actual && <p dir="auto">{take.actual}</p>}
                  {take.note && <small dir="auto">{take.note}</small>}
                </div>
                {audio ? (
                  <>
                    <Button
                      size="sm"
                      variant={key ? "secondary" : "ghost"}
                      aria-label={t("waReviewOne") + " " + (i + 1)}
                      aria-pressed={key === "A"}
                      onPress={() => {
                        if (key === "B") compare(a.take.takeId)
                        show(takeId)
                      }}
                    >
                      <AudioLines />
                      {key}
                    </Button>
                    <Menu
                      style="wa-more"
                      placement="top end"
                      label={t("more") + " · " + label}
                      select={(k) => ask({ take, version, op: k as "clean" | "original" | "remove" })}
                      items={[
                        { id: "clean", label: t("waClean"), icon: <FileDown /> },
                        { id: "original", label: t("waOriginal"), icon: <FileDown /> },
                        {
                          id: "remove",
                          label: t("waDetach"),
                          icon: <Trash2 />,
                          danger: true,
                          disabled: busy,
                        },
                      ]}
                    >
                      <MoreHorizontal />
                    </Menu>
                  </>
                ) : (
                  <Button isDisabled={busy} size="sm" variant="tertiary" onPress={() => attach(takeId)}>
                    <FilePlus2 />
                    {t("attach")}
                  </Button>
                )}
              </article>
            )
          }}
        </Windowed>
      </div>
      {prompt && (
        <Popup
          title={t(prompt.op === "remove" ? "waDetach" : prompt.op === "clean" ? "waClean" : "waOriginal")}
          close={close}
          submit={confirm}
          danger={prompt.op === "remove"}
          button={t(prompt.op === "remove" ? "waDetach" : "export")}
        >
          <strong>
            {t("takeNumber")} {number(log.takes.findIndex((t) => t.takeId === prompt.take.takeId))} ·{" "}
            {row.filename}
          </strong>
          <p>
            {prompt.op === "remove"
              ? t("waConfirm")
              : prompt.op === "original"
                ? t("waSource")
                : t("waClean")}
          </p>
        </Popup>
      )}
    </div>
  )
}
