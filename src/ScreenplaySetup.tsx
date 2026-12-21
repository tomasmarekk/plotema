import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Checkbox, Input, Label, Modal, Pagination, Tabs, TextArea, TextField } from "@heroui/react"
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Eraser,
  FileText,
  Hash,
  Info,
  ListOrdered,
  Search,
  Undo2,
  X,
} from "lucide-react"
import { failure as explain, useT, type Key } from "./i18n"
import type { UnsentEdits } from "./sceneDraft"
import { setupPatch, type SetupWrite } from "./scriptSetupModel"
import { number, type Project, type TitlePage } from "./model"
import { Icon, Popup } from "./ui"
import {
  matchingScenes,
  numberChange,
  numberIssues,
  planNumbers,
  saveSetup,
  setupRows,
  setupStale,
  titleFields,
  titleKeys,
  validSceneNumber,
  validSequence,
  validTitleDetail,
  type SetupBook,
  type NumberAction,
  type ProductionRow,
} from "./screenplaySetup.ts"
import "./screenplaySetup.css"

type Props = { project: Project; sceneId: string; close: () => void; change: (next: Project) => void }
type Pending = { action: "replace" | "clear"; rows: ProductionRow[]; indexes: number[] }
type Selection = { query: string; page: number; indexes?: number[] }
const pageSize = 12
const tabs = ["spNumbering", "spTitlePage"] as const

function TitleDetails({
  title,
  page,
  edit,
}: {
  title: string
  page: TitlePage
  edit: (page: TitlePage) => void
}) {
  const t = useT()
  return (
    <div className="ss-title">
      <div className="ss-fields">
        {titleFields.map((key) => {
          const text = page[key] ?? ""
          return (
            <TextField
              key={key}
              fullWidth
              value={text}
              onChange={(v) => edit({ ...page, [key]: v })}
              isInvalid={!validTitleDetail(text)}
            >
              <div className="ss-label">
                <Label>{t(titleKeys[key])}</Label>
                <small>{[...text].length} / 512</small>
              </div>
              <TextArea rows={key === "contact" || key === "notes" ? 4 : 2} dir="auto" />
            </TextField>
          )
        })}
      </div>
      <div className="ss-cover">
        <div className="ss-paper" aria-label={t("dvPreview")}>
          <strong dir="auto">{title}</strong>
          {[page.credit, page.authors, page.source].map((text, i) =>
            text ? (
              <span key={i} dir="auto">
                {text}
              </span>
            ) : null,
          )}
          <div>
            <span dir="auto">{page.notes}</span>
            <span dir="auto">{page.draftDate}</span>
          </div>
        </div>
      </div>
      <div className="ss-privacy">
        <Info size={15} />
        <div>
          <p>{t("spPrivacy")}</p>
          <p>{t("spPrivacyExport")}</p>
        </div>
      </div>
    </div>
  )
}

function Mark({
  label,
  checked,
  disabled,
  edit,
  index,
}: {
  label: string
  checked: boolean
  disabled?: boolean
  edit: (checked: boolean) => void
  index: number
}) {
  return (
    <Checkbox
      aria-label={label + " · " + number(index)}
      isSelected={checked}
      isDisabled={disabled}
      onChange={edit}
    >
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        <Label>{label}</Label>
      </Checkbox.Content>
    </Checkbox>
  )
}

export function ScreenplaySetup({ change, close, ...props }: Props) {
  return <SetupForm {...props} close={close} submit={(next) => {
    change(next)
    close()
  }} />
}

export function SetupForm<T extends SetupBook>({
  project, sceneId, submit, close, busy = false, error, conflict, unsentEdits,
}: {
  project: T
  sceneId: string
  submit: (next: T, patch: SetupWrite) => void
  close: () => void
  busy?: boolean
  error?: unknown
  conflict?: boolean
  unsentEdits?: UnsentEdits
}) {
  const t = useT()
  const [base] = useState(project)
  const [rows, setRows] = useState(() => setupRows(base.scenes))
  const [title, editTitle] = useState<TitlePage>(base.titlePage ?? {})
  const [tab, open] = useState<(typeof tabs)[number]>("spNumbering")
  const [start, begin] = useState("1"),
    [digits, pad] = useState("1")
  const [failure, fail] = useState<Key>()
  const [pending, ask] = useState<Pending>()
  const [discard, cancel] = useState(false)
  const [prior, remember] = useState<ProductionRow[]>()
  const [view, setView] = useState<Selection>(() => ({
    query: "",
    page: Math.max(0, Math.floor(rows.findIndex((r) => r.id === sceneId) / pageSize)),
  }))
  const issues = useMemo(() => numberIssues(rows), [rows])
  const stale = conflict || setupStale(base, project)
  const [recovery, showRecovery] = useState(false)
  const badTitle = titleFields.some((k) => !validTitleDetail(title[k] ?? ""))
  const titleChanged = titleFields.some((k) => (title[k] ?? "") !== (base.titlePage?.[k] ?? ""))
  const changes = useMemo(
    () => rows.filter((row, i) => numberChange(base.scenes[i], row)).length,
    [rows, base],
  )
  const dirty = titleChanged || changes > 0
  const sequenceOk = validSequence(start, digits)
  const count = view.indexes?.length ?? rows.length
  const first = view.page * pageSize
  const visible = Array.from(
    { length: Math.min(pageSize, count - first) },
    (_, i) => view.indexes?.[first + i] ?? first + i,
  )
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = body.current
    if (!list) return
    list.scrollTop = 0
    if (!view.query) list.querySelector('[data-current="true"]')?.scrollIntoView({ block: "nearest" })
  }, [tab, view])
  const exportDraft = () =>
    JSON.stringify({ id: base.id, revision: base.revision, ...setupPatch(base, rows, titleChanged ? title : undefined) }, null, 2)
  useLayoutEffect(() => {
    if (!dirty) return
    const previous = unsentEdits?.current
    if (unsentEdits) unsentEdits.current = exportDraft
    function prevent(e: Event) {
      e.preventDefault()
      if (!busy && e.type === "plotema:before-close") cancel(true)
    }
    window.addEventListener("beforeunload", prevent)
    window.addEventListener("plotema:before-close", prevent)
    return () => {
      if (unsentEdits) unsentEdits.current = previous
      window.removeEventListener("beforeunload", prevent)
      window.removeEventListener("plotema:before-close", prevent)
    }
  }, [base, rows, title, dirty, busy, unsentEdits])
  const leave = () => {
    if (busy) return
    if (dirty) cancel(true)
    else close()
  }
  function update(i: number, patch: Partial<ProductionRow>) {
    const next = rows.slice()
    next[i] = { ...rows[i], ...patch }
    setRows(next)
    remember(undefined)
    fail(undefined)
  }
  function apply(next: ProductionRow[]) {
    remember(rows)
    setRows(next)
    ask(undefined)
    fail(undefined)
    setView({ query: "", page: 0 })
  }
  function plan(action: NumberAction) {
    const result = planNumbers(rows, action, start, digits)
    fail(result.error)
    if (result.error) return
    const indexes = rows.flatMap((r, i) => (r.number === result.rows[i].number ? [] : [i]))
    if (!indexes.length) return
    if (action !== "fill" && indexes.some((i) => rows[i].number)) ask({ action, rows: result.rows, indexes })
    else apply(result.rows)
  }
  function locateIssue() {
    const i = rows.findIndex((r) => issues.has(r.id))
    if (i < 0) return
    open("spNumbering")
    setView({ query: "", page: Math.floor(i / pageSize) })
    requestAnimationFrame(() =>
      body.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus(),
    )
  }
  function save() {
    if (busy || stale || issues.size || badTitle || !dirty) return
    const next = saveSetup(base, project, rows, title)
    if (next === project) return
    submit(next, setupPatch(base, rows, titleChanged ? next.titlePage ?? {} : undefined))
  }
  const header = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = header.current?.closest<HTMLElement>('[role="dialog"]')
    if (!node) return
    node.inert = busy
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault()
        if (!pending && !discard && !recovery) save()
      }
    }
    node.addEventListener("keydown", shortcut)
    return () => node.removeEventListener("keydown", shortcut)
  })
  const problem = stale ? "staleEdit" : badTitle ? "spLimit" : undefined
  const bulkError = failure ?? (!sequenceOk ? "spRange" : undefined)
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || recovery || discard || !!pending}
      onOpenChange={(v) => {
        if (!v && !pending && !discard) leave()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="ss-sheet" aria-label={t("spSetup")} aria-busy={busy}>
          <div ref={header} className="ss-top">
            <BookOpen size={17} />
            <Modal.Heading>{t("spSetup")}</Modal.Heading>
            <span className="ellipsis" dir="auto">
              {base.title}
            </span>
            <Icon label={t("close")} run={leave}>
              <X />
            </Icon>
          </div>
          <Tabs className="ss-tabs" selectedKey={tab} onSelectionChange={(v) => open(v as typeof tab)}>
            <Tabs.ListContainer>
              <Tabs.List aria-label={t("spSetup")}>
                {tabs.map((key) => (
                  <Tabs.Tab key={key} id={key} aria-label={t(key)}>
                    {key === "spNumbering" ? <Hash /> : <FileText />}
                    {t(key)}
                    {(key === "spNumbering" ? issues.size > 0 : badTitle) && (
                      <AlertCircle className="ss-warning" />
                    )}
                    <Tabs.Indicator />
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          {tab === "spTitlePage" ? (
            <TitleDetails title={base.title} page={title} edit={editTitle} />
          ) : (
            <>
              <div className="ss-work">
                <div className="ss-controls">
                  <TextField
                    value={start}
                    onChange={(v) => {
                      begin(v)
                      fail(undefined)
                    }}
                  >
                    <Label>{t("spStart")}</Label>
                    <Input inputMode="numeric" autoComplete="off" />
                  </TextField>
                  <TextField
                    value={digits}
                    onChange={(v) => {
                      pad(v)
                      fail(undefined)
                    }}
                  >
                    <Label>{t("spDigits")}</Label>
                    <Input inputMode="numeric" autoComplete="off" />
                  </TextField>
                  <div className="ss-buttons">
                    <Button
                      variant="secondary"
                      size="sm"
                      isDisabled={!sequenceOk || !rows.some((r) => !r.number)}
                      onPress={() => plan("fill")}
                    >
                      <Hash />
                      {t("spFill")}
                    </Button>
                    <Button
                      variant="tertiary"
                      size="sm"
                      isDisabled={!sequenceOk}
                      onPress={() => plan("replace")}
                    >
                      <ListOrdered />
                      {t("spRenumber")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      isDisabled={!rows.some((r) => r.number && !r.omitted)}
                      onPress={() => plan("clear")}
                    >
                      <Eraser />
                      {t("spClear")}
                    </Button>
                    {prior && (
                      <Icon
                        label={t("undo")}
                        run={() => {
                          setRows(prior)
                          remember(undefined)
                          fail(undefined)
                        }}
                      >
                        <Undo2 />
                      </Icon>
                    )}
                  </div>
                </div>
                {bulkError ? <p role="alert">{t(bulkError)}</p> : <p>{t("spToolsHint")}</p>}
                <div className="ss-filter">
                  <Search size={14} />
                  <Input
                    fullWidth
                    value={view.query}
                    aria-label={t("spSearch")}
                    placeholder={t("spSearch")}
                    onChange={(e) => {
                      const query = e.target.value
                      // Keep the search result stable as an author replaces the number they searched for.
                      setView({
                        query,
                        page: 0,
                        indexes: query.trim() ? matchingScenes(base.scenes, rows, query) : undefined,
                      })
                    }}
                  />
                  {view.query && (
                    <Icon label={t("clear")} run={() => setView({ query: "", page: 0 })}>
                      <X />
                    </Icon>
                  )}
                </div>
                <div className="ss-list" ref={body} key={view.page} role="list" aria-label={t("scenes")}>
                  {!visible.length && <p>{t("noResults")}</p>}
                  {visible.map((i) => {
                    const row = rows[i],
                      scene = base.scenes[i],
                      problem = issues.get(row.id)
                    const original = scene.productionNumber ?? ""
                    return (
                      <div
                        className="ss-scene"
                        role="listitem"
                        key={row.id}
                        data-current={row.id === sceneId}
                        data-omitted={row.omitted}
                      >
                        <div className="ss-ref">
                          <small>{number(i)}</small>
                          <div>
                            <strong className="ellipsis" dir="auto">
                              {scene.title}
                            </strong>
                            <small className="ellipsis" dir="auto">
                              {scene.heading || scene.section}
                            </small>
                          </div>
                        </div>
                        <div className="ss-number">
                          <Input
                            value={row.number}
                            aria-label={t("spNumber") + " · " + number(i)}
                            aria-invalid={!!problem}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder={t("spUnassigned")}
                            onChange={(e) => update(i, { number: e.target.value })}
                          />
                          {original && original !== row.number && (
                            <small className="ellipsis">{t("spBefore") + " · " + original}</small>
                          )}
                        </div>
                        <div className="ss-flags">
                          <Mark
                            index={i}
                            checked={row.omitted}
                            disabled={!row.omitted && (!validSceneNumber(row.number) || !!problem)}
                            label={t("spOmitted")}
                            edit={(omitted) => update(i, { omitted })}
                          />
                          <Mark
                            index={i}
                            checked={row.pageBreak}
                            label={t("spBreak")}
                            edit={(pageBreak) => update(i, { pageBreak })}
                          />
                        </div>
                        {problem && <p role="alert">{t(problem)}</p>}
                      </div>
                    )
                  })}
                </div>
                <div className="ss-page">
                  <span>{t("spOmitHint")}</span>
                  <Pagination size="sm" aria-label={t("scenes")}>
                    <Pagination.Summary aria-live="polite">
                      {count ? first + 1 : 0}–{first + visible.length} / {count}
                    </Pagination.Summary>
                    {count > pageSize && (
                      <Pagination.Content>
                        <Pagination.Item>
                          <Pagination.Previous
                            aria-label={t("readerPrevPage")}
                            isDisabled={!first}
                            onPress={() => setView({ ...view, page: view.page - 1 })}
                          >
                            <Pagination.PreviousIcon />
                          </Pagination.Previous>
                        </Pagination.Item>
                        <Pagination.Item>
                          <Pagination.Next
                            aria-label={t("readerNextPage")}
                            isDisabled={first + pageSize >= count}
                            onPress={() => setView({ ...view, page: view.page + 1 })}
                          >
                            <Pagination.NextIcon />
                          </Pagination.Next>
                        </Pagination.Item>
                      </Pagination.Content>
                    )}
                  </Pagination>
                </div>
              </div>
            </>
          )}
          <div className="ss-bottom">
            {problem || !!error ? (
              <div role="alert">{problem ? t(problem) : explain(t, error)}</div>
            ) : issues.size ? (
              <Button className="ss-warning" variant="ghost" size="sm" onPress={locateIssue}>
                <AlertCircle />
                {t("issues") + " · " + issues.size}
              </Button>
            ) : (
              <small>
                {[titleChanged ? t("spTitlePage") : "", changes ? t("scenes") + " · " + changes : ""]
                  .filter(Boolean)
                  .join("  /  ")}
              </small>
            )}
            <div>
              {dirty && (!!error || stale) && (
                <Button onPress={() => showRecovery(true)} variant="ghost" size="sm">
                  {t("pgCopyChanges")}
                </Button>
              )}
              <Button isDisabled={busy} onPress={leave} variant="tertiary" size="sm">
                {t("cancel")}
              </Button>
              <Button isPending={busy} isDisabled={busy || !!problem || !!issues.size || !dirty} onPress={save} size="sm">
                {t("save")}
              </Button>
            </div>
          </div>
          {recovery && (
            <Popup title={t("pgCopyChanges")} close={() => showRecovery(false)} wide>
              <TextArea rows={12} readOnly aria-label={t("changes")} value={exportDraft()}
                onFocus={(e) => e.target.select()} />
            </Popup>
          )}
          {discard && (
            <Popup
              title={t("unsaved")}
              close={() => cancel(false)}
              submit={close}
              button={t("recDrop")}
              danger
            >
              <p>{t("spDrop")}</p>
            </Popup>
          )}
          {pending && (
            <Popup
              title={t(pending.action === "clear" ? "spClear" : "spRenumber")}
              close={() => ask(undefined)}
              submit={() => apply(pending.rows)}
              disabled={stale}
              danger
              button={t("confirm")}
            >
              <p>{t(pending.action === "clear" ? "spClearHint" : "spReplaceHint")}</p>
              <div className="ss-review">
                <div>
                  <strong>
                    {t("scenes")} · {pending.indexes.length}
                  </strong>
                  <strong>{t("spBefore")}</strong>
                  <span />
                  <strong>{t("spAfter")}</strong>
                </div>
                {pending.indexes.slice(0, 6).map((i) => (
                  <div key={rows[i].id}>
                    <span className="ellipsis">{base.scenes[i].title}</span>
                    <span>{rows[i].number || "—"}</span>
                    <ArrowRight size={13} />
                    <span>{pending.rows[i].number || "—"}</span>
                  </div>
                ))}
                {pending.indexes.length > 6 && <small>+{pending.indexes.length - 6}</small>}
              </div>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
