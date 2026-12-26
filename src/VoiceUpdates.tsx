import { useMemo, useState } from "react"
import { Checkbox, Label } from "@heroui/react"
import { ArrowRight } from "lucide-react"
import { sceneLabel } from "./model"
import type { Failure } from "./api"
import { useGridLabels, useT } from "./i18n"
import { voiceUpdates, type RecordingIndex, type Session } from "./recordingModel"
import { Popup } from "./ui"
import { Windowed } from "./Windowed"

export type ApplyRecording = (
  sessionId: string,
  version: number,
  revision: number,
  lineIds: string[],
) => Promise<unknown>

type Props = {
  session: Session
  index: RecordingIndex
  apply: ApplyRecording
  close: () => void
}

export function VoiceUpdates({ session, index, apply, close }: Props) {
  const t = useT()
  const g = useGridLabels()
  const rows = useMemo(() => voiceUpdates(session, index), [session, index])
  const available = rows.filter((row) => !row.needsLink)
  const all = () => new Set(available.map(({ line }) => line.id))
  const [picked, select] = useState(all)
  const [busy, wait] = useState(false)
  const [stale, invalidate] = useState(false)
  const { sessionId, version } = session.summary
  return (
    <Popup
      wide
      title={t("recApply")}
      button={t("recApplyButton")}
      close={close}
      disabled={stale || !picked.size || !rows.length}
      submit={async () => {
        wait(true)
        try {
          await apply(sessionId, version, session.currentRevision, [...picked])
          close()
        } catch (error) {
          const code = (error as Failure)?.code
          if (code !== "conflict" && code !== "recConflict") throw error
          invalidate(true)
          throw { code: "recApplyConflict" }
        } finally {
          wait(false)
        }
      }}
    >
      <strong>{t("language")} · {session.plan.locale || t("locOriginal")}</strong>
      <p>{t(session.plan.locale ? "recTranslationHint" : "recApplyHint")}</p>
      {rows.length ? (
        <div className="rec-updates" inert={busy || stale}>
          <div className="row spread">
            <Checkbox
              isDisabled={!available.length}
              isSelected={available.length > 0 && picked.size === available.length}
              isIndeterminate={picked.size > 0 && picked.size < available.length}
              onChange={(v) => select(v ? all() : new Set())}
            >
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Label>{g("selectAll")}</Label>
              </Checkbox.Content>
            </Checkbox>
            <small aria-live="polite">
              {picked.size} / {rows.length}
            </small>
          </div>
          <Windowed label={t("recApply")} items={rows} size={12}>
            {({ line, text, before, after, needsLink }) => (
              <Checkbox
                key={line.id}
                isDisabled={needsLink}
                aria-label={text}
                isSelected={picked.has(line.id)}
                onChange={(v) => {
                  const next = new Set(picked)
                  if (v) next.add(line.id)
                  else next.delete(line.id)
                  select(next)
                }}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label className="rec-update">
                    <span className="row wrap">
                      <small className="ellipsis">
                        {t("scene")} {sceneLabel(line.scene, line.sceneIndex)} · {line.scene.title}
                      </small>
                      <span className="spacer" />
                      <small>{t(before)}</small>
                      <ArrowRight size={13} />
                      <strong data-voice={after}>{t(after)}</strong>
                    </span>
                    <span dir="auto">{text}</span>
                    {needsLink && <small>{t("recLinkFirst")}</small>}
                  </Label>
                </Checkbox.Content>
              </Checkbox>
            )}
          </Windowed>
        </div>
      ) : (
        <p>{t("recApplyEmpty")}</p>
      )}
    </Popup>
  )
}
