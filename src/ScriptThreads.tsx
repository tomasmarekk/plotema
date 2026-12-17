import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Button, ListBox, Pagination, SearchField, Spinner } from "@heroui/react"
import { Check, ChevronDown, CircleCheck, Flag, RefreshCw } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import type { Access, AccessCheck } from "./projectAccess"
import { Icon, Menu } from "./ui"

const labels = { open: "noteOpen", high: "notePriority", resolved: "noteResolved", all: "all" } as const
type Status = keyof typeof labels
export type ThreadSearch = { query: string; status: Status; offset: number }
export type ThreadLocation = { sceneId: string; position: number; threadId: number }
type Summary = ThreadLocation & {
  sceneTitle: string
  author: string
  body: string
  assignee: string
  priority: "high" | "normal"
  resolved: boolean
}
type Results = {
  matches: number
  pageSize: number
  offset: number
  rows: Summary[]
}
type Listing = {
  revision: number
  version: number
  access?: Access
  overview?: Results
}

export function ScriptThreads({
  id,
  search,
  change,
  open,
  busy,
  onAccess,
}: {
  id: string
  search: ThreadSearch
  change: (next: ThreadSearch) => void
  open: (row: ThreadLocation) => void
  busy: boolean
  onAccess?: AccessCheck
}) {
  const t = useT()
  const [result, show] = useState<Results>()
  const [error, fail] = useState<unknown>()
  const [reload, retry] = useState(0)
  const access = useRef(onAccess)
  useLayoutEffect(() => {
    access.current = onAccess
  }, [onAccess])
  useEffect(() => {
    let active = true
    let since: number | undefined
    let revision: number | undefined
    let timer: number
    let pending = false
    show(undefined)
    fail(undefined)
    const refresh = async () => {
      if (!active || pending || document.hidden) return
      pending = true
      window.clearTimeout(timer)
      try {
        let next = await call<Listing>("reviewList", {
          id,
          overview: search,
          since,
        })
        if (!active) return
        // A scene can move without a new comment event.
        if (!next.overview && revision !== next.revision) {
          next = await call<Listing>("reviewList", { id, overview: search })
          if (!active) return
        }
        revision = next.revision
        if (next.access) access.current?.(next.access)
        const page = next.overview
        if (page && page.offset && !page.rows.length) {
          // A resolution can remove the last open conversation on this page.
          change({
            ...search,
            offset: Math.floor(Math.max(0, page.matches - 1) / page.pageSize) * page.pageSize,
          })
          return
        }
        if (page) show(page)
        since = next.version
        fail(undefined)
      } catch (e) {
        if (!active) return
        if ((e as Failure)?.code === "forbidden") access.current?.(null)
        fail(e)
      } finally {
        pending = false
        if (active) timer = window.setTimeout(refresh, 8000)
      }
    }
    timer = window.setTimeout(refresh, search.query && !search.offset ? 200 : 0)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      active = false
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [id, search, change, reload])
  const again = () => retry((value) => value + 1)
  const count = result?.matches ?? 0
  const step = result?.pageSize ?? 0
  const { offset, status, query } = search
  const label = t("notePanel")
  return (
    <>
      <SearchField
        aria-label={t("noteSearch")}
        value={query}
        isDisabled={busy}
        onChange={(query) => change({ ...search, query, offset: 0 })}
      >
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input maxLength={160} title={t("noteSearch")} placeholder={t("noteSearch")} />
          <SearchField.ClearButton aria-label={t("clear")} />
        </SearchField.Group>
      </SearchField>
      <div className="row pg-filters pg-thread-filters">
        <Menu
          label={t("status")}
          items={(Object.keys(labels) as Status[]).map((id) => ({
            id,
            label: t(labels[id]),
            icon: status === id ? <Check /> : undefined,
            disabled: busy,
          }))}
          select={(key) => change({ ...search, status: key as Status, offset: 0 })}
        >
          <span className="ellipsis">{t(labels[status])}</span>
          <ChevronDown size={14} />
        </Menu>
        <span className="spacer" />
        <Icon label={t("noteRefresh")} disabled={busy} run={again}>
          <RefreshCw />
        </Icon>
      </div>
      {error ? (
        <div className="pg-message" role="alert">
          <p>{failure(t, error)}</p>
          <Button size="sm" variant="secondary" onPress={again}>
            {t("retry")}
          </Button>
        </div>
      ) : result?.rows.length ? (
        <ListBox
          key={JSON.stringify(search)}
          aria-label={label}
          className="pg-list pg-threads"
          onAction={(key) => {
            const row = result.rows.find((item) => item.threadId === Number(key))
            if (row && !busy) open(row)
          }}
        >
          {result.rows.map((row) => (
            <ListBox.Item
              key={row.threadId}
              id={row.threadId}
              isDisabled={busy}
              textValue={[row.sceneTitle, row.author, row.body].join(" · ")}
            >
              <span className="pg-thread">
                <span className="row">
                  {row.resolved ? (
                    <CircleCheck size={13} aria-label={t("noteResolved")} />
                  ) : row.priority === "high" ? (
                    <Flag size={13} aria-label={t("notePriority")} />
                  ) : null}
                  <strong className="ellipsis">
                    {row.position + 1} · {row.sceneTitle}
                  </strong>
                </span>
                <span className="pg-thread-body">{row.body}</span>
                <small className="row">
                  <span className="ellipsis">
                    {row.author}
                    {row.assignee && " → " + row.assignee}
                  </span>
                  <span>#{row.threadId}</span>
                </small>
              </span>
            </ListBox.Item>
          ))}
        </ListBox>
      ) : (
        <div role="status" className="pg-message">
          {result ? t(query ? "noResults" : "noteEmpty") : <Spinner aria-label={t("loading")} />}
        </div>
      )}
      <Pagination aria-label={label} size="sm">
        <Pagination.Summary aria-live="polite">
          {result &&
            !error &&
            (count ? offset + 1 + "–" + (offset + result.rows.length) + " / " + count : "0")}
        </Pagination.Summary>
        <Pagination.Content>
          <Pagination.Item>
            <Pagination.Previous
              aria-label={t("findPrevPage")}
              isDisabled={busy || !!error || !step || !offset}
              onPress={() => change({ ...search, offset: Math.max(0, offset - step) })}
            >
              <Pagination.PreviousIcon />
            </Pagination.Previous>
          </Pagination.Item>
          <Pagination.Item>
            <Pagination.Next
              aria-label={t("findNextPage")}
              isDisabled={busy || !!error || !step || offset + step >= count}
              onPress={() => change({ ...search, offset: offset + step })}
            >
              <Pagination.NextIcon />
            </Pagination.Next>
          </Pagination.Item>
        </Pagination.Content>
      </Pagination>
    </>
  )
}
