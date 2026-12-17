import { useLayoutEffect, useState } from "react"
import { Button, Input, Label, TextField } from "@heroui/react"
import { Plus, X } from "lucide-react"
import { useT } from "./i18n"
import { type Variable, number, uid } from "./model"
import { VariableValue } from "./RuleEditor"
import { type Usage, types, variableLimit, variableProblem, valueLimit } from "./stateModel"
import { Field, Icon, Picker, Popup } from "./ui"
import "./variables.css"

const fresh = (id: string, name: string, description: string, kind: Variable["kind"]): Variable => {
  const base = { id, name, description, kind, initial: 0 }
  if (kind === "number") return { ...base, min: 0, max: 100 }
  if (kind === "enum") return { ...base, options: ["", ""] }
  return base
}
function IntegerField({
  label,
  value,
  update,
}: {
  label: string
  value: number
  update: (n: number) => void
}) {
  const [text, set] = useState(String(value))
  return (
    <TextField
      fullWidth
      value={text}
      onChange={(s) => {
        set(s)
        update(/^-?\d+$/.test(s) ? Number(s) : NaN)
      }}
      isInvalid={!Number.isInteger(value) || Math.abs(value) > valueLimit}
    >
      <Label>{label}</Label>
      <Input inputMode="numeric" maxLength={9} />
    </TextField>
  )
}
export function VariableDialog({
  variables = [],
  refs = [],
  onDraft,
  original,
  copy,
  close,
  save,
}: {
  variables?: Variable[]
  refs?: Pick<Usage, "tests" | "effects">[]
  onDraft?: (value: Variable | undefined) => void
  original?: Variable
  copy?: Variable
  close: () => void
  save: (v: Variable) => void
}) {
  const t = useT()
  const [initial] = useState<Variable>(
    () =>
      original ??
      (copy
        ? { ...copy, id: uid(), name: copy.name + " – " + t("copyTitle") }
        : fresh(uid(), "", "", "number")),
  )
  const [draft, set] = useState(initial)
  const patch = (p: Partial<Variable>) => set({ ...draft, ...p })
  useLayoutEffect(() => {
    if (onDraft) onDraft(JSON.stringify(draft) === JSON.stringify(initial) ? undefined : draft)
  }, [draft, initial, onDraft])
  const problem = variableProblem(variables, draft, refs)
  const responseCount = refs.filter((ref) => "variant" in ref).length
  const options = draft.options ?? []
  const canChoose = draft.kind !== "enum" || options.every((s) => s.trim())
  const disabled = !!problem || !canChoose
  const editing = !!original
  const atLimit = !editing && variables.length >= variableLimit
  if (atLimit)
    return (
      <Popup title={t("newVariable")} close={close}>
        {t("varLimit")}
      </Popup>
    )
  return (
    <Popup
      title={t(editing ? "varEdit" : "newVariable")}
      close={close}
      button={t(editing ? "save" : "create")}
      disabled={disabled}
      submit={() => {
        if (!disabled) save(draft)
      }}
    >
      <Field label={t("name")} required focus value={draft.name} change={(name) => patch({ name })} />
      <div className="var-pair">
        {refs.length ? (
          <div className="var-type-readonly">
            <Label>{t("type")}</Label>
            <span>{t(types[draft.kind])}</span>
          </div>
        ) : (
          <Picker
            label={t("type")}
            value={draft.kind}
            options={{ number: t("varNumber"), switch: t("varSwitch"), enum: t("varEnum") }}
            change={(v) => {
              if (v !== draft.kind) set(fresh(draft.id, draft.name, draft.description, v as Variable["kind"]))
            }}
          />
        )}
        {draft.kind !== "enum" && (
          <div className="var-default">
            <Label>{t("initialValue")}</Label>
            <VariableValue
              key={draft.kind}
              variable={draft}
              label={t("initialValue")}
              value={draft.initial}
              change={(initial) => patch({ initial })}
            />
          </div>
        )}
      </div>
      {draft.kind === "number" && (
        <div className="var-pair">
          <IntegerField label={t("varMinimum")} value={draft.min!} update={(min) => patch({ min })} />
          <IntegerField label={t("varMaximum")} value={draft.max!} update={(max) => patch({ max })} />
        </div>
      )}
      {draft.kind === "enum" && (
        <>
          <div className="var-enum">
            <div className="row spread">
              <Label>{t("varOptions")}</Label>
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={options.length >= 64}
                onPress={() => patch({ options: [...options, ""] })}
              >
                <Plus />
                {t("add")}
              </Button>
            </div>
            {options.map((option, i) => (
              <div className="row" key={i}>
                <span>{number(i)}</span>
                <Input
                  aria-label={t("varOption") + " " + (i + 1)}
                  value={option}
                  maxLength={240}
                  onChange={(e) => patch({ options: options.map((s, k) => (k === i ? e.target.value : s)) })}
                />
                <Icon
                  label={t("delete") + " · " + t("varOption") + " " + (i + 1)}
                  disabled={options.length <= 2 || (!!refs.length && i !== options.length - 1)}
                  run={() =>
                    patch({
                      options: options.filter((_, k) => k !== i),
                      initial:
                        draft.initial === i ? 0 : draft.initial > i ? draft.initial - 1 : draft.initial,
                    })
                  }
                >
                  <X />
                </Icon>
              </div>
            ))}
          </div>
          {canChoose && (
            <div className="var-default">
              <Label>{t("initialValue")}</Label>
              <VariableValue
                variable={draft}
                label={t("initialValue")}
                value={draft.initial}
                change={(initial) => patch({ initial })}
              />
            </div>
          )}
        </>
      )}
      {problem && draft.name.trim() && canChoose && <small role="alert">{t(problem)}</small>}
      <Field
        label={t("description")}
        multi
        value={draft.description}
        change={(description) => patch({ description })}
      />
      {!!refs.length && (
        <small>
          {t("varUsage")}
          {refs.length > responseCount &&
            " · " + (refs.length - responseCount) + " " + t("choices").toLocaleLowerCase()}
          {responseCount > 0 && " · " + responseCount + " " + t("rsVariants").toLocaleLowerCase()}
        </small>
      )}
    </Popup>
  )
}
