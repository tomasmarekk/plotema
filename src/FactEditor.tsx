import { useMemo, useRef, useState, type ReactNode } from "react"
import { Button, Checkbox, Input, Label, Modal, TextArea, TextField } from "@heroui/react"
import { CheckCheck, Search, Users, X } from "lucide-react"
import { useT } from "./i18n"
import { factLimit, factPeople, factPeopleLimit, validFactNotes } from "./knowledgeModel"
import { uid, type Fact, type Project } from "./model"
import { validTitle } from "./outline"
import { characterOptions } from "./pasteModel"
import { Icon, Popup } from "./ui"
import { Windowed } from "./Windowed"
import "./knowledge-editor.css"

export function KnowledgeForm({
  title,
  subtitle,
  warning,
  discard,
  remove,
  close,
  save,
  disabled,
  children,
}: {
  title: string
  subtitle?: string
  warning: string
  discard?: string
  remove?: () => void
  close: () => void
  save: () => void
  disabled: boolean
  children: ReactNode
}) {
  const t = useT()
  const [confirm, ask] = useState(false)
  const [leaving, leave] = useState(false)
  const dismiss = () => (discard ? leave(true) : close())
  const submit = useRef<HTMLButtonElement>(null)
  if (leaving && discard) {
    return (
      <Popup title={t("unsaved")} close={() => leave(false)} submit={close} button={t("recDrop")} danger>
        <p>{discard}</p>
      </Popup>
    )
  }
  if (confirm && remove) {
    return (
      <Popup title={t("delete")} close={() => ask(false)} submit={remove} danger button={t("delete")}>
        <p>{warning}</p>
        {subtitle && (
          <strong dir="auto" className="ke-remove-name">
            {subtitle}
          </strong>
        )}
      </Popup>
    )
  }
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) dismiss()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="ke-shell">
        <Modal.Dialog className="ke-editor" aria-label={title}>
          <div className="ke-head">
            <Modal.Heading>{title}</Modal.Heading>
            {subtitle && (
              <span dir="auto" title={subtitle}>
                {subtitle}
              </span>
            )}
            <Icon label={t("close")} run={dismiss}>
              <X />
            </Icon>
          </div>
          <div
            className="ke-body"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.defaultPrevented || disabled) return
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                if (e.target instanceof HTMLInputElement && e.target.getAttribute("aria-expanded") === "true")
                  return
                e.preventDefault()
                // NumberField commits on blur. Let that render finish before saving the event.
                if (e.target instanceof HTMLInputElement) e.target.blur()
                requestAnimationFrame(() => submit.current?.click())
              }
            }}
          >
            {children}
          </div>
          <div className="ke-foot">
            {remove && (
              <Button size="sm" className="ke-remove" variant="ghost" onPress={() => ask(true)}>
                {t("delete")}
              </Button>
            )}
            <Button size="sm" variant="secondary" onPress={dismiss}>
              {t("cancel")}
            </Button>
            <Button ref={submit} size="sm" isDisabled={disabled} onPress={save}>
              {t("save")}
            </Button>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

export function FactEditor({
  project,
  fact,
  save,
  remove,
  close,
}: {
  project: Project
  fact?: Fact
  save: (next: Fact) => void
  remove: () => void
  close: () => void
}) {
  const t = useT()
  const [id] = useState(() => fact?.id ?? uid())
  const [title, name] = useState(fact?.title ?? "")
  const [notes, write] = useState(fact?.notes ?? "")
  const [initial, choose] = useState(() => new Set(fact?.initial))
  const [query, search] = useState("")
  const [only, filter] = useState(false)
  const find = useRef<HTMLInputElement>(null)
  const participants = useMemo(
    () => (fact ? factPeople({ ...fact, initial: [] }) : new Set<string>()),
    [fact],
  )
  const count = new Set([...participants, ...initial]).size
  const full = count >= factPeopleLimit
  const rows = useMemo(() => {
    const matches = characterOptions(project.characters, fact?.initial ?? [], query)
    return only ? matches.filter((p) => initial.has(p.id)) : matches
  }, [project.characters, fact, query, only, initial])
  const limit = !fact && (project.facts?.length ?? 0) >= factLimit
  const titleOk = validTitle(title.trim())
  const notesOk = validFactNotes(notes)
  function toggle(id: string, value: boolean) {
    const next = new Set(initial)
    if (value) {
      if (full && !participants.has(id)) return
      next.add(id)
    } else {
      next.delete(id)
      if (only) find.current?.focus()
    }
    if (!next.size) filter(false)
    choose(next)
  }
  return (
    <KnowledgeForm
      title={t(fact ? "keEditFact" : "keNewFact")}
      subtitle={fact?.title}
      remove={fact && remove}
      warning={t("keRemoveFact")}
      close={close}
      disabled={!titleOk || !notesOk || count > factPeopleLimit || limit}
      save={() => save({ id, title: title.trim(), notes, initial: [...initial], events: fact?.events ?? [] })}
    >
      <div className="ke-fact">
        <TextField fullWidth autoFocus value={title} onChange={name} isInvalid={!!title && !titleOk}>
          <Label>{t("title")}</Label>
          <Input autoComplete="off" dir="auto" />
        </TextField>
        {!!title && !titleOk && <p role="alert">{t("eventNameHint")}</p>}
        <TextField fullWidth value={notes} onChange={write} isInvalid={!notesOk}>
          <Label>{t("notes")}</Label>
          <TextArea rows={7} placeholder={t("notesHint")} dir="auto" />
        </TextField>
        {!notesOk && <p role="alert">{t("keNotesLimit")}</p>}
        {limit && <p role="alert">{t("worldLimit")}</p>}
      </div>
      <div className="ke-cast">
        <div className="ke-bar">
          <strong>
            <Users />
            {t("keInitial")} <span aria-live="polite">{initial.size}</span>
          </strong>
          <Button
            size="sm"
            variant={only ? "secondary" : "ghost"}
            aria-pressed={only}
            isDisabled={!initial.size}
            onPress={() => {
              filter(!only)
              search("")
            }}
          >
            <CheckCheck />
            {t("findChosen")}
          </Button>
        </div>
        <TextField fullWidth className="ke-search" value={query} onChange={search} aria-label={t("psSearch")}>
          <Search aria-hidden />
          <Input placeholder={t("psSearch")} ref={find} />
          {query && (
            <Icon
              label={t("clear")}
              run={() => {
                search("")
                find.current?.focus()
              }}
            >
              <X />
            </Icon>
          )}
        </TextField>
        <div className="ke-list" role="group" aria-label={t("keInitial")}>
          {!rows.length && <p>{t(project.characters.length ? "noResults" : "noCast")}</p>}
          <Windowed items={rows} key={String(only) + query} size={20} label={t("characters")}>
            {(person) => (
              <Checkbox
                key={person.id}
                aria-label={person.name}
                className="ke-holder"
                isSelected={initial.has(person.id)}
                isDisabled={full && !initial.has(person.id) && !participants.has(person.id)}
                onChange={(v) => toggle(person.id, v)}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label>
                    <i style={{ backgroundColor: person.color }} />
                    <span>
                      <strong dir="auto" title={person.name}>
                        {person.name}
                      </strong>
                      <small title={person.id}>{person.profile?.aliases || person.id}</small>
                    </span>
                  </Label>
                </Checkbox.Content>
              </Checkbox>
            )}
          </Windowed>
        </div>
        {full && <p role="status">{t("kePeopleLimit")}</p>}
      </div>
    </KnowledgeForm>
  )
}
