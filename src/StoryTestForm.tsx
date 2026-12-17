import { useState } from "react"
import { call, type Failure } from "./api"
import { useT } from "./i18n"
import { number } from "./model"
import { level } from "./characterArc"
import { Popup, Field } from "./ui"
import { Windowed } from "./Windowed"
import {
  turnResults,
  turnName,
  versionOf,
  type RunResult,
  type TestRoute,
  type TurnIndex,
  type StoryTest,
} from "./storyTests"

export type Selection = { task: "qaEdit" | "qaUpdate" | "qaDelete"; test: StoryTest }
export type TestAction = Selection | { task: "qaCapture"; route: TestRoute }

export function TestForm({
  action,
  index,
  result,
  reference,
  close,
  changed,
  denied,
  paged = false,
}: {
  action: TestAction
  index: TurnIndex
  denied?: () => void
  paged?: boolean
  result?: RunResult
  reference: { id: string; revision: number }
  close: () => void
  changed: (value: StoryTest | null) => void
}) {
  const { task } = action
  const test = task === "qaCapture" ? undefined : action.test
  const t = useT(),
    [name, title] = useState(test?.name ?? ""),
    [notes, describe] = useState(test?.notes ?? "")
  const remove = task === "qaDelete"
  const badName = !name.trim() || [...name.trim()].length > 120 || /\p{Cc}/u.test(name)
  const badNotes = [...notes].length > 2000 || /\p{Cc}/u.test(notes.replace(/[\n\r\t]/g, ""))
  const invalid = badName || badNotes
  const changes =
    test && task === "qaUpdate"
      ? turnResults(test, result).filter((v) => v.reading && (test.turn || v.status === "qaFailed"))
      : []
  return (
    <Popup
      title={t(task)}
      close={close}
      button={t(task === "qaEdit" ? "save" : task === "qaCapture" ? "qaSave" : task)}
      danger={remove}
      disabled={invalid}
      submit={async () => {
        const fields = { name: name.trim(), notes }
        try {
          if (action.task === "qaCapture") {
            changed(await call<StoryTest>("storyTestSave", { ...reference, ...fields, route: action.route }))
            return
          }
          const payload = { ...reference, ...versionOf(action.test) }
          const value = remove
            ? await call<null>("storyTestDelete", payload)
            : await call<StoryTest>("storyTestUpdate", {
                ...payload,
                ...fields,
                recapture: task === "qaUpdate",
              })
          changed(value)
        } catch (error) {
          if (denied && (error as Failure)?.code === "forbidden") denied()
          else throw error
        }
      }}
    >
      {!test || task === "qaEdit" ? (
        <>
          {action.task === "qaCapture" && (
            <p>
              {t("qaCaptureHint")} {t("qaSteps")} {action.route.path.length}
            </p>
          )}
          <Field label={t("qaName")} required focus value={name} change={title} />
          <small>{[...name.trim()].length} / 120</small>
          {name && badName && <p role="alert">{t("qaNameHint")}</p>}
          <Field label={t("qaNotes")} multi value={notes} change={describe} />
          <small>{[...notes].length} / 2000</small>
          {badNotes && <p role="alert">{t("qaNotesHint")}</p>}
          <p>{t("qaShared")}</p>
        </>
      ) : (
        <>
          <b dir="auto">{test.name}</b>
          {task === "qaUpdate" && (
            <div>
              {test.sourceRevision ? t("qsOrigin") : t("revision")} {test.sourceRevision ?? test.revision}
              {" → "}
              {t("revision")} {reference.revision}
            </div>
          )}
          {!!changes.length && (
            <div className="qt-replacements">
              <Windowed items={changes} size={4} label={t("relTurns")}>
                {({ turn, reading }) => (
                  <div className="qt-replace" key={turn.step + ":" + turn.arcId}>
                    <strong>
                      {t("qaStep")} {paged ? number(turn.step) : turn.step} · {turnName(turn, index)}
                    </strong>
                    <div>
                      {t("caArrival")}　{level(turn.arrival)} → {level(reading!.arrival)}
                    </div>
                    <div>
                      {t("caAfter")}　{level(turn.after)} → {level(reading!.after)}
                    </div>
                  </div>
                )}
              </Windowed>
            </div>
          )}
          <p>{t(remove ? "qaRemove" : "qaReplace")}</p>
        </>
      )}
    </Popup>
  )
}
