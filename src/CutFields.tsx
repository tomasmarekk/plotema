import { Checkbox, Label } from "@heroui/react"
import { useT } from "./i18n"
import { Field } from "./ui"
import { validDetails, type CutDetails } from "./cutModel"
import "./cut-form.css"

export function Toggle({
  label,
  checked,
  set,
}: {
  label: string
  checked: boolean
  set: (b: boolean) => void
}) {
  return (
    <Checkbox isSelected={checked} onChange={set} className="cut-toggle">
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        <Label>{label}</Label>
      </Checkbox.Content>
    </Checkbox>
  )
}

export function CutFields({
  named,
  value,
  set,
}: {
  named: boolean
  value: CutDetails
  set: (v: CutDetails) => void
}) {
  const t = useT()
  return (
    <>
      <Field
        label={t("title")}
        required
        focus
        value={value.title}
        change={(title) => set({ ...value, title })}
      />
      <Field
        label={t("cutReason")}
        multi
        hint={t("cutWhy")}
        value={value.note}
        change={(note) => set({ ...value, note })}
      />
      {!validDetails(value) && <p role="alert">{t("cutLimit")}</p>}
      <div className="cut-policy">
        {named && (
          <Toggle label={t("cutShared")} checked={value.shared} set={(shared) => set({ ...value, shared })} />
        )}
        <p>{t(named ? "cutPrivacy" : "cutLocal")}</p>
      </div>
    </>
  )
}
