import { Button, Label, Radio, RadioGroup, Spinner } from "@heroui/react"
import { ChevronDown, ListChecks, PencilLine, UserRound, UserRoundPlus } from "lucide-react"
import { useEffect, useEffectEvent, useMemo, useState } from "react"
import { call, commitScriptRevision, type Failure } from "./api"
import { TranslationRemoval, useDialogueItems } from "./DialogueCells"
import { failure, useGridLabels, useT } from "./i18n"
import { uid, type Status, type Voice } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedRevision } from "./ScriptRewrite"
import { Field, Menu, Popup, SelectionMark } from "./ui"

export type DialogueChange =
  | { status: Status }
  | { translation: { locale: string; status: Status } }
  | { removeTranslation: string }
  | { voice: Voice }
  | { assignee: string }
  | { values: Record<string, import("./model").LineValue | null> }

type Action = "status" | "translation" | "voice" | "assignee" | "removeTranslation"
export type ProductionEdit = { action: Action; lineIds: string[]; name?: string; initialStatus?: Status }
export type Preview = {
  selected: number
  changed: number
  scenes: number
  omitted: number
  empty: number
  missing: number
  approved: number
  placeholders: number
  firstPlaceholderId?: string
  limited: boolean
}

export function saveProduction(id: string, revision: number, lineIds: string[], change: DialogueChange) {
  return commitScriptRevision<SavedRevision>("applyScriptDialogue", {
    id, revision, lineIds, change, requestId: uid(),
  })
}

function useActionLabels(locale?: string) {
  const t = useT()
  const l = useGridLabels()
  return {
    status: l("source") + " · " + t("status"),
    translation: [t("translation"), locale, t("status")].join(" · "),
    voice: t("voice"),
    assignee: t("assignee"),
    removeTranslation: t("pdRemove") + " · " + locale,
  }
}

export function SelectionMenu({ selected, locale, open, removable, fields }: {
  fields?: () => void
  selected: Set<string>
  locale?: string
  removable?: boolean
  open: (edit: ProductionEdit) => void
}) {
  const t = useT()
  const labels = useActionLabels(locale)
  const label = t("pdEditSelection") + " · " + selected.size
  return (
    <Menu
      label={label}
      style="pd-selection"
      items={Object.entries({ ...labels, ...(fields ? { fields: t("lfEdit") } : {}) })
        .filter(([id]) => id === "removeTranslation" ? locale && removable : id !== "translation" || locale)
        .map(([id, label]) => ({ id, label, danger: id === "removeTranslation" }))}
      select={(action) => action === "fields" ? fields?.() : open({ action: action as Action, lineIds: [...selected] })}
    >
      <ListChecks />
      {label}
      <ChevronDown />
    </Menu>
  )
}

export function LineState({ type, value, line, locale, set, remove }: {
  type: "status" | "translation" | "voice"
  value: Status | Voice
  line: string
  locale?: string
  set?: (change: DialogueChange) => void
  remove?: () => void
}) {
  const labels = useActionLabels(locale)
  const { statusItems, voiceItems } = useDialogueItems()
  const items = type === "voice" ? voiceItems : statusItems
  const current = items.find((o) => o.id === value)!
  const state = (
    <span className="pd-state" data-voice={type === "voice" ? value : undefined}>
      {current.icon}
      <span>{current.label}</span>
    </span>
  )
  if (!set) return state
  return (
    <Menu
      style="pd-control"
      label={labels[type] + " · " + line}
      valueLabel={current.label}
      items={[
        ...items.map((item) => ({ ...item, disabled: item.id === value })),
        ...(remove ? [{ id: "remove", label: labels.removeTranslation, danger: true }] : []),
      ]}
      select={(id) => {
        if (id === "remove") return remove?.()
        if (type === "voice") set({ voice: id as Voice })
        else if (type === "translation" && locale) set({ translation: { locale, status: id as Status } })
        else if (type === "status") set({ status: id as Status })
      }}
    >
      {state}
      <ChevronDown aria-hidden />
    </Menu>
  )
}

export function LineAssignee({ line, name, open }: {
  line: string
  name: string
  open: (edit: ProductionEdit) => void
}) {
  const t = useT()
  return (
    <Button
      className="pd-control pd-assignee"
      size="sm"
      variant="ghost"
      aria-label={name ? [t("assignee"), line, name].join(" · ") : t("noteAssign") + " · " + line}
      onPress={() => open({ action: "assignee", lineIds: [line], name })}
    >
      {name ? <UserRound aria-hidden /> : <UserRoundPlus aria-hidden />}
      <bdi>{name || t("noteAssign")}</bdi>
    </Button>
  )
}

export function ProductionEditor({ id, revision, edit, locale, close, saved, denied, refresh, repair, unsentEdits }: {
  id: string
  revision: number
  edit: ProductionEdit
  locale?: string
  repair?: (lineId: string) => void
  close: () => void
  saved: (receipt: SavedRevision) => void
  denied: () => void
  refresh: () => void
  unsentEdits?: UnsentEdits
}) {
  const t = useT()
  const l = useGridLabels()
  const labels = useActionLabels(locale)
  const { statusItems, voiceItems } = useDialogueItems()
  const { action, lineIds } = edit
  const removing = action === "removeTranslation"
  const [name, rename] = useState(edit.name ?? "")
  const [clear, unassign] = useState(false)
  const [choice, choose] = useState<string>(edit.initialStatus ?? "")
  const [attempt, retry] = useState(0)
  const [saving, wait] = useState(false)
  const [result, receive] = useState<{ change: DialogueChange; preview?: Preview; error?: unknown }>()
  const change = useMemo<DialogueChange | undefined>(() => {
    if (action === "removeTranslation") return locale ? { removeTranslation: locale } : undefined
    if (action === "assignee") {
      if (clear) return { assignee: "" }
      if (name.trim()) return { assignee: name.trim() }
    } else if (choice) {
      if (action === "voice") return { voice: choice as Voice }
      if (action === "status") return { status: choice as Status }
      if (locale) return { translation: { locale, status: choice as Status } }
    }
  }, [action, choice, clear, name, locale])
  // IDs are ASCII. Reserve room in the web request for the intent and account.
  const large = useMemo(() => lineIds.reduce((n, id) => n + id.length + 3, 0) > 16 * 1024 * 1024 - 8192, [lineIds])
  const longName = action === "assignee" && !clear && new TextEncoder().encode(name.trim()).length > 512
  const deny = useEffectEvent(denied)
  useEffect(() => {
    if (!change || large || longName) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const preview = await call<Preview>("previewScriptDialogue", { id, revision, lineIds, change }, signal)
        if (!signal.aborted) receive({ change, preview })
      } catch (error) {
        if (signal.aborted) return
        if ((error as Failure)?.code === "forbidden") deny()
        else receive({ change, error })
      }
    }, action === "assignee" ? 220 : 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [id, revision, lineIds, change, action, attempt, large, longName])
  useEffect(() => {
    if (!change || !unsentEdits || (action === "assignee" && !clear && name === edit.name)) return
    unsentEdits.current = () => JSON.stringify({ id, revision, lineIds, change }, null, 2)
    return () => { unsentEdits.current = undefined }
  }, [id, revision, lineIds, change, action, clear, name, edit, unsentEdits])

  const current = result?.change === change ? result : undefined
  const p = current?.preview
  const error = current?.error
  const stale = (error as Failure)?.code === "conflict"
  const blocked = !p || p.selected !== lineIds.length || !p.changed || p.limited ||
    !!(p.omitted || p.empty || p.missing || p.placeholders)
  const first = action === "translation" && choice === "final" && p?.placeholders &&
    p.selected === lineIds.length && p.firstPlaceholderId && lineIds.includes(p.firstPlaceholderId)
    ? p.firstPlaceholderId : undefined
  const label = labels[action]
  return (
    <Popup
      title={label + " · " + (edit.name !== undefined ? lineIds[0] : lineIds.length)}
      close={close}
      disabled={blocked || saving || large || longName}
      button={t(removing ? "delete" : "locApply")}
      danger={removing}
      submit={async () => {
        if (!change || blocked) return
        wait(true)
        try {
          saved(await saveProduction(id, revision, lineIds, change))
        } catch (error) {
          if ((error as Failure)?.code === "forbidden") return denied()
          receive({ change, error })
          wait(false)
        }
      }}
    >
      <div className="fields pd-options" inert={saving}>
        {removing ? null : action === "assignee" ? (
          <>
            {!clear && <Field label={t("name")} focus value={name} change={rename} />}
            <SelectionMark caption checked={clear} set={unassign} label={t("pdUnassign")} />
          </>
        ) : (
          <RadioGroup aria-label={label} value={choice} onChange={choose}>
            {(action === "voice" ? voiceItems : statusItems).map(({ id, label, icon }) => (
              <Radio key={id} value={id}>
                <Radio.Content>
                  <Radio.Control><Radio.Indicator /></Radio.Control>
                  <Label><span className="pd-state">{icon}{label}</span></Label>
                </Radio.Content>
              </Radio>
            ))}
          </RadioGroup>
        )}
        {large || p?.limited ? <p role="alert">{t("pdLimit")}</p> :
          longName ? <p role="alert">{t("pdNameLimit")}</p> :
          error ? (
            <div role="alert">
              <p>{stale ? t("pgChanged") : failure(t, error)}</p>
              <Button size="sm" variant="secondary" onPress={stale ? refresh : () => {
                receive(undefined)
                retry(attempt + 1)
              }}>
                {stale ? t("latest") : t("retry")}
              </Button>
            </div>
          ) : p && removing ? <TranslationRemoval {...p} /> : p ? (
            <div role="status" className="pd-preview">
              <span>{t("lines")} · {p.changed} / {p.selected}</span>
              <span>{t("scenes")} · {p.scenes}</span>
              {!!p.omitted && <p>{t("spOmitted")} · {p.omitted}</p>}
              {!!p.empty && <p>{t("lfEmptyText")} · {p.empty}</p>}
              {!!p.missing && <p>{t("tmMissing")} · {p.missing}</p>}
              {!!p.placeholders && (
                <div className="pd-mismatch">
                  <span>{t("pdVariables")} · {p.placeholders}{first && <> · <bdi>{first}</bdi></>}</span>
                  {first && repair && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      aria-label={l("editHint") + " · " + first}
                      onPress={() => repair(first)}
                    >
                      <PencilLine size={14} />
                      {l("editHint")}
                    </Button>
                  )}
                </div>
              )}
              {!!(p.omitted || p.empty || p.missing || p.placeholders) && <p>{t("pdBlocked")}</p>}
            </div>
          ) : change ? <Spinner aria-label={t("loading")} /> : null}
      </div>
    </Popup>
  )
}
