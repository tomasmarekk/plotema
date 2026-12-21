import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Modal, Spinner, Tabs } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  GitFork,
  GitMerge,
  Link2,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  Play,
  Route,
  Search,
  TriangleAlert,
  X,
} from "lucide-react"
import { call } from "./api"
import { scriptLeadIns, type LeadSource } from "./scriptLeadIns"
import { failure, useT } from "./i18n"
import {
  sceneLabel,
  type Asset,
  type Character,
  type Project,
  type Choice,
  type Scene,
  type Block,
} from "./model"
import { testIndex, type TestIndex } from "./storyTests"
import { choiceLabels } from "./stateModel"
import type { ScriptPath } from "./scriptPathModel"
import { sharedReplies } from "./sceneInsert"
import {
  excerpt,
  filterLeads,
  leadPath,
  leadRows,
  replyFork,
  type ReplyFork,
  type Lead,
  type Link,
  type LeadReport,
} from "./leadInModel"
import { Icon, Popup } from "./ui"
import { Portrait } from "./CastPortrait"
import { Lookup } from "./KnowledgeEditor"
import { Windowed } from "./Windowed"
import "./knowledge-editor.css"
import "./lead-ins.css"

type Props = {
  project: Project
  target: string
  close: () => void
  go: (scene: string, block?: string) => void
  edit: (scene: string, choice: Choice, variant: boolean, fork?: ReplyFork) => void
  write: (path: ScriptPath, project: Project) => void
  play: (path: ScriptPath) => void
}
type Book = {
  index: TestIndex
  cast: Map<string, Character>
  assets: Map<string, Asset>
  names: Map<string, string>
  titles: Map<string, string>
  go: Props["go"]
}

function useLeads(project: Project | LeadSource, sceneId: string) {
  const [round, retry] = useState(0)
  const request = useMemo(() => ({ project, sceneId }), [project, sceneId])
  const [response, set] = useState<{ request: typeof request; report?: LeadReport; project?: Project; error?: unknown }>()
  useEffect(() => {
    const task = new AbortController()
    async function read() {
      const { project, sceneId } = request
      if (!("scenes" in project)) return scriptLeadIns(project, sceneId, task.signal)
      return { project, report: await call<LeadReport>("sceneLeadIns", request, task.signal) }
    }
    void read().then(
      (data) => {
        if (!task.signal.aborted) set({ request, ...data })
      },
      (error) => {
        if (!task.signal.aborted) set({ request, error })
      },
    )
    return () => task.abort()
  }, [request, round])
  const result = response?.request === request ? response : undefined
  return {
    report: result?.report,
    project: result?.project ?? ("scenes" in project ? project : undefined),
    error: result?.error,
    retry: () => {
      set(undefined)
      retry(round + 1)
    },
  }
}

function Cues({ book, scene, blocks }: { book: Book; scene: Scene; blocks: Block[] }) {
  const t = useT()
  return (
    <Windowed items={blocks} label={t("vpExpand")} size={8}>
      {(b) => (
        <Button
          key={b.id}
          className="li-block"
          variant="ghost"
          size="sm"
          onPress={() => book.go(scene.id, b.id)}
        >
          {b.kind === "dialogue" && book.cast.has(b.speaker) && (
            <Portrait character={book.cast.get(b.speaker)!} assets={book.assets} />
          )}
          <span className="li-text">
            {b.kind === "dialogue" && (
              <strong dir="auto">{book.names.get(b.speaker) ?? t("noteUnassigned")}</strong>
            )}
            {b.meta?.direction && <em dir="auto">{b.meta.direction}</em>}
            <span data-kind={b.kind} dir="auto">
              {b.text || "—"}
            </span>
          </span>
          <ArrowUpRight />
        </Button>
      )}
    </Windowed>
  )
}

function Decision({
  book,
  edge,
  edit,
  actions,
}: {
  book: Book
  edge: Link
  edit: Props["edit"]
  actions?: boolean
}) {
  const t = useT()
  const { scene, choice } = edge
  const { condition, effect } = choiceLabels(choice, book.index.variables, t, book.index.names)
  return (
    <div className="li-choice">
      <GitFork />
      <div>
        <small dir="auto">{book.titles.get(scene.id)}</small>
        {actions && (
          <div className="li-action">
            <Cues book={book} scene={scene} blocks={scene.blocks} />
          </div>
        )}
        <b dir="auto">{choice.label || t("continue")}</b>
        {condition && (
          <small>
            {t("condition")} · <bdi>{condition}</bdi>
          </small>
        )}
        {effect && (
          <small>
            {t("effect")} · <bdi>{effect}</bdi>
          </small>
        )}
      </div>
      <Icon
        label={t("editChoice") + " · " + (choice.label || t("continue"))}
        run={() => edit(scene.id, choice, false)}
      >
        <Pencil />
      </Icon>
    </div>
  )
}

function Approach({
  row,
  path,
  book,
  edit,
}: {
  row: Lead
  path: ScriptPath
  book: Book
  edit: Props["edit"]
}) {
  const t = useT()
  const [expanded, show] = useState(false)
  const source = row.from?.scene
  const reading = useMemo(() => source && excerpt(source, true), [source])
  const first = row.distance - row.span
  const steps = useMemo(() => path.route.path.slice(expanded ? 0 : first), [path, expanded, first])
  return (
    <div className="li-approach">
      {source && reading && (
        <>
          <div className="li-scene">
            <span className="ellipsis" dir="auto">
              {book.titles.get(source.id)}
            </span>
            <Icon
              label={t("objBack") + " · " + source.title}
              run={() => book.go(source.id, reading.cues[0]?.id)}
            >
              <ArrowUpRight />
            </Icon>
          </div>
          {!reading.cues.length && <small>{t("liQuiet")}</small>}
          {reading.cues.length > 1 && <small>{t("dualTitle")}</small>}
          <Cues book={book} scene={source} blocks={reading.blocks} />
        </>
      )}
      {!source && (
        <div className="li-start">
          <Route />
          {t("liOpening")}
        </div>
      )}
      {!!steps.length && (
        <div className="li-journey">
          <Button
            className="li-expand"
            size="sm"
            variant="ghost"
            isDisabled={!first}
            aria-expanded={!first || expanded}
            onPress={() => show(!expanded)}
          >
            <Route />
            {first ? t("relChoices") : t("choices")} · {row.distance}
            {!!first && (expanded ? <ChevronDown /> : <ChevronRight />)}
          </Button>
          <Windowed key={String(expanded)} items={steps} size={6} last label={t("choices")}>
            {(id, i) => (
              <Decision
                key={i}
                edge={book.index.choices.get(id)!}
                actions={i > (expanded ? first : 0)}
                book={book}
                edit={edit}
              />
            )}
          </Windowed>
        </div>
      )}
    </div>
  )
}

function Opening({ book, scene }: { book: Book; scene: Scene }) {
  const t = useT()
  const reading = useMemo(() => excerpt(scene, false), [scene])
  return (
    <section className="li-opening">
      <div className="li-caption">
        <GitMerge />
        {t("liFirst")}
      </div>
      <div className="li-scene">
        <span className="ellipsis" dir="auto">
          {book.titles.get(scene.id)}
        </span>
        <Icon label={t("objBack") + " · " + scene.title} run={() => book.go(scene.id, reading.cues[0]?.id)}>
          <ArrowUpRight />
        </Icon>
      </div>
      {scene.heading && <small dir="auto">{scene.heading}</small>}
      {reading.cues.length > 1 && <small>{t("dualTitle")}</small>}
      <Cues scene={scene} blocks={reading.blocks} book={book} />
    </section>
  )
}

function Summary({ book, row }: { book: Book; row: Lead }) {
  const t = useT()
  const { from, via, cues } = row
  const scene = from?.scene ?? via?.scene
  return (
    <>
      <span className="li-summary-head">
        <span className="ellipsis" dir="auto">
          {scene ? book.titles.get(scene.id) : t("liOpening")}
        </span>
        {row.example && (
          <small>
            <Route />
            {row.distance}
          </small>
        )}
      </span>
      {cues.length > 0 ? (
        <span className="li-quote" dir="auto">
          <strong>{book.names.get(cues[0].speaker) ?? t("noteUnassigned")}</strong>
          {" · "}
          {cues[0].text.slice(0, 300)}
          {cues.length > 1 &&
            " / " +
              (book.names.get(cues[1].speaker) ?? t("noteUnassigned")) +
              " · " +
              cues[1].text.slice(0, 160)}
        </span>
      ) : (
        row.example && <span className="li-quiet">{t("liQuiet")}</span>
      )}
      {via && (
        <span className="li-chain">
          <GitFork />
          {from && row.span > 1 && (
            <>
              <span className="ellipsis" dir="auto">
                {from.choice.label || t("continue")}
              </span>
              <ChevronRight />
            </>
          )}
          <span className="ellipsis" dir="auto">
            {via.choice.label || t("continue")}
          </span>
        </span>
      )}
    </>
  )
}
function Results({
  project,
  target,
  book,
  report,
  edit,
  play,
  write,
}: { book: Book; report: LeadReport } & Pick<Props, "project" | "target" | "edit" | "play" | "write">) {
  const t = useT()
  const { index, names } = book
  const { found, missing, count } = useMemo(() => leadRows(index, target, report), [index, target, report])
  const shared = useMemo(() => sharedReplies(project).has(target), [project, target])
  const [showMissing, toggle] = useState(found.length === 0 && missing.length > 0)
  const [query, search] = useState("")
  const rows = useMemo(
    () => filterLeads(showMissing ? missing : found, index, report, names, query),
    [showMissing, missing, found, index, report, names, query],
  )
  const [picked, pick] = useState("")
  const [pin, keep] = useState<Lead>()
  const [detail, open] = useState(false)
  const [help, explain] = useState(false)
  const pos = Math.max(
    0,
    rows.findIndex((r) => r.key === picked),
  )
  const row = rows[pos]
  const scene = index.scenes.get(target)!.scene
  const current = useMemo(
    () => row && leadPath(project, index, report, row, scene.title),
    [row, index, report, project, scene],
  )
  const other = pin && row?.key !== pin.key ? pin : undefined
  const baseline = useMemo(
    () => other && leadPath(project, index, report, other, scene.title),
    [other, index, report, project, scene],
  )
  const compare = !!(baseline && current)
  const fork = useMemo(
    () => (current && baseline ? replyFork(index, current, baseline) : undefined),
    [index, current, baseline],
  )
  const list = useRef<HTMLDivElement>(null)
  const read = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = list.current
    const item = box?.querySelector<HTMLElement>('[aria-current="true"]')
    if (box && item && box.clientHeight) {
      const a = box.getBoundingClientRect(),
        b = item.getBoundingClientRect()
      if (b.top < a.top) box.scrollTop += b.top - a.top
      else if (b.bottom > a.bottom) box.scrollTop += b.bottom - a.bottom
    }
    if (read.current) read.current.scrollTop = 0
  }, [row, detail, compare])
  function step(n: number, keyboard = false) {
    const next = rows[n]
    if (!next) return
    pick(next.key)
    if (keyboard)
      requestAnimationFrame(() =>
        list.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true }),
      )
  }
  const last = row?.via
  const variant = shared && last && last.scene.id !== target
  return (
    <>
      <div className="li-layout" data-detail={!!row && detail}>
        <section className="li-list">
          <Tabs
            selectedKey={showMissing ? "missing" : "found"}
            onSelectionChange={(key) => {
              toggle(key === "missing")
              pick("")
              search("")
              open(false)
            }}
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label={t("incoming")}>
                <Tabs.Tab id="found">
                  <span className="ellipsis">{t("ctPaths")}</span> {found.length}
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="missing">
                  <span className="ellipsis">{t("liMissing")}</span> {missing.length}
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          <div className="li-filter">
            <label>
              <Search />
              <Input
                aria-label={t("liSearch")}
                placeholder={t("liSearch")}
                value={query}
                onChange={(event) => {
                  pick("")
                  search(event.target.value)
                }}
                onKeyDownCapture={(event) => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === "Escape" && query) {
                    event.stopPropagation()
                    event.preventDefault()
                    search("")
                  }
                  if (event.key === "Enter" && row) {
                    event.preventDefault()
                    open(true)
                  }
                }}
              />
            </label>
            {!!query && (
              <Icon run={() => search("")} label={t("clear")}>
                <X />
              </Icon>
            )}
          </div>
          <div className="li-options" ref={list}>
            {!row && <p className="li-empty">{t(!query && !showMissing ? "liEmpty" : "noResults")}</p>}
            <Windowed
              items={rows}
              label={t("liTitle")}
              size={24}
              cursor={{ index: pos, select: (r) => pick(r.key) }}
            >
              {(item, i) => (
                <Button
                  key={item.key}
                  variant="ghost"
                  size="sm"
                  className="li-option"
                  aria-current={row === item || undefined}
                  onKeyDown={(event) => {
                    const delta = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0
                    if (delta) {
                      event.preventDefault()
                      step(i + delta, true)
                    }
                  }}
                  onPress={() => {
                    pick(item.key)
                    open(true)
                  }}
                >
                  <Summary row={item} book={book} />
                  {item.key === pin?.key && (
                    <span className="li-badge">
                      <Pin />
                      {t("liPinned")}
                    </span>
                  )}
                </Button>
              )}
            </Windowed>
          </div>
        </section>
        <section className="li-details">
          {row && (
            <div className="li-controls">
              <Icon className="li-back" label={t("liTitle")} run={() => open(false)}>
                <ArrowLeft />
              </Icon>
              {current && (
                <Button
                  size="sm"
                  variant={pin ? "secondary" : "ghost"}
                  className="li-pin"
                  onPress={() => {
                    if (pin) keep(undefined)
                    else {
                      keep(row)
                      if (rows.length > 1) step((pos + 1) % rows.length)
                      else open(false)
                    }
                  }}
                >
                  {pin ? <PinOff /> : <Pin />}
                  <span className="ellipsis">{t(pin ? "liUnpin" : "liPin")}</span>
                </Button>
              )}
              <span className="spacer" />
              <small>
                {pos + 1} / {rows.length}
              </small>
              <Icon label={t("findPrev")} disabled={pos === 0} run={() => step(pos - 1)}>
                <ArrowUp />
              </Icon>
              <Icon label={t("findNext")} disabled={pos === rows.length - 1} run={() => step(pos + 1)}>
                <ArrowDown />
              </Icon>
            </div>
          )}
          <div ref={read} className="li-reading">
            {row && current && (
              <div className="li-panels" data-compare={compare}>
                {baseline && other && (
                  <section>
                    <div className="li-caption">
                      <Pin />
                      {t("liPinned")}
                    </div>
                    <Approach key={other.key} book={book} edit={edit} row={other} path={baseline} />
                  </section>
                )}
                <section>
                  <div className="li-caption">
                    <MessageSquare />
                    {t(compare ? "liSelected" : "liLast")}
                  </div>
                  <Approach key={row.key} book={book} edit={edit} row={row} path={current} />
                </section>
              </div>
            )}
            {row && !current && last && (
              <section className="li-unconfirmed">
                <p>
                  <TriangleAlert />
                  {t("liBlocked")}
                </p>
                <Decision book={book} edge={last} edit={edit} />
              </section>
            )}
            <Opening key={target} book={book} scene={scene} />
          </div>
        </section>
      </div>
      <Modal.Footer className="li-footer" data-detail={!!row && detail}>
        <Icon label={t("cbShowInfo")} run={() => explain(true)}>
          <CircleHelp />
        </Icon>
        {last && current && (count.get(last.choice.id) ?? 0) > 1 ? (
          <span className="li-hint" role="status">
            <Link2 />
            {t(fork ? "bfKeep" : baseline && last.choice.id === other?.via?.choice.id ? "bfLoop" : "bfPin")}
          </span>
        ) : (
          report.complete && <small className="li-note">{t("liScope")}</small>
        )}
        {!report.complete && (
          <span className="li-warn" role="status">
            <TriangleAlert />
            {t("liPartial")}
          </span>
        )}
        <span className="spacer" />
        {last && !current && (
          <Button variant="secondary" size="sm" onPress={() => edit(last.scene.id, last.choice, false)}>
            <Pencil />
            {t("editChoice")}
          </Button>
        )}
        {current && (
          <>
            {fork && (
              <Button
                variant="secondary"
                size="sm"
                onPress={() => edit(fork.entry.scene.id, fork.entry.choice, true, fork)}
              >
                <GitFork />
                {t("bfTitle")}
              </Button>
            )}
            {last && variant && (
              <Button variant="tertiary" size="sm" onPress={() => edit(last.scene.id, last.choice, true)}>
                <GitFork />
                {t(fork ? "bfAll" : "rvTitle")}
              </Button>
            )}
            <Button size="sm" variant="secondary" onPress={() => play(current)}>
              <Play />
              {t("rpPlay")}
            </Button>
            <Button size="sm" onPress={() => write(current, project)}>
              <Pencil />
              {t("rpEdit")}
            </Button>
          </>
        )}
      </Modal.Footer>
      {help && (
        <Popup title={t("liTitle")} close={() => explain(false)}>
          <p>{t("liHelp")}</p>
          <p>{t("liShared")}</p>
          <p>{t("bfPin")}</p>
          <p>{t("bfRules")}</p>
        </Popup>
      )}
    </>
  )
}

export default function LeadIns(props: Omit<Props, "project"> & { project: Project | LeadSource }) {
  const { go, close } = props
  const t = useT()
  const [target, select] = useState(props.target)
  const { report, error, retry, project } = useLeads(props.project, target)
  const index = useMemo(() => project && testIndex(project, t("continue")), [project, t])
  const entries = useMemo(
    () =>
      project?.scenes.map((s, i) => ({
        id: s.id,
        label: sceneLabel(s, i) + " · " + s.title,
        detail: s.heading,
      })) ?? [],
    [project],
  )
  const cast = useMemo(() => new Map(project?.characters.map((c) => [c.id, c])), [project])
  const assets = useMemo(() => new Map((project?.assets ?? []).map((a) => [a.id, a])), [project])
  const names = useMemo(() => new Map(project?.characters.map((c) => [c.id, c.name])), [project])
  const titles = useMemo(() => new Map(entries.map((e) => [e.id, e.label])), [entries])
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="li-shell">
        <Modal.Dialog className="li-dialog" aria-label={t("liTitle")}>
          <Modal.CloseTrigger className="li-close" aria-label={t("close")} />
          <Modal.Header>
            <Modal.Heading>
              <GitMerge />
              {t("liTitle")}
            </Modal.Heading>
            <div className="li-target">
              {project && <Lookup rows={entries} label={t("target")} selected={target} choose={select} />}
            </div>
          </Modal.Header>
          {report && project && index ? (
            <Results
              {...props}
              project={project}
              key={target}
              book={{ index, cast, assets, names, titles, go }}
              target={target}
              report={report}
            />
          ) : (
            <div className="li-loading">
              {error ? (
                <>
                  <p role="alert">{failure(t, error)}</p>
                  <Button size="sm" onPress={retry}>
                    {t("retry")}
                  </Button>
                </>
              ) : (
                <Spinner aria-label={t("loading")} />
              )}
            </div>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
