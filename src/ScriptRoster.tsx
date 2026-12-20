import { useEffect, useRef, useState } from "react"
import { Button, ListBox, SearchField, Spinner } from "@heroui/react"
import { Check, ChevronLeft, ChevronRight, Mic, Image as ImageIcon } from "lucide-react"
import { call, type Failure } from "./api"
import { KindFilter, AssetResults } from "./AssetBrowser"
import { failure, useT, type Key } from "./i18n"
import type { Asset, Character, Project } from "./model"
import type { SceneRow } from "./SceneLookup"
import { Icon } from "./ui"

export type Roster = Pick<Project, "id" | "title" | "revision" | "updatedAt"> & {
  total: number
  offset: number
  pageSize: number
  fileCount: number
  assets: Asset[]
  character: Character | null
  duplicate?: boolean
}
type Row = Pick<Character, "id" | "name" | "color"> & {
  detail: string
  hasActor: boolean
  hasPortrait: boolean
}
type Page<T> = {
  revision: number
  rows: T[]
  offset: number
  matches: number
  pageSize: number
}
type Request = {
  kind: "page" | "files"
  query: string
  offset: number
  filter?: string
  scene?: { sceneId: string; position: number }
  exclude?: string[]
  imagesOnly?: boolean
}

export function Pager({
  roster,
  offset,
  step,
  count,
  move,
}: {
  roster?: boolean
  offset: number
  step: number
  count: number
  move: (offset: number) => void
}) {
  const t = useT()
  if (!count) return null
  return (
    <div className="row sk-page">
      <small>
        {offset + 1}–{Math.min(count, offset + step)} / {count}
      </small>
      {count > step && (
        <>
          <span className="spacer" />
          <Icon
            label={t(roster ? "findPrevPage" : "readerPrevPage")}
            disabled={!offset}
            run={() => move(offset - step)}
          >
            <ChevronLeft />
          </Icon>
          <Icon
            label={t(roster ? "findNextPage" : "readerNextPage")}
            disabled={offset + step >= count}
            run={() => move(offset + step)}
          >
            <ChevronRight />
          </Icon>
        </>
      )}
    </div>
  )
}

export function usePage<T>(
  { id, revision }: Pick<Roster, "id" | "revision">,
  view: Request,
  fail?: (error: unknown) => void,
  denied?: () => void,
) {
  const [attempt, retry] = useState(0)
  const [state, show] = useState<{
    key: string
    page?: Page<T>
    error?: unknown
  }>()
  const key = JSON.stringify({ id, revision, view })
  const delayed = !!view.query
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(
      () => {
        void call<Page<T>>("scriptCharacters", JSON.parse(key))
          .then((page) => {
            if (live) show({ key, page })
          })
          .catch((error) => {
            if (!live) return
            show({ key, error })
            if ((error as Failure)?.code === "conflict") fail?.(error)
            if ((error as Failure)?.code === "forbidden") denied?.()
          })
      },
      delayed ? 110 : 0,
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [key, attempt, delayed, fail, denied])
  return {
    ...(state?.key === key ? state : {}),
    retry: () => {
      show(undefined)
      retry((a) => a + 1)
    },
  }
}

export function useDuplicate(
  book: Roster | undefined,
  draft: Character | undefined,
  valid: boolean,
  fail: (error: unknown) => void,
) {
  const [result, show] = useState<{ key: string; duplicate: boolean }>()
  const saved =
    book?.duplicate !== undefined &&
    draft?.id === book?.character?.id &&
    draft?.name === book?.character?.name
  const key =
    valid && !saved && book && draft
      ? JSON.stringify({
          id: book.id,
          revision: book.revision,
          view: {
            kind: "name",
            name: draft.name,
            characterId: draft.id || undefined,
          },
        })
      : ""
  useEffect(() => {
    if (!key) return
    let live = true
    const timer = window.setTimeout(() => {
      void call<{ duplicate: boolean }>("scriptCharacters", JSON.parse(key))
        .then(({ duplicate }) => {
          if (live) show({ key, duplicate })
        })
        .catch((e) => {
          if (live) fail(e)
        })
    }, 180)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [key, fail])
  return saved ? book?.duplicate : result?.key === key && result.duplicate
}

export function Feedback({ error, retry, empty }: { error?: unknown; retry: () => void; empty: boolean }) {
  const t = useT()
  return (
    <div className="sk-empty">
      {error ? (
        <>
          <p role="alert">{failure(t, error)}</p>
          <Button size="sm" variant="secondary" onPress={retry}>
            {t("retry")}
          </Button>
        </>
      ) : empty ? (
        <span>{t("noResults")}</span>
      ) : (
        <Spinner size="sm" aria-label={t("loading")} />
      )}
    </div>
  )
}

export function Search({
  query,
  search,
  label,
  enter,
  cancel,
}: {
  query: string
  search: (q: string) => void
  label: string
  enter?: () => void
  cancel?: () => void
}) {
  const t = useT()
  return (
    <SearchField autoFocus aria-label={label} value={query} onChange={search}>
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input
          placeholder={label}
          maxLength={160}
          onBlur={cancel}
          onKeyDownCapture={(e) => {
            if (!enter || e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat)
              return
            e.preventDefault()
            e.stopPropagation()
            enter()
          }}
        />
        <SearchField.ClearButton aria-label={t("clear")} />
      </SearchField.Group>
    </SearchField>
  )
}

const groups = {
  all: "knAll",
  scene: "cast",
  noActor: "castUnassigned",
  noPortrait: "pgNoPortrait",
} as const satisfies Record<string, Key>
// ListBox can mount its collection after the parent layout pass. Observe
// the actual selected row, including when a narrow-screen list is revealed.
function revealSelection(row: HTMLDivElement | null) {
  if (!row) return
  const container = row.closest<HTMLElement>(".sk-list")
  if (!container) return
  const reveal = () => {
    if (!row.clientHeight || !container.clientHeight) return
    const box = container.getBoundingClientRect()
    const item = row.getBoundingClientRect()
    if (item.top < box.top || item.bottom > box.bottom)
      container.scrollTop += item.top - box.top - (box.height - item.height) / 2
  }
  const frame = requestAnimationFrame(reveal)
  const observer = new ResizeObserver(reveal)
  observer.observe(row)
  observer.observe(container)
  return () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
  }
}

export function RosterList({
  book,
  selected,
  current,
  choose,
  fail,
}: {
  book: Roster
  selected: string
  current?: SceneRow
  choose: (id: string) => void
  fail: (error: unknown) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [filter, setFilter] = useState<keyof typeof groups>("all")
  const [offset, move] = useState(book.offset)
  const { page, error, retry } = usePage<Row>(
    book,
    {
      kind: "page",
      query,
      offset,
      filter,
      scene: filter === "scene" && current ? { sceneId: current.id, position: current.position } : undefined,
    },
    fail,
  )
  const pending = useRef(false)
  useEffect(() => {
    if (!pending.current || (!page && !error)) return
    pending.current = false
    if (page?.rows.length) choose(page.rows[0].id)
  }, [page, error, choose])
  return (
    <>
      <Search
        label={t("castSearch")}
        query={query}
        cancel={() => {
          pending.current = false
        }}
        enter={() => {
          if (page?.rows.length) choose(page.rows[0].id)
          else if (!page && !error) pending.current = true
        }}
        search={(q) => {
          pending.current = false
          search(q)
          move(0)
        }}
      />
      <div className="row sk-filter">
        <KindFilter
          items={groups}
          label={t("cpRows")}
          value={filter}
          set={(key) => {
            setFilter(key)
            move(0)
          }}
        />
        <small aria-live="polite">{page?.matches ?? "…"}</small>
      </div>
      {page?.rows.length ? (
        <ListBox
          key={filter + "/" + query + "/" + page.offset}
          className="sk-list"
          aria-label={t("characters")}
          onAction={(key) => choose(String(key))}
        >
          {page.rows.map((c) => (
            <ListBox.Item
              key={c.id}
              id={c.id}
              textValue={c.name}
              ref={c.id === selected && !query ? revealSelection : undefined}
              aria-current={c.id === selected || undefined}
              data-current={c.id === selected}
            >
              <i aria-hidden style={{ backgroundColor: c.color }} />
              <div className="sk-name">
                <strong dir="auto" className="ellipsis" title={c.name}>
                  {c.name}
                </strong>
                <small dir="auto" className="ellipsis">
                  {c.detail || t("character")}
                </small>
              </div>
              {c.hasActor && <Mic size={13} aria-label={t("castActor")} className="sk-indicator" />}
              {c.hasPortrait && <ImageIcon size={13} aria-label={t("cmPortrait")} className="sk-indicator" />}
              {c.id === selected && <Check size={14} />}
            </ListBox.Item>
          ))}
        </ListBox>
      ) : (
        <Feedback empty={!!page} error={error} retry={retry} />
      )}
      {page && page.matches > page.pageSize && (
        <Pager roster offset={page.offset} count={page.matches} step={page.pageSize} move={move} />
      )}
    </>
  )
}

export function RosterFiles({
  book,
  exclude,
  local,
  select,
  fail,
}: {
  book: Roster
  exclude: string[]
  local: Asset[]
  select: (asset: Asset) => void
  fail: (error: unknown) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [offset, move] = useState(0)
  const { page, error, retry } = usePage<Asset>(book, { kind: "files", query, offset, exclude }, fail)
  const recent = local.filter(
    (a) => !exclude.includes(a.id) && a.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const items = page?.offset === 0 ? [...recent, ...page.rows] : page?.rows
  return (
    <div className="asset-list sk-files">
      <Search
        label={t("filter")}
        query={query}
        search={(q) => {
          search(q)
          move(0)
        }}
      />
      {items?.length ? (
        <div className="ar-list">
          <AssetResults key={page?.offset + "-" + query} matches={items} select={select} />
        </div>
      ) : (
        <Feedback empty={!!page} error={error} retry={retry} />
      )}
      {page && page.matches > page.pageSize && (
        <Pager roster offset={page.offset} count={page.matches} step={page.pageSize} move={move} />
      )}
    </div>
  )
}
