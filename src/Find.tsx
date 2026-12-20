import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Input, Modal, Pagination, Spinner, Tooltip } from "@heroui/react"
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  CaseSensitive,
  Check,
  ChevronLeft,
  ChevronRight,
  Filter,
  History,
  LockKeyhole,
  Regex,
  Replace,
  Search,
  TriangleAlert,
  WholeWord,
  X,
} from "lucide-react"
import { call, commitScriptRevision } from "./api"
import { useT, failure, type Key } from "./i18n"
import { Icon, SelectionMark } from "./ui"
import { trackChanges } from "./workflow"
import { uid, type Project, type Scene } from "./model"
import { AreaIcon, FindFilters } from "./FindFilters"
import {
  areaKeys,
  asQuery,
  asRequest,
  batchSize,
  defaults,
  fieldLabel,
  initialSelection,
  maxSelected,
  remember,
  rewriteImpact,
  searchErrors,
  searchScopes,
  selectedCount,
  toggleOrdinal,
  validationError,
  type Hit,
  type Filters,
  type Selection,
  type Recent,
  type Preview,
  type Query,
  type Replacement,
  type Results,
  type SearchError,
} from "./findModel"
import "./find.css"

type Script = Pick<Project, "id" | "title" | "revision">
type ScriptReview = {
  source: Script
  requestId: string
  selection: Selection
  query: Query
  changed: number
  fields: number
  pickups: number
  approvals: number
  scenes: number
  firstPage: Results
}
type Props = {
  close: () => void
  recent: Recent[]
  history: (next: Recent[]) => void
} & (
  | {
      paged?: false
      project: Project
      scene: Scene
      groupId?: string
      saved: boolean
      replace: boolean
      change: (project: Project) => void
      open: (hit: Hit) => void
    }
  | {
      paged: true
      project: Script
      scene?: Scene
      change: (base: number, saved: number, count: number) => void
    }
)
type Request = ReturnType<typeof asRequest> & {
  query: ReturnType<typeof asQuery>
  offset: number
  limit: number
  selection?: Selection
}
type Response = { request: Request; data?: Results; issue?: unknown; error?: Key }
function useResults(request: Request, enabled: boolean, paged: boolean) {
  const [response, receive] = useState<Response>()
  useEffect(() => {
    if (!enabled) return
    let active = true
    const timer = setTimeout(
      () => {
        call<Results | SearchError>(paged ? "scriptFind" : "projectSearch", request)
          .then((data) => {
            if (active)
              receive("error" in data ? { request, error: searchErrors[data.error] } : { request, data })
          })
          .catch((issue) => {
            if (active) receive({ request, issue })
          })
      },
      request.offset || request.selection ? 0 : paged ? 420 : 145,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [request, enabled, paged])
  return response?.request === request ? response : undefined
}

function visibleSpace(value: string) {
  return value
    .replaceAll(" ", "·")
    .replaceAll("\t", "⇥")
    .replaceAll("\n", "↵")
    .replaceAll("\r", "␍")
    .replaceAll("\u00a0", "⍽")
    .replaceAll("\u200b", "␣")
}
const invisible = (value: string) => /(^\s|\s$|\s{2}|[\t\n\r\u00a0\u200b])/.test(value)
function Excerpt({ hit, replace, review }: { hit: Hit; replace?: string; review: boolean }) {
  const t = useT()
  const show = replace !== undefined
  const spaces = invisible(hit.match) || (show && invisible(replace))
  const render = (text: string) => (spaces ? visibleSpace(text) : text)
  const next =
    replace !== undefined && replace.length > 200 ? Array.from(replace).slice(0, 200).join("") + "…" : replace
  return (
    <span className="fs-excerpt" dir="auto">
      {hit.before}
      <mark data-remove={show}>{render(hit.match)}</mark>
      {show && !review && (
        <>
          <ArrowRight size={13} />
          <ins>{next ? render(next) : t("delete")}</ins>
        </>
      )}
      {hit.after}
      {review && next !== undefined && (
        <span className="fs-after" dir="auto">
          {hit.rewrittenBefore ?? hit.before}
          <ins>{next ? render(next) : t("delete")}</ins>
          {hit.rewrittenAfter ?? hit.after}
        </span>
      )}
    </span>
  )
}

function Pages({ offset, count, set }: { offset: number; count: number; set: (n: number) => void }) {
  const t = useT()
  const end = Math.min(offset + batchSize, count)
  return (
    <Pagination size="sm" aria-label={t("findRange")} className="fs-pages">
      <Pagination.Summary>
        {offset + 1}–{end} / {count.toLocaleString()}
      </Pagination.Summary>
      <Pagination.Content>
        <Pagination.Item>
          <Pagination.Previous
            aria-label={t("findPrevPage")}
            isDisabled={!offset}
            onPress={() => set(offset - batchSize)}
          >
            <ChevronLeft />
          </Pagination.Previous>
        </Pagination.Item>
        <Pagination.Item>
          <Pagination.Next aria-label={t("findNextPage")} isDisabled={end >= count} onPress={() => set(end)}>
            <ChevronRight />
          </Pagination.Next>
        </Pagination.Item>
      </Pagination.Content>
    </Pagination>
  )
}
export function Find(props: Props) {
  const { project, scene, paged, close, recent, history } = props
  const groupId = paged ? undefined : props.groupId
  const saved = paged || props.saved
  const replace = paged || props.replace
  const t = useT()
  const [filters, set] = useState<Filters>(() => defaults(replace))
  const [mode, enable] = useState(replace),
    [replacement, write] = useState("")
  const [panel, show] = useState(false),
    [selected, select] = useState(initialSelection)
  const [preview, review] = useState<Preview | ScriptReview>(),
    [reviewing, wait] = useState(false)
  const [fault, fail] = useState<string>()
  const [retryable, allowRetry] = useState(false)
  const [offset, page] = useState(0),
    [cursor, point] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const scopes = useMemo(
    () => (paged ? [] : searchScopes(project, scene.id, groupId)),
    [paged, project, scene?.id, groupId],
  )
  const source = useMemo(
    () => (paged ? { id: project.id, revision: project.revision } : asRequest(project, saved)),
    [paged, project, saved],
  )
  // Changing replacement wording does not rescan the document.
  const query = useMemo(
    () => asQuery(filters, scopes, scene?.id ?? "", mode ? "" : undefined),
    [filters, scopes, scene?.id, mode],
  )
  const request = useMemo(
    () => ({
      ...source,
      query: preview?.query ?? query,
      offset,
      limit: batchSize,
      selection: preview?.selection,
    }),
    [source, query, offset, preview],
  )
  const invalid =
    filters.scope && !query.sceneIds
      ? "findChanged"
      : validationError({ ...query, replacement: mode ? replacement : undefined })
  const enabled = !!filters.text.length && !invalid
  const firstPage = preview && "firstPage" in preview && offset === 0 ? preview.firstPage : undefined
  const loaded = useResults(request, enabled && !firstPage, !!paged)
  const result: Response | undefined = firstPage ? { request, data: firstPage } : loaded
  const data = result?.data
  const truncated = !!data?.truncated
  const total = data?.total ?? 0
  const selection = truncated && selected.all ? { all: false, ordinals: [] } : selected
  const checked = useMemo(() => new Set(selection.ordinals), [selection.ordinals])
  const chosen = selectedCount(selection, total)
  const issue =
    preview && preview.source !== project
      ? t("findChanged")
      : (fault ??
        (invalid
          ? t(invalid)
          : result?.error
            ? t(result.error)
            : result?.issue
              ? failure(t, result.issue)
              : undefined))
  const pending = enabled && !result && !issue
  const impacts = useMemo(
    () => (preview && "project" in preview ? rewriteImpact(preview.source, preview.project) : preview),
    [preview],
  )
  const active = data?.hits[cursor]
  const saveQuery = () => history(remember(recent, filters))
  const focus = () => requestAnimationFrame(() => input.current?.focus())
  function jump(n: number, i = 0) {
    page(n)
    point(i)
    if (list.current) list.current.scrollTop = 0
  }
  function update(patch: Partial<Filters>) {
    set((prev) => ({ ...prev, ...patch }))
    fail(undefined)
    select(initialSelection)
    jump(0)
  }
  function reset() {
    const { text, regex, sensitive, words } = filters
    update({ ...defaults(mode), text, regex, sensitive, words })
  }
  function switchMode() {
    const next = !mode
    enable(next)
    update({ area: next ? filters.area || "script" : filters.area === "script" ? "" : filters.area })
    focus()
  }
  function toggle(hit: Hit) {
    const next = toggleOrdinal(selection, hit.ordinal)
    if (next.ordinals.length > maxSelected) {
      fail(t("findCap"))
      return
    }
    fail(undefined)
    select(next)
  }
  function visit(hit: Hit) {
    if (reviewing || preview) return
    saveQuery()
    if (!props.paged) props.open(hit)
  }
  function step(diff: -1 | 1) {
    if (!data?.hits.length) return
    const index = (offset + cursor + diff + total) % total
    const start = Math.floor(index / batchSize) * batchSize
    const pos = index - start
    if (start !== offset) jump(start, pos)
    else point(pos)
  }
  useEffect(() => {
    if (active && list.current)
      list.current.querySelector('[data-current="true"]')?.scrollIntoView({ block: "nearest" })
  }, [active, cursor])
  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "F3") {
      event.preventDefault()
      step(event.key === "ArrowUp" || event.shiftKey ? -1 : 1)
    } else if (event.key === "Enter" && active) {
      event.preventDefault()
      if (mode) toggle(active)
      else visit(active)
    }
  }
  const currentProject = useRef(project)
  useEffect(() => {
    if (currentProject.current !== project) {
      currentProject.current = project
      // An ordinal identifies a match in exactly one draft. Do not silently
      // expand an existing partial selection when that draft changes.
      select((prev) => (prev.all && !prev.ordinals.length ? prev : { all: false, ordinals: [] }))
      jump(0)
    }
  }, [project])
  async function prepare(sel: Selection) {
    if (reviewing || !data || pending || invalid || !selectedCount(sel, total) || (truncated && sel.all))
      return
    wait(true)
    fail(undefined)
    try {
      const options = { ...query, replacement }
      type Report = Pick<
        ScriptReview,
        "fields" | "changed" | "scenes" | "pickups" | "approvals" | "firstPage"
      >
      const next = await call<Replacement | SearchError | Report>(
        paged ? "previewScriptReplace" : "projectReplace",
        {
          limit: paged ? batchSize : undefined,
          ...source,
          query: options,
          selection: sel,
        },
      )
      if ("error" in next) {
        fail(t(searchErrors[next.error]))
        return
      }
      if (!next.changed) {
        fail(t("findNoChange"))
        return
      }
      if (
        currentProject.current !== project ||
        ("project" in next && (next.project.revision !== project.revision || next.project.id !== project.id))
      ) {
        fail(t("findChanged"))
        return
      }
      saveQuery()
      if (paged && !("project" in next)) {
        review({ ...next, source: project, query: options, selection: sel, requestId: uid() })
      } else if (!paged && "project" in next) {
        review({
          ...next,
          project: trackChanges(project, next.project),
          source: project,
          query: options,
          selection: sel,
        })
      } else {
        fail(t("findChanged"))
        return
      }
      jump(0)
      show(false)
    } catch (error) {
      fail(failure(t, error))
    } finally {
      wait(false)
    }
  }
  const [returnPage, back] = useState(0)
  const startReview = (selection: Selection) => {
    back(offset)
    void prepare(selection)
  }
  async function confirm() {
    if (!preview || reviewing || project !== preview.source) return
    if (!props.paged && "project" in preview) {
      props.change(preview.project)
      close()
      return
    }
    if (!props.paged || !("requestId" in preview)) return
    allowRetry(false)
    wait(true)
    fail(undefined)
    try {
      const { id, revision } = preview.source
      const { query, selection, requestId } = preview
      const saved = await commitScriptRevision<{ revision: number }>("applyScriptReplace", {
        id,
        revision,
        requestId,
        query,
        selection,
      })
      props.change(revision, saved.revision, preview.changed)
      close()
    } catch (error) {
      // Only a missing response can be replayed against this review.
      allowRetry(error instanceof Error)
      fail(failure(t, error))
    } finally {
      wait(false)
    }
  }
  function leaveReview() {
    if (reviewing) return
    review(undefined)
    allowRetry(false)
    jump(returnPage)
    fail(undefined)
    focus()
  }
  useEffect(() => {
    if (!preview) return
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault()
        event.stopPropagation()
        leaveReview()
      }
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [preview, returnPage, reviewing])
  const dismiss = () => {
    if (!reviewing) preview ? leaveReview() : close()
  }
  const mark = (key: "sensitive" | "words" | "regex", label: Key, icon: React.ReactNode) => (
    <Tooltip delay={400}>
      <Button
        variant={filters[key] ? "secondary" : "ghost"}
        size="sm"
        isIconOnly
        aria-pressed={filters[key]}
        aria-label={t(label)}
        onPress={() => update({ [key]: !filters[key] })}
      >
        {icon}
      </Button>
      <Tooltip.Content>{t(label)}</Tooltip.Content>
    </Tooltip>
  )
  const partial = selection.ordinals.length > 0 && chosen > 0 && chosen < total
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!reviewing}
      isKeyboardDismissDisabled={reviewing || !!preview}
      onOpenChange={(v) => {
        if (!v) dismiss()
      }}
    >
      <Modal.Container size="full" placement="center" className="fs-shell">
        <Modal.Dialog
          aria-label={t(preview ? "findReview" : mode ? "findHeading" : "projectSearch")}
          className="fs-dialog"
          data-panel={panel}
          data-review={!!preview}
        >
          <div className="row fs-head">
            {preview ? (
              <Icon label={t("findEdit")} run={leaveReview} disabled={reviewing}>
                <ArrowLeft />
              </Icon>
            ) : (
              <Search size={16} />
            )}
            <h2>{t(preview ? "findReview" : mode ? "findHeading" : "projectSearch")}</h2>
            <small className="ellipsis fs-project">{project.title}</small>
            <span className="spacer" />
            {!preview && !paged && (
              <Button size="sm" variant="tertiary" isDisabled={reviewing} onPress={switchMode}>
                {mode ? <Search /> : <Replace />}
                {t(mode ? "projectSearch" : "replace")}
              </Button>
            )}
            <Icon label={t("close")} run={close} disabled={reviewing}>
              <X />
            </Icon>
          </div>
          {!preview ? (
            <div className="fs-search" inert={reviewing}>
              <div className="fs-query row">
                <Input
                  aria-label={t("search")}
                  autoFocus
                  ref={input}
                  placeholder={t("findEnter")}
                  autoComplete="off"
                  value={filters.text}
                  onChange={(e) => update({ text: e.target.value })}
                  onKeyDown={keys}
                />
                {filters.text && (
                  <Icon
                    label={t("clear")}
                    run={() => {
                      update({ text: "" })
                      focus()
                    }}
                  >
                    <X />
                  </Icon>
                )}
                <span className="fs-toggles">
                  {mark("sensitive", "matchCase", <CaseSensitive />)}
                  {mark("words", "findWords", <WholeWord />)}
                  {mark("regex", "findRegex", <Regex />)}
                </span>
              </div>
              {mode && (
                <div className="fs-query fs-replace row">
                  <Input
                    aria-label={t("replace")}
                    placeholder={t("replace")}
                    autoComplete="off"
                    value={replacement}
                    onChange={(e) => {
                      write(e.target.value)
                      fail(undefined)
                    }}
                    onKeyDown={keys}
                  />
                  {replacement && (
                    <Icon
                      label={t("clear") + " · " + t("replace")}
                      run={() => {
                        write("")
                        fail(undefined)
                      }}
                    >
                      <X />
                    </Icon>
                  )}
                </div>
              )}
              {(mode || filters.regex) && (
                <small>
                  {[filters.regex && t("findRegexHint"), mode && t("findLiteral")].filter(Boolean).join(" ")}
                </small>
              )}
            </div>
          ) : (
            <div className="fs-summary">
              <div className="row fs-diff">
                <del>{invisible(filters.text) ? visibleSpace(filters.text) : filters.text}</del>
                <ArrowRight />
                <ins>{invisible(replacement) ? visibleSpace(replacement) : replacement || t("delete")}</ins>
              </div>
              <div className="row fs-metrics">
                <span>
                  {t("findMatches")} <b>{preview.changed}</b>
                </span>
                <span>
                  {t("findFields")} <b>{preview.fields}</b>
                </span>
                <span data-warn={!!impacts?.pickups}>
                  {t("findPickups")} <b>{impacts?.pickups}</b>
                </span>
                <span data-warn={!!impacts?.approvals}>
                  {t("findApprovals")} <b>{impacts?.approvals}</b>
                </span>
              </div>
            </div>
          )}
          <div className="fs-body" inert={reviewing}>
            {!preview && (
              <FindFilters
                {...{ scene, scopes, mode, reset }}
                project={paged ? undefined : project}
                script={paged ? source : undefined}
                value={filters}
                set={update}
                results={data}
              />
            )}
            <section className="fs-main">
              <div className="fs-results-head row">
                {!preview && (
                  <Button
                    size="sm"
                    variant={panel ? "secondary" : "ghost"}
                    aria-label={t("findFilters")}
                    aria-pressed={panel}
                    className="fs-menu"
                    onPress={() => show(!panel)}
                  >
                    <Filter />
                    {t(panel ? "findDisplay" : "findFilters")}
                  </Button>
                )}
                {mode && !preview && !!total && !truncated && (
                  <SelectionMark
                    label={t(chosen === total ? "findExclude" : "findInclude")}
                    checked={chosen === total}
                    partial={partial}
                    set={(all) => {
                      select({ all, ordinals: [] })
                      fail(undefined)
                    }}
                  />
                )}
                <b>{preview ? t("findChange") : t(filters.area ? areaKeys[filters.area] : "findMatches")}</b>
                <small role="status">
                  {pending ? t("findPending") : data ? total.toLocaleString() + (truncated ? "+" : "") : ""}
                </small>
                <span className="spacer" />
                {data && total > batchSize && <Pages offset={offset} count={total} set={(n) => jump(n)} />}
                {!preview && !!total && (
                  <span className="fs-nav">
                    <Icon label={t("findPrev")} run={() => step(-1)}>
                      <ArrowUp />
                    </Icon>
                    <Icon label={t("findNext")} run={() => step(1)}>
                      <ArrowDown />
                    </Icon>
                  </span>
                )}
              </div>
              {(issue || truncated) && (
                <div className="fs-error row" role="alert">
                  <TriangleAlert size={15} />
                  {issue || t("findLimit")}
                </div>
              )}
              <div className="fs-rows" ref={list}>
                {!enabled && !invalid && (
                  <div className="fs-intro">
                    {recent.length ? (
                      <>
                        <div className="row spread">
                          <h3>{t("findRecent")}</h3>
                          <Button size="sm" variant="ghost" onPress={() => history([])}>
                            {t("findClear")}
                          </Button>
                        </div>
                        {recent.map((x) => (
                          <Button
                            variant="ghost"
                            size="sm"
                            key={x.text}
                            onPress={() => {
                              update(x)
                              focus()
                            }}
                          >
                            <History />
                            <span className="ellipsis">{x.text}</span>
                            {x.regex && <Regex />}
                            {x.sensitive && <CaseSensitive />}
                            {x.words && <WholeWord />}
                          </Button>
                        ))}
                      </>
                    ) : (
                      <div className="fs-empty">
                        <Search size={26} />
                        <b>{t("findEnter")}</b>
                        <small>{t(mode ? "findRestrict" : "findIntro")}</small>
                      </div>
                    )}
                  </div>
                )}
                {pending && (
                  <div className="fs-empty">
                    <Spinner size="sm" aria-label={t("findPending")} />
                  </div>
                )}
                {data && !total && (
                  <div className="fs-empty">
                    <Search size={22} />
                    <b>{t("noResults")}</b>
                    {!preview && (
                      <Button variant="tertiary" size="sm" onPress={reset}>
                        {t("findReset")}
                      </Button>
                    )}
                  </div>
                )}
                {data?.hits.map((hit, index) => {
                  const isSelected = selection.all !== checked.has(hit.ordinal)
                  const label = [
                    t(areaKeys[hit.area]),
                    hit.title,
                    fieldLabel(hit, t),
                    hit.detail || hit.locale,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                  const block = (
                    <span className="fs-content">
                      <span className="fs-meta">
                        <AreaIcon area={hit.area} />
                        <strong className="ellipsis">{hit.title}</strong>
                        <small className="ellipsis">
                          {[fieldLabel(hit, t), hit.detail || hit.locale].filter(Boolean).join(" · ")}
                        </small>
                        {!hit.editable && <LockKeyhole size={12} aria-label={t("findReadOnly")} />}
                      </span>
                      <Excerpt hit={hit} replace={mode ? replacement : undefined} review={!!preview} />
                    </span>
                  )
                  return (
                    <div
                      key={hit.ordinal}
                      data-current={cursor === index}
                      data-selected={mode && !preview ? isSelected : undefined}
                      className="fs-hit"
                    >
                      {!preview && mode && (
                        <SelectionMark
                          label={t("findSelection") + " " + (hit.ordinal + 1)}
                          checked={isSelected}
                          set={() => toggle(hit)}
                        />
                      )}
                      {preview ? (
                        block
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="fs-result"
                          aria-label={label + " · " + hit.match}
                          onFocus={() => point(index)}
                          onPress={() =>
                            mode ? startReview({ all: false, ordinals: [hit.ordinal] }) : visit(hit)
                          }
                        >
                          {block}
                          {mode ? <Replace /> : <ArrowUpRight />}
                        </Button>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>
          </div>
          <div className="fs-footer row">
            {preview ? (
              <>
                <small>
                  {"scenes" in preview && (
                    <>
                      {t("scenes")} · {preview.scenes} ·{" "}
                    </>
                  )}
                  {t("findNote")}
                </small>
                <span className="spacer" />
                <Button autoFocus size="sm" variant="tertiary" onPress={leaveReview} isDisabled={reviewing}>
                  {t("back")}
                </Button>
                <Button
                  size="sm"
                  isDisabled={
                    reviewing || !total || pending || project !== preview.source || (!!issue && !retryable)
                  }
                  onPress={() => void confirm()}
                >
                  {reviewing ? <Spinner size="sm" /> : <Check />}
                  {t("confirm")}
                </Button>
              </>
            ) : mode ? (
              <>
                <small>
                  {t("findChosen")} · {Math.max(chosen, 0).toLocaleString()}
                </small>
                <span className="spacer" />
                <Button size="sm" variant="ghost" isDisabled={reviewing} onPress={close}>
                  {t("cancel")}
                </Button>
                <Button
                  size="sm"
                  isDisabled={reviewing || !data || chosen <= 0 || !!invalid || (truncated && selection.all)}
                  onPress={() => startReview(selection)}
                >
                  {reviewing ? <Spinner size="sm" /> : <Replace />}
                  {t(selection.all && !selection.ordinals.length ? "replaceAll" : "findOne")}
                </Button>
              </>
            ) : (
              <>
                <small>
                  {active ? [t(areaKeys[active.area]), fieldLabel(active, t)].join(" · ") : t("findIntro")}
                </small>
                <span className="spacer" />
                <Button
                  variant="secondary"
                  size="sm"
                  isDisabled={!active}
                  onPress={() => active && visit(active)}
                >
                  {t("findGo")}
                  <ArrowUpRight />
                </Button>
              </>
            )}
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
