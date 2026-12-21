import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react"
import { Button, Spinner, Tabs } from "@heroui/react"
import {
  ArrowLeftRight,
  ArrowUpLeft,
  Columns2,
  Ellipsis,
  History,
  LockKeyhole,
  PanelRightClose,
  Plus,
  Rows2,
  X,
} from "lucide-react"
import { call } from "./api"
import { failure, Language, useT } from "./i18n"
import { byline, operations, type Revision } from "./historyModel"
import type { Character, Project, Scene } from "./model"
import { companionBase, ownsReference, type Alongside, type MainView } from "./scenePair"
import type { LineEdit, Wording } from "./referenceSceneModel"
import { address, type Target } from "./navigation"
import {
  closeReference,
  openReference,
  liveReference,
  recordTitle,
  referenceNames,
  tabKey,
  type ReferenceState,
  type ReferenceData,
  type ReferenceTab,
  type SavedReference,
  type Details,
} from "./referenceModel"
import { Icon, Menu, Popup, SelectionMark } from "./ui"
import { ReferenceDetails } from "./ReferenceDetails"
import { ReferenceScene } from "./ReferenceScene"
import { patchScene } from "./patchScene"

type Source =
  | {
      project: Project
      change: (next: Project, key?: string) => void
      lineHistory: (id: string) => void
      paged?: never
    }
  | {
      project?: never
      change?: never
      lineHistory?: never
      paged: {
        id: string
        revision: number
        draft: Scene
        cast?: ReadonlyMap<string, Character>
        edit: (field: Wording, text: string) => void
        alongside: Alongside
        canLeave: boolean
        canEdit: boolean
      }
    }

type Props = Source & {
  active: ReferenceTab
  state: ReferenceState
  set: Dispatch<SetStateAction<ReferenceState>>
  open: (tab: ReferenceTab) => void
  choose: () => void
  mainView: MainView
  current?: Target
  stacked: boolean
  forceStack: boolean
  orient: () => void
  hide: () => void
  size: number
  scrolls: Map<string, number>
}

type Page = { entries: Revision[]; nextBefore?: number | null }
function Versions({ id, close, pick }: { id: string; close: () => void; pick: (r: Revision) => void }) {
  const t = useT(),
    language = useContext(Language)
  const [filter, only] = useState(false)
  const [page, set] = useState<Page>()
  const [error, warn] = useState<unknown>()
  const [request, next] = useState<{ before?: number }>({})
  const [busy, wait] = useState(true)
  useEffect(() => {
    let active = true
    warn(undefined)
    wait(true)
    call<Page>("referenceVersions", {
      id,
      checkpointsOnly: filter,
      before: request.before,
    })
      .then((result) => {
        if (active)
          set((last) =>
            request.before && last ? { ...result, entries: [...last.entries, ...result.entries] } : result,
          )
      })
      .catch((e) => {
        if (active) warn(e)
      })
      .finally(() => {
        if (active) wait(false)
      })
    return () => {
      active = false
    }
  }, [id, filter, request])
  return (
    <Popup title={t("refVersions")} close={close}>
      <p>{t("refVersionHint")}</p>
      <SelectionMark
        caption
        checked={filter}
        label={t("revCheckpoints")}
        set={(value) => {
          only(value)
          set(undefined)
          next({})
        }}
      />
      <div className="ref-versions">
        {page?.entries.map((v) => (
          <Button key={v.revision} variant="ghost" onPress={() => pick(v)}>
            <span className="ref-number">
              {t("revision")} {v.revision}
            </span>
            <span className="ref-version-description">
              <strong>{v.checkpoint?.name || t(operations[v.operation])}</strong>
              <span>
                {byline(v.author, t)} · {new Date(v.updatedAt).toLocaleString(language)}
              </span>
              {v.checkpoint?.note && <span>{v.checkpoint.note}</span>}
            </span>
          </Button>
        ))}
        {page && !page.entries.length && <p>{t("noResults")}</p>}
      </div>
      {busy ? (
        <Spinner aria-label={t("loading")} />
      ) : error ? (
        <>
          <p role="alert">{failure(t, error)}</p>
          <Button variant="secondary" onPress={() => next({ ...request })}>
            {t("retry")}
          </Button>
        </>
      ) : page?.nextBefore ? (
        <Button variant="secondary" onPress={() => next({ before: page.nextBefore ?? undefined })}>
          {t("refEarlier")}
        </Button>
      ) : null}
    </Popup>
  )
}

function useSavedReference(id: string, active: ReferenceTab, head?: number) {
  const { kind, targetId } = active
  // A paged tab follows the writer's accepted base. Pin every request to
  // that base so a collaborator's later save cannot leak into this draft.
  const revision = active.revision ?? head
  const [attempt, retry] = useState(0)
  const key = id + "/" + tabKey(active) + "/" + revision + "/" + attempt
  const [result, set] = useState<{
    key: string
    data?: SavedReference
    error?: unknown
  }>()
  useEffect(() => {
    if (!revision) {
      set(undefined)
      return
    }
    let current = true
    call<SavedReference>("referenceRead", { id, kind, targetId, revision })
      .then((data) => {
        if (current) set({ key, data })
      })
      .catch((error) => {
        if (current) set({ key, error })
      })
    return () => {
      current = false
    }
  }, [key, id, kind, targetId, revision])
  return {
    result: result?.key === key ? result : undefined,
    reload: () => retry((n) => n + 1),
  }
}

// Keep the editable scene mounted across a save. Server metadata may arrive
// later, but wording and paragraph positions always belong to the draft.
function draftReference(
  draft: Scene,
  active: ReferenceTab,
  saved?: SavedReference,
): ReferenceData | undefined {
  const { kind, targetId } = active
  const context = saved?.context ?? { labels: [], assets: [], truncated: false }
  if (kind === "scene" && targetId === draft.id) return { record: draft, context }
  if (kind !== "block" && kind !== "choice") return saved
  const rows = kind === "block" ? draft.blocks : draft.choices
  const i = rows.findIndex((r) => r.id === targetId)
  if (i < 0) return saved?.context.scene?.id === draft.id ? { record: null, context } : saved
  return { record: rows[i], context: { ...context, scene: draft, ordinal: i + 1 } }
}

export function References(props: Props) {
  const {
    project,
    paged,
    active,
    state,
    set,
    open,
    choose,
    mainView,
    current,
    hide,
    forceStack,
    stacked,
    orient,
    size,
    scrolls,
  } = props
  const t = useT(),
    language = useContext(Language)
  const [versions, showVersions] = useState(false)
  const key = tabKey(active)
  const strip = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const id = paged ? paged.id : project.id
  const { result, reload } = useSavedReference(id, active, paged?.revision)
  const historical = !!active.revision
  const live = useMemo(
    () => (!historical && project ? liveReference(project, active) : undefined),
    [project, active, historical],
  )
  const second = paged?.alongside.draft
  const companion = second && ownsReference(second, active) ? second : undefined
  const data =
    paged && !historical ? draftReference(companion ?? paged.draft, active, result?.data) : (live ?? result?.data)
  const version = historical ? result?.data?.version : undefined
  const detail = data?.record ? ({ kind: active.kind, record: data.record } as Details) : undefined
  const stored = detail?.kind === "scene" ? detail.record : data?.context.scene
  const draft = paged && !historical && paged.draft.id === stored?.id ? paged.draft : undefined
  const scene = draft ?? companion ?? stored
  const origin = useMemo(() => paged && !draft && (!paged.alongside.dirty || companion)
    ? companionBase(result?.data, paged.revision, active) : undefined,
    [result?.data, paged?.revision, paged?.alongside.dirty, active, !!draft, !!companion],
  )
  const tools = !historical && paged?.canEdit && !scene?.omitted ? paged.alongside.tools : undefined
  const editable = !!(origin || companion) && !paged?.alongside.paused
  const editOther = (field: Wording, text: string) => {
    // When the revision advances, keep the mounted field live even before
    // refreshed labels arrive. Its draft already has a verified base.
    if (paged && (origin || companion)) paged.alongside.edit(origin, field, text)
  }
  function restructure(edit: LineEdit) {
    if (historical || !scene || scene.omitted) return
    if (paged) {
      if (!paged.canEdit || (!draft && !editable)) return
      paged.alongside.restructure(origin, scene, edit)
    } else props.change(patchScene(project, scene, { blocks: edit.blocks }))
    // A reference to a cut line must not fall through to the saved copy.
    if (active.kind === "block" && !edit.blocks.some((b) => b.id === active.targetId)) {
      set((s) => openReference(closeReference(s, key), { kind: "scene", targetId: scene.id, title: scene.title }))
    }
  }
  const canNavigate =
    !paged ||
    (paged.canLeave && paged.canEdit && ["entry", "fact", "location", "event", "variable", "objective", "stage", "element"].includes(active.kind)) ||
    (active.kind === "character"
      ? paged.canEdit
      : !!scene &&
        !scene.omitted &&
        (draft
          ? active.kind === "block" && draft.blocks.some((b) => b.id === active.targetId)
          : paged.canLeave))
  const title = scene?.title || (detail && recordTitle(detail.record)) || active.title
  const tabTitle =
    scene && active.kind !== "scene" && data?.context.ordinal
      ? title + " · " + t(referenceNames[active.kind]) + " " + data.context.ordinal
      : title
  const label = t(referenceNames[active.kind])
  const actions = [
    {
      id: "main",
      label: t("refMain"),
      icon: <ArrowUpLeft />,
      disabled: historical || !detail || !canNavigate,
    },
    {
      id: "swap",
      label: t("refSwap"),
      icon: <ArrowLeftRight />,
      disabled:
        historical ||
        !detail ||
        !(canNavigate || (paged?.canEdit && editable)) ||
        (!!paged && (!scene || !!draft)) ||
        !current ||
        address(current) === address(active),
    },
    { id: "versions", label: t("refVersions"), icon: <History /> },
    {
      id: "others",
      label: t("refCloseOthers"),
      disabled: state.tabs.length < 2,
    },
    { id: "hide", label: t("refHide"), icon: <PanelRightClose /> },
  ]
  function related(target: Target) {
    const ctx = data?.context
    const row = [ctx?.parent, ...(ctx?.labels ?? [])].find((x) => x && address(x) === address(target))
    const asset = target.kind === "asset" && ctx?.assets.find((a) => a.id === target.targetId)
    open({
      ...target,
      title: row?.title || (asset && asset.name) || t(referenceNames[target.kind]),
      revision: active.revision,
    })
  }
  function remove(id: string) {
    set((prev) => closeReference(prev, id))
  }
  useEffect(() => {
    if (!detail || active.title === tabTitle) return
    set((prev) => ({
      ...prev,
      tabs: prev.tabs.map((tab) => (tabKey(tab) === key ? { ...tab, title: tabTitle } : tab)),
    }))
  }, [key, tabTitle, active.title, !!detail, set])
  useLayoutEffect(() => {
    const tab = strip.current?.querySelector('[role="tab"][aria-selected="true"]')
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [key, title])
  const ready = !!data
  useLayoutEffect(() => {
    const node = pane.current
    for (const id of scrolls.keys()) if (!state.tabs.some((tab) => tabKey(tab) === id)) scrolls.delete(id)
    if (!node || !ready) return
    const previous = scrolls.get(key)
    const frame = requestAnimationFrame(() => {
      if (previous !== undefined) node.scrollTop = previous
    })
    return () => cancelAnimationFrame(frame)
  }, [key, ready, scrolls])
  return (
    <aside
      aria-label={t("refPane")}
      className="reference-pane"
      style={{ flexBasis: size }}
      data-historical={historical}
      data-companion={editable ? scene?.id : undefined}
      onFocusCapture={(event) => {
        if (editable && origin && !companion && event.target.closest("textarea, input"))
          paged?.alongside.focus(origin)
      }}
    >
      <div className="ref-strip row" ref={strip}>
        <Tabs
          className="work-tabs ref-tabs"
          selectedKey={state.selected}
          onSelectionChange={(id) => set((prev) => ({ ...prev, selected: String(id) }))}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("refTabs")}>
              {state.tabs.map((tab) => {
                const id = tabKey(tab)
                const text = tab.title + (tab.revision ? " · " + t("revision") + " " + tab.revision : "")
                return (
                  <Tabs.Tab key={id} id={id} aria-label={text}>
                    {tab.revision && <LockKeyhole />}
                    <span className="ellipsis" title={text}>
                      {tab.title}
                    </span>
                    {tab.revision && <small>r{tab.revision}</small>}
                    <Tabs.Indicator />
                  </Tabs.Tab>
                )
              })}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <Icon label={t("refChoose")} run={choose}>
          <Plus />
        </Icon>
        <span className="spacer" />
        <Icon label={t("refClose")} run={() => remove(key)}>
          <X />
        </Icon>
      </div>
      <div className="ref-toolbar row">
        <Button
          variant="ghost"
          size="sm"
          className="ref-current"
          aria-label={t("refVersions")}
          onPress={() => showVersions(true)}
        >
          {historical ? <LockKeyhole /> : <span className="ref-dot" />}
          <span className="ellipsis">
            {historical ? t("revision") + " " + active.revision + " · " + t("refReadOnly") : t("refLive")}
          </span>
          <History />
        </Button>
        <span className="spacer" />
        {historical ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("refLatest")}
            onPress={() => open({ ...active, revision: undefined })}
          >
            <span className="ellipsis">{t("refLatest")}</span>
          </Button>
        ) : (
          <>
            <Icon
              label={t("refMain")}
              disabled={actions[0].disabled}
              run={() => mainView(active, false, scene)}
            >
              <ArrowUpLeft />
            </Icon>
            <Icon
              label={t("refSwap")}
              disabled={actions[1].disabled}
              run={() => mainView(active, true, scene, origin)}
            >
              <ArrowLeftRight />
            </Icon>
          </>
        )}
        {!forceStack && (
          <Icon label={t(stacked ? "refSide" : "refStack")} run={orient}>
            {stacked ? <Columns2 /> : <Rows2 />}
          </Icon>
        )}
        <Menu
          style="tool"
          items={actions}
          label={t("more") + " · " + t("refPane")}
          select={(id) => {
            if (id === "main" || id === "swap") mainView(active, id === "swap", scene, origin)
            if (id === "hide") hide()
            if (id === "versions") showVersions(true)
            if (id === "others") set((prev) => ({ ...prev, tabs: [active] }))
          }}
        >
          <Ellipsis />
        </Menu>
      </div>
      <div
        key={key}
        className="reference-scroll"
        ref={pane}
        onScroll={(e) => {
          if (ready) scrolls.set(key, e.currentTarget.scrollTop)
        }}
      >
        {version && (
          <div className="ref-byline">
            {version.checkpoint?.name && <strong>{version.checkpoint.name}</strong>}
            {byline(version.author, t)} · {new Date(version.updatedAt).toLocaleString(language)}
          </div>
        )}
        {result?.error ? (
          <div className="ref-status">
            <p role="alert">{failure(t, result.error)}</p>
            <Button variant="secondary" onPress={reload}>
              {t("retry")}
            </Button>
          </div>
        ) : !data ? (
          <Spinner aria-label={t("loading")} />
        ) : !detail ? (
          <div className="ref-status">
            <strong>{active.title}</strong>
            <p role="status">{t("refMissing")}</p>
            <Button variant="secondary" onPress={() => showVersions(true)}>
              {t("refVersions")}
            </Button>
          </div>
        ) : (
          <>
            <div className="ref-heading">
              <div className="ref-kicker">
                {label}
                {data.context.ordinal ? " " + String(data.context.ordinal).padStart(2, "0") : ""}
              </div>
              <h2>{title}</h2>
            </div>
            {scene && (
              <ReferenceScene
                scene={scene}
                original={historical ? undefined : paged?.alongside.original(scene.id)}
                focus={active}
                project={project}
                labels={data.context.labels}
                change={props.change}
                lineHistory={tools ? (id) => tools.open("history", id, scene.id, origin) : props.lineHistory}
                alternateLinks={tools && {
                  counts: tools.counts,
                  open: (id) => tools.open("alternates", id, scene.id, origin),
                }}
                readOnly={historical || (!!paged && !draft && !editable)}
                editDraft={draft ? paged?.edit : editable ? editOther : undefined}
                restructure={scene.omitted || historical || (paged && (!paged.canEdit || (!draft && !editable)))
                  ? undefined : restructure}
                cast={historical ? undefined : paged?.cast}
                speakerSource={paged && !historical ? { id, revision: paged.revision } : undefined}
                open={related}
              />
            )}
            <ReferenceDetails
              details={detail}
              context={data.context}
              project={project}
              change={props.change}
              readOnly={historical || !!paged}
              open={related}
            />
          </>
        )}
      </div>
      {versions && (
        <Versions
          id={id}
          close={() => showVersions(false)}
          pick={(v) => {
            showVersions(false)
            open({ ...active, revision: v.revision })
          }}
        />
      )}
    </aside>
  )
}
