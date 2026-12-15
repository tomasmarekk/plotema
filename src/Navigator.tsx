import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Modal, Input, TextField, Tabs } from "@heroui/react"
import {
  ArrowRight,
  ArrowUpRight,
  Bookmark,
  BookmarkPlus,
  BookmarkCheck,
  Command,
  Columns2,
  CornerDownLeft,
  History,
  LayoutGrid,
  Search,
} from "lucide-react"
import { useT, type Key, type Translate } from "./i18n"
import {
  address,
  type BookmarksData,
  type Candidate,
  type Destination,
  destinations,
  isPage,
  liveVisit,
  navMatches,
  pages,
  recent,
  sectionNames,
  sections,
  type Target,
  type Trail,
  type Visit,
} from "./navigation"
import { languageTags } from "./localization"
import { viewIcons } from "./viewIcons"
import { Icon, type Item } from "./ui"
import type { Page, Project } from "./model"

export type NavigationMode = "navAll" | "navCommands" | "navRecent" | "refChoose"
type Props = {
  project: Project
  trail: Trail
  initial: NavigationMode
  menus: [Key, Item[]][]
  data?: BookmarksData
  resolve: ReturnType<typeof destinations>
  act: (key: string) => void
  open: (v: Visit, record?: Destination) => void
  mark: (target?: Target) => void
  alongside: (target: Destination) => void
  clear: () => void
  close: () => void
}
const keys: Record<string, string> = {
  save: "Ctrl S",
  undo: "Ctrl Z",
  redo: "Ctrl Shift Z",
  replace: "Ctrl H",
  showOutline: "Ctrl B",
  search: "Ctrl K",
  dock: "Ctrl J",
  current: "Ctrl Enter",
  spPages: "Ctrl P",
  navBack: "Ctrl [",
  navForward: "Ctrl ]",
  navBookmarkHere: "Ctrl Alt B",
  altTitle: "Ctrl Shift L",
  pasteScript: "Ctrl Alt V",
  refToggle: "Ctrl \\",
}
const tabIcons = { navAll: <LayoutGrid />, navCommands: <Command />, navRecent: <History /> }
const modes = Object.keys(tabIcons) as (keyof typeof tabIcons)[]

function pageCounts(project: Project) {
  const result: Partial<Record<Page, number>> = {
    script: project.scenes.length,
    cards: project.scenes.length,
    storylines: project.storylines?.length ?? 0,
    world: project.world?.entries.length ?? 0,
    locations: project.locations?.length ?? 0,
    characters: project.characters.length,
    conversations: project.scenes.filter((s) => s.choices.length).length,
    localization: languageTags(project).length,
    knowledge: project.facts?.length ?? 0,
    storyboard: project.scenes.reduce((n, s) => n + (s.shots?.length ?? 0), 0),
    breakdown: project.elements?.length ?? 0,
    assets: project.assets?.length ?? 0,
    objectives: project.objectives?.length ?? 0,
    variables: project.variables?.length ?? 0,
    chronology: project.events?.length ?? 0,
    dialogue: project.scenes.reduce((n, s) => n + s.blocks.filter((b) => b.kind === "dialogue").length, 0),
  }
  return result
}
function asCandidate(d: Destination, t: Translate): Candidate {
  return {
    id: address(d),
    title: d.title,
    detail: [t(d.page), d.detail].filter(Boolean).join(" · "),
    keywords: d.aliases,
    page: d.page,
    destination: d,
  }
}
export function Navigator({
  project,
  trail,
  initial,
  menus,
  data,
  resolve: index,
  act,
  open,
  alongside,
  mark,
  close,
  clear,
}: Props) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const [query, search] = useState("")
  const [cursor, move] = useState(0)
  const [mode, change] = useState<NavigationMode>(initial)
  const adding = mode === "refChoose"
  const commands = mode === "navCommands" || (!adding && query.startsWith(">"))
  const history = mode === "navRecent" && !commands
  const text = commands ? query.replace(/^>\s*/, "") : query
  const grid = !adding && !commands && !history && !text.trim()
  const counts = useMemo(() => pageCounts(project), [project])
  const marks = useMemo(() => new Map(data?.items.map((b) => [address(b), b])), [data])
  const views: Candidate[] = pages.map((page) => ({
    id: "view/" + page,
    title: t(page),
    page,
    command: page,
    detail: t("view"),
  }))
  const actions: Candidate[] = []
  const seen = new Set<string>()
  for (const [menu, items] of menus) {
    for (const { id, label, disabled } of items) {
      if (disabled || isPage(id) || id === "navPalette" || id === "navCommands" || seen.has(id)) continue
      seen.add(id)
      actions.push({ id: "cmd/" + id, title: label, detail: t(menu), command: id })
    }
  }
  const visits: Candidate[] = recent(trail).flatMap((visit, i) => {
    const v = liveVisit(visit, index.resolve)
    if (!v) return []
    const d = v.target ? index.resolve(v.target) : undefined
    return [
      {
        id: "recent/" + i,
        visit: v,
        destination: d,
        page: v.page,
        title: d?.title ?? t(v.page),
        detail: d ? [t(v.page), d.detail].filter(Boolean).join(" · ") : "",
      },
    ]
  })
  const favorites = useMemo(() => {
    const folders = new Map(data?.folders.map((f) => [f.id, f.name]))
    const result: Candidate[] = []
    for (const b of marks.values()) {
      const d = index.resolve(b)
      if (!d) continue
      result.push({
        ...asCandidate(d, t),
        marked: true,
        title: b.label || d.title,
        keywords: [d.title, d.aliases, folders.get(b.folderId), b.note].join(" "),
        detail: [folders.get(b.folderId), b.label ? d.title : "", t(d.page)].filter(Boolean).join(" · "),
      })
    }
    return result
  }, [marks, index])
  const places = useMemo(() => {
    if (grid || history || commands) return []
    const all: Candidate[] = []
    for (const d of index.entries.values()) if (!marks.has(address(d))) all.push(asCandidate(d, t))
    return all
  }, [grid, history, commands, index, marks])
  const quick = [...favorites.slice(0, 3)]
  const used = new Set(quick.map((row) => row.id))
  for (const v of visits) {
    if (quick.length >= 5) break
    if (!v.destination || used.has(address(v.destination))) continue
    used.add(address(v.destination))
    quick.push(v)
  }
  const { rows, total } = useMemo(
    () =>
      grid
        ? { rows: [...views, ...quick], total: 0 }
        : navMatches(
            history
              ? visits
              : commands
                ? [...actions, ...views]
                : adding
                  ? [...favorites, ...places]
                  : [...favorites, ...views, ...actions, ...places],
            text,
            history ? 200 : 60,
          ),
    [text, adding, history, commands, grid, menus, places, favorites, index, trail],
  )
  const position = Math.min(cursor, rows.length - 1)
  const active = rows[position]
  const target = active?.destination
  const add = target && marks.has(address(target)) ? "bookmarkEdit" : "bookmarkAdd"
  const current = trail.current.target
  const here = current && index.resolve(current)
  const hint = adding ? t("refHint") : commands ? t("navCommandsQuery") : t("navHint")
  function run(row: Candidate) {
    if (adding && row.destination) alongside(row.destination)
    else if (row.visit) open(row.visit, row.destination)
    else if (row.command) act(row.command)
    else if (row.destination) open({ page: row.destination.page, target: row.destination }, row.destination)
  }
  function reset(next: NavigationMode) {
    change(next)
    search("")
    move(0)
    if (pane.current) pane.current.scrollTop = 0
    requestAnimationFrame(() => input.current?.focus())
  }
  useEffect(() => {
    const handle = requestAnimationFrame(() => input.current?.focus())
    return () => cancelAnimationFrame(handle)
  }, [])
  useLayoutEffect(() => {
    pane.current?.querySelector('[data-current="true"]')?.scrollIntoView({ block: "nearest" })
  }, [position, mode, query])
  function keysDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return
    const key = e.key
    if (key === "Enter" && (e.ctrlKey || e.metaKey) && target) alongside(target)
    else if (key === "Enter" && active) run(active)
    else if ((e.metaKey || e.ctrlKey) && key.toLowerCase() === "d" && target) mark(target)
    else if (rows.length && (key === "ArrowDown" || key === "ArrowUp"))
      move((position + rows.length + (key === "ArrowDown" ? 1 : -1)) % rows.length)
    else if (!text && key === "Home") move(0)
    else if (!text && key === "End") move(rows.length - 1)
    else if (key === "PageDown") move(Math.min(rows.length - 1, position + 7))
    else if (key === "PageUp") move(Math.max(0, position - 7))
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  function option(row: Candidate, i: number, tile = false) {
    const highlighted = i === position
    const page = row.page
    const selected = tile && page === trail.current.page
    const item = (
      <Button
        key={row.id}
        className={tile ? "nav-tile" : "nav-entry"}
        variant="ghost"
        size="sm"
        data-active={selected || undefined}
        data-current={highlighted}
        aria-label={[row.title, !tile ? row.detail : ""].filter(Boolean).join(" · ")}
        onFocus={() => move(i)}
        onPress={() => run(row)}
      >
        <span className="nav-emblem">{row.marked ? <Bookmark /> : page ? viewIcons[page] : <Command />}</span>
        <span className="nav-caption">
          <strong>{row.title}</strong>
          {!tile && row.detail && <small>{row.detail}</small>}
        </span>
        {tile && page && counts[page] !== undefined && <small>{counts[page]}</small>}
        {row.command && keys[row.command] && <kbd>{keys[row.command]}</kbd>}
        {!tile && <ArrowUpRight className="nav-enter" />}
      </Button>
    )
    const point = row.destination
    if (!point) return item
    const saved = marks.has(address(point))
    return (
      <div key={row.id} className="nav-result row">
        {item}
        {!adding && (
          <Icon
            className="nav-mark"
            label={t("refAlongside") + " · " + row.title + " · Ctrl Enter"}
            run={() => alongside(point)}
          >
            <Columns2 />
          </Icon>
        )}
        <Icon
          className="nav-mark"
          label={t(saved ? "bookmarkEdit" : "bookmarkAdd") + " · " + row.title}
          run={() => mark(point)}
        >
          {saved ? <BookmarkCheck /> : <BookmarkPlus />}
        </Icon>
      </div>
    )
  }
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="nav-container">
        <Modal.Dialog className="nav-palette" aria-label={t(adding ? "refChoose" : "navPalette")}>
          <div className="nav-top row">
            <TextField
              fullWidth
              aria-label={t("navGo")}
              autoFocus
              value={query}
              onChange={(v) => {
                search(v)
                move(0)
                if (pane.current) pane.current.scrollTop = 0
              }}
            >
              <Search />
              <Input
                ref={input}
                maxLength={240}
                placeholder={hint}
                onKeyDown={keysDown}
                autoComplete="off"
                spellCheck={false}
              />
            </TextField>
            <Modal.CloseTrigger aria-label={t("close")} />
          </div>
          <div className="row nav-modes">
            {adding ? (
              <strong className="row ref-choose">
                <Columns2 />
                {t("refChoose")}
              </strong>
            ) : (
              <Tabs selectedKey={mode} onSelectionChange={(k) => reset(String(k) as NavigationMode)}>
                <Tabs.ListContainer>
                  <Tabs.List aria-label={t("navPalette")}>
                    {modes.map((m) => (
                      <Tabs.Tab id={m} key={m} aria-label={t(m)}>
                        {tabIcons[m]}
                        <span>{t(m)}</span>
                        <Tabs.Indicator />
                      </Tabs.Tab>
                    ))}
                  </Tabs.List>
                </Tabs.ListContainer>
              </Tabs>
            )}
            <span className="spacer" />
            {history && (
              <Icon label={t("navClear")} run={clear} disabled={!visits.length}>
                <History />
              </Icon>
            )}
            <Button variant="ghost" size="sm" aria-label={t("bookmarks")} onPress={() => mark()}>
              <Bookmark />
              <span>{t("bookmarks")}</span>
              {!!marks.size && <small>{marks.size}</small>}
            </Button>
          </div>
          <div className="nav-content" ref={pane}>
            {grid ? (
              <>
                <div className="nav-groups">
                  {sectionNames.map((section, i) => (
                    <section key={section} className={"nav-section n" + i}>
                      <h3>{t(section)}</h3>
                      {sections[section].map((p) => {
                        const ix = pages.indexOf(p)
                        return option(views[ix], ix, true)
                      })}
                    </section>
                  ))}
                </div>
                {!!quick.length && (
                  <section className="nav-quick">
                    <h3>{t("navQuick")}</h3>
                    {quick.map((v, i) => option(v, i + views.length))}
                  </section>
                )}
              </>
            ) : rows.length ? (
              <div className="nav-rows">
                {rows.map((row, i) => option(row, i))}
                {total > rows.length && <p>{t("navMore")}</p>}
              </div>
            ) : (
              <p className="nav-empty">{history && !query ? t("navRecentEmpty") : t("navNone")}</p>
            )}
          </div>
          <div className="nav-bottom row">
            {target ? (
              <Button variant="ghost" size="sm" aria-label={t(add)} onPress={() => mark(target)}>
                {add === "bookmarkEdit" ? <BookmarkCheck /> : <BookmarkPlus />}
                <span>{t(add)}</span>
                <kbd>Ctrl D</kbd>
              </Button>
            ) : (
              here && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t("navBookmarkHere")}
                  onPress={() => mark(here)}
                >
                  <BookmarkPlus />
                  <span>{t("navBookmarkHere")}</span>
                </Button>
              )
            )}
            <span className="spacer" />
            <span className="nav-count" role="status">
              {!grid && total > 0 && position + 1 + " / " + total}
              <span className="sr-only">{active?.title}</span>
            </span>
            <Button
              variant="secondary"
              size="sm"
              isDisabled={!active}
              onPress={() => {
                if (active) run(active)
              }}
              aria-label={t(adding ? "refAlongside" : "navVisit")}
            >
              {active && grid ? (
                <>
                  <ArrowRight />
                  <span>{active.title}</span>
                </>
              ) : (
                t(adding ? "refAlongside" : "navOpen")
              )}
              <CornerDownLeft />
            </Button>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
