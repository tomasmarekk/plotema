import { useState } from "react"
import {
  Button,
  Checkbox,
  ColorSwatchPicker,
  Disclosure,
  Input,
  Label,
  Modal,
  TextField,
} from "@heroui/react"
import { ArrowLeft, ArrowRight, BookOpen, FilePlus2, LockKeyhole, ShieldCheck } from "lucide-react"
import type { Failure } from "./api"
import {
  colorKey,
  editionColors,
  type EditionColor,
  type EditionDraft,
  type EditionSummary,
} from "./editions"
import { failure, useT, type Translate } from "./i18n"
import type { Project } from "./model"
import { titleFields, titleKeys } from "./screenplaySetup"
import { Icon, Picker, Popup } from "./ui"
import "./editionSetup.css"

export type EditionCover = Pick<Project, "id" | "revision" | "title" | "titlePage">

type Props = {
  project: EditionCover
  latest?: EditionSummary
  initial?: EditionDraft
  back: () => void
  preview: (draft: EditionDraft) => Promise<void>
}
const colors = Object.keys(editionColors) as EditionColor[]

function today() {
  const d = new Date()
  const pad = (v: number) => String(v).padStart(2, "0")
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-")
}

function calendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false
  const stamp = Date.parse(value + "T00:00:00Z")
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value
}

function suggestedName(color: EditionColor, t: Translate) {
  return t(colorKey(color)) + " · " + t("draft")
}

function defaults(latest: EditionSummary | undefined, t: Translate): EditionDraft {
  const color = latest ? colors[(colors.indexOf(latest.color) + 1) % colors.length] : "white"
  return {
    base: latest?.seq ?? null,
    color,
    name: suggestedName(color, t),
    date: today(),
    paper: latest?.paper ?? "letter",
    includeTitle: latest?.includeTitle ?? true,
    showNumbers: latest?.showNumbers ?? true,
  }
}

function Cover({ project }: { project: EditionCover }) {
  const t = useT()
  return (
    <Disclosure className="edition-form-cover">
      <Disclosure.Heading>
        <Disclosure.Trigger>
          <Disclosure.Indicator />
          {t("spTitleMeta")}
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Disclosure.Content>
        <Disclosure.Body>
          <dl>
            <div>
              <dt>{t("edTitle")}</dt>
              <dd dir="auto">{project.title}</dd>
            </div>
            {titleFields.map((key) => {
              if (key === "contact" || !project.titlePage?.[key]) return null
              return (
                <div key={key}>
                  <dt>{t(titleKeys[key])}</dt>
                  <dd dir="auto">{project.titlePage[key]}</dd>
                </div>
              )
            })}
          </dl>
        </Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  )
}

export function EditionSetup({ project, latest, initial, back, preview }: Props) {
  const t = useT()
  const [origin] = useState(() => ({ project, latest, settings: initial ?? defaults(latest, t) }))
  const [draft, setDraft] = useState(origin.settings)
  const [discard, setDiscard] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<unknown>()
  const prior = origin.latest
  const stale =
    (problem as Failure)?.code === "conflict" ||
    project.id !== origin.project.id ||
    project.revision !== origin.project.revision ||
    latest?.seq !== prior?.seq ||
    (origin.settings.base !== null && origin.settings.base !== prior?.seq)
  const dirty = (Object.keys(origin.settings) as (keyof EditionDraft)[]).some(
    (k) => origin.settings[k] !== draft[k],
  )
  const name = draft.name.trim()
  const length = [...name].length
  const badName = !length || length > 48 || /\p{Cc}/u.test(draft.name)
  const badDate = !calendarDate(draft.date)
  const invalid = stale || badName || badDate
  // Keep the new sequence settings while switching modes. A revision always takes its layout from the archive.
  const locked = draft.base !== null && !!prior
  const { paper, showNumbers, includeTitle } = locked ? prior : draft
  const sheet = { letter: t("spLetter"), a4: "A4" }
  function change(patch: Partial<EditionDraft>) {
    if (!stale) setProblem(undefined)
    if (patch.color && draft.name === suggestedName(draft.color, t))
      patch.name = suggestedName(patch.color, t)
    setDraft({ ...draft, ...patch })
  }
  function leave() {
    if (!busy && !discard) dirty ? setDiscard(true) : back()
  }
  async function review() {
    if (busy || invalid) return
    setProblem(undefined)
    setBusy(true)
    try {
      await preview({ ...draft, name, paper, showNumbers, includeTitle })
    } catch (e) {
      setProblem(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || discard}
      onOpenChange={(v) => {
        if (!v) leave()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="edition-form" aria-label={t("edNew")} aria-busy={busy}>
          <div className="edition-form-header">
            <Icon label={t("back")} run={leave} disabled={busy}>
              <ArrowLeft />
            </Icon>
            <Modal.Heading>{t("edNew")}</Modal.Heading>
            <span className="ellipsis" dir="auto" title={origin.project.title}>
              {origin.project.title}
            </span>
            <span>
              {t("edSaved")} #{origin.project.revision}
            </span>
          </div>
          <div className="edition-form-body" inert={busy}>
            {prior ? (
              <div className="edition-form-modes">
                <div role="group" aria-label={t("edLabels")}>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-pressed={locked}
                    onPress={() => change({ base: prior.seq })}
                  >
                    <LockKeyhole />
                    {t("edContinue")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-pressed={!locked}
                    onPress={() => change({ base: null })}
                  >
                    <FilePlus2 />
                    {t("edFresh")}
                  </Button>
                </div>
                <div className="edition-form-baseline">
                  <span>{t(locked ? "edLocked" : "edPrevious")}</span>
                  <strong>
                    <span style={{ backgroundColor: editionColors[prior.color] }} />
                    <span>#{prior.seq} ·</span>
                    <bdi>{prior.name}</bdi>
                  </strong>
                </div>
                <p>{t(locked ? "edLockHint" : "edResetHint")}</p>
              </div>
            ) : (
              <p className="edition-form-intro">
                <BookOpen size={16} />
                {t("edAllHelp")}
              </p>
            )}
            <div className="edition-form-fields">
              <TextField
                fullWidth
                autoComplete="off"
                value={draft.name}
                onChange={(name) => change({ name })}
                isInvalid={badName}
              >
                <div className="edition-form-counter">
                  <Label>{t("edName")}</Label>
                  <span>{length} / 48</span>
                </div>
                <Input dir="auto" />
                {badName && <span role="alert">{t("edInvalidName")}</span>}
              </TextField>
              <TextField
                fullWidth
                autoComplete="off"
                value={draft.date}
                onChange={(date) => change({ date })}
                isInvalid={badDate}
              >
                <Label>{t("edDate")}</Label>
                <Input placeholder="YYYY-MM-DD" dir="ltr" />
                {badDate && <span role="alert">{t("edInvalidDate")}</span>}
              </TextField>
            </div>
            <div className="edition-form-colors">
              <strong>{t("color")}</strong>
              <ColorSwatchPicker
                aria-label={t("color")}
                value={editionColors[draft.color]}
                onChange={(v) => {
                  const hex = v.toString("hex").toUpperCase()
                  const color = colors.find((c) => editionColors[c] === hex)
                  if (color) change({ color })
                }}
              >
                {colors.map((c) => (
                  <ColorSwatchPicker.Item color={editionColors[c]} key={c} aria-label={t(colorKey(c))}>
                    <span className="edition-form-dot">
                      <ColorSwatchPicker.Swatch aria-hidden />
                      <ColorSwatchPicker.Indicator />
                    </span>
                    <span>{t(colorKey(c))}</span>
                  </ColorSwatchPicker.Item>
                ))}
              </ColorSwatchPicker>
            </div>
            <div className="edition-form-layout">
              {locked ? (
                <div className="edition-form-paper">
                  <span>{t("spPaper")}</span>
                  <strong>
                    <LockKeyhole size={13} />
                    {sheet[paper]}
                  </strong>
                </div>
              ) : (
                <Picker
                  label={t("spPaper")}
                  options={sheet}
                  value={paper}
                  change={(value) => change({ paper: value as EditionDraft["paper"] })}
                />
              )}
              {(["includeTitle", "showNumbers"] as const).map((key) => (
                <Checkbox
                  key={key}
                  isSelected={key === "includeTitle" ? includeTitle : showNumbers}
                  isDisabled={locked}
                  onChange={(value) => change({ [key]: value })}
                >
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Label>{t(key === "includeTitle" ? "spIncludeTitle" : "spShowNumbers")}</Label>
                  </Checkbox.Content>
                </Checkbox>
              ))}
            </div>
            <div className="edition-form-privacy">
              {includeTitle && <Cover project={origin.project} />}
              <p>
                <ShieldCheck size={14} />
                {t("edContact")}
              </p>
            </div>
          </div>
          <div className="edition-form-footer">
            {stale || problem !== undefined ? (
              <span role="alert">{stale ? t("edOutdated") : failure(t, problem)}</span>
            ) : (
              <p>{t("edPreviewHint")}</p>
            )}
            <Button size="sm" isDisabled={busy || invalid} isPending={busy} onPress={review}>
              {t("edPreview")}
              <ArrowRight />
            </Button>
          </div>
          {discard && (
            <Popup
              title={t("unsaved")}
              close={() => setDiscard(false)}
              button={t("recDrop")}
              submit={back}
              danger
            >
              <p>{t("edDrop")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
