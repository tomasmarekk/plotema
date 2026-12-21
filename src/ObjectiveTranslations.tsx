import { useState, useMemo } from "react"
import { Button, Label, TextArea, TextField } from "@heroui/react"
import { Check, ChevronDown, Languages } from "lucide-react"
import { useT } from "./i18n"
import { Field, Picker, Menu, Popup } from "./ui"
import { useWorldRecords } from "./WorldLinks"
import { Windowed } from "./Windowed"
import { runtimeLocales, validRuntimeLocale } from "./runtimeText"
import { objectiveText, translateObjective } from "./objectiveModel"
import type { Objective, Status } from "./model"

type Props = { objective: Objective; stageId?: string; locale: string; close: () => void }
const encoder = new TextEncoder()
export function ObjectiveTranslations({ objective: o, stageId, locale, close }: Props) {
  const t = useT(),
    { project, change, paged } = useWorldRecords()
  const tags = useMemo(() => runtimeLocales(project, paged?.locales), [project, paged?.locales])
  const [language, set] = useState(locale || tags[0] || "")
  const [selected, pick] = useState(stageId)
  const [alert, warn] = useState(false)
  const tag = language.trim()
  const valid = validRuntimeLocale(tag)
  const rows = [o, ...o.stages]
  const item = rows.find((x) => x.id === selected) ?? o
  const id = "text" in item ? item.id : undefined
  const { source, translation } = objectiveText(item, tag)
  const limited = !translation && Object.keys(item.translations ?? {}).length >= 128
  const approved = valid
    ? rows.filter((x) => objectiveText(x, tag).translation?.status === "final").length
    : 0
  function update(text: string, status: Status) {
    if (!valid || limited) return
    if (encoder.encode(text).length > 65536) {
      warn(true)
      return
    }
    warn(false)
    change(
      translateObjective(project, o.id, id, tag, text, status),
      JSON.stringify(["objectives", o.id, id, tag, status]),
    )
  }
  return (
    <Popup title={t("objLocalize")} close={close} wide>
      <div className="obj-locale">
        <Field
          label={t("rsLocale")}
          value={language}
          change={(v) => {
            warn(false)
            set(v)
          }}
          hint="fr-FR, es, ja"
        />
        {tags.length > 0 && (
          <Menu
            label={t("language")}
            items={tags.map((id) => ({ id, label: id }))}
            select={(v) => {
              warn(false)
              set(v)
            }}
          >
            <Languages />
            <ChevronDown />
          </Menu>
        )}
      </div>
      {tag && !valid && <p role="alert">{t("rsInvalid")}</p>}
      {valid && (
        <div className="row spread">
          <small>
            {t("rtApproved")} · {approved} / {rows.length}
          </small>
          <small>{o.published ? t("objPublic") : t("objPrivate")}</small>
        </div>
      )}
      <div className="obj-local-items">
        <Windowed items={rows} initialIndex={rows.indexOf(item)} size={12} label={t("objStages")}>
          {(x, i) => {
            const copy = valid ? objectiveText(x, tag).translation : undefined
            return (
              <Button
                key={x.id}
                variant={item === x ? "secondary" : "ghost"}
                size="sm"
                onPress={() => {
                  warn(false)
                  pick(x.id)
                }}
                aria-pressed={x === item}
              >
                <small>{i || t("objTitle")}</small>
                <span className="ellipsis">{x.title}</span>
                {copy?.status === "final" ? (
                  <Check aria-label={t("rtApproved")} />
                ) : (
                  valid && <small>{t(copy?.status ?? "rtMissing")}</small>
                )}
              </Button>
            )
          }}
        </Windowed>
      </div>
      <div className="obj-original">
        <small>
          {t("objSource")} · {item.title}
        </small>
        <p dir="auto">{source || "—"}</p>
      </div>
      {valid && !limited && (
        <>
          <TextField
            fullWidth
            value={translation?.text ?? ""}
            onChange={(v) =>
              update(v, translation?.status === "final" ? "review" : (translation?.status ?? "draft"))
            }
          >
            <Label>{t("objTranslation")}</Label>
            <TextArea dir="auto" rows={3} />
          </TextField>
          {alert && <p role="alert">{t("objLogLimit")}</p>}
          {!!translation?.text.trim() && (
            <Picker
              label={t("objStatus")}
              value={translation.status}
              change={(v) => update(translation.text, v as Status)}
              options={{ draft: t("draft"), review: t("review"), final: t("final") }}
            />
          )}
        </>
      )}
      {valid && limited && <p role="alert">{t("worldLimit")}</p>}
      <div className="row">
        <span className="spacer" />
        <Button size="sm" onPress={close}>
          {t("close")}
        </Button>
      </div>
    </Popup>
  )
}
