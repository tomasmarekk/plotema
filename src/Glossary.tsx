import { useMemo, useState } from "react"
import { Button, Input } from "@heroui/react"
import { ArrowRight, Plus, Search, Trash2, X } from "lucide-react"
import { useT } from "./i18n"
import { uid, type GlossaryTerm, type Project } from "./model"
import { fold } from "./navigation"
import { setTerm, validTerm } from "./localization"
import { Popup, Field, Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { Lookup } from "./KnowledgeEditor"

type Props = {
  project: Project
  locale: string
  close: () => void
  apply: (project: Project) => Promise<void>
  initial?: GlossaryTerm
  source?: string
}
export function Glossary({ project, locale, close, apply, initial, source }: Props) {
  const t = useT()
  const [query, search] = useState("")
  const [remove, ask] = useState(false)
  const all = project.glossary ?? []
  const terms = all.filter((v) => v.locale.toLowerCase() === locale.toLowerCase())
  const [item, open] = useState<GlossaryTerm | undefined>(
    () => initial ?? (source ? blank(source) : undefined),
  )
  const [alternatives, set] = useState(initial?.alternatives.join("\n") ?? "")
  const cast = useMemo(
    () => project.characters.map((c) => ({ id: c.id, label: c.name })),
    [project.characters],
  )
  const q = fold(query)
  function blank(text = ""): GlossaryTerm {
    return { id: uid(), locale, source: text, target: "", alternatives: [], notes: "", caseSensitive: false }
  }
  function edit(value: GlossaryTerm) {
    set(value.alternatives.join("\n"))
    open(value)
  }
  function back() {
    if (initial || source) close()
    else open(undefined)
  }
  const filtered = terms
    .filter((e) => !q || [e.source, e.target, e.notes, ...e.alternatives].some((v) => fold(v).includes(q)))
    .sort((a, b) => a.source.localeCompare(b.source))
  if (!item)
    return (
      <Popup title={t("locGlossary") + " · " + locale} close={close} wide>
        <p className="lz-hint">{t("locIntro")}</p>
        <div className="lz-row">
          <div className="row search lz-search">
            <Search />
            <Input
              value={query}
              onChange={(e) => search(e.target.value)}
              aria-label={t("locFindTerm")}
              placeholder={t("locFindTerm")}
            />
            {query && (
              <Icon label={t("clear")} run={() => search("")}>
                <X />
              </Icon>
            )}
          </div>
          <Button size="sm" isDisabled={all.length >= 2000} onPress={() => edit(blank())}>
            <Plus />
            {t("locNew")}
          </Button>
        </div>
        {all.length >= 2000 && <small>{t("locAtLimit")}</small>}
        {!filtered.length ? (
          <p className="lz-hint">{t(terms.length ? "noResults" : "locTermsEmpty")}</p>
        ) : (
          <div className="lz-dictionary">
            <Windowed items={filtered} key={q} label={t("locGlossary")} size={20}>
              {(entry) => (
                <Button variant="ghost" key={entry.id} onPress={() => edit(entry)}>
                  <strong>{entry.source}</strong>
                  <ArrowRight />
                  <span>{entry.target}</span>
                  {!!entry.alternatives.length && <small>{entry.alternatives.join(" · ")}</small>}
                </Button>
              )}
            </Windowed>
          </div>
        )}
      </Popup>
    )
  const existing = terms.some((e) => e.id === item.id)
  const value = {
    ...item,
    source: item.source.trim(),
    target: item.target.trim(),
    alternatives: alternatives
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  }
  const issue = validTerm(value, all)
  const patch = (update: Partial<GlossaryTerm>) => open({ ...item, ...update })
  if (remove)
    return (
      <Popup
        danger
        title={t("locRemovedTerm")}
        button={t("delete")}
        close={() => ask(false)}
        submit={() => apply(setTerm(project, item, true))}
      >
        <p>
          {item.source} → {item.target}
        </p>
        <small>{t("locRemoved")}</small>
      </Popup>
    )
  return (
    <Popup
      wide
      close={back}
      title={t(existing ? "locEditTerm" : "locNew") + " · " + locale}
      disabled={!!issue}
      submit={() => apply(setTerm(project, value))}
    >
      {cast.length > 0 && (
        <Lookup
          label={t("locName")}
          rows={cast}
          selected={cast.find((c) => c.label === item.source)?.id ?? ""}
          choose={(id) => patch({ source: cast.find((c) => c.id === id)?.label ?? item.source })}
        />
      )}
      <Field
        label={t("locTerm")}
        value={item.source}
        required
        focus={!item.source}
        change={(source) => patch({ source })}
      />
      <Field label={t("locTarget")} value={item.target} required change={(target) => patch({ target })} />
      <div className="lz-row">
        <Button
          size="sm"
          variant="tertiary"
          isDisabled={!value.source || item.source === item.target}
          onPress={() => patch({ target: item.source })}
        >
          {t("locKeep")}
        </Button>
        <SelectionMark
          caption
          label={t("locSensitive")}
          checked={item.caseSensitive}
          set={(caseSensitive) => patch({ caseSensitive })}
        />
      </div>
      <Field label={t("locForms")} value={alternatives} hint={t("locFormsHint")} multi change={set} />
      <Field label={t("locNotes")} value={item.notes} multi change={(notes) => patch({ notes })} />
      {issue && value.source && value.target && <p role="alert">{t(issue)}</p>}
      {existing && (
        <Button size="sm" variant="danger" onPress={() => ask(true)}>
          <Trash2 />
          {t("locErase")}
        </Button>
      )}
    </Popup>
  )
}
