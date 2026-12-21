import { useEffect, useLayoutEffect, useState, type Dispatch, type SetStateAction } from "react"
import { Button, SearchField, Spinner, Tabs } from "@heroui/react"
import {
  AudioLines,
  BookOpen,
  FileText,
  GitFork,
  Image as ImageIcon,
  MessageSquare,
  UserRound,
} from "lucide-react"
import { call } from "./api"
import { assetKind } from "./assetType"
import { failure, useT } from "./i18n"
import type { Character, Scene } from "./model"
import { Resize } from "./Panels"
import { References } from "./References"
import {
  openReference,
  referenceNames,
  tabKey,
  type ReferenceState,
  type ReferenceTab,
} from "./referenceModel"
import type { Alongside, MainView } from "./scenePair"
import type { Wording } from "./referenceSceneModel"
import { Pager } from "./ScriptRoster"
import { Popup } from "./ui"
import { useViewSets } from "./useViewSets"
import "./references.css"

export type ScriptReferences = {
  state: ReferenceState
  set: Dispatch<SetStateAction<ReferenceState>>
  scrolls: Map<string, number>
}

const modes = ["scenes", "bdScript", "characters", "world", "assets"] as const
type Mode = (typeof modes)[number]
type Row = ReferenceTab & { detail?: string; media?: ReturnType<typeof assetKind> }
type Page<T> = { matches: number; pageSize: number; rows: T[] }
type Match = {
  id: string
  title: string
  heading: string
  line?: {
    id: string
    choice?: boolean
    excerpt: { before: string; match: string; after: string }
  }
}

async function search(
  id: string,
  revision: number,
  mode: Mode,
  query: string,
  offset: number,
): Promise<Page<Row>> {
  if (mode === "world") return call<Page<Row>>("scriptReferencePage", { id, revision, query, offset })
  if (mode === "characters") {
    const page = await call<Page<{ id: string; name: string; detail: string }>>("scriptCharacters", {
      id,
      revision,
      view: { kind: "page", query, offset, filter: "all" },
    })
    return {
      ...page,
      rows: page.rows.map((r) => ({
        kind: "character",
        targetId: r.id,
        title: r.name,
        detail: r.detail,
      })),
    }
  }
  if (mode === "assets") {
    const page = await call<Page<{ id: string; name: string; mime: string }>>("scriptAssets", {
      id,
      revision,
      query,
      offset,
      filter: "all",
    })
    return {
      ...page,
      rows: page.rows.map((r) => ({
        kind: "asset",
        targetId: r.id,
        title: r.name,
        media: assetKind(r.mime),
        detail: r.mime,
      })),
    }
  }
  const page = await call<Page<Match>>("scriptPage", {
    id,
    revision,
    query,
    offset,
    text: mode === "bdScript",
  })
  return {
    ...page,
    rows: page.rows.map(({ id, title, heading, line }) => {
      if (!line) return { kind: "scene", targetId: id, title, detail: heading }
      const { before, match, after } = line.excerpt
      return {
        kind: line.choice ? "choice" : "block",
        targetId: line.id,
        title,
        detail: before + match + after,
      }
    }),
  }
}

function symbol(row: Row) {
  switch (row.kind) {
    case "character":
      return UserRound
    case "scene":
      return FileText
    case "block":
      return MessageSquare
    case "choice":
      return GitFork
    case "asset":
      return row.media === "document" ? FileText : row.media === "audio" ? AudioLines : ImageIcon
    default:
      return BookOpen
  }
}

export function ReferencePicker({
  id,
  revision,
  choose,
  close,
}: {
  id: string
  revision: number
  choose: (tab: ReferenceTab) => void
  close: () => void
}) {
  const t = useT()
  const [mode, select] = useState<Mode>("scenes")
  const [query, type] = useState("")
  const [offset, move] = useState(0)
  const [attempt, retry] = useState(0)
  const [result, receive] = useState<{
    key: string
    page?: Page<Row>
    error?: unknown
  }>()
  const key = JSON.stringify([id, revision, mode, query, offset, attempt])
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(
      () => {
        search(id, revision, mode, query, offset).then(
          (page) => {
            if (live) receive({ key, page })
          },
          (error) => {
            if (live) receive({ key, error })
          },
        )
      },
      query && !offset ? 160 : 0,
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [key, id, revision, mode, query, offset])
  const ready = result?.key === key ? result : undefined
  const page = ready?.page
  function pick({ kind, targetId, title }: Row) {
    choose({ kind, targetId, title })
    close()
  }
  return (
    <Popup title={t("refChoose")} close={close} wide>
      <Tabs
        className="work-tabs sw-ref-tabs"
        selectedKey={mode}
        onSelectionChange={(key) => {
          select(key as Mode)
          move(0)
        }}
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label={t("refChoose")}>
            {modes.map((item) => (
              <Tabs.Tab key={item} id={item}>
                {t(item)}
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>
      <SearchField
        autoFocus
        aria-label={t("search")}
        value={query}
        onChange={(v) => {
          type(v)
          move(0)
        }}
      >
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input
            maxLength={160}
            placeholder={t("search") + " · " + t(mode)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat && page?.rows[0]) {
                e.preventDefault()
                pick(page.rows[0])
              }
            }}
          />
          <SearchField.ClearButton aria-label={t("clear")} />
        </SearchField.Group>
      </SearchField>
      {ready?.error ? (
        <>
          <p role="alert">{failure(t, ready.error)}</p>
          <Button variant="secondary" onPress={() => retry(attempt + 1)}>
            {t("retry")}
          </Button>
        </>
      ) : !page ? (
        <Spinner aria-label={t("loading")} />
      ) : (
        <>
          <div key={key} className="sw-ref-results">
            {!page.rows.length && <p role="status">{t("noResults")}</p>}
            {page.rows.map((row) => {
              const Symbol = symbol(row)
              const detail = mode === "world" ? t(referenceNames[row.kind]) : row.detail
              return (
                <Button key={tabKey(row)} variant="ghost" onPress={() => pick(row)}>
                  <Symbol size={16} />
                  <span>
                    <strong dir="auto" className="ellipsis">
                      {row.title}
                    </strong>
                    {detail && (
                      <small className="ellipsis" dir="auto">
                        {detail}
                      </small>
                    )}
                  </span>
                </Button>
              )
            })}
          </div>
          <Pager offset={offset} count={page.matches} step={page.pageSize} move={move} />
        </>
      )}
    </Popup>
  )
}

export function ScriptReferencePane({
  references,
  account,
  id,
  revision,
  draft,
  cast,
  edit,
  alongside,
  canLeave,
  canEdit,
  choose,
  mainView,
}: {
  references: ScriptReferences
  account?: string
  id: string
  revision: number
  draft: Scene
  cast?: ReadonlyMap<string, Character>
  edit: (field: Wording, text: string) => void
  alongside: Alongside
  canLeave: boolean
  canEdit: boolean
  choose: () => void
  mainView: MainView
}) {
  const t = useT()
  const { state, set, scrolls } = references
  const active = state.tabs.find((tab) => tabKey(tab) === state.selected)
  const { layout, configure } = useViewSets(account)
  const [room, measure] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }))
  useLayoutEffect(() => {
    // Rapid resize events can coalesce while the two panes change axes.
    // Read the final layout size even if the last window event was skipped.
    const observer = new ResizeObserver(() => {
      const width = window.innerWidth
      const height = window.innerHeight
      measure((old) => old.width === width && old.height === height ? old : { width, height })
    })
    observer.observe(document.documentElement)
    return () => observer.disconnect()
  }, [])
  const forceStack = room.width < 820
  const stacked = forceStack || layout.stacked
  const min = stacked ? 160 : 320
  const max = Math.max(min, stacked ? Math.floor((room.height - 60) * 0.53) : room.width - 500)
  const size = Math.min(max, stacked ? layout.referenceHeight || 340 : layout.referenceWidth)
  if (!active) return null
  return (
    <div className="workspace-pair sw-reference" data-stack={stacked} style={{ flexBasis: size }}>
      <Resize
        axis={stacked ? "y" : "x"}
        min={min}
        max={max}
        value={size}
        label={t("refPane")}
        reverse
        resize={(v) => configure(stacked ? { referenceHeight: v } : { referenceWidth: v })}
      />
      <References
        paged={{ id, revision, draft, cast, edit, alongside, canLeave, canEdit }}
        active={active}
        state={state}
        set={set}
        scrolls={scrolls}
        size={size}
        open={(tab) => set((s) => openReference(s, tab))}
        choose={choose}
        current={{ kind: "scene", targetId: draft.id }}
        mainView={mainView}
        stacked={stacked}
        forceStack={forceStack}
        orient={() => configure({ stacked: !stacked })}
        hide={() => set((s) => ({ ...s, shown: false }))}
      />
    </div>
  )
}
