import { Button, Input, Label, TextArea, TextField } from "@heroui/react"
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  ListFilter,
  Pencil,
  Plus,
  Search,
  TextSelect,
  Trash2,
  X,
} from "lucide-react"
import { useMemo, useRef, useState, type KeyboardEvent } from "react"
import { useT } from "./i18n"
import { uid, type Project, type WritingKind, type WritingTerm } from "./model"
import { fold } from "./navigation"
import { Icon, Menu, Picker, Popup } from "./ui"
import { Windowed } from "./Windowed"
import {
  vocabulary,
  writingIssue,
  writingKinds,
  writingLabels,
  type VocabularyEntry,
  type WritingWord,
} from "./writingWords"
import "./writing-vocabulary.css"

type Props = {
  project: Project
  learned: WritingWord[]
  seed?: Pick<WritingWord, "kind" | "text">
  save: (terms: WritingTerm[]) => void
  close: () => void
}
const filters = ["all", "wcLearned", "wcSaved", "wcHidden"] as const
type Filter = (typeof filters)[number]
const limit = 2000
const bytes = (value: string) => new TextEncoder().encode(value.trim()).length

function draft(terms: WritingTerm[], { kind, text }: NonNullable<Props["seed"]>) {
  const term = terms.find((row) => row.kind === kind && row.text === text.trim())
  const input = { id: term?.id ?? uid(), kind, text, shortcut: term?.shortcut ?? "" }
  return { input, original: input, term }
}

function upsert(terms: WritingTerm[], item: WritingTerm) {
  return terms.some((row) => row.id === item.id)
    ? terms.map((row) => (row.id === item.id ? item : row))
    : [...terms, item]
}

function same(a: WritingTerm, b: WritingTerm) {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.text === b.text &&
    a.shortcut === b.shortcut &&
    !!a.hidden === !!b.hidden
  )
}

export function WritingVocabulary({ project, learned, seed, save, close }: Props) {
  const t = useT()
  const [base] = useState(() => project.writingTerms ?? [])
  const [terms, setTerms] = useState(base)
  const [editing, edit] = useState(() => seed && draft(base, seed))
  const [discard, confirm] = useState<"entry" | "all">()
  const [query, search] = useState("")
  const [filter, show] = useState<Filter>("all")
  const [kind, narrow] = useState<WritingKind | "all">("all")
  const [recent, reveal] = useState("")
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const rows = useMemo(() => vocabulary(learned, terms), [learned, terms])
  const keywords = useMemo(
    () => rows.map((row) => fold([row.text, row.detail, row.term?.shortcut].join(" "))),
    [rows],
  )
  const matches = useMemo(() => {
    const needle = fold(query)
    return rows.filter((row, i) => {
      if (kind !== "all" && row.kind !== kind) return false
      if (filter === "wcLearned" && !row.count) return false
      if (filter === "wcHidden" && !row.term?.hidden) return false
      if (filter === "wcSaved" && (!row.term || row.term.hidden)) return false
      return !needle || keywords[i].includes(needle)
    })
  }, [rows, keywords, query, filter, kind])
  const hidden = terms.filter((row) => row.hidden).length
  const projectWords = useMemo(() => learned.reduce((n, row) => n + Number(row.count > 0), 0), [learned])
  const counts = {
    all: rows.length,
    wcLearned: projectWords,
    wcHidden: hidden,
    wcSaved: terms.length - hidden,
  }
  const changed = terms.length !== base.length || terms.some((row, i) => !same(row, base[i]))
  const input = editing?.input
  const item: WritingTerm | undefined = input && {
    id: input.id,
    kind: input.kind,
    text: input.text.trim(),
    ...(input.shortcut.trim() ? { shortcut: input.shortcut.trim() } : {}),
  }
  const issue = item && writingIssue(item, terms)
  const pending = item && (!editing?.term || !same(item, editing.term))
  const modified = editing && !same(editing.input, editing.original)
  const canSave = !issue && (changed || pending)

  function persist() {
    if (canSave && !discard) save(item ? upsert(terms, item) : terms)
  }
  function exit(scope: "all" | "entry") {
    if (modified || (scope === "all" && changed)) confirm(scope)
    else if (scope === "entry") edit(undefined)
    else close()
  }
  function stage() {
    if (!item || issue) return
    setTerms(upsert(terms, item))
    edit(undefined)
    search("")
    show("wcSaved")
    narrow("all")
    reveal(item.id)
    requestAnimationFrame(() =>
      list.current?.querySelector("[data-recent]")?.scrollIntoView({ block: "nearest" }),
    )
  }
  function toggle(row: VocabularyEntry) {
    const term = row.term
    if (term) setTerms(terms.filter((t) => t.id !== term.id))
    else if (terms.length < limit)
      setTerms([...terms, { id: uid(), kind: row.kind, text: row.text, hidden: true }])
    // Filtering or reverting an orphaned override can remove the focused row.
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) field.current?.focus({ preventScroll: true })
    })
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault()
      persist()
      return
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const inSearch = e.target === field.current
    if (inSearch && e.key === "Enter") {
      e.preventDefault()
      list.current?.querySelector<HTMLButtonElement>(".wv-open")?.click()
      return
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    const main = Array.from(list.current?.querySelectorAll<HTMLButtonElement>(".wv-open") ?? [])
    const i = main.indexOf(e.target as HTMLButtonElement)
    if (!inSearch && i < 0) return
    e.preventDefault()
    if (e.key === "ArrowDown") main[i + 1]?.focus()
    else if (i > 0) main[i - 1].focus()
    else field.current?.focus()
  }
  const full = terms.length >= limit
  return (
    <>
      <Popup wide title={t("wcTitle")} close={() => exit("all")} submit={persist} disabled={!canSave}>
        <div className="wv-root" onKeyDown={keys}>
          {editing && input ? (
            <>
              <header className="wv-tools">
                <Icon label={t("back")} run={() => exit("entry")}>
                  <ArrowLeft />
                </Icon>
                <strong>{t(editing.term ? "wcEdit" : "wcAdd")}</strong>
              </header>
              <div className="wv-form">
                <TextField
                  fullWidth
                  autoFocus
                  value={input.text}
                  onChange={(text) => edit({ ...editing, input: { ...input, text } })}
                >
                  <Label>
                    {t("wcText")} <small aria-hidden="true">{bytes(input.text)} / 512</small>
                  </Label>
                  <TextArea
                    rows={2}
                    dir="auto"
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229)
                        return
                      e.preventDefault()
                      e.currentTarget.form?.requestSubmit()
                    }}
                  />
                </TextField>
                <div className="wv-fields">
                  <Picker
                    label={t("type")}
                    value={input.kind}
                    options={Object.fromEntries(writingKinds.map((k) => [k, t(writingLabels[k])]))}
                    change={(v) => edit({ ...editing, input: { ...input, kind: v as WritingKind } })}
                  />
                  <TextField
                    fullWidth
                    value={input.shortcut}
                    onChange={(shortcut) => edit({ ...editing, input: { ...input, shortcut } })}
                  >
                    <Label>
                      {t("wcShortcut")} <small aria-hidden="true">{bytes(input.shortcut)} / 48</small>
                    </Label>
                    <Input dir="auto" autoComplete="off" />
                  </TextField>
                </div>
                {issue && (input.text || input.shortcut || modified) && <p role="alert">{t(issue)}</p>}
                <Button size="sm" variant="secondary" isDisabled={!!issue || !pending} onPress={stage}>
                  <Check />
                  {t("wcContinue")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="wv-tools">
                <div className="wv-search">
                  <Search />
                  <Input
                    ref={field}
                    autoFocus
                    aria-label={t("wcSearch")}
                    placeholder={t("wcSearch")}
                    autoComplete="off"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  {query && (
                    <Icon
                      label={t("clear")}
                      run={() => {
                        search("")
                        field.current?.focus()
                      }}
                    >
                      <X />
                    </Icon>
                  )}
                </div>
                <Menu
                  label={t("type")}
                  style="wv-kind"
                  items={["all" as const, ...writingKinds].map((k) => ({
                    id: k,
                    label: t(k === "all" ? "all" : writingLabels[k]),
                    icon: kind === k ? <Check /> : undefined,
                  }))}
                  select={(k) => narrow(k as typeof kind)}
                >
                  <ListFilter />
                  {t(kind === "all" ? "type" : writingLabels[kind])}
                  <ChevronDown />
                </Menu>
                {seed && (
                  <Icon label={t("wcSelection")} run={() => edit(draft(terms, seed))}>
                    <TextSelect />
                  </Icon>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={full}
                  onPress={() => edit(draft(terms, { kind: kind === "all" ? "phrase" : kind, text: "" }))}
                >
                  <Plus />
                  {t("wcAdd")}
                </Button>
              </div>
              <div className="wv-filters" role="group" aria-label={t("filter")}>
                {filters.map((id) => (
                  <Button
                    key={id}
                    size="sm"
                    variant="ghost"
                    aria-pressed={filter === id}
                    aria-label={t(id)}
                    onPress={() => show(id)}
                  >
                    {t(id)} <span>{counts[id]}</span>
                  </Button>
                ))}
              </div>
              <div ref={list} className="wv-list" key={JSON.stringify([query, filter, kind])}>
                <Windowed
                  items={matches}
                  size={24}
                  label={t("wcTitle")}
                  initialIndex={
                    recent && filter === "wcSaved" && !query
                      ? matches.findIndex((w) => w.term?.id === recent)
                      : 0
                  }
                >
                  {(row) => {
                    const blocked = row.term?.hidden
                    const action = blocked ? "wcRestore" : row.term ? "delete" : "wcHide"
                    const state = blocked ? "wcHidden" : row.term ? "wcSaved" : undefined
                    const hint =
                      t(writingLabels[row.kind]) +
                      " · " +
                      t(row.source) +
                      (row.detail ? " · " + row.detail : "")
                    return (
                      <div
                        className="wv-row"
                        key={row.kind + "/" + row.text}
                        data-state={state}
                        data-recent={row.term?.id === recent || undefined}
                      >
                        <Button
                          className="wv-open"
                          variant="ghost"
                          size="sm"
                          aria-label={[
                            t("wcEdit"),
                            row.text,
                            hint,
                            state && t(state),
                            row.term?.shortcut,
                            row.count > 0 && t("wcUsed") + " " + row.count,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                          onPress={() => edit(draft(terms, row))}
                        >
                          <span className="wv-copy">
                            <strong dir="auto" title={row.text}>
                              {row.text}
                            </strong>
                            <small title={hint}>{hint}</small>
                          </span>
                          {row.term?.shortcut && (
                            <span className="wv-short" dir="auto" title={row.term.shortcut}>
                              {row.term.shortcut}
                            </span>
                          )}
                          {row.count > 0 && (
                            <span className="wv-used" title={t("wcUsed")}>
                              {row.count}
                            </span>
                          )}
                          {state && (
                            <span className="wv-state" title={t(state)}>
                              {blocked ? <EyeOff /> : <Bookmark />}
                            </span>
                          )}
                          <Pencil className="wv-pencil" />
                        </Button>
                        <Icon
                          label={t(action) + " · " + row.text}
                          disabled={!row.term && full}
                          run={() => toggle(row)}
                        >
                          {blocked ? <Eye /> : row.term ? <Trash2 /> : <EyeOff />}
                        </Icon>
                      </div>
                    )
                  }}
                </Windowed>
                {!matches.length && <p className="wv-empty">{t("wcEmpty")}</p>}
              </div>
            </>
          )}
          <div className="wv-summary">
            <span>{t(full ? "wcLimit" : "wcInfo")}</span>
            <span aria-live="polite" title={t("wcLimit")}>
              <Bookmark />
              {terms.length} / {limit}
            </span>
          </div>
        </div>
      </Popup>
      {discard && (
        <Popup
          danger
          title={t("wcDiscard")}
          close={() => confirm(undefined)}
          button={t("recDrop")}
          submit={() => {
            confirm(undefined)
            if (discard === "entry") edit(undefined)
            else close()
          }}
        >
          <strong>{discard === "entry" && input?.text ? input.text : t("wcTitle")}</strong>
        </Popup>
      )}
    </>
  )
}
