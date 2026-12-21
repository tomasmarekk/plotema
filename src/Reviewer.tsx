import { Emphasized } from "./Emphasized"
import { clip } from "./emphasis"
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import { Button, Input, Modal, Pagination, Spinner } from "@heroui/react"
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  MessageCircle,
  MessageCirclePlus,
  MessagesSquare,
  PanelLeft,
  RefreshCw,
  Search,
  Settings2,
  X,
} from "lucide-react"
import type { Access, AccessCheck, Opened } from "./projectAccess"
import { call, commitScriptRevision, latestScene, type TeamUser, type Failure } from "./api"
import { Settings } from "./dialogs"
import { failure, useT } from "./i18n"
import { number, sceneLabel, type Project, type Summary } from "./model"
import { groupIndex, outlineTree } from "./outline"
import { readingBlocks } from "./reading"
import { readingRows } from "./DualRow"
import { sceneAnchor } from "./reviewModel"
import type { ReplyDrafts } from "./reviewPlace"
import { ReviewPanel } from "./ReviewPanel"
import { ScriptPreview } from "./Library"
import type { SceneContent } from "./draftJournal"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel"
import { Icon, Menu, Popup } from "./ui"
import { unsentText, useReviews, type ReviewTarget } from "./useReviews"
import "./reviewer.css"

type Props = {
  managed?: { initial: Project; onAccess: (next: Access | null, comments: string) => void; home: () => void }
  user: TeamUser
  settings: Omit<ComponentProps<typeof Settings>, "close">
}
const home = Symbol("projects")
type Destination = string | typeof home
type OpenProject = (id?: Destination) => void

export function Reviewer({ user, settings, managed }: Props) {
  const t = useT()
  const [projects, list] = useState<Summary[]>([])
  const [preview, previewScript] = useState<Summary>()
  const [project, read] = useState<Project | undefined>(managed?.initial)
  const [error, fail] = useState<unknown>()
  const [busy, wait] = useState(!managed)
  const [preferences, configure] = useState(false)
  const request = useRef(0)
  const unsent = useRef("")
  const checkAccess: AccessCheck = (next) => managed?.onAccess(next, unsent.current)

  async function load(id?: Destination) {
    if (id === home) return managed?.home()
    const token = ++request.current
    fail(undefined)
    wait(true)
    try {
      if (managed) {
        const next = await call<Opened>("openProject", { id: managed.initial.id })
        if (request.current !== token) return
        if (next.access === "reviewer") read(next.project)
        else checkAccess(next.access)
        return
      }
      const available = await call<Summary[]>("list")
      if (request.current !== token) return
      list(available)
      const target = id ?? available[0]?.id
      if (!target) return
      // Refreshing a removed project must never switch away from a draft.
      const entry = available.find((p) => p.id === target)
      if (!entry) throw { code: "not_found" }
      if (entry.paged) return previewScript(entry)
      const next = await call<Project>("get", { id: target })
      if (request.current === token) read(next)
    } catch (e) {
      if (request.current === token) {
        if (managed && (e as Failure)?.code === "forbidden") checkAccess(null)
        else fail(e)
      }
    } finally {
      if (request.current === token) wait(false)
    }
  }
  useEffect(() => {
    if (!managed) void load()
    return () => {
      request.current++
    }
  }, [])

  function header(open: OpenProject, locked = false) {
    return (
      <>
        <header className="main-head reviewer-header">
          <div className="brand row">
            <img src="/plotema.svg" alt="" width="26" />
            <strong>Plotema</strong>
          </div>
          {managed ? (
            <Button
              size="sm"
              variant="ghost"
              className="reviewer-project"
              aria-label={t("projects")}
              isDisabled={busy || locked}
              onPress={() => open(home)}
            >
              <ChevronLeft />
              <span className="ellipsis">{project?.title}</span>
            </Button>
          ) : (
            <Menu
              label={t("projects")}
              style="reviewer-project"
              select={open}
              items={projects.map((p) => ({
                id: p.id,
                label: p.title + " · " + t("revision") + " " + p.revision,
                icon: p.id === project?.id ? <Check /> : <BookOpen />,
                disabled: busy || locked || p.id === project?.id,
              }))}
            >
              <span className="ellipsis">{project?.title ?? t("projects")}</span>
              <ChevronDown />
            </Menu>
          )}
          {project && (
            <span className="reviewer-version" title={t("revision") + " " + project.revision}>
              {t("revision")} {project.revision}
            </span>
          )}
          <Icon label={t("readerRefresh")} disabled={busy || locked} run={() => open()}>
            {busy ? <Spinner size="sm" /> : <RefreshCw />}
          </Icon>
          <span className="spacer" />
          <span className="reviewer-account ellipsis" title={"@" + user.username}>
            {user.displayName}
          </span>
          <span className="reviewer-role">{t("teamRole")}</span>
          <Icon label={t("settings")} run={() => configure(true)}>
            <Settings2 />
          </Icon>
        </header>
        {!!error && (
          <div role="alert" className="reviewer-warning row">
            {failure(t, error)}
            <Button size="sm" variant="tertiary" onPress={() => open()}>
              {t("retry")}
            </Button>
          </div>
        )}
      </>
    )
  }
  if (preview) {
    const close = () => previewScript(undefined)
    return <ScriptPreview entry={preview} user={user} readOnly close={close} open={close} />
  }
  return (
    <div className="reviewer">
      {project ? (
        <ReviewDesk
          key={project.id}
          project={project}
          user={user}
          onAccess={managed ? checkAccess : undefined}
          unsent={unsent}
          header={header}
          load={load}
          busy={busy}
        />
      ) : (
        <>
          {header((id) => void load(id))}
          <div className="reviewer-empty">
            {busy ? (
              <Spinner aria-label={t("loading")} />
            ) : (
              !error && (
                <>
                  <BookOpen />
                  <p>{projects.length ? t("projects") : t("readerNoProjects")}</p>
                  {projects.length > 0 && (
                    <Button variant="secondary" onPress={() => void load(projects[0].id)}>
                      {projects[0].title}
                    </Button>
                  )}
                </>
              )
            )}
          </div>
        </>
      )}
      {preferences && <Settings {...settings} user={user} close={() => configure(false)} />}
    </div>
  )
}

const pageSize = 80

function SceneList({
  project,
  index,
  sections,
  cast,
  choose,
  close,
}: {
  project: Project
  index: number
  sections: string[]
  cast: Map<string, string>
  choose: (i: number) => void
  close: () => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const text = useDeferredValue(query.trim().toLocaleLowerCase())
  const [offset, setOffset] = useState(0)
  const list = useRef<HTMLElement>(null)
  const results = useMemo(() => {
    const entries: number[] = []
    project.scenes.forEach((s, i) => {
      if (
        !text ||
        [number(i), s.productionNumber, sections[i], s.title, s.heading].some((v) =>
          v?.toLocaleLowerCase().includes(text),
        ) ||
        s.blocks.some(
          (b) =>
            b.text.toLocaleLowerCase().includes(text) ||
            cast.get(b.speaker)?.toLocaleLowerCase().includes(text),
        ) ||
        s.choices.some((c) => c.label.toLocaleLowerCase().includes(text))
      )
        entries.push(i)
    })
    return entries
  }, [project, cast, sections, text])
  const first = Math.min(offset, Math.max(0, Math.floor((results.length - 1) / pageSize) * pageSize))
  const last = Math.min(first + pageSize, results.length)
  useLayoutEffect(() => {
    setOffset(Math.floor(Math.max(0, results.indexOf(index)) / pageSize) * pageSize)
  }, [results, index])
  useLayoutEffect(() => {
    const current = list.current?.querySelector('[aria-current="true"]')
    if (current) current.scrollIntoView({ block: "nearest" })
    else if (list.current) list.current.scrollTop = 0
  }, [first, index, results])
  return (
    <aside className="reviewer-outline">
      <div className="row spread">
        <h2>{t("scenes")}</h2>
        <small>{results.length}</small>
        <span className="spacer" />
        <Icon label={t("close")} className="reviewer-collapse" run={close}>
          <X />
        </Icon>
      </div>
      <div className="search row">
        <Search size={15} />
        <Input
          value={query}
          onChange={(e) => search(e.target.value)}
          aria-label={t("search")}
          placeholder={t("search")}
        />
        {!!query && (
          <Icon label={t("clear")} run={() => search("")}>
            <X />
          </Icon>
        )}
      </div>
      <nav ref={list} className="reviewer-scenes" aria-label={t("outline")}>
        {!results.length && <small>{t("noResults")}</small>}
        {results.slice(first, last).map((i, n) => {
          const scene = project.scenes[i]
          return (
            <div key={scene.id} title={scene.title}>
              {sections[i] && (n === 0 || sections[i] !== sections[results[first + n - 1]]) && (
                <h3 className="ellipsis" title={sections[i]}>
                  {sections[i]}
                </h3>
              )}
              <Button
                size="sm"
                variant="ghost"
                className={"scene-link" + (index === i ? " selected" : "")}
                aria-current={index === i}
                onPress={() => choose(i)}
              >
                <span className="ordinal">{sceneLabel(scene, i)}</span>
                <span className="ellipsis">{scene.title}</span>
                {scene.choices.length > 0 && <GitBranch aria-label={t("choices")} />}
              </Button>
            </div>
          )
        })}
      </nav>
      {results.length > pageSize && (
        <Pagination size="sm" className="reviewer-pages" aria-label={t("scenes")}>
          <Pagination.Summary aria-live="polite">
            {first + 1}–{last} / {results.length}
          </Pagination.Summary>
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous
                type="button"
                aria-label={t("readerPrevPage")}
                isDisabled={!first}
                onPress={() => setOffset(first - pageSize)}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                type="button"
                aria-label={t("readerNextPage")}
                isDisabled={last >= results.length}
                onPress={() => setOffset(last)}
              >
                <Pagination.NextIcon />
              </Pagination.Next>
            </Pagination.Item>
          </Pagination.Content>
        </Pagination>
      )}
    </aside>
  )
}

// Measure only the actual stored text, excluding cues, margin controls and
// decorative parentheses. A mark may split the paragraph across text nodes.
function selectedText(host: HTMLElement, sceneId: string): ReviewTarget | undefined {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const parent = range.commonAncestorContainer
  const element = parent instanceof Element ? parent : parent.parentElement
  const body = element?.closest<HTMLElement>("[data-review-text]")
  if (!body?.dataset.reviewText || !host.contains(body) || !range.toString().trim()) return
  const before = range.cloneRange()
  before.selectNodeContents(body)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  return {
    kind: "block",
    targetId: body.dataset.reviewText,
    sceneId,
    start,
    end: start + range.toString().length,
  }
}

export function PagedReview({
  entry,
  initial,
  initialThread,
  initialNote,
  initialFilter,
  selection: rememberSelection,
  replyDrafts,
  position,
  user,
  readOnly,
  onAccess,
  unsent,
  close,
}: {
  entry: Summary
  initial: SceneContent
  initialThread?: number
  initialNote?: { target: ReviewTarget; body: string }
  initialFilter?: import("./reviewModel").ReviewFilter
  selection?: (id?: number) => void
  replyDrafts?: ReplyDrafts
  position: number
  user?: TeamUser
  readOnly: boolean
  onAccess?: AccessCheck
  unsent?: { current: string }
  close: (changed: boolean, replies?: ReplyDrafts) => void
}) {
  const t = useT()
  const [current, show] = useState(initial)
  const [busy, wait] = useState(false)
  const [error, fail] = useState<unknown>()
  const local = useRef("")
  const published = useRef(false)
  const project = useMemo<Project>(
    () => ({
      id: entry.id,
      title: entry.title,
      paged: true,
      revision: current.revision,
      updatedAt: current.updatedAt,
      scenes: [current.scene],
      characters: Object.entries(current.speakers).map(([id, name]) => ({
        id,
        name,
        color: "",
        description: "",
      })),
    }),
    [entry.id, entry.title, current],
  )
  async function load(target: Destination, pending?: ReplyDrafts) {
    if (target === home) {
      close(published.current || current.revision !== initial.revision, pending)
      return
    }
    wait(true)
    fail(undefined)
    try {
      const id = entry.id
      const sceneId = initial.scene.id
      show(await latestScene(id, sceneId))
    } catch (e) {
      if ((e as Failure)?.code === "forbidden") onAccess?.(null)
      fail(e)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal.Backdrop isOpen isDismissable={false} isKeyboardDismissDisabled>
      <Modal.Container placement="center" size="full">
        <Modal.Dialog className="reviewer pg-review" aria-label={t("notePanel")}>
          <ReviewDesk
            user={user}
            onAccess={onAccess}
            project={project}
            position={current.position ?? position}
            initialThread={initialThread}
            initialNote={initialNote}
            initialFilter={initialFilter}
            selection={rememberSelection}
            replyDrafts={replyDrafts}
            readOnly={readOnly}
            acceptSuggestion={async (revision, data) => {
              if (readOnly || entry.id !== data.id || current.revision !== revision) throw { code: "conflict" }
              const { paged } = await commitScriptRevision<{ paged?: Pick<Summary, "id" | "revision"> }>(
                "reviewUpdate",
                { ...data, revision },
              )
              if (paged?.id !== entry.id || paged.revision !== revision + 1) throw { code: "conflict" }
              // Re-read by identity, even after a retry. If the read fails the
              // decision is still final and the outer reader must refresh.
              published.current = true
              await load(entry.id)
            }}
            load={load}
            busy={busy}
            unsent={unsent ?? local}
            header={(open, locked) => (
              <>
                <header className="main-head reviewer-header">
                  <Icon label={t("pgBrowse")} disabled={busy || locked} run={() => open(home)}>
                    <ChevronLeft />
                  </Icon>
                  <strong className="ellipsis">{entry.title}</strong>
                  <span className="reviewer-version">
                    {t("revision")} {project.revision}
                  </span>
                  <span className="spacer" />
                  {busy && <Spinner size="sm" aria-label={t("loading")} />}
                  {user && <span className="reviewer-account ellipsis">{user.displayName}</span>}
                  <Icon label={t("readerRefresh")} disabled={busy || locked} run={() => open()}>
                    <RefreshCw />
                  </Icon>
                </header>
                {!!error && (
                  <div role="alert" className="reviewer-warning">
                    {failure(t, error)}
                  </div>
                )}
              </>
            )}
          />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function ReviewDesk({
  unsent,
  position,
  initialThread,
  initialNote,
  initialFilter,
  selection: rememberSelection,
  replyDrafts,
  readOnly = true,
  acceptSuggestion,
  onAccess,
  project,
  user,
  header,
  load,
  busy,
}: {
  project: Project
  user?: TeamUser
  position?: number
  initialThread?: number
  initialNote?: { target: ReviewTarget; body: string }
  initialFilter?: import("./reviewModel").ReviewFilter
  selection?: (id?: number) => void
  replyDrafts?: ReplyDrafts
  readOnly?: boolean
  acceptSuggestion?: Parameters<typeof useReviews>[0]["acceptSuggestion"]
  onAccess?: AccessCheck
  unsent: { current: string }
  header: (open: OpenProject, locked: boolean) => ReactNode
  load: (id: Destination, pending?: ReplyDrafts) => Promise<void>
  busy: boolean
}) {
  const t = useT()
  const [target, focus] = useState(() => sceneAnchor(project.scenes[0].id))
  const [panel, show] = useState<"script" | "scenes" | "reviews">(initialThread ? "reviews" : "script")
  const [narrow, resize] = useState(() => matchMedia("(max-width: 860px)").matches)
  const [pending, confirm] = useState<Destination>()
  const [selection, highlight] = useState<ReviewTarget>()
  const page = useRef<HTMLElement>(null)
  const scrolled = useRef<ReviewTarget | undefined>(undefined)
  const captured = useRef<ReviewTarget | undefined>(undefined)
  const { scenes } = project
  const order = useMemo(() => new Map(scenes.map((s, i) => [s.id, i])), [scenes])
  const sections = useMemo(() => {
    const paths = new Array<string>(scenes.length)
    for (const { start, count, path } of groupIndex(outlineTree(project)))
      paths.fill(path.join(" / "), start, start + count)
    return paths
  }, [project, scenes])
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const variables = useMemo(() => variableIndex(project.variables), [project.variables])
  const index = order.get(target.sceneId) ?? 0
  const scene = scenes[index]
  const fallback = t("continue")
  const names = useMemo(
    () => (scene.choices.some((c) => c.prior) ? choiceNames(project, () => fallback) : undefined),
    [project, scene, fallback],
  )
  const blocks = useMemo(() => readingBlocks(scene.blocks), [scene])
  const reviews = useReviews({
    onAccess,
    acceptSuggestion,
    readOnly,
    position,
    initialThread,
    initialFilter,
    replyDrafts,
    project,
    user,
    sceneId: scene.id,
    visible: true,
    navigate: (next, jump) => {
      focus({ ...next })
      if (jump || !narrow) show("script")
    },
    reveal: () => show("reviews"),
    reload: () => load(project.id),
  })
  useLayoutEffect(() => {
    unsent.current = unsentText(reviews, t)
  }, [reviews.draft, reviews.replies, t, unsent])
  // A returned playtest note is a draft. Open it once, never auto-post
  // it or replace the author's edits when the discussion refreshes.
  const seeded = useRef(false)
  useLayoutEffect(() => {
    if (!initialNote || seeded.current || readOnly) return
    seeded.current = true
    focus(initialNote.target)
    reviews.start(initialNote.target, initialNote.body)
  }, [initialNote, readOnly, reviews])
  const current = reviews.current?.jump
  useLayoutEffect(() => {
    rememberSelection?.(reviews.selected)
  }, [rememberSelection, reviews.selected])
  const pendingJump = useRef(initialThread)
  useLayoutEffect(() => {
    if (pendingJump.current !== undefined && reviews.selected === pendingJump.current && current) {
      pendingJump.current = undefined
      focus(current)
    }
  }, [current, reviews.selected])
  const dirty = !!reviews.draft || Object.values(reviews.replies).some((body) => body.trim())
  useEffect(() => {
    if (!project.paged || !dirty) return
    const warn = (event: Event) => {
      event.preventDefault()
      if (event.type === "plotema:before-close" && !reviews.busy && !reviews.draft) confirm(home)
    }
    window.addEventListener("beforeunload", warn)
    window.addEventListener("plotema:before-close", warn)
    return () => {
      window.removeEventListener("beforeunload", warn)
      window.removeEventListener("plotema:before-close", warn)
    }
  }, [project.paged, dirty, reviews.busy, reviews.draft])
  const refresh = () => {
    void reviews.refresh()
    void load(project.id)
  }
  function open(id?: Destination) {
    if (busy || reviews.busy) return
    if (!id || id === project.id) refresh()
    else if (project.paged && id === home && !reviews.draft) void load(id, reviews.pendingReplies())
    else if (dirty) confirm(id)
    else void load(id)
  }
  function choose(i: number) {
    focus(sceneAnchor(scenes[i].id))
    show("script")
  }
  useEffect(() => {
    const media = matchMedia("(max-width: 860px)")
    const update = () => {
      resize(media.matches)
      show("script")
    }
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [])
  useLayoutEffect(() => {
    if (!order.has(target.sceneId)) focus(sceneAnchor(scene.id))
  }, [scene, order, target])
  useLayoutEffect(() => {
    const host = page.current
    if (!host || !host.clientHeight || scrolled.current === target) return
    scrolled.current = target
    if (target.kind === "scene") host.scrollTop = 0
    else
      document
        .getElementById("review-" + target.kind + "-" + target.targetId)
        ?.scrollIntoView({ block: "center" })
  }, [target, panel])
  useEffect(() => {
    highlight(undefined)
    captured.current = undefined
    const read = () => highlight(page.current ? selectedText(page.current, scene.id) : undefined)
    document.addEventListener("selectionchange", read)
    return () => document.removeEventListener("selectionchange", read)
  }, [scene])

  function margin(kind: ReviewTarget["kind"], targetId: string, i: number) {
    const point = { kind, sceneId: scene.id, targetId }
    const count = reviews.count(kind, targetId)
    const selected = kind === "block" && selection?.targetId === targetId
    const label =
      t(kind === "scene" ? "noteScene" : kind === "choice" ? "noteChoice" : "noteLine") + " " + (i + 1)
    return (
      <span className={"reviewer-margin" + (selected ? " has-selection" : "")}>
        {count > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="reviewer-count"
            aria-label={t("notePanel") + " · " + count + " · " + label}
            onPress={() => reviews.show(point)}
          >
            <MessageCircle />
            {count}
          </Button>
        )}
        <span
          title={label}
          onPointerDownCapture={() => {
            captured.current = selected ? selection : undefined
          }}
        >
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            className="reviewer-add"
            aria-label={label}
            onPress={(e) => {
              const range = e.pointerType === "keyboard" ? selection : captured.current
              captured.current = undefined
              reviews.start(kind === "block" && range?.targetId === targetId ? range : point)
            }}
          >
            <MessageCirclePlus />
          </Button>
        </span>
      </span>
    )
  }
  const close = () => show("script")
  return (
    <>
      {header(open, reviews.busy)}
      {reviews.latest > project.revision && (
        <div role="status" className="reviewer-warning row">
          {t("readerNewer")}
          <Button size="sm" variant="secondary" isDisabled={busy || reviews.busy} onPress={refresh}>
            {t("latest")}
          </Button>
        </div>
      )}
      <div
        className="reviewer-layout"
        data-panel={panel}
        inert={busy}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            (event.target instanceof Element &&
              (event.target.closest("input,textarea") ||
                event.currentTarget.contains(event.target.closest('[role="dialog"]'))))
          )
            return
          if (event.key === "Escape" && panel !== "script") close()
          if (
            (event.ctrlKey || event.metaKey) &&
            event.altKey &&
            event.key.toLowerCase() === "m" &&
            page.current?.clientHeight
          ) {
            event.preventDefault()
            reviews.start(selectedText(page.current, scene.id) ?? sceneAnchor(scene.id))
          }
        }}
      >
        {!project.paged && (
          <SceneList
            project={project}
            sections={sections}
            cast={cast}
            index={index}
            choose={choose}
            close={close}
          />
        )}
        <div className="reviewer-document">
          <div className="reviewer-tools row">
            {!project.paged && (
              <>
                <Icon label={t("showOutline")} className="reviewer-collapse" run={() => show("scenes")}>
                  <PanelLeft />
                </Icon>
                <Icon label={t("previous")} run={() => choose(index - 1)} disabled={!index}>
                  <ChevronLeft />
                </Icon>
                <span className="reviewer-index">
                  {number(index)} / {scenes.length}
                </span>
                <Icon label={t("next")} run={() => choose(index + 1)} disabled={index + 1 === scenes.length}>
                  <ChevronRight />
                </Icon>
              </>
            )}
            <strong className="ellipsis" title={scene.title}>
              {scene.title}
            </strong>
            <span className="spacer" />
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("notePanel")}
              className="reviewer-discuss"
              onPress={() => show("reviews")}
            >
              <MessagesSquare />
              {reviews.total || null}
            </Button>
          </div>
          <main className="reviewer-page" ref={page} tabIndex={0} aria-label={t("script")}>
            <article>
              <div className="reviewer-location">
                {[sections[index], t("scene") + " " + sceneLabel(scenes[index], position ?? index)]
                  .filter(Boolean)
                  .join("  /  ")}
              </div>
              <section
                className="reviewer-heading"
                data-active={current?.kind === "scene" && current.sceneId === scene.id}
              >
                <h1>{scene.heading.trim() || scene.title}</h1>
                {margin("scene", scene.id, position ?? index)}
              </section>
              {!blocks.length && <small>{t("emptyScene")}</small>}
              {readingRows(
                scene.blocks,
                blocks.map(({ id, kind, cue, cueExtension, continued, body }, i) => {
                  const active = current?.kind === "block" && current.targetId === id
                  const { start, end } = active ? current : {}
                  const { text: raw, emphasis } = scene.blocks[i]
                  const part = (from: number, to: number) => (
                    <Emphasized text={raw.slice(from, to)} emphasis={clip(emphasis, from, to)} />
                  )
                  return (
                    <section
                      id={"review-block-" + id}
                      key={id}
                      data-active={active}
                      className={"reviewer-line " + kind + (continued ? " continued" : "")}
                    >
                      {cue && <b>{[cast.get(cue), cueExtension].filter(Boolean).join(" ")}</b>}
                      <p className={body === raw ? "" : "reviewer-parentheses"} data-review-text={id}>
                        {start != null && end != null ? (
                          <>
                            {part(0, start)}
                            <mark>{part(start, end)}</mark>
                            {part(end, raw.length)}
                          </>
                        ) : (
                          <Emphasized text={raw} emphasis={emphasis} />
                        )}
                      </p>
                      {margin("block", id, i)}
                    </section>
                  )
                }),
              )}
              {scene.choices.length > 0 && (
                <div className="reviewer-options">
                  <h2>{t("choices")}</h2>
                  {scene.choices.map((choice, i) => {
                    const next = order.get(choice.target)
                    const { condition, effect } = choiceLabels(choice, variables, t, names)
                    return (
                      <section
                        key={choice.id}
                        id={"review-choice-" + choice.id}
                        data-active={current?.kind === "choice" && current.targetId === choice.id}
                      >
                        {project.paged ? (
                          <strong>{choice.label || t("continue")}</strong>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            isDisabled={next === undefined}
                            onPress={() => next !== undefined && choose(next)}
                          >
                            <span>{choice.label || t("continue")}</span>
                            <ArrowRight />
                            <span>
                              {next === undefined
                                ? "—"
                                : sceneLabel(scenes[next], next) + "  " + scenes[next].title}
                            </span>
                          </Button>
                        )}
                        {condition && (
                          <small>
                            {t("condition")} · {condition}
                          </small>
                        )}
                        {effect && (
                          <small>
                            {t("effect")} · {effect}
                          </small>
                        )}
                        {margin("choice", choice.id, i)}
                      </section>
                    )
                  })}
                </div>
              )}
            </article>
          </main>
        </div>
        <div className="reviewer-discussion">
          <ReviewPanel reviews={reviews} close={narrow ? close : undefined} />
        </div>
      </div>
      {pending && (
        <Popup
          title={t(project.paged ? "pgBrowse" : "projects")}
          button={t(project.paged ? "close" : "open")}
          danger
          close={() => confirm(undefined)}
          submit={() => {
            confirm(undefined)
            void load(pending)
          }}
        >
          <p>{t("readerDiscard")}</p>
        </Popup>
      )}
    </>
  )
}
