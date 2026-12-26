import { useLayoutEffect, useMemo, useState } from "react"
import { Button, Input, Spinner, TextArea } from "@heroui/react"
import { ArrowRight, ListChecks, ListFilter, Plus, Search, Trash2, X } from "lucide-react"
import { revisionCommitter, type Failure } from "./api"
import { failure, useT } from "./i18n"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedRevision } from "./ScriptRewrite"
import { useStoryPage } from "./useStoryPage"
import { uid, type GlossaryTerm } from "./model"
import { fold } from "./navigation"
import { validTerm } from "./localization"
import { Popup, Field, Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { Lookup } from "./KnowledgeEditor"
import "./localization.css"

// Both editors replace only the selected text and resume typing after the inserted form.
export function insertPreferredTerm(
  input: HTMLTextAreaElement | null,
  text: string,
  target: string,
  change: (next: string) => void,
) {
  const start = input?.selectionStart ?? text.length
  const end = input?.selectionEnd ?? start
  const next = text.slice(0, start) + target + text.slice(end)
  change(next)
  requestAnimationFrame(() => {
    if (!input?.isConnected || input.value !== next) return
    input.focus()
    input.setSelectionRange(start + target.length, start + target.length)
  })
}

type Scope = { id: string; revision: number; locale: string }
type Dictionary = { revision: number; terms: GlossaryTerm[]; total: number }

export function ScriptGlossary({
  id, revision, locale, speakers, unsentEdits, saved, denied, refresh, findTerm, checkTerms, close,
}: Scope & {
  speakers: Record<string, string>
  unsentEdits?: UnsentEdits
  saved: (receipt: SavedRevision, addedOrRemovedTerm?: string) => void
  findTerm: (termId: string) => void
  checkTerms: () => void
  denied: () => void
  refresh: () => void
  close: () => void
}) {
  const t = useT()
  const scope = useMemo(() => ({ id, revision, locale }), [id, revision, locale])
  const { data, error, reload } = useStoryPage<Dictionary>(scope, "scriptGlossary")
  const [submit] = useState(revisionCommitter)
  const code = (error as Failure)?.code
  useLayoutEffect(() => {
    if (code === "forbidden") denied()
  }, [code, denied])
  const stale = code === "conflict" || (data && data.revision !== revision)
  if (!data || stale)
    return (
      <Popup title={t("locGlossary") + " · " + locale} close={close} wide>
        {error || stale ? (
          <>
            <p role="alert">{stale ? t("pgChanged") : failure(t, error)}</p>
            <Button onPress={stale ? refresh : reload}>{t(stale ? "latest" : "retry")}</Button>
          </>
        ) : (
          <Spinner aria-label={t("loading")} />
        )}
      </Popup>
    )
  return (
    <Glossary
      project={{ glossary: data.terms, characters: Object.entries(speakers).map(([id, name]) => ({ id, name })) }}
      paged={{ total: data.total, refresh, findTerm, checkTerms }}
      {...scope}
      unsentEdits={unsentEdits}
      close={close}
      apply={async (term, remove) => {
        try {
          const receipt = await submit<SavedRevision>("saveScriptTerm", {
            ...scope, ...(remove ? { removeId: term.id } : { term }),
          })
          if (receipt.revision === revision) close()
          else {
            const addedOrRemoved = remove || !data.terms.some((entry) => entry.id === term.id)
            saved(receipt, addedOrRemoved ? term.id : undefined)
          }
        } catch (reason) {
          if (unsentEdits && (reason as Failure)?.code === "forbidden") denied()
          else throw reason
        }
      }}
    />
  )
}

type Props = Scope & {
  project: { glossary?: GlossaryTerm[]; characters: { id: string; name: string }[] }
  paged?: {
    total: number
    refresh: () => void
    findTerm: (termId: string) => void
    checkTerms: () => void
  }
  unsentEdits?: UnsentEdits
  close: () => void
  apply: (term: GlossaryTerm, remove?: boolean) => Promise<void>
  initial?: GlossaryTerm
  source?: string
}
export function Glossary({ project, paged, id, revision, locale, unsentEdits, close, apply, initial, source }: Props) {
  const t = useT()
  const [query, search] = useState("")
  const [remove, ask] = useState(false)
  const all = project.glossary ?? []
  const atLimit = (paged?.total ?? all.length) >= 2000
  const terms = all.filter((v) => v.locale.toLowerCase() === locale.toLowerCase())
  const [item, open] = useState<GlossaryTerm | undefined>(
    () => initial ?? (source ? blank(source) : undefined),
  )
  const [alternatives, set] = useState(initial?.alternatives.join("\n") ?? "")
  const [busy, wait] = useState(false)
  const [stale, conflict] = useState(false)
  const [discard, leave] = useState(false)
  const original = terms.find((e) => e.id === item?.id)
  const changed = !!item && (
    item.source !== (original?.source ?? source ?? "") ||
    item.target !== (original?.target ?? "") ||
    item.caseSensitive !== (original?.caseSensitive ?? false) ||
    item.notes !== (original?.notes ?? "") ||
    alternatives !== (original?.alternatives.join("\n") ?? "")
  )
  const draft = useMemo(() => {
    if (!item || (!changed && !remove)) return
    return () => {
      const forms = alternatives ? alternatives.split(/\r?\n/) : []
      // Opening the delete confirmation must not replace the writer's pending edits with just an ID.
      const edit = changed ? { term: { ...item, alternatives: forms } } : { removeId: item.id }
      return JSON.stringify({ id, revision, locale, ...edit }, null, 2)
    }
  }, [id, revision, locale, changed, item, remove, alternatives])
  useLayoutEffect(() => {
    if (!draft) return
    if (unsentEdits) unsentEdits.current = draft
    const guard = (e: Event) => {
      e.preventDefault()
      if (e.type === "plotema:before-close" && !busy && !remove) leave(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      if (unsentEdits?.current === draft) unsentEdits.current = undefined
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [draft, unsentEdits, remove, busy])
  async function save(term: GlossaryTerm) {
    wait(true)
    try {
      await apply(term, remove)
    } catch (reason) {
      if (paged && (reason as Failure)?.code === "conflict") conflict(true)
      throw reason
    } finally {
      wait(false)
    }
  }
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
    leave(false)
    if (initial || source || stale) close()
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
          <Button size="sm" isDisabled={atLimit} onPress={() => edit(blank())}>
            <Plus />
            {t("locNew")}
          </Button>
          {paged && terms.length > 0 && (
            <Button size="sm" variant="secondary" onPress={paged.checkTerms}>
              <ListChecks />
              {t("locCheckTerms")}
            </Button>
          )}
        </div>
        {atLimit && <small>{t("locAtLimit")}</small>}
        {!filtered.length ? (
          <p className="lz-hint">{t(terms.length ? "noResults" : "locTermsEmpty")}</p>
        ) : (
          <div className="lz-dictionary">
            <Windowed items={filtered} key={q} label={t("locGlossary")} size={20}>
              {(entry) => (
                <div key={entry.id} className="lz-entry">
                  <Button variant="ghost" onPress={() => edit(entry)}>
                    <strong dir="auto">{entry.source}</strong>
                    <ArrowRight />
                    <span dir="auto">{entry.target}</span>
                    {!!entry.alternatives.length && <small dir="auto">{entry.alternatives.join(" · ")}</small>}
                  </Button>
                  {paged && (
                    <Icon label={t("locAffected") + " · " + entry.source} run={() => paged.findTerm(entry.id)}>
                      <ListFilter />
                    </Icon>
                  )}
                </div>
              )}
            </Windowed>
          </div>
        )}
      </Popup>
    )
  if (discard)
    return (
      <Popup key="discard" title={t("unsaved")} close={() => leave(false)} submit={back} button={t("recDrop")} danger>
        <p>{t("lfDiscard")}</p>
      </Popup>
    )
  const existing = !!original
  const recovery = stale && paged && (
    <>
      {draft && (
        <>
          <small>{t("pgCopyChanges")}</small>
          <TextArea
            readOnly
            aria-label={t("pgCopyChanges")}
            value={draft()}
            onFocus={(e) => e.currentTarget.select()}
          />
        </>
      )}
      <Button variant="secondary" onPress={paged.refresh}>{t("latest")}</Button>
    </>
  )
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
        key="remove"
        danger
        disabled={stale}
        title={t("locRemovedTerm")}
        button={t("delete")}
        close={stale && !changed ? close : () => ask(false)}
        submit={() => save(item)}
      >
        <p>
          {item.source} → {item.target}
        </p>
        <small>{t("locRemoved")}</small>
        {recovery}
      </Popup>
    )
  return (
    <Popup
      key="edit"
      wide
      close={changed ? () => leave(true) : back}
      title={t(existing ? "locEditTerm" : "locNew") + " · " + locale}
      disabled={!!issue || stale}
      submit={() => save(value)}
    >
      <div inert={busy} style={{ display: "contents" }}>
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
          <Button size="sm" variant="danger" isDisabled={stale} onPress={() => ask(true)}>
            <Trash2 />
            {t("locErase")}
          </Button>
        )}
      </div>
      {recovery}
    </Popup>
  )
}
