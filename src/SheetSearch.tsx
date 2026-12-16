import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input } from "@heroui/react"
import { ChevronDown, ChevronUp, Pencil, Search, X } from "lucide-react"
import { useT } from "./i18n"
import { Icon } from "./ui"
import { letter, searchRows, sheetMatch, type Grid, type Row, type Setup } from "./sheetModel"

export function useSheetSearch(grid: Grid, setup: Setup, size: number) {
  const [query, setQuery] = useState("")
  const [offset, setOffset] = useState(0)
  const [position, select] = useState(0)
  const [available, setAvailable] = useState(300)
  const view = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const results = useMemo(() => searchRows(grid, setup, query), [grid, setup, query])
  const { rows, term, matches, first } = results
  const count = matches.length
  const cursor = Math.min(position, Math.max(0, count - 1))
  const current = matches[cursor]
  const page = term
    ? Math.floor((current?.at ?? 0) / size)
    : Math.min(offset, Math.max(0, Math.ceil(rows.length / size) - 1))
  const row = current && rows[current.at]
  const column = current?.column
  const saved = useRef<{ left: number; top: number } | undefined>(undefined)

  function filter(text: string) {
    if (text.trim() && !term) {
      const box = view.current?.querySelector(".table__scroll-container")
      if (box) saved.current = { left: box.scrollLeft, top: box.scrollTop }
    }
    setQuery(text)
    select(0)
  }
  function clear() {
    filter("")
    input.current?.focus()
  }
  function go(page: number) {
    if (term) select(first[page * size] ?? 0)
    else {
      view.current?.querySelector(".table__scroll-container")?.scrollTo({ top: 0 })
      setOffset(page)
    }
  }
  function step(delta: number) {
    if (count) select((cursor + delta + count) % count)
  }

  useLayoutEffect(() => {
    const box = view.current?.querySelector(".table__scroll-container")
    if (!box) return
    // Account for the frozen row numbers and non-overlay scrollbars.
    const measure = () => setAvailable(Math.max(156, Math.min(300, box.clientWidth - 56)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const dialog = view.current?.closest('[role="dialog"]')
    if (!(dialog instanceof HTMLElement)) return
    const find = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.defaultPrevented ||
        e.altKey ||
        e.shiftKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== "f" ||
        !(e.target instanceof Element) ||
        e.target.closest('[role="dialog"]') !== dialog
      )
        return
      e.preventDefault()
      input.current?.focus()
      input.current?.select()
    }
    dialog.addEventListener("keydown", find)
    return () => dialog.removeEventListener("keydown", find)
  }, [])

  useLayoutEffect(() => {
    const box = view.current?.querySelector<HTMLElement>(".table__scroll-container")
    if (!box) return
    if (!term) {
      if (!saved.current) return
      // A keyed page can be empty until the table has mounted its new rows.
      // Restore after that layout so a one-row result cannot clamp scrollTop.
      const previous = saved.current
      const frame = requestAnimationFrame(() => {
        box.scrollTo(previous)
        saved.current = undefined
      })
      return () => cancelAnimationFrame(frame)
    }
    if (!row) {
      box.scrollTo(0, 0)
      return
    }
    // Only move the sheet, keeping the focused input and frozen headings in place.
    const reveal = () => {
      const item = box.querySelector("[data-si-current]")
      if (!item) return
      const area = box.getBoundingClientRect()
      const cell = item.getBoundingClientRect()
      const left = area.left + (box.querySelector("th")?.getBoundingClientRect().width ?? 0)
      const top = area.top + (box.querySelector("thead")?.getBoundingClientRect().height ?? 0)
      const right = area.left + box.clientWidth
      const bottom = area.top + box.clientHeight
      if (column < 0) box.scrollLeft = 0
      else if (cell.left < left || cell.right > right)
        box.scrollLeft += cell.left - left - Math.max(0, (right - left - cell.width) / 2)
      if (cell.top < top || cell.bottom > bottom)
        box.scrollTop += cell.top - top - Math.max(0, (bottom - top - cell.height) / 2)
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(box)
    return () => observer.disconnect()
  }, [row, column, page, term, available, setup.header])

  return {
    view,
    available,
    input,
    query,
    term,
    filter,
    clear,
    step,
    row,
    column,
    count,
    cursor,
    rows,
    page,
    go,
  }
}

type SearchState = ReturnType<typeof useSheetSearch>
type EditCell = (cell: { row: Row; index: number }) => void

export function SheetFilter({ search, edit }: { search: SearchState; edit: EditCell }) {
  const t = useT()
  const { input, query, filter, clear, step, row, column } = search
  return (
    <div className="si-search row">
      <label className="row">
        <Search aria-hidden="true" size={14} />
        <Input
          ref={input}
          aria-label={t("filter")}
          placeholder={t("filter")}
          value={query}
          onChange={(e) => filter(e.target.value)}
          onKeyDownCapture={(e) => {
            if (e.nativeEvent.isComposing || e.altKey || !query) return
            if (e.key !== "Enter" && e.key !== "Escape") return
            e.stopPropagation()
            e.preventDefault()
            if (e.key === "Escape") clear()
            else if (e.ctrlKey || e.metaKey) {
              if (row && column >= 0) edit({ row, index: column })
            } else step(e.shiftKey ? -1 : 1)
          }}
        />
      </label>
      {query && (
        <Icon run={clear} label={t("findReset")}>
          <X />
        </Icon>
      )}
    </div>
  )
}

export function MatchAddress({
  search,
  name,
  edit,
}: {
  search: SearchState
  name: (i: number) => string
  edit: EditCell
}) {
  const t = useT()
  const { row, column } = search
  const address =
    row && (column < 0 ? t("siRow") + " " + row.n : letter(column) + row.n + " · " + name(column))
  return row && column >= 0 ? (
    <Button
      size="sm"
      variant="ghost"
      className="si-open-match"
      aria-label={t("edit") + " · " + address}
      onPress={() => edit({ row, index: column })}
    >
      <Pencil size={14} />
      <span className="ellipsis">{address}</span>
    </Button>
  ) : (
    <strong className="ellipsis">{address ?? t("noResults")}</strong>
  )
}

export function MatchSteps({ search }: { search: SearchState }) {
  const t = useT()
  const { row, column, cursor, count, step } = search
  const address = row ? (column < 0 ? t("siRow") + " " : letter(column)) + row.n : t("noResults")
  return (
    <div className="si-steps-match row">
      <small role="status" aria-atomic="true">
        <span className="sr-only">
          {address} {t("findMatches")}{" "}
        </span>
        {row ? cursor + 1 : 0} / {count}
      </small>
      <Icon label={t("findPrev")} disabled={count < 2} run={() => step(-1)}>
        <ChevronUp />
      </Icon>
      <Icon label={t("findNext")} disabled={count < 2} run={() => step(1)}>
        <ChevronDown />
      </Icon>
    </div>
  )
}

export function matchedText(text: string, term: string) {
  const range = sheetMatch(text, term)
  if (!range) return text
  // Show the match even when it falls beyond the two-line preview.
  const before = text.slice(0, range.start)
  const prefix =
    (before.length > 12 && text.length > 30) || /[\r\n]/.test(before)
      ? "…" + Array.from(before.slice(-10)).slice(-8).join("").replace(/\s+/g, " ")
      : before
  return (
    <>
      {prefix}
      <mark>{text.slice(range.start, range.end)}</mark>
      {text.slice(range.end)}
    </>
  )
}
