import { useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from "react"
import { Button, Modal, Pagination, SearchField, Spinner, Table } from "@heroui/react"
import { ArrowUpRight, Download, Languages, ListFilter, Table2, X } from "lucide-react"
import { call, csvParts, type Failure } from "./api"
import { failure, languages, useGridLabels, useT } from "./i18n"
import { sceneLabel, type Scene, type Status, type Voice } from "./model"
import { Icon, PageJump, SelectionMark } from "./ui"
import { ScriptLineFilters, lineRequest, useLineLabel, type LineFilter } from "./ScriptLineFilters"
import "./script-dialogue.css"

type Row = {
  id: string
  sceneId: string
  scene: string
  position: number
  productionNumber?: string
  omitted: boolean
  speaker: string
  listener: string
  text: string
  direction: string
  status: Status
  voice: Voice
  translation: string
  translationStatus: Status | "missing"
  tags: string
  assignee: string
}
type Page = { rows: Row[]; total: number; offset: number; pageSize: number; csvMaxRows?: number }
type Part = { text: string; count: number; total: number; bytes: number }
type Scope = { query: string; filter?: LineFilter; omitted: boolean; offset: number }
export type DialogueSession = { id: string; revision: number; scope: Scope; selected: Set<string> }
type Props = {
  id: string
  revision: number
  title: string
  scene?: Scene
  session: RefObject<DialogueSession | undefined>
  close: () => void
  denied: () => void
  open: (sceneId: string, lineId: string, locale?: string) => void
}

export default function ScriptDialogue({ id, revision, title, scene, session, close, denied, open }: Props) {
  const t = useT(),
    l = useGridLabels()
  const [scope, setScope] = useState<Scope>(() => {
    const saved = session.current
    if (saved?.id !== id) return { query: "", omitted: true, offset: 0 }
    return saved.revision === revision ? saved.scope : { ...saved.scope, offset: 0 }
  })
  const [selected, select] = useState(() => {
    const saved = session.current
    return saved?.id === id && saved.revision === revision ? saved.selected : new Set<string>()
  })
  const [filtering, showFilters] = useState(false)
  const [attempt, retry] = useState(0)
  const [progress, report] = useState<number>()
  const [exportError, fail] = useState<unknown>()
  const task = useRef<AbortController | undefined>(undefined)
  const viewport = useRef<HTMLDivElement>(null)
  const { query, omitted, offset, filter } = scope
  const language = filter?.locale
  const label = useLineLabel(filter)
  const request = useMemo(
    () => ({
      id,
      revision,
      query: query.trim(),
      omitted,
      lineFilter: lineRequest(filter),
    }),
    [id, revision, query, omitted, filter],
  )
  const [result, receive] = useState<{
    request: typeof request
    offset: number
    data?: Page
    error?: unknown
  }>()
  const current = result?.request === request && result.offset === offset ? result : undefined
  const page = current?.data
  const deny = useEffectEvent(denied)
  useEffect(() => {
    session.current = { id, revision, scope, selected }
  }, [session, id, revision, scope, selected])
  useEffect(() => () => task.current?.abort(), [])
  useEffect(() => {
    let live = true
    const timer = setTimeout(
      () => {
        call<Page>("scriptDialogue", { ...request, offset })
          .then((data) => {
            if (!live) return
            receive({ request, offset, data })
            if (viewport.current) viewport.current.scrollTop = 0
          })
          .catch((error) => {
            if (!live) return
            if ((error as Failure)?.code === "forbidden") deny()
            else receive({ request, offset, error })
          })
      },
      request.query ? 160 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [request, offset, attempt])

  const busy = progress !== undefined
  const rows = page?.rows ?? []
  const marked = rows.filter((row) => selected.has(row.id)).length
  const size = selected.size || page?.total || 0
  const csvLabel = "CSV · " + size
  const error = current?.error || exportError
  const stale = (error as Failure)?.code === "conflict"
  function toggle(lines: Row[], checked: boolean) {
    const next = new Set(selected)
    for (const row of lines) {
      if (checked) next.add(row.id)
      else next.delete(row.id)
    }
    select(next)
  }
  // React Aria can move focus from the marker to its row before keyup.
  // Match the full dialogue grid and toggle exactly once on keydown.
  function shortcuts(event: React.KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    if (busy || target.closest("button")) return
    const id = target.closest<HTMLElement>("[data-line-id]")?.dataset.lineId
    const row = rows.find((r) => r.id === id)
    if (!row) return
    if (event.key === " ") {
      if (!event.repeat) toggle([row], !selected.has(row.id))
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !row.omitted) {
      open(row.sceneId, row.id)
    } else if (event.key === "F2" && !row.omitted) {
      open(row.sceneId, row.id, language)
    } else return
    event.preventDefault()
    event.stopPropagation()
  }
  function change(values: Partial<Scope>) {
    setScope({ ...scope, offset: 0, ...values })
    fail(undefined)
  }
  async function exportCsv() {
    if (!page || !size || task.current) return
    const job = new AbortController()
    task.current = job
    const lineIds = selected.size ? [...selected] : undefined
    const parts = csvParts()
    // Leave the field out when the server only supports the original 512-row protocol.
    const maxRows = page.csvMaxRows && Math.min(page.csvMaxRows, 8192)
    let count = 0,
      bytes = 0
    report(0)
    fail(undefined)
    try {
      while (count < size) {
        const part = await call<Part>(
          "scriptDialogue",
          { ...request, offset: count, csv: { bytes, lineIds, maxRows } },
          job.signal,
        )
        if (job.signal.aborted) return
        if (
          part.total !== size ||
          !Number.isSafeInteger(part.count) ||
          part.count <= 0 ||
          part.count > (maxRows ?? 512) ||
          count + part.count > size ||
          !part.text ||
          typeof part.text !== "string" ||
          part.bytes > 64 * 1024 * 1024
        )
          throw { code: "invalid" }
        if (part.bytes !== bytes + parts.append(part.text)) throw { code: "invalid" }
        bytes = part.bytes
        count += part.count
        report(count)
      }
      await parts.save([title, language].filter(Boolean).join(" - "))
    } catch (reason) {
      if (job.signal.aborted) return
      if ((reason as Failure)?.code === "forbidden") denied()
      else fail(reason)
    } finally {
      if (job === task.current) {
        task.current = undefined
        report(undefined)
      }
    }
  }

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || filtering}
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Modal.Container placement="center" size="full">
        <Modal.Dialog aria-label={t("dialogue")} className="pd-sheet">
          <header className="row">
            <Table2 size={17} />
            <strong>{t("dialogue")}</strong>
            <span className="ellipsis">{title}</span>
            <span className="spacer" />
            <small>
              {t("revision")} {revision}
            </small>
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </header>
          <div className="pd-tools row wrap">
            <SearchField
              aria-label={language ? t("pgSearchPair") : t("search")}
              value={query}
              isDisabled={busy || !!selected.size}
              onChange={(v) => change({ query: v })}
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input maxLength={160} placeholder={language ? t("pgSearchPair") : t("search")} />
                <SearchField.ClearButton aria-label={t("clear")} />
              </SearchField.Group>
            </SearchField>
            <Button
              size="sm"
              variant={label ? "secondary" : "ghost"}
              isDisabled={busy || !!selected.size}
              onPress={() => showFilters(true)}
            >
              <ListFilter />
              <span className="ellipsis">{[t("filter"), label].filter(Boolean).join(" · ")}</span>
            </Button>
            {!busy && !selected.size && (
              <SelectionMark
                caption
                label={t("cbOmitted")}
                checked={omitted}
                set={(v) => change({ omitted: v })}
              />
            )}
            <span className="spacer" />
            {!!selected.size && !busy && (
              <Button size="sm" variant="ghost" onPress={() => select(new Set())}>
                <X />
                {t("findExclude")} · {selected.size}
              </Button>
            )}
            {busy ? (
              <>
                <span role="status">
                  {progress} / {size}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    task.current?.abort()
                    task.current = undefined
                    report(undefined)
                  }}
                >
                  {t("cancel")}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                isDisabled={!page || !size || stale}
                aria-label={(selected.size ? l("exportSelected") : l("exportAll")) + " · " + csvLabel}
                onPress={() => void exportCsv()}
              >
                <Download />
                {csvLabel}
              </Button>
            )}
          </div>
          {!!error && (
            <div role="alert" className="row pd-error">
              {stale ? t("pgChanged") : failure(t, error)}
              {!stale && !!current?.error && (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    receive(undefined)
                    retry(attempt + 1)
                  }}
                >
                  {t("retry")}
                </Button>
              )}
            </div>
          )}
          {!rows.length ? (
            <div className="pd-empty" role="status">
              {page ? t("noResults") : !error && <Spinner aria-label={t("loading")} />}
            </div>
          ) : (
            <Table variant="secondary" className="pd-table">
              <Table.ScrollContainer
                ref={viewport}
                className="pd-scroll"
                inert={busy}
                onKeyDownCapture={shortcuts}
              >
                <Table.Content key={offset} keyboardNavigationBehavior="arrow" aria-label={t("dialogue")}>
                  <Table.Header>
                    <Table.Column id="select" aria-label={l("selectPage")}>
                      <SelectionMark
                        label={l("selectPage")}
                        checked={marked === rows.length}
                        partial={!!marked && marked < rows.length}
                        set={(v) => toggle(rows, v)}
                      />
                    </Table.Column>
                    <Table.Column id="scene">{t("scene")}</Table.Column>
                    <Table.Column id="speaker">{t("speakerLabel")}</Table.Column>
                    <Table.Column id="source" isRowHeader>
                      {l("source")}
                    </Table.Column>
                    {language ? (
                      <Table.Column id="translation">{languages[language] ?? language}</Table.Column>
                    ) : null}
                    <Table.Column id="status">{t("status")}</Table.Column>
                    <Table.Column id="more">{t("direction")}</Table.Column>
                  </Table.Header>
                  <Table.Body>
                    {rows.map((row) => {
                      const number = sceneLabel(row, row.position)
                      const key = number + " · " + (row.speaker || t("psNone")) + " · " + row.id
                      return (
                        <Table.Row
                          key={row.id}
                          id={row.id}
                          textValue={row.text || row.id}
                          data-line-id={row.id}
                          data-checked={selected.has(row.id)}
                          data-cut={row.omitted}
                        >
                          <Table.Cell>
                            {/* Keep direct focus on the requested marker. Otherwise the grid can
                                restore the first row before a keyboard user selects this one. */}
                            <span onFocus={(event) => event.stopPropagation()}>
                              <SelectionMark
                                label={l("selected") + " · " + key}
                                checked={selected.has(row.id)}
                                set={(v) => toggle([row], v)}
                              />
                            </span>
                          </Table.Cell>
                          <Table.Cell>
                            <small>
                              {number}
                              {row.omitted && " · " + t("spOmitted")}
                            </small>
                            <bdi>{row.scene}</bdi>
                          </Table.Cell>
                          <Table.Cell>
                            <strong>
                              <bdi>{row.speaker || t("psNone")}</bdi>
                            </strong>
                            {row.listener && (
                              <small>
                                → <bdi>{row.listener}</bdi>
                              </small>
                            )}
                          </Table.Cell>
                          <Table.Cell>
                            <div className="pd-line">
                              <div>
                                <bdi dir="auto">{row.text}</bdi>
                                <small>{row.id}</small>
                              </div>
                              {!row.omitted && (
                                <Icon label={l("open") + " · " + key} run={() => open(row.sceneId, row.id)}>
                                  <ArrowUpRight />
                                </Icon>
                              )}
                            </div>
                          </Table.Cell>
                          {language ? (
                            <Table.Cell>
                              <div className="pd-line">
                                <div>
                                  <bdi dir="auto">{row.translation}</bdi>
                                  <small>
                                    {row.translationStatus === "missing"
                                      ? l("missing")
                                      : t(row.translationStatus)}
                                  </small>
                                </div>
                                {!row.omitted && (
                                  <Icon
                                    label={t("pgTranslate") + " · " + key}
                                    run={() => open(row.sceneId, row.id, language)}
                                  >
                                    <Languages />
                                  </Icon>
                                )}
                              </div>
                            </Table.Cell>
                          ) : null}
                          <Table.Cell>
                            {t(row.status)}
                            <small data-voice={row.voice}>{t(row.voice)}</small>
                          </Table.Cell>
                          <Table.Cell>
                            <bdi>{row.direction}</bdi>
                            {!!row.assignee && (
                              <small>
                                {t("assignee")} · {row.assignee}
                              </small>
                            )}
                            {!!row.tags && (
                              <small>
                                {t("tags")} · {row.tags}
                              </small>
                            )}
                          </Table.Cell>
                        </Table.Row>
                      )
                    })}
                  </Table.Body>
                </Table.Content>
              </Table.ScrollContainer>
            </Table>
          )}
          <footer className="row wrap">
            <span role="status">
              {l("selected")} · {selected.size}
            </span>
            <span className="spacer" />
            {page && !busy && (
              <PageJump className="pd-jump" key={offset} data={page} jump={(offset) => change({ offset })} />
            )}
            <Pagination size="sm" aria-label={t("lines")}>
              <Pagination.Summary>
                {page && (page.total ? offset + 1 + "–" + (offset + rows.length) + " / " + page.total : "0")}
              </Pagination.Summary>
              <Pagination.Content>
                <Pagination.Item>
                  <Pagination.Previous
                    aria-label={l("previous")}
                    isDisabled={!page || !offset || busy}
                    onPress={() => page && change({ offset: offset - page.pageSize })}
                  >
                    <Pagination.PreviousIcon />
                  </Pagination.Previous>
                </Pagination.Item>
                <Pagination.Item>
                  <Pagination.Next
                    aria-label={l("next")}
                    isDisabled={!page || offset + rows.length >= page.total || busy}
                    onPress={() => page && change({ offset: offset + page.pageSize })}
                  >
                    <Pagination.NextIcon />
                  </Pagination.Next>
                </Pagination.Item>
              </Pagination.Content>
            </Pagination>
          </footer>
          {filtering && (
            <ScriptLineFilters
              dialogueOnly
              source={{ id, revision }}
              scene={scene}
              initial={filter}
              apply={(filter) => {
                showFilters(false)
                change({ filter })
              }}
              close={() => showFilters(false)}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
