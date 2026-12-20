import { useEffect, useMemo, useRef, useState } from "react"
import { Button, ListBox, SearchField, Spinner } from "@heroui/react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Check } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { Icon } from "./ui"
import type { Scene } from "./model"
import "./script-controls.css"

export type SceneRow = {
  id: string
  title: string
  position: number
  number: string | null
  omitted?: boolean
  blocks?: number
}
export type ScenePage = {
  revision: number
  rows: SceneRow[]
  offset: number
  pageSize: number
  matches: number
}

type Directory = { id: string; scenes?: never } | { id?: never; scenes: readonly Scene[] }
type Search = { query: string; offset?: number }

// Match scriptPage against the current document, including unsaved edits.
// Only the visible page needs directory rows.
function localPage(scenes: readonly Scene[], revision: number, start: string | undefined, request: Search): ScenePage {
  const pageSize = 40
  const fold = (value: string) => value.trim().normalize("NFC").toLowerCase()
  const query = fold(request.query)
  const initial = !request.query && start && request.offset === undefined
    ? Math.max(0, scenes.findIndex((scene) => scene.id === start))
    : 0
  const offset = request.offset ?? Math.floor(initial / pageSize) * pageSize
  const rows: SceneRow[] = []
  let matches = 0
  for (const [position, scene] of scenes.entries()) {
    const { id, title, heading, productionNumber, omitted } = scene
    if (
      query &&
      query !== String(position + 1) &&
      ![title, heading, id, productionNumber ?? ""].some((value) => fold(value).includes(query))
    )
      continue
    if (matches++ < offset || rows.length === pageSize) continue
    rows.push({ id, title, position, number: productionNumber ?? null, omitted, blocks: scene.blocks.length })
  }
  return { revision, rows, offset, pageSize, matches }
}

export function SceneLookup({
  id,
  scenes,
  skipOmitted,
  skipEmpty,
  showCount,
  revision,
  start,
  selected,
  exclude,
  occupied,
  pick,
  fail,
  label,
}: Directory & {
  skipOmitted?: boolean
  skipEmpty?: boolean
  showCount?: boolean
  revision: number
  start?: string
  selected?: string
  exclude?: string
  occupied?: ReadonlyMap<string, string>
  label?: string
  pick: (row: SceneRow) => void
  fail?: (error: unknown) => void
}) {
  const t = useT()
  const [request, search] = useState<Search>({ query: "" })
  const input = useRef<HTMLInputElement>(null)
  const [problem, report] = useState<unknown>()
  const [remote, show] = useState<ScenePage>()
  const local = useMemo(
    () => scenes && localPage(scenes, revision, start, request),
    [scenes, revision, start, request],
  )
  const page = local ?? remote
  const disabled = (item: SceneRow) =>
    item.id === exclude || !!occupied?.has(item.id) || !!(skipOmitted && item.omitted) ||
    !!(skipEmpty && item.blocks === 0)

  useEffect(() => {
    if (id === undefined) return
    let live = true
    const { query, offset } = request
    const timer = window.setTimeout(
      () => {
        void call<ScenePage>("scriptPage", {
          id,
          revision,
          query,
          offset,
          locate: !query && offset === undefined ? start : undefined,
        })
          .then((result) => {
            if (live) show(result)
          })
          .catch((error) => {
            if (!live) return
            if (fail) fail(error)
            else report(error)
          })
      },
      query && !offset ? 160 : 0,
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [request, id, revision, start, fail])

  function find(query: string, offset?: number) {
    // Keep focus inside the nested dialog when a paging or retry button disappears.
    if (!fail && (offset !== undefined || problem)) input.current?.focus()
    report(undefined)
    show(undefined)
    search({ query, offset })
  }

  return (
    <>
      <SearchField
        aria-label={t("spSearch")}
        value={request.query}
        onChange={(query) => find(query)}
        autoFocus
      >
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input ref={input} maxLength={160} placeholder={t("spSearch")} />
          {!!request.query && <SearchField.ClearButton aria-label={t("clear")} />}
        </SearchField.Group>
      </SearchField>
      {problem ? (
        <>
          <p role="alert">{failure(t, problem)}</p>
          <Button variant="secondary" onPress={() => find(request.query, request.offset)}>
            {t("retry")}
          </Button>
        </>
      ) : page?.rows.length ? (
        <ListBox
          className="pg-destinations"
          aria-label={label ?? t("pgTo")}
          onAction={(key) => {
            const next = page.rows.find((r) => r.id === key)
            if (next && !disabled(next)) pick(next)
          }}
        >
          {page.rows.map((item) => (
            <ListBox.Item
              key={item.id}
              id={item.id}
              textValue={item.title}
              isDisabled={disabled(item)}
              ref={(option) => {
                // React Aria filters aria-current from ListBox.Item props.
                if (item.id === selected) option?.setAttribute("aria-current", "true")
                else option?.removeAttribute("aria-current")
              }}
            >
              <small>{item.position + 1}</small>
              <span className="ellipsis">
                {item.title}
                {skipOmitted && item.omitted ? " · " + t("spOmitted") :
                  skipEmpty && item.blocks === 0 && " · " + t("emptyScene")}
                {occupied?.has(item.id) && " · " + occupied.get(item.id)}
              </span>
              {item.number && <small>{item.number}</small>}
              {item.id === selected && <Check size={14} aria-hidden />}
            </ListBox.Item>
          ))}
        </ListBox>
      ) : (
        <div className="pg-destination-empty">
          {page ? t("noResults") : <Spinner aria-label={t("loading")} size="sm" />}
        </div>
      )}
      <div className="row">
        {showCount ? (
          <small role="status">{page && t("scenes") + " · " + page.matches}</small>
        ) : (
          <small>{label ?? t("pgChoosePlace")}</small>
        )}
        <span className="spacer" />
        {page && page.matches > page.pageSize && (
          <>
            <small>
              {page.offset + 1}–{page.offset + page.rows.length} / {page.matches}
            </small>
            <Icon
              label={t("readerPrevPage")}
              disabled={!page.offset}
              run={() => find(request.query, page.offset - page.pageSize)}
            >
              <ChevronLeft />
            </Icon>
            <Icon
              label={t("readerNextPage")}
              disabled={page.offset + page.pageSize >= page.matches}
              run={() => find(request.query, page.offset + page.pageSize)}
            >
              <ChevronRight />
            </Icon>
          </>
        )}
      </div>
    </>
  )
}
