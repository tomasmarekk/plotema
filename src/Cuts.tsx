import { Button, Input, Spinner } from "@heroui/react"
import {
  Archive,
  ArchiveRestore,
  BookMarked,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Columns2,
  Ellipsis,
  Filter,
  History,
  Lock,
  Pencil,
  RefreshCw,
  Rows2,
  Scissors,
  Search,
  Trash2,
  Users,
  X,
  ArrowUpRight,
  CopyPlus,
} from "lucide-react"
import { useState, useRef, useMemo, useEffect, type KeyboardEvent } from "react"
import { call } from "./api"
import { CutFields } from "./CutFields"
import { CutInsertDialog } from "./CutInsert"
import {
  filterCuts,
  origin,
  span,
  validDetails,
  type CutFilter,
  type InsertCut,
  type SavedPassage,
  type Summary,
} from "./cutModel"
import { failure, useT, type Key } from "./i18n"
import { number, type Scene, type Project } from "./model"
import { PassageExport } from "./Passage"
import { useDates } from "./RevisionParts"
import { Icon, Menu, Popup } from "./ui"
import type { PassageFocus } from "./usePassage"
import { Windowed } from "./Windowed"
import { dualLayout } from "./dualDialogue"
import { Emphasized } from "./Emphasized"
import "./cuts.css"

type Props = {
  initial: string
  project: Project
  scene: Scene
  active: string
  named: boolean
  flush: () => Promise<Project>
  insert: InsertCut
  go: (scene: string, block: string) => void
  focus: PassageFocus
  size: number
  stacked: boolean
  forceStack: boolean
  orient: () => void
  close: () => void
}
type Form =
  | { kind: "edit" | "archive" | "delete" | "export"; data: SavedPassage }
  | { kind: "copy" | "restore"; data: SavedPassage; snapshot: Project }
const filters: Record<CutFilter, Key> = {
  all: "cutAll",
  scene: "cutScene",
  removed: "cutCuts",
  copies: "cutCopies",
  mine: "cutMine",
  shared: "cutPublic",
  archive: "cutArchived",
}

function useLibrary(id: string, query: string, archived: boolean) {
  const [tick, request] = useState(0)
  const key = JSON.stringify([id, query, archived, tick])
  const [result, receive] = useState<{ key: string; rows: Summary[]; error?: unknown }>()
  useEffect(() => {
    let alive = true
    const timer = setTimeout(
      () => {
        call<Summary[]>("cutList", { id, query, archived }).then(
          (rows) => {
            if (alive) receive({ key, rows })
          },
          (error) => {
            if (alive) receive({ key, rows: [], error })
          },
        )
      },
      query ? 165 : 0,
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [id, query, archived, key])
  return { result: result?.key === key ? result : undefined, reload: () => request((v) => v + 1) }
}

function useDocument(id: string, row?: Summary) {
  const [result, receive] = useState<{ row: Summary; data?: SavedPassage; error?: unknown }>()
  useEffect(() => {
    if (!row) return
    let alive = true
    call<SavedPassage>("cutGet", { id, cutId: row.cutId }).then(
      (data) => {
        if (alive)
          receive(
            data.summary.version === row.version ? { row, data } : { row, error: { code: "cutUpdated" } },
          )
      },
      (error) => {
        if (alive) receive({ row, error })
      },
    )
    return () => {
      alive = false
    }
  }, [id, row])
  return result?.row === row ? result : undefined
}

export function Cuts(props: Props) {
  const {
    project,
    scene,
    initial,
    named,
    flush,
    go,
    insert,
    focus,
    size,
    stacked,
    forceStack,
    orient,
    close,
  } = props
  const { id } = project
  const t = useT(),
    { date, full } = useDates()
  const [wanted, pick] = useState(initial)
  const [filter, narrow] = useState<CutFilter>("all")
  const [query, search] = useState("")
  const [form, open] = useState<Form>()
  const [error, fail] = useState<unknown>()
  const [pending, wait] = useState(false)
  const [reading, read] = useState(!!initial)
  const list = useRef<HTMLDivElement>(null)
  const { result, reload } = useLibrary(id, query.trim(), filter === "archive")
  const rows = useMemo(() => filterCuts(result?.rows ?? [], filter, scene.id), [result, filter, scene.id])
  const index = Math.max(
    0,
    rows.findIndex((s) => s.cutId === wanted),
  )
  const row = rows[index]
  const detail = useDocument(id, row)
  const data = detail?.data
  const source = useMemo(() => data && origin(project, data), [project.scenes, data])
  const position = useMemo(
    () => (data ? data.blocks.reduce((n, b) => n + (b.text.match(/\S+/gu)?.length ?? 0), 0) : 0),
    [data],
  )
  const failureState = error || result?.error || detail?.error
  function refresh() {
    fail(undefined)
    reload()
  }
  function choose(i: number, expand = true) {
    if (!rows[i]) return
    fail(undefined)
    pick(rows[i].cutId)
    if (expand) read(true)
  }
  function arrows(e: KeyboardEvent<HTMLElement>) {
    if (
      e.nativeEvent.isComposing ||
      e.nativeEvent.keyCode === 229 ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault()
      choose(index)
      return
    }
    if (!rows.length || !["ArrowUp", "ArrowDown"].includes(e.key)) return
    e.preventDefault()
    const i = Math.max(0, Math.min(rows.length - 1, index + (e.key === "ArrowUp" ? -1 : 1)))
    choose(i, false)
    if (!(e.target instanceof HTMLInputElement))
      requestAnimationFrame(() =>
        list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus(),
      )
  }
  useEffect(() => {
    const root = list.current
    const current = root?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!root || !current) return
    const box = current.getBoundingClientRect(),
      area = root.getBoundingClientRect()
    if (box.top < area.top || box.bottom > area.bottom)
      root.scrollTop += box.top - area.top - (area.height - box.height) / 2
  }, [row, reading])
  function setFilter(f: CutFilter) {
    fail(undefined)
    narrow(f)
    read(false)
    pick("")
  }
  function updated(s?: Summary) {
    open(undefined)
    if (s) pick(s.cutId)
    else {
      pick("")
      read(false)
    }
    refresh()
  }
  async function start(mode: "copy" | "restore") {
    if (pending || !data) return
    wait(true)
    fail(undefined)
    try {
      const snapshot = await flush()
      if (snapshot.scenes !== project.scenes) throw { code: "staleEdit" }
      open({ kind: mode, data, snapshot })
    } catch (e) {
      fail(e)
    } finally {
      wait(false)
    }
  }
  const nothing = !query && filter === "all"
  return (
    <aside
      className="reference-pane cuts-pane"
      aria-label={t("cutTitle")}
      style={{ flexBasis: size }}
      data-compact={stacked || size < 350}
      data-reading={!!row && reading}
    >
      <header className="row cuts-head">
        <BookMarked size={16} />
        <h2 className="ellipsis">{t("cutTitle")}</h2>
        {result && <small>{rows.length}</small>}
        <span className="spacer" />
        <Icon label={t("cutReload")} run={refresh}>
          <RefreshCw />
        </Icon>
        {!forceStack && (
          <Icon label={t(stacked ? "refSide" : "refStack")} run={orient}>
            {stacked ? <Columns2 /> : <Rows2 />}
          </Icon>
        )}
        <Icon label={t("close")} run={close}>
          <X />
        </Icon>
      </header>
      <div className="cuts-index">
        <div className="cuts-query row">
          <div className="search row">
            <Search size={14} />
            <Input
              value={query}
              aria-label={t("cutFind")}
              placeholder={t("cutFind")}
              autoComplete="off"
              maxLength={120}
              onChange={(e) => {
                search(e.target.value)
                fail(undefined)
                read(false)
              }}
              onKeyDown={arrows}
            />
            {query && (
              <Icon label={t("clear")} run={() => search("")}>
                <X />
              </Icon>
            )}
          </div>
          <Menu
            label={t("filter")}
            style={"tool cuts-filter " + (filter !== "all" ? "chosen" : "")}
            items={(Object.keys(filters) as CutFilter[])
              .filter((f) => named || !["mine", "shared"].includes(f))
              .map((f) => ({ id: f, label: t(filters[f]), icon: filter === f ? <Check /> : undefined }))}
            select={(s) => setFilter(s as CutFilter)}
          >
            <Filter />
            <span className="ellipsis">{t(filters[filter])}</span>
            <ChevronDown />
          </Menu>
        </div>
        {result && rows.length > 0 && (
          <div className="cuts-list" ref={list} onKeyDown={arrows}>
            <Windowed
              items={rows}
              size={30}
              label={t("cutTitle")}
              cursor={{ index, select: (r) => pick(r.cutId) }}
            >
              {(s, i) => (
                <Button
                  key={s.cutId}
                  className="cuts-row"
                  variant="ghost"
                  aria-pressed={i === index}
                  aria-label={s.title}
                  onPress={() => choose(i)}
                >
                  <span className="cuts-kind" title={t(s.remove ? "cutRemoved" : "cutCopied")}>
                    {s.remove ? <Scissors /> : <CopyPlus />}
                  </span>
                  <span className="cuts-caption">
                    <strong className="ellipsis" dir="auto">
                      {s.title}
                    </strong>
                    <span className="ellipsis" dir="auto">
                      {s.excerpt || s.sceneTitle}
                    </span>
                  </span>
                  <span className="cuts-byline">
                    <time title={full(s.updatedAt)}>{date(s.updatedAt)}</time>
                    <span>
                      {named &&
                        (s.shared ? (
                          <Users size={11} aria-label={t("cutPublic")} />
                        ) : (
                          <Lock size={11} aria-label={t("cutPrivate")} />
                        ))}{" "}
                      {s.count} ¶
                    </span>
                  </span>
                </Button>
              )}
            </Windowed>
          </div>
        )}
      </div>
      {failureState ? (
        <div className="cuts-failure">
          <p role="alert">{failure(t, failureState)}</p>
          <Button variant="tertiary" size="sm" onPress={refresh}>
            {t("retry")}
          </Button>
        </div>
      ) : null}
      {!result || (row && !detail) ? (
        <div className="cuts-loading">
          <Spinner size="sm" aria-label={t("loading")} />
        </div>
      ) : !failureState && !row ? (
        <div className="cuts-empty">
          <BookMarked />
          <strong>{t(nothing ? "cutEmpty" : "cutMissing")}</strong>
          {nothing ? (
            <p>{t("cutIntro")}</p>
          ) : (
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => {
                search("")
                setFilter("all")
              }}
            >
              {t("clear")}
            </Button>
          )}
          <p>{t("cutAbout")}</p>
        </div>
      ) : null}
      {data && row && (
        <div className="cut-preview" key={row.cutId}>
          <div className="cut-preview-head row">
            <Icon className="cuts-return" label={t("cutBrowse")} run={() => read(false)}>
              <ChevronLeft />
            </Icon>
            <span className="ellipsis">{t(row.remove ? "cutRemoved" : "cutCopied")}</span>
            <span className="spacer" />
            <Icon label={t("cutLast")} disabled={index <= 0} run={() => choose(index - 1)}>
              <ChevronLeft />
            </Icon>
            <Icon label={t("cutNext")} disabled={index >= rows.length - 1} run={() => choose(index + 1)}>
              <ChevronRight />
            </Icon>
            <Icon label={t("pgCopy")} run={() => open({ kind: "export", data })}>
              <ClipboardCopy />
            </Icon>
            <Menu
              label={t("more")}
              style="tool"
              items={[
                { id: "origin", label: t("cutOrigin"), icon: <ArrowUpRight />, disabled: !source },
                { id: "edit", label: t("cutEdit"), icon: <Pencil />, disabled: !row.owned },
                {
                  id: "archive",
                  label: t(row.archived ? "cutUnarchive" : "cutArchive"),
                  icon: row.archived ? <ArchiveRestore /> : <Archive />,
                  disabled: !row.owned,
                },
                ...(row.archived
                  ? [
                      {
                        id: "delete",
                        label: t("cutErase"),
                        icon: <Trash2 />,
                        danger: true,
                        disabled: !row.owned,
                      },
                    ]
                  : []),
              ]}
              select={(key) => {
                if (key === "origin") {
                  if (source) go(source.id, source.block)
                } else if (key === "edit" || key === "archive" || key === "delete") open({ kind: key, data })
              }}
            >
              <Ellipsis />
            </Menu>
          </div>
          <div className="cut-reading">
            <div className="cut-meta">
              <h3 dir="auto">{row.title}</h3>
              <div>
                {row.sceneTitle} · {span(row.index, row.count)} · {t("cutSaved")} {row.revision}
              </div>
              <div>
                {named && <>{row.author} · </>}
                {full(row.createdAt)} · {position} {t("words")}
              </div>
              {row.note && <p dir="auto">{row.note}</p>}
              {!row.owned && <p>{t("cutLocked")}</p>}
            </div>
            <CutScript data={data} />
            <p className="cut-about">{t("cutAbout")}</p>
          </div>
          <div className="cut-actions row">
            {row.archived ? (
              <>
                {row.owned ? (
                  <Button size="sm" variant="tertiary" onPress={() => open({ kind: "archive", data })}>
                    {t("cutUnarchive")}
                  </Button>
                ) : (
                  <span>{t("cutInArchive")}</span>
                )}
              </>
            ) : (
              <>
                {row.remove && (
                  <Button size="sm" variant="tertiary" isDisabled={pending} onPress={() => start("restore")}>
                    <History />
                    {t("cutRestore")}
                  </Button>
                )}
                <Button size="sm" isDisabled={pending} onPress={() => start("copy")}>
                  <CopyPlus />
                  {t("cutInsert")}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
      {form &&
        ("snapshot" in form ? (
          <CutInsertDialog
            data={form.data}
            mode={form.kind}
            project={form.snapshot}
            scene={scene}
            active={props.active}
            insert={insert}
            cancel={() => open(undefined)}
            done={(target, block) => {
              focus.current = { blocks: target.blocks, id: block, offset: 0 }
              open(undefined)
              go(target.id, block)
            }}
          />
        ) : form.kind === "export" ? (
          <PassageExport
            omitted={form.data.omitted}
            key={form.data.summary.cutId}
            title={form.data.summary.title}
            span={span(form.data.summary.index, form.data.summary.count)}
            read={(format) => call("cutExport", { id, cutId: form.data.summary.cutId, format })}
            close={() => open(undefined)}
          />
        ) : (
          <Manage
            id={id}
            named={named}
            summary={form.data.summary}
            mode={form.kind}
            cancel={() => open(undefined)}
            done={updated}
          />
        ))}
    </aside>
  )
}
function CutScript({ data }: { data: SavedPassage }) {
  const t = useT()
  const layout = useMemo(() => dualLayout(data.blocks), [data.blocks])
  const people = useMemo(() => new Map(data.characters.map((c) => [c.id, c])), [data])
  return (
    <div className="cut-script">
      <Windowed items={data.blocks} label={t("pgRange")} size={40}>
        {(b, i) => {
          const c = people.get(b.speaker)
          return (
            <div key={b.id} className={"cut-script-line " + b.kind}>
              <small>{number(data.summary.index + i)}</small>
              {b.pageBreakBefore && <span className="script-break">{t("spManual")}</span>}
              {layout.paired[i]?.right === i && <span className="script-break">{t("dualTitle")}</span>}
              {b.kind === "dialogue" && (
                <b
                  style={{
                    color: c ? "color-mix(in srgb, " + c.color + " 70%,var(--foreground))" : undefined,
                  }}
                >
                  {c?.name || t("dialogue")}
                </b>
              )}
              <p dir="auto">
                <Emphasized text={b.text || "\u00a0"} emphasis={b.emphasis} />
              </p>
            </div>
          )
        }}
      </Windowed>
    </div>
  )
}

function Manage({
  id,
  named,
  summary,
  mode,
  cancel,
  done,
}: {
  id: string
  named: boolean
  summary: Summary
  mode: "edit" | "archive" | "delete"
  cancel: () => void
  done: (s?: Summary) => void
}) {
  const t = useT()
  const [value, set] = useState({ title: summary.title, note: summary.note, shared: summary.shared })
  const title = t(
    mode === "edit"
      ? "cutEdit"
      : mode === "delete"
        ? "cutErase"
        : summary.archived
          ? "cutUnarchive"
          : "cutArchive",
  )
  const [locked, lock] = useState(false)
  return (
    <Popup
      title={title}
      close={cancel}
      button={mode === "edit" ? t("save") : title}
      danger={mode === "delete"}
      disabled={locked || !validDetails(value)}
      submit={async () => {
        const target = { id, cutId: summary.cutId, version: summary.version }
        lock(true)
        try {
          if (mode === "delete") {
            await call("cutDelete", { ...target, acknowledge: true })
            done()
          } else {
            const saved = await call<Summary>("cutUpdate", {
              ...target,
              ...value,
              archived: mode === "archive" ? !summary.archived : summary.archived,
            })
            done(mode === "archive" ? undefined : saved)
          }
        } catch (e) {
          if ((e as { code?: string })?.code === "conflict") throw { code: "cutUpdated" }
          throw e
        } finally {
          lock(false)
        }
      }}
    >
      <div className="passage-form" inert={locked}>
        {mode === "edit" ? (
          <CutFields named={named} value={value} set={set} />
        ) : (
          <>
            <strong dir="auto">{summary.title}</strong>
            {mode === "delete" && <p>{t("cutEraseHint")}</p>}
            {mode === "archive" && !summary.archived && <p className="passage-note">{t("cutInArchive")}</p>}
          </>
        )}
      </div>
    </Popup>
  )
}
