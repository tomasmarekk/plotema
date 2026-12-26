import { useContext, useId, useMemo, useState, type ComponentProps } from "react"
import { Input, Label, TextArea, TextField } from "@heroui/react"
import { CircleCheck, TriangleAlert } from "lucide-react"
import { Language, useT } from "./i18n"
import { TranslationVoice } from "./TranslationVoice"
import { previewLimits, translationVoice, type LimitIssue, type Limits, type TranslationDraft } from "./localization"
import type { RuntimeRow } from "./runtimeText"
import "./translation-limits.css"

const labels = {
  maxDialogue: "locLimitDialogue",
  maxChoice: "locLimitChoice",
  maxReadingSpeed: "locLimitSpeed",
} as const
const keys = Object.keys(labels) as (keyof Limits)[]

export function LimitMeasure({ issue, choice, approximate }: {
  issue: LimitIssue
  choice?: boolean
  approximate?: boolean
}) {
  const t = useT()
  const locale = useContext(Language)
  const over = issue.actual > issue.limit
  const label = issue.code === "speed"
    ? over ? "locFast" : "locLimitSpeed"
    : over ? "locLong" : choice ? "locLimitChoice" : "locLimitDialogue"
  return (
    <span>
      {t(label)}{" "}
      <bdi>· {approximate && "≈"}{issue.actual.toLocaleString(locale)} / {issue.limit.toLocaleString(locale)}</bdi>
    </span>
  )
}

// Only the edited row needs to recount its graphemes on each keystroke.
export function TranslationInput({ row, draft, value, limits, ...props }: ComponentProps<typeof TextArea> & {
  row: RuntimeRow
  draft?: TranslationDraft
  value: string
  limits?: Limits
}) {
  const id = useId()
  const voiceId = useId()
  const { entry } = row
  const voice = props.readOnly ? undefined : translationVoice(row, draft)
  const measurements = useMemo(
    () => limits ? previewLimits(entry, value, limits) : [],
    [entry, value, limits],
  )
  const approximate = typeof Intl.Segmenter !== "function" && /[^\x00-\x7f]/.test(value)
  const description = [voice && voiceId, measurements.length && id].filter(Boolean).join(" ")
  return (
    <>
      <TextArea {...props} value={value} aria-describedby={description || undefined} />
      <TranslationVoice id={voiceId} state={voice} />
      {measurements.length > 0 && (
        <div id={id} className="pg-limit-preview">
          {measurements.map((issue) => {
            const over = issue.actual > issue.limit
            const Icon = over ? TriangleAlert : CircleCheck
            return (
              <small key={issue.code} data-over={over}>
                <Icon size={13} aria-hidden="true" />
                <LimitMeasure issue={issue} choice={"label" in entry} approximate={approximate} />
              </small>
            )
          })}
        </div>
      )}
    </>
  )
}

export function useTranslationLimits(initial?: Limits) {
  const [fields, set] = useState({
    maxDialogue: initial?.maxDialogue?.toString() ?? "",
    maxChoice: initial?.maxChoice?.toString() ?? "",
    maxReadingSpeed: initial?.maxReadingSpeed?.toString() ?? "",
  })
  const values: Limits = {}
  const errors = new Set<keyof Limits>()
  for (const key of keys) {
    const value = fields[key]
    if (!value) continue
    if (!/^[1-9]\d*$/.test(value) || Number(value) > (key === "maxReadingSpeed" ? 100 : 65536))
      errors.add(key)
    else values[key] = Number(value)
  }
  return {
    fields, set, values, errors,
    invalid: errors.size > 0,
    empty: !keys.some((key) => fields[key]),
    clear: () => set({ maxDialogue: "", maxChoice: "", maxReadingSpeed: "" }),
  }
}

export function TranslationLimitFields({ draft, required }: {
  draft: ReturnType<typeof useTranslationLimits>
  required?: boolean
}) {
  const t = useT()
  return (
    <>
      <div className="lz-limits">
        {keys.map((key) => (
          <TextField
            key={key}
            fullWidth
            inputMode="numeric"
            autoComplete="off"
            isInvalid={draft.errors.has(key)}
            value={draft.fields[key]}
            onChange={(value) => draft.set({ ...draft.fields, [key]: value })}
          >
            <Label>{t(labels[key])}</Label>
            <Input maxLength={240} />
          </TextField>
        ))}
      </div>
      <small>
        {required && t("locLimitRequired") + " "}
        {t("locLimitHint")} {t("locTextLimit")}
      </small>
      {draft.invalid && <p role="alert">{t("locMax")}</p>}
    </>
  )
}
