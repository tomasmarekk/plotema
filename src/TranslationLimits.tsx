import { useState } from "react"
import { Input, Label, TextField } from "@heroui/react"
import { useT } from "./i18n"
import type { Limits } from "./localization"
import "./translation-limits.css"

const labels = {
  maxDialogue: "locLimitDialogue",
  maxChoice: "locLimitChoice",
  maxReadingSpeed: "locLimitSpeed",
} as const
const keys = Object.keys(labels) as (keyof Limits)[]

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
