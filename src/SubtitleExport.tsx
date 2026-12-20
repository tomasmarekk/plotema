import { useMemo, useState } from "react"
import { Checkbox, Label } from "@heroui/react"
import { call, download } from "./api"
import { useT } from "./i18n"
import type { Project, Scene } from "./model"
import { Picker, Popup } from "./ui"
import { subtitleLocales, subtitleStats, timingSource } from "./timing"

type Props = {
  project: Project
  scenes: Scene[]
  locale?: string
  close: () => void
}

export function SubtitleExport({ project, scenes, locale = "", close }: Props) {
  const t = useT()
  const [language, setLanguage] = useState(locale)
  const [format, setFormat] = useState<"vtt" | "srt">("vtt")
  const [speakers, toggle] = useState(false)
  const languages = useMemo(() => subtitleLocales(scenes), [scenes])
  const { spoken, missing, unapproved, estimated } = useMemo(
    () => subtitleStats(scenes, language),
    [scenes, language],
  )
  async function save() {
    const data = await call<string>("subtitles", {
      project: timingSource(project, scenes, language),
      sceneIds: scenes.map((s) => s.id),
      locale: language,
      format,
      speakers,
    })
    const name =
      project.title.slice(0, 55) +
      " - " +
      (scenes.length === 1 ? scenes[0].title.slice(0, 35) : scenes.length + " " + t("scenes")) +
      (language ? " - " + language : "")
    if (await download(name, format, data)) close()
  }
  return (
    <Popup
      title={t("tmSubtitles")}
      close={close}
      submit={save}
      disabled={!spoken || !!missing}
      button={t("export")}
    >
      <div>
        <strong>
          {t("scenes")} {scenes.length} · {t("lines")} {spoken}
        </strong>
        <p>
          <small>{t("tmDialogue")}</small>
        </p>
      </div>
      <Picker
        label={t("format")}
        value={format}
        change={(v) => setFormat(v as "vtt" | "srt")}
        options={{ vtt: "WebVTT (.vtt)", srt: "SubRip (.srt)" }}
      />
      <Picker
        label={t("tmSubtitleTrack")}
        value={language || "+"}
        change={(v) => setLanguage(v === "+" ? "" : v)}
        options={{ "+": t("tmSource"), ...Object.fromEntries(languages.map((l) => [l, l])) }}
      />
      <Checkbox isSelected={speakers} onChange={toggle}>
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>{t("tmSpeakers")}</Label>
        </Checkbox.Content>
      </Checkbox>
      {!spoken ? (
        <p role="alert">{t("tmNone")}</p>
      ) : missing ? (
        <p className="danger" role="alert">
          {missing} · {t("tmIncomplete")}
        </p>
      ) : (
        <>
          {!!unapproved && (
            <small>
              {unapproved} · {t("tmReview")}
            </small>
          )}
          {!!estimated && <small>{t("tmEstimatedHint")}</small>}
        </>
      )}
    </Popup>
  )
}
