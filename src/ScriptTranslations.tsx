import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, SearchField, Spinner, TextArea } from "@heroui/react"
import {
  BookText,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileUp,
  Languages,
  Library,
  ListFilter,
  Save,
  Undo2,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import type { SceneContent } from "./draftJournal"
import { failure, useT } from "./i18n"
import type { Status } from "./model"
import type { Limits } from "./localization"
import { TranslationInput } from "./TranslationLimits"
import {
  runtimeLocales,
  runtimeRows,
  runtimeTextIssue,
  validRuntimeLocale,
  type RuntimeRow,
} from "./runtimeText"
import type { UnsentEdits } from "./sceneDraft"
import { ProgressPicker, TargetLanguage, type Progress } from "./ScriptLineFilters"
import { ScriptGlossary } from "./Glossary"
import type { SavedParagraph, SavedRevision } from "./ScriptRewrite"
import { ScriptTranslationMemory } from "./ScriptTranslationMemory"
import { Icon, Menu, StatusIcon, useReturnFocus } from "./ui"
import { Xliff, type ScriptExchange } from "./Xliff"
import "./script-translations.css"

export type TranslationSearch = (request: {
  locale: string
  query: string
  translation?: Progress
  termId?: string
  glossaryIssues?: boolean
  revision?: number
}) => void

type Props = {
  id: string
  position: number
  current: SceneContent
  paged?: boolean
  exchange?: ScriptExchange
  initial?: string
  suggestion?: { lineId: string; text: string }
  limits?: Limits
  focus?: string
  unsentEdits?: UnsentEdits
  close: () => void
  termSaved: (locale: string, receipt: SavedRevision, addedOrRemovedTerm?: string) => void
  saved: (locale: string, receipt: SavedParagraph) => void
  search: TranslationSearch
}
type Draft = { row: RuntimeRow; text: string; status: Status }
const pageSize = 10
const statuses = ["draft", "review", "final"] as const
const visible = /[^\p{White_Space}\p{Cc}]/u

function problem({ row, text }: Draft) {
  return !visible.test(text) ? "csvEmpty" : runtimeTextIssue(row, text)
}

export default function ScriptTranslations({
  id,
  position,
  current,
  paged,
  exchange,
  initial,
  suggestion,
  limits,
  focus,
  unsentEdits,
  close,
  termSaved,
  saved,
  search,
}: Props) {
  const t = useT()
  const { scene, speakers, revision } = current
  const tags = useMemo(() => runtimeLocales({ scenes: [scene] }), [scene])
  const [language, setLanguage] = useState(initial ?? tags[0] ?? "")
  const locale = language.trim()
  const valid = validRuntimeLocale(locale)
  const activeLimits = valid && initial?.toLowerCase() === locale.toLowerCase() ? limits : undefined
  const [progress, filter] = useState<Progress>()
  const [query, find] = useState("")
  const all = useMemo(() => runtimeRows({ scenes: [scene], characters: [] }, locale), [scene, locale])
  // Seed the scene's normal pending edits once. Undo must leave the saved
  // wording intact even after changing filters or reopening translation memory.
  const [changes, update] = useState(() => {
    const edits = new Map<string, Draft>()
    const row = suggestion && all.find((item) => item.id === suggestion.lineId)
    if (suggestion && row?.status === "final" && row.text !== suggestion.text) {
      edits.set(row.id, { row, text: suggestion.text, status: "draft" })
    }
    return edits
  })
  const [busy, wait] = useState(false)
  const [job, openJob] = useState<"import" | "export">()
  const [memory, assist] = useState<{
    row: RuntimeRow
    initial: string
    text: string
    trigger: Element | null
  }>()
  useReturnFocus(memory)
  const [glossary, manage] = useState<{ trigger: Element | null }>()
  useReturnFocus(glossary)
  const [confirm, ask] = useState(false)
  const [error, fail] = useState<Failure>()
  const [copy, showCopy] = useState<"done" | "manual">()
  const list = useRef<HTMLDivElement>(null)
  const [active, select] = useState(focus)
  // Keep the queue stable while typing and changing status. Only the saved
  // version changes a string's membership or its ordinal in the next search.
  const rows = useMemo(() => {
    const term = query.trim().normalize().toLowerCase()
    return all.filter(
      (r) =>
        (!progress || (progress === "unfinished" ? r.status !== "final" : r.status === progress)) &&
        (!term || [r.text, r.source].some((s) => s.normalize().toLowerCase().includes(term))),
    )
  }, [all, query, progress])
  const offset =
    Math.floor(
      Math.max(
        0,
        rows.findIndex((r) => r.id === active),
      ) / pageSize,
    ) * pageSize
  const page = rows.slice(offset, offset + pageSize)
  const dirty = changes.size > 0
  const invalid = Array.from(changes.values()).find(problem)
  const disabled = busy || !dirty || !valid || !!invalid || confirm
  const final = all.reduce((n, r) => n + Number((changes.get(r.id)?.status ?? r.status) === "final"), 0)
  const payload = useMemo(
    () => () => ({
      id,
      position,
      sceneId: scene.id,
      revision,
      reconcile: paged || undefined,
      locale,
      changes: Array.from(changes.values(), ({ row, text, status }) => ({
        lineId: row.id,
        source: row.source,
        text,
        status,
      })),
    }),
    [id, position, scene.id, revision, paged, locale, changes],
  )
  // A suggestion can be a different draft of a line already edited in the scene.
  // Keep the unaccepted wording out of the scene save, even when both drafts share a line ID.
  const pending = memory && memory.text !== memory.initial ? memory : undefined
  useLayoutEffect(() => {
    if (!unsentEdits || (!dirty && !pending)) return
    const recover = () => JSON.stringify({
      ...payload(),
      memory: pending && { lineId: pending.row.id, text: pending.text },
    }, null, 2)
    unsentEdits.current = recover
    return () => {
      if (unsentEdits.current === recover) unsentEdits.current = undefined
    }
  }, [dirty, pending, payload, unsentEdits])
  const protect = dirty || !!pending || busy
  const canAsk = !busy && !memory
  useEffect(() => {
    if (!protect) return
    function guard(event: Event) {
      event.preventDefault()
      if (canAsk && event.type === "plotema:before-close") ask(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [protect, canAsk])
  useLayoutEffect(() => {
    const area = list.current
    if (!area) return
    area.scrollTop = 0
    if (active) area.querySelector("[data-highlight=true]")?.scrollIntoView({ block: "nearest" })
  }, [active, offset, progress, query])

  function findTerm(termId?: string) {
    if (!protect) search({ locale, query: "", termId, glossaryIssues: termId ? undefined : true, revision })
  }
  function cancel() {
    if (!busy) dirty ? ask(true) : close()
  }
  function edit(row: RuntimeRow, text: string, status: Status) {
    const next = new Map(changes)
    if (text === row.text && (row.status === "missing" || row.status === status)) next.delete(row.id)
    else next.set(row.id, { row, text, status })
    update(next)
    showCopy(undefined)
    if (error?.code !== "conflict") fail(undefined)
  }
  async function submit() {
    if (disabled) return
    wait(true)
    fail(undefined)
    try {
      const result = await call<SavedParagraph>("saveScriptTranslations", payload())
      saved(locale, result)
    } catch (e) {
      fail(e as Failure)
    } finally {
      wait(false)
    }
  }
  async function copyEdits() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload(), null, 2))
      showCopy("done")
    } catch {
      showCopy("manual")
    }
  }

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!job || !!memory || !!glossary}
      onOpenChange={(open) => {
        if (!open && !memory && !glossary) confirm ? ask(false) : cancel()
      }}
    >
      <Modal.Container placement="center" size="full">
        <Modal.Dialog aria-label={t("pgTranslate")} className="pg-translations">
          <header className="row">
            <Languages size={18} />
            <strong>{t("pgTranslate")}</strong>
            <span className="ellipsis">{scene.title}</span>
            <span className="spacer" />
            <small>
              {t("revision")} {revision}
            </small>
            <Icon label={t("close")} run={cancel} disabled={busy}>
              <X />
            </Icon>
          </header>
          <div className="pg-loc-filters">
            <TargetLanguage value={language} change={setLanguage} tags={tags} disabled={dirty || busy} />
            <ProgressPicker
              value={progress}
              change={(v) => {
                select(undefined)
                filter(v)
              }}
            />
            <SearchField
              aria-label={t("pgSearchPair")}
              value={query}
              onChange={(s) => {
                select(undefined)
                find(s)
              }}
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder={t("pgSearchPair")} maxLength={160} />
                <SearchField.ClearButton aria-label={t("clear")} />
              </SearchField.Group>
            </SearchField>
            <Button
              variant="secondary"
              isDisabled={!valid || dirty || busy}
              onPress={() => search({ locale, query, translation: progress })}
            >
              <ListFilter size={15} />
              {t("pgWholeQueue")}
            </Button>
          </div>
          <div className="pg-loc-summary row">
            <strong>
              {t("locMatching")} · {rows.length}
            </strong>
            {paged && exchange && (
              <>
                <Button
                  size="sm"
                  variant="tertiary"
                  isDisabled={!valid || dirty || busy}
                  onPress={() => manage({ trigger: document.activeElement })}
                >
                  <BookText size={15} />
                  {t("locGlossary")}
                </Button>
                <Button
                  size="sm"
                  variant="tertiary"
                  isDisabled={!valid || dirty || busy}
                  onPress={() => openJob("export")}
                >
                  <Download size={15} />
                  {t("locExport")}
                </Button>
                <Button
                  size="sm"
                  variant="tertiary"
                  isDisabled={!valid || dirty || busy}
                  onPress={() => openJob("import")}
                >
                  <FileUp size={15} />
                  {t("locImport")}
                </Button>
              </>
            )}
            <span className="spacer" />
            {valid && (
              <small>
                {t("locProgress")} · {final} / {all.length}
              </small>
            )}
          </div>
          <div
            className="pg-loc-list"
            ref={list}
            onKeyDownCapture={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && !e.nativeEvent.isComposing) {
                e.preventDefault()
                e.stopPropagation()
                if (!e.repeat) void submit()
              }
            }}
          >
            <div className="pg-loc-grid pg-loc-labels">
              <span>{t("locOriginal")}</span>
              <span>
                {t("translation")} {valid && "· " + locale}
              </span>
              <span>{t("status")}</span>
            </div>
            {!valid && <p className="pg-loc-hint">{t("pgLanguageHint")}</p>}
            {!rows.length && <p className="pg-loc-hint">{t("locNoSelection")}</p>}
            {page.map((row) => {
              const b = row.entry
              const label =
                "label" in b
                  ? t("objChoice")
                  : b.kind === "dialogue"
                    ? speakers[b.speaker] || t("psNone")
                    : t(b.kind)
              const meta = "label" in b ? undefined : b.meta
              const changed = changes.get(row.id)
              const text = changed?.text ?? row.text
              const status = changed?.status ?? (row.status || "missing")
              const issue = changed && problem(changed)
              const originalStatus = row.status === "final" || row.status === "review" ? row.status : "draft"
              return (
                <div
                  key={row.id}
                  className="pg-loc-grid pg-loc-unit"
                  data-highlight={row.id === active}
                  data-changed={!!changed}
                >
                  <div className="pg-loc-source">
                    <div className="row">
                      <strong>{label}</strong>
                      {meta?.listener && speakers[meta.listener] && <span>→ {speakers[meta.listener]}</span>}
                      <small className="ellipsis" title={row.id}>
                        {row.id}
                      </small>
                      {paged && valid && (
                        <Icon
                          label={t("locMemory") + " · " + row.id}
                          disabled={busy || confirm}
                          run={() => assist({ row, initial: text, text, trigger: document.activeElement })}
                        >
                          <Library />
                        </Icon>
                      )}
                    </div>
                    {meta?.direction && <em>{meta.direction}</em>}
                    <p dir="auto">{row.source}</p>
                  </div>
                  <div>
                    <TranslationInput
                      limits={issue ? undefined : activeLimits}
                      row={row}
                      draft={changed}
                      aria-label={t("translation") + " · " + row.id}
                      fullWidth
                      rows={2}
                      dir="auto"
                      lang={valid ? locale : undefined}
                      placeholder={valid ? t("locTranslate") : undefined}
                      value={text}
                      disabled={!valid || busy || confirm}
                      aria-invalid={!!issue}
                      onChange={(e) => {
                        const value = e.currentTarget.value
                        edit(row, value, value === row.text ? originalStatus : "draft")
                      }}
                    />
                    {issue && <small role="alert">{t(issue)}</small>}
                  </div>
                  <div className="row pg-loc-actions">
                    {!valid ? null : status === "missing" ? (
                      <small>{t("locMissing")}</small>
                    ) : busy || confirm || issue ? (
                      <small>{t(status)}</small>
                    ) : (
                      <Menu
                        label={t("pgTargetState") + " · " + row.id}
                        items={statuses.map((id) => ({
                          id,
                          label: t(id),
                          icon: (
                            <span aria-hidden="true">
                              <StatusIcon status={id} />
                            </span>
                          ),
                        }))}
                        select={(value) => edit(row, text, value as Status)}
                      >
                        <StatusIcon status={status} />
                        {t(status)}
                        <ChevronDown size={13} />
                      </Menu>
                    )}
                    {changed && (
                      <Icon
                        label={t("undo") + " · " + row.id}
                        disabled={busy || confirm}
                        run={() => edit(row, row.text, originalStatus)}
                      >
                        <Undo2 />
                      </Icon>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          {(!!error || !!invalid || confirm) && (
            <div className="pg-loc-warning" role="alert">
              {confirm ? (
                t("unsaved")
              ) : invalid ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    find("")
                    filter(undefined)
                    select(invalid.row.id)
                  }}
                >
                  {invalid.row.id} · {t(problem(invalid)!)}
                </Button>
              ) : error?.code === "conflict" ? (
                t("pgChangedTranslation")
              ) : error?.message === "Translation placeholders do not match" ? (
                t("locBad")
              ) : (
                failure(t, error)
              )}
              {!!error && dirty && (
                <Button variant="secondary" size="sm" onPress={copyEdits}>
                  <Copy size={14} />
                  {t(copy === "done" ? "refCopied" : "pgCopyChanges")}
                </Button>
              )}
              {copy === "manual" && (
                <TextArea
                  readOnly
                  aria-label={t("pgCopyChanges")}
                  value={JSON.stringify(payload(), null, 2)}
                  onFocus={(e) => e.currentTarget.select()}
                />
              )}
            </div>
          )}
          <footer className="row">
            <Icon label={t("pgLocPrev")} disabled={!offset} run={() => select(rows[offset - pageSize]?.id)}>
              <ChevronLeft />
            </Icon>
            <small>
              {rows.length ? offset + 1 + "–" + (offset + page.length) + " / " + rows.length : "0"}
            </small>
            <Icon
              label={t("pgLocNext")}
              disabled={offset + pageSize >= rows.length}
              run={() => select(rows[offset + pageSize]?.id)}
            >
              <ChevronRight />
            </Icon>
            <span className="spacer" />
            {confirm ? (
              <>
                <Button variant="danger-soft" onPress={close}>
                  {t("recDrop")}
                </Button>
                <Button onPress={() => ask(false)}>{t("wcKeep")}</Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onPress={cancel} isDisabled={busy}>
                  {t("cancel")}
                </Button>
                <Button onPress={submit} isDisabled={disabled}>
                  {busy ? <Spinner size="sm" /> : <Save size={16} />}
                  {t("accessSave")}
                  {dirty && " · " + changes.size}
                </Button>
              </>
            )}
          </footer>
          {memory && (
            <ScriptTranslationMemory
              {...{ id, position, revision }}
              row={memory.row}
              draft={changes.get(memory.row.id)}
              limits={activeLimits}
              initial={memory.initial}
              text={memory.text}
              edit={(text) => assist({ ...memory, text })}
              denied={unsentEdits ? exchange?.denied : undefined}
              findTerm={protect ? undefined : findTerm}
              close={() => assist(undefined)}
              apply={(text) => {
                edit(memory.row, text, "draft")
                assist(undefined)
              }}
            />
          )}
          {paged && exchange && glossary && (
            <ScriptGlossary
              {...{ id, revision, locale, speakers, unsentEdits }}
              saved={(receipt, addedOrRemovedTerm) => termSaved(locale, receipt, addedOrRemovedTerm)}
              findTerm={findTerm}
              checkTerms={() => findTerm()}
              refresh={exchange.refresh}
              denied={exchange.denied}
              close={() => manage(undefined)}
            />
          )}
          {paged && exchange && job && (
            <Xliff
              mode={job}
              locale={locale}
              units={rows.map((r) => ({ kind: "label" in r.entry ? "choice" : "block", id: r.id }))}
              paged={{ id, revision, position, ...exchange }}
              close={() => openJob(undefined)}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
