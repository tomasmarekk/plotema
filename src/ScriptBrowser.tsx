import { useEffect, useRef, useState } from "react"
import { Button, ListBox, Modal, Pagination, SearchField, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  Pencil,
  Undo2,
} from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { sceneLabel, type Project, type Scene, type Status, type Summary } from "./model"
import type { Access, Opened } from "./projectAccess"
import { Chapter } from "./ReadingChapter"
import { Icon, Menu, StatusIcon } from "./ui"
import "./script-browser.css"

type Row = Pick<Scene, "id" | "title" | "heading" | "status" | "omitted"> & {
  position: number
  number: string | null
}
type Page = {
  revision: number
  title: string
  total: number
  matches: number
  offset: number
  pageSize: number
  rows: Row[]
}
type Place = {
  query: string
  status?: Status
  offset: number
  locate?: string
  index?: number
}
type Content = { revision: number; scene: Scene; speakers: Record<string, string> }
type Props = {
  entry: Summary
  managed?: boolean
  close: () => void
  open: (project: Project, sceneId: string, access: Access) => void
}

const start: Place = { query: "", offset: 0 }
const statuses = ["all", "draft", "review", "final"] as const

export default function ScriptBrowser({ entry, managed, open, close }: Props) {
  const t = useT()
  const id = entry.id
  const revision = useRef<number | undefined>(undefined)
  const [place, setPlace] = useState(start)
  const [trail, remember] = useState<Place[]>([])
  const [page, setPage] = useState<Page>()
  const [index, select] = useState(0)
  const [content, show] = useState<Content>()
  const [issue, fail] = useState<unknown>()
  const [busy, wait] = useState(false)
  const [listOnly, list] = useState(false)
  const sidebar = useRef<HTMLElement>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function visit(next: Place) {
    setPage(undefined)
    show(undefined)
    setPlace(next)
  }
  function filter(query: string, status?: Status) {
    remember([])
    visit({ query, status, offset: 0 })
  }
  function turn(direction: number, index = 0) {
    if (!page) return
    visit({
      query: place.query,
      status: place.status,
      offset: page.offset + direction * page.pageSize,
      index,
    })
  }
  function step(direction: number) {
    if (!page) return
    const next = index + direction
    if (page.rows[next]) select(next)
    else turn(direction, direction === 1 ? 0 : page.pageSize - 1)
  }
  function follow(target: string) {
    if (!page || !target) return
    remember([...trail.slice(-31), { query: place.query, status: place.status, offset: page.offset, index }])
    visit({ ...start, locate: target })
  }
  function back() {
    const prior = trail.at(-1)
    if (!prior) return
    remember(trail.slice(0, -1))
    list(false)
    visit(prior)
  }
  function reload() {
    revision.current = undefined
    fail(undefined)
    filter("")
  }

  // Pin the first successful page. Slow searches and scene reads must not
  // replace a newer selection, even if the requests finish out of order.
  useEffect(() => {
    let active = true
    const { query, status, offset, locate } = place
    const timer = window.setTimeout(
      () => {
        void call<Page>("scriptPage", { id, revision: revision.current, query, status, offset, locate })
          .then((next) => {
            if (!active) return
            revision.current = next.revision
            const row = locate ? next.rows.findIndex((r) => r.id === locate) : (place.index ?? 0)
            select(Math.max(0, row))
            setPage(next)
          })
          .catch((error) => {
            if (active) fail(error)
          })
      },
      query && !offset && place.index === undefined ? 160 : 0,
    )
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [id, place])
  const row = page?.rows[index]
  useEffect(() => {
    if (!row || !page) return
    let active = true
    show(undefined)
    void call<Content>("scriptScene", {
      id,
      revision: page.revision,
      position: row.position,
      sceneId: row.id,
    })
      .then((result) => {
        if (active) show(result)
      })
      .catch((error) => {
        if (active) fail(error)
      })
    return () => {
      active = false
    }
  }, [id, page, row])
  useEffect(() => {
    if (row) sidebar.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [row, listOnly])

  const current =
    content && content.revision === page?.revision && content.scene.id === row?.id ? content : undefined
  async function edit() {
    if (!current || busy) return
    wait(true)
    try {
      const { project, access }: Opened = managed
        ? await call<Opened>("openProject", { id })
        : { project: await call<Project>("get", { id }), access: "owner" }
      if (!mounted.current) return
      if (access === "reviewer") throw { code: "forbidden" }
      if (project.revision !== current.revision || !project.scenes.some((s) => s.id === current.scene.id))
        throw { code: "conflict" }
      open(project, current.scene.id, access)
    } catch (error) {
      if (mounted.current) {
        fail(error)
        wait(false)
      }
    }
  }
  const stale = (issue as { code?: string } | undefined)?.code === "conflict"
  const status = place.status ?? "all"
  const range =
    page && page.rows.length
      ? page.offset + 1 + "–" + (page.offset + page.rows.length) + " / " + page.matches
      : "0"
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(visible) => {
        if (!visible && !busy) close()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-browser" aria-label={t("pgBrowse")}>
          <header className="pg-head row">
            <Icon label={t("projects")} disabled={busy} run={close}>
              <ArrowLeft />
            </Icon>
            {!issue && (
              <Icon className="pg-toggle" label={t("scenes")} disabled={busy} run={() => list(!listOnly)}>
                <PanelLeft />
              </Icon>
            )}
            <strong className="ellipsis">{issue ? t("pgBrowse") : (page?.title ?? entry.title)}</strong>
            {page && !issue && (
              <small>
                {t("revision")} {page.revision} · {t("scenes")} {page.total}
              </small>
            )}
            <div className="spacer" />
            {!issue && (
              <Button
                aria-label={t("spToScript")}
                size="sm"
                isDisabled={busy || !current}
                onPress={() => void edit()}
              >
                {busy ? <Spinner size="sm" /> : <Pencil size={14} />}
                <span>{t("spToScript")}</span>
              </Button>
            )}
          </header>
          {issue ? (
            <div className="pg-message" role="alert">
              <p>{stale ? t("pgChanged") : failure(t, issue)}</p>
              <Button variant="secondary" onPress={reload}>
                {t(stale ? "latest" : "retry")}
              </Button>
            </div>
          ) : (
            <div className="pg-body" data-list={listOnly}>
              <aside ref={sidebar}>
                <SearchField
                  aria-label={t("spSearch")}
                  isDisabled={busy}
                  value={place.query}
                  onChange={(q) => filter(q, place.status)}
                >
                  <SearchField.Group>
                    <SearchField.SearchIcon />
                    <SearchField.Input maxLength={160} placeholder={t("spSearch")} />
                    <SearchField.ClearButton aria-label={t("clear")} />
                  </SearchField.Group>
                </SearchField>
                <div className="row pg-filters">
                  <strong>{t("scenes")}</strong>
                  <div className="spacer" />
                  <Menu
                    label={t("status")}
                    items={statuses.map((id) => ({
                      id,
                      label: t(id),
                      icon: status === id ? <Check /> : undefined,
                      disabled: busy,
                    }))}
                    select={(value) => filter(place.query, value === "all" ? undefined : (value as Status))}
                  >
                    {status !== "all" && <StatusIcon status={status} />}
                    {t(status)}
                    <ChevronDown size={14} />
                  </Menu>
                </div>
                {page?.rows.length ? (
                  <ListBox
                    aria-label={t("scenes")}
                    className="pg-list"
                    selectionMode="single"
                    disallowEmptySelection
                    selectedKeys={row ? [row.id] : []}
                    onSelectionChange={(keys) => {
                      if (busy || keys === "all" || !keys.size) return
                      const next = page.rows.findIndex((r) => keys.has(r.id))
                      if (next >= 0) select(next)
                    }}
                  >
                    {page.rows.map((r, i) => (
                      <ListBox.Item
                        key={r.id}
                        id={r.id}
                        textValue={r.title}
                        isDisabled={busy}
                        onPress={() => {
                          select(i)
                          list(false)
                        }}
                      >
                        <span className="pg-num">
                          {sceneLabel({ productionNumber: r.number ?? undefined }, r.position)}
                        </span>
                        <span className="pg-title">
                          <strong className="ellipsis">{r.omitted ? t("spOmitted") : r.title}</strong>
                          {r.heading && !r.omitted && <small className="ellipsis">{r.heading}</small>}
                        </span>
                        <StatusIcon status={r.status} />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                ) : (
                  <div className="pg-message">
                    {page ? t("noResults") : <Spinner aria-label={t("loading")} />}
                  </div>
                )}
                <Pagination aria-label={t("scenes")} size="sm">
                  <Pagination.Summary aria-live="polite">{page ? range : ""}</Pagination.Summary>
                  <Pagination.Content>
                    <Pagination.Item>
                      <Pagination.Previous
                        aria-label={t("readerPrevPage")}
                        isDisabled={busy || !page?.offset}
                        onPress={() => turn(-1)}
                      >
                        <Pagination.PreviousIcon />
                      </Pagination.Previous>
                    </Pagination.Item>
                    <Pagination.Item>
                      <Pagination.Next
                        aria-label={t("readerNextPage")}
                        isDisabled={busy || !page || page.offset + page.pageSize >= page.matches}
                        onPress={() => turn(1)}
                      >
                        <Pagination.NextIcon />
                      </Pagination.Next>
                    </Pagination.Item>
                  </Pagination.Content>
                </Pagination>
              </aside>
              <div className="pg-right">
                <div className="row pg-tools">
                  {trail.length > 0 && (
                    <Button size="sm" variant="ghost" isDisabled={busy || !page} onPress={back}>
                      <Undo2 size={14} />
                      {t("back")}
                    </Button>
                  )}
                  {row && (
                    <>
                      <StatusIcon status={row.status} />
                      <span>{t(row.status)}</span>
                      <span className="ellipsis">{row.omitted ? t("spOmitted") : row.title}</span>
                    </>
                  )}
                  <span className="spacer" />
                  <Icon
                    disabled={busy || !page || page.offset + index === 0}
                    label={t("previous")}
                    run={() => step(-1)}
                  >
                    <ChevronLeft />
                  </Icon>
                  <Icon
                    disabled={busy || !page || page.offset + index + 1 >= page.matches}
                    label={t("next")}
                    run={() => step(1)}
                  >
                    <ChevronRight />
                  </Icon>
                </div>
                {current && row ? (
                  <div key={row.id} className="pg-scroll" tabIndex={0} role="region" aria-label={row.title}>
                    <div className="read-page">
                      {!row.omitted && current.scene.synopsis.trim() && (
                        <div className="pg-synopsis">
                          <strong>{t("synopsis")}</strong>
                          <p>{current.scene.synopsis}</p>
                        </div>
                      )}
                      <Chapter
                        scene={current.scene}
                        index={row.position}
                        cast={new Map(Object.entries(current.speakers))}
                        numbered={false}
                        visits={false}
                      />
                      {!row.omitted && !current.scene.blocks.length && <small>{t("emptyScene")}</small>}
                      {!row.omitted && !!current.scene.choices.length && (
                        <div className="pg-choices">
                          <strong>{t("choices")}</strong>
                          {current.scene.choices.map((c) => (
                            <Button
                              key={c.id}
                              variant="secondary"
                              isDisabled={busy || !c.target}
                              onPress={() => follow(c.target)}
                            >
                              {c.label || t(c.target ? "next" : "end")}
                              <ArrowUpRight size={16} />
                            </Button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="pg-message">
                    {page && !row ? t("noResults") : <Spinner aria-label={t("loading")} />}
                  </div>
                )}
              </div>
            </div>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
