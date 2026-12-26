import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { CheckCheck, ChevronDown, ChevronLeft, ChevronRight, Languages, Pencil, TriangleAlert } from "lucide-react"
import { commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Block, type Status } from "./model"
import type { RuntimeFilter } from "./runtimeText"
import { Exceptions, languageName, reasons, RuntimeFilters, type Reason } from "./RuntimeStrings"
import type { SavedRevision } from "./ScriptRewrite"
import { Icon, Menu, Popup, SelectionMark, StatusIcon, useReturnFocus } from "./ui"
import { useStoryPage } from "./useStoryPage"
import "./script-approval.css"

const pageSize = 40
const empty: RuntimeFilter = { query: "", status: "", kind: "" }
type Preview = Record<Reason, number> & {
  revision: number
  total: number
  eligible: number
  changed: number
  scenes: number
  limited: boolean
  rows: {
    id: string
    kind: Block["kind"] | "choice"
    sceneId: string
    title: string
    speaker: string
    source: string
    text: string
    status: Status | "missing"
    reason: Reason | null
  }[]
}
function needsTranslation(row: Preview["rows"][number]) {
  return row.reason === "missing" || row.reason === "placeholders"
}

type Props = {
  id: string
  revision: number
  initial: string
  locales: string[]
  edit: (locale: string, lineId: string, sceneId: string) => void
  loading: boolean
  editing: boolean
  editError?: unknown
  saved: (next: SavedRevision) => void
  failed: (error: unknown) => void
  close: () => void
}
type Batch = {
  trigger: Element
  selected?: string[]
  requestId: string
}

export default function ScriptApproval({
  id, revision, initial, locales, edit, loading, editing, editError, saved, failed, close,
}: Props) {
  const t = useT()
  const [locale, choose] = useState(initial)
  const [filter, setFilter] = useState(empty)
  const [offset, turn] = useState(0)
  const [selected, pick] = useState(new Set<string>())
  const [batch, confirm] = useState<Batch>()
  useReturnFocus(batch)
  // Never apply an old result while a new query is waiting for its scan.
  const [query, search] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => search(filter.query), 220)
    return () => clearTimeout(timer)
  }, [filter.query])
  const scope = useMemo(() => ({ id, revision, locale, filter }), [id, revision, locale, filter])
  const request = useMemo(
    () => (query === filter.query ? { ...scope, offset } : undefined),
    [scope, query, filter.query, offset],
  )
  const page = useStoryPage<Preview>(request, "previewScriptApproval")
  const data = page.data
  const list = useRef<HTMLElement>(null)
  const workspace = useRef<HTMLDivElement>(null)
  function move(next: number) {
    // Keep focus inside the modal while its page buttons are temporarily absent.
    workspace.current?.focus({ preventScroll: true })
    turn(next)
  }
  useLayoutEffect(() => {
    if (!data || !list.current || document.activeElement !== workspace.current) return
    const first = list.current.querySelector<HTMLInputElement>('input[type="checkbox"]')
    const target = first ?? list.current
    target.focus({ preventScroll: true })
    first?.closest("article")?.scrollIntoView({ block: "nearest" })
  }, [data])
  const selection = useMemo(() => batch?.selected && { ...scope, selected: batch.selected }, [batch, scope])
  const review = useStoryPage<Preview>(selection, "previewScriptApproval")
  const summary = batch?.selected ? review.data : data
  const issue = page.error || review.error
  const reject = useEffectEvent(failed)
  useEffect(() => {
    const code = (issue as Failure)?.code
    if (code === "conflict" || code === "forbidden") reject(issue)
  }, [issue])
  function narrow(patch: Partial<RuntimeFilter>) {
    setFilter({ ...filter, ...patch })
    pick(new Set())
    turn(0)
  }
  async function apply() {
    if (!batch || !summary || !summary.changed || summary.limited) return
    try {
      const result = await commitScriptRevision<SavedRevision>("applyScriptApproval", {
        ...scope,
        selected: batch.selected,
        expected: summary.changed,
        requestId: batch.requestId,
      })
      saved(result)
    } catch (error) {
      const code = (error as Failure)?.code
      if (code === "conflict" || code === "forbidden") failed(error)
      else throw error
    }
  }
  const action = t(selected.size ? "locApprove" : "rsApprove")
  const count = selected.size || data?.eligible || 0
  const blocked = !!batch || loading || editing
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!blocked}
      isKeyboardDismissDisabled={blocked}
      onOpenChange={(v) => !v && !blocked && close()}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="pa-shell">
        <Modal.Dialog aria-label={t("rsApprove")} className="pa-dialog">
          <Modal.CloseTrigger aria-label={t("close")} isDisabled={blocked} />
          <Modal.Header>
            <CheckCheck size={17} />
            <Modal.Heading>{t("rsApprove")}</Modal.Heading>
            {loading && <Spinner size="sm" aria-label={t("loading")} />}
            <small>
              {t("revision")} {revision}
            </small>
          </Modal.Header>
          <Modal.Body>
            <div ref={workspace} tabIndex={-1} className="rs-workspace" inert={loading}>
              <div className="rs-row rs-tools">
                <div className="rs-row rs-language">
                  <Menu
                    label={t("rsLanguage")}
                    style="rs-select"
                    items={locales.map((id) => ({
                      id,
                      label: languageName(id),
                    }))}
                    select={(tag) => {
                      choose(tag)
                      narrow(empty)
                    }}
                  >
                    <Languages />
                    <span className="ellipsis">{languageName(locale)}</span>
                    <ChevronDown />
                  </Menu>
                </div>
                <RuntimeFilters {...{ locale, filter, narrow }} />
              </div>
              {page.error ? (
                <div className="pa-message" role="alert">
                  {failure(t, page.error)}
                  <Button size="sm" variant="secondary" onPress={page.reload}>
                    {t("retry")}
                  </Button>
                </div>
              ) : !data ? (
                <div className="pa-message">
                  <Spinner aria-label={t("loading")} />
                </div>
              ) : (
                <>
                  <div className="pa-summary" role="status">
                    <strong>
                      {t("findMatches")} · {data.total}
                    </strong>
                    <span>
                      {t("rsPending")} · {data.eligible}
                    </span>
                    <Exceptions data={data} />
                    {!!selected.size && data.rows.some(needsTranslation) && (
                      <span>{t("paEditSelection")}</span>
                    )}
                  </div>
                  {!!editError && <div role="alert" className="pa-summary">{failure(t, editError)}</div>}
                  <section
                    key={offset}
                    ref={list}
                    tabIndex={-1}
                    className="pa-list"
                    aria-label={t("runtimeText")}
                  >
                    {!data.total && <p className="pa-message">{t("noResults")}</p>}
                    {data.rows.map((row) => {
                      const label = row.speaker || t(row.kind === "choice" ? "choiceLabel" : row.kind)
                      return (
                        <article key={row.id}>
                          <div>
                            {!row.reason ? (
                              <SelectionMark
                                label={[t("findSelection"), row.title, row.source].join(" · ")}
                                checked={selected.has(row.id)}
                                set={(checked) => {
                                  const next = new Set(selected)
                                  if (checked) next.add(row.id)
                                  else next.delete(row.id)
                                  pick(next)
                                }}
                              />
                            ) : needsTranslation(row) ? (
                              <Icon label={t("pgTranslate") + " · " + row.title} run={() => edit(locale, row.id, row.sceneId)}>
                                <Pencil size={14} />
                              </Icon>
                            ) : null}
                          </div>
                          <div>
                            <strong dir="auto">{label}</strong>
                            <small dir="auto">{row.title}</small>
                          </div>
                          <div>
                            <span dir="auto">{row.source}</span>
                            {row.text && (
                              <small lang={locale} dir="auto">
                                {row.text}
                              </small>
                            )}
                          </div>
                          <div className="pa-status">
                            {row.status !== "missing" && <StatusIcon status={row.status} />}
                            {row.reason === "placeholders" && <TriangleAlert size={14} />}
                            {t(
                              row.reason
                                ? reasons[row.reason]
                                : row.status === "missing"
                                  ? "rsNoTranslation"
                                  : row.status,
                            )}
                          </div>
                        </article>
                      )
                    })}
                  </section>
                </>
              )}
            </div>
          </Modal.Body>
          <Modal.Footer inert={loading}>
            {data && data.total > pageSize && (
              <div className="row">
                <Icon label={t("pgLocPrev")} disabled={!offset} run={() => move(offset - pageSize)}>
                  <ChevronLeft />
                </Icon>
                <small>
                  {offset + 1}–{offset + data.rows.length} / {data.total}
                </small>
                <Icon
                  label={t("pgLocNext")}
                  disabled={offset + pageSize >= data.total}
                  run={() => move(offset + pageSize)}
                >
                  <ChevronRight />
                </Icon>
              </div>
            )}
            <span className="spacer" />
            <Button
              size="sm"
              aria-label={action}
              isDisabled={!data || !count}
              onPress={({ target }) =>
                confirm({
                  trigger: target,
                  selected: selected.size ? [...selected] : undefined,
                  requestId: uid(),
                })
              }
            >
              <CheckCheck size={15} />
              {action} · {count}
            </Button>
          </Modal.Footer>
          {batch && (
            <Popup
              title={t("sroApprove")}
              close={() => confirm(undefined)}
              button={t("confirm")}
              submit={apply}
              disabled={!summary?.changed || summary.limited}
            >
              {review.error ? (
                <p role="alert">{failure(t, review.error)}</p>
              ) : !summary ? (
                <Spinner aria-label={t("loading")} />
              ) : (
                <>
                  <strong className="pa-count">
                    {locale} · {summary.changed}
                  </strong>
                  <p>
                    {t("scenes")} · {summary.scenes}　{t("revision")} {revision}
                  </p>
                  <p>{t(batch.selected ? "paSelected" : "rsConfirm")}</p>
                  {!batch.selected && (
                    <div className="pa-summary">
                      <Exceptions data={summary} />
                    </div>
                  )}
                  {summary.limited && <p role="alert">{t("pdLimit")}</p>}
                </>
              )}
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
