import { useMemo, useState, type ReactNode } from "react"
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

type Options = { format: "vtt" | "srt"; speakers: boolean; locale: string }
type FormProps = {
  title: string
  locale?: string
  close: () => void
  save: (options: Options) => Promise<string>
  children?: ReactNode
  selection?: {
    count: number
    name?: string
    languages: string[]
    stats: (locale: string) => ReturnType<typeof subtitleStats>
  }
}

export function SubtitleExport({ project, scenes, locale, close }: Props) {
  const selection = useMemo(
    () => ({
      count: scenes.length,
      name: scenes.length === 1 ? scenes[0].title : undefined,
      languages: subtitleLocales(scenes),
      stats: (language: string) => subtitleStats(scenes, language),
    }),
    [scenes],
  )
  return (
    <SubtitleForm
      title={project.title}
      locale={locale}
      selection={selection}
      close={close}
      save={(options) =>
        call<string>("subtitles", {
          project: timingSource(project, scenes, options.locale),
          sceneIds: scenes.map((s) => s.id),
          ...options,
        })
      }
    />
  )
}

export function SubtitleForm({ title, selection, locale = "", close, save, children }: FormProps) {
  const t = useT()
  const [chosen, setLanguage] = useState(locale)
  const [format, setFormat] = useState<"vtt" | "srt">("vtt")
  const [speakers, toggle] = useState(false)
  const languages = selection?.languages ?? []
  // Never silently switch a translated export back to the original script
  // when the new range contains no translations for the selected language.
  const language = languages.find((tag) => tag.toLowerCase() === chosen.toLowerCase()) ?? chosen
  const stats = useMemo(() => selection?.stats(language), [selection, language])
  const { spoken, missing, unapproved, estimated } = stats ?? {}
  async function submit() {
    if (!selection || !spoken || missing) return
    const data = await save({ locale: language, format, speakers })
    const name =
      title.slice(0, 55) +
      " - " +
      (selection.name?.slice(0, 35) ?? selection.count + " " + t("scenes")) +
      (language ? " - " + language : "")
    if (await download(name, format, data)) close()
  }
  return (
    <Popup
      title={t("tmSubtitles")}
      close={close}
      submit={submit}
      disabled={!spoken || !!missing}
      button={t("export")}
    >
      {children}
      {selection && (
        <>
          <div className="subtitle-summary" aria-live="polite">
            <strong>
              {t("scenes")} {selection.count} · {t("lines")} {spoken}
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
            options={{
              "+": t("tmSource"),
              ...Object.fromEntries(languages.map((l) => [l, l])),
              ...(language && { [language]: language }),
            }}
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
        </>
      )}
    </Popup>
  )
}
