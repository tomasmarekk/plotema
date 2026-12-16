import { Emphasized } from "./Emphasized"
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, ComboBox, Input, Label, ListBox, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  AudioLines,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  PanelLeft,
  Pencil,
  Printer,
  Search,
  X,
} from "lucide-react"
import { TableRead } from "./TableReader"
import { PagePreview } from "./PagePreview"
import { SubtitleExport } from "./SubtitleExport"
import { call, download } from "./api"
import { failure, useT } from "./i18n"
import { number, sceneLabel, type Project, type Scene } from "./model"
import { groupIndex, outlineTree, type GroupEntry } from "./outline"
import { moveEndpoint, readingBlocks, readingCopy, readingScope, type ReadingSelection } from "./reading"
import { Icon, Menu, Picker } from "./ui"
import "./reading.css"
import { readingRows } from "./DualRow"

interface Props {
  project: Project
  groupId?: string
  trail?: readonly string[]
  close: () => void
  jump: (sceneId: string, block?: string) => void
}

function rangeLabel(start: number, count: number) {
  return count === 1 ? number(start) : number(start) + "–" + number(start + count - 1)
}

const RangeBar = memo(function RangeBar({
  scenes,
  groups,
  selection,
  order,
  change,
}: {
  scenes: Scene[]
  groups: GroupEntry[]
  selection: ReadingSelection
  order: Scene[]
  change: (next: ReadingSelection) => void
}) {
  const t = useT()
  const options: Record<string, string> = { all: t("readAll"), range: t("readCustom") }
  for (const { group, path, start, count } of groups) {
    options["group/" + group.id] = path.join(" / ") + " · " + (count ? rangeLabel(start, count) : t("empty"))
  }
  const value = selection.kind === "group" ? "group/" + selection.id : selection.kind
  if (!options[value]) options[value] = t("invalid")
  const endpoints = useMemo(
    () =>
      selection.kind === "range"
        ? scenes.map((s, i) => ({
            id: s.id,
            name: sceneLabel(s, i) + "  " + (s.omitted ? "OMITTED" : s.title),
          }))
        : [],
    [scenes, selection.kind],
  )

  function choose(id: string) {
    if (id === "all") change({ kind: "all" })
    else if (id === "range") {
      const source = order.length ? order : scenes
      change({ kind: "range", from: source[0]?.id ?? "", to: source.at(-1)?.id ?? "" })
    } else change({ kind: "group", id: id.slice("group/".length) })
  }

  return (
    <div className="read-scope row">
      <Picker label={t("readScope")} value={value} options={options} change={choose} />
      {selection.kind === "range" &&
        (["from", "to"] as const).map((end) => (
          <ComboBox
            key={end}
            fullWidth
            defaultItems={endpoints}
            value={selection[end] || null}
            onChange={(id) => change(moveEndpoint(scenes, selection, end, String(id ?? "")))}
          >
            <Label>{t(end === "from" ? "readFrom" : "readTo")}</Label>
            <ComboBox.InputGroup>
              <Input onFocus={(event) => event.target.select()} />
              <ComboBox.Trigger>
                <ChevronDown size={16} />
              </ComboBox.Trigger>
            </ComboBox.InputGroup>
            <ComboBox.Popover>
              <ListBox<{ id: string; name: string }>>
                {(item) => (
                  <ListBox.Item id={item.id} textValue={item.name}>
                    {item.name}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                )}
              </ListBox>
            </ComboBox.Popover>
          </ComboBox>
        ))}
      <span className="spacer" />
      <span className="read-count" aria-live="polite">
        {t("scenes")} · {order.length}
      </span>
    </div>
  )
})

const Chapter = memo(function Chapter({
  scene,
  index,
  cast,
  numbered,
  visits,
}: {
  scene: Scene
  index: number
  cast: Map<string, string>
  numbered: boolean
  visits: boolean
}) {
  const heading = scene.omitted ? "OMITTED" : scene.heading.trim() || scene.title
  const display = scene.omitted ? "OMITTED" : scene.title
  const label = visits ? number(index) : sceneLabel(scene, index)
  const blocks = scene.omitted ? [] : scene.blocks
  const rows = readingBlocks(blocks).map(
    ({ id, kind, cue, cueExtension, continued, body, emphasis, pageBreakBefore }) => (
      <div
        key={id}
        data-break={pageBreakBefore}
        className={"read-block " + kind + (continued ? " continued" : "")}
      >
        {cue && <b>{[cast.get(cue), cueExtension].filter(Boolean).join(" ")}</b>}
        <p>
          <Emphasized text={body} emphasis={emphasis} />
        </p>
      </div>
    ),
  )
  return (
    <section className="read-chapter" aria-label={display} data-break={scene.pageBreakBefore}>
      <div className="read-reference">
        {label}
        {heading !== display && "  ·  " + display}
      </div>
      <h2>
        {numbered && <span className="read-print-number">{scene.productionNumber ?? label} </span>}
        {heading}
      </h2>
      {readingRows(blocks, rows)}
    </section>
  )
})

export function Readthrough(props: Props) {
  return <Reader key={JSON.stringify([props.project.id, props.groupId, props.trail])} {...props} />
}

function Reader({ project, trail, groupId, close, jump }: Props) {
  const t = useT()
  const mode = t(trail === undefined ? "outline" : "trace")
  const [rehearsal, rehearse] = useState(false)
  const [preview, show] = useState(false)
  const [subtitles, caption] = useState(false)
  const [sidebar, toggle] = useState(() => innerWidth > 740)
  const [query, search] = useState("")
  const [position, select] = useState(0)
  const [selection, choose] = useState<ReadingSelection>(() =>
    groupId ? { kind: "group", id: groupId } : { kind: "all" },
  )
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState<unknown>()
  const viewport = useRef<HTMLDivElement>(null)
  const chapters = useRef<HTMLDivElement>(null)
  const outline = useRef<HTMLElement>(null)
  const scoped = trail === undefined && selection.kind !== "all"
  const groups = useMemo(
    () => (trail === undefined ? groupIndex(outlineTree(project)) : []),
    [project, trail],
  )
  const { order, start, valid } = useMemo(
    () => readingScope(project, groups, selection, trail),
    [project, groups, selection, trail],
  )
  const sections = useMemo(() => {
    const titles = new Array<string>(project.scenes.length)
    // Depth-first entries allow the deepest matching chapter to supply its full path.
    for (const { path, start, count } of groups) titles.fill(path.join(" / "), start, start + count)
    return titles
  }, [groups, project.scenes.length])
  const current = Math.min(position, Math.max(0, order.length - 1))
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const filter = query.trim().toLocaleLowerCase()
  const entries = useMemo(
    () =>
      order
        .map((scene, i) => ({ scene, i, section: trail === undefined ? sections[start + i] : scene.section }))
        .filter(
          ({ scene, i, section }) =>
            !filter ||
            [
              scene.omitted ? "OMITTED" : scene.title,
              scene.omitted ? "" : scene.heading,
              section,
              number(start + i),
              scene.productionNumber,
            ].some((v) => v?.toLocaleLowerCase().includes(filter)),
        ),
    [order, filter, sections, start, trail],
  )
  const selected = order[current]
  const production = trail === undefined && project.scenes.some((s) => s.productionNumber)

  function navigate(index: number) {
    const target = chapters.current?.children[index] as HTMLElement | undefined
    if (!target || !viewport.current) return
    if (innerWidth <= 740) toggle(false)
    viewport.current.scrollTop = target.offsetTop
    select(index)
  }
  function onScroll() {
    const page = viewport.current,
      children = chapters.current?.children
    if (!page || !children?.length) return
    // Locate the heading nearest the top without measuring every scene.
    let low = 0,
      high = children.length
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2)
      if ((children[mid] as HTMLElement).offsetTop <= page.scrollTop + 40) low = mid
      else high = mid
    }
    select(low)
  }
  useEffect(() => {
    const narrow = matchMedia("(max-width: 740px)")
    const collapse = () => {
      if (narrow.matches) toggle(false)
    }
    narrow.addEventListener("change", collapse)
    return () => narrow.removeEventListener("change", collapse)
  }, [])
  useEffect(() => {
    outline.current?.querySelector('[aria-current="location"]')?.scrollIntoView({ block: "nearest" })
  }, [sidebar, current])
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
    if (outline.current) outline.current.scrollTop = 0
    select(0)
    search("")
    fail(undefined)
  }, [selection, start, order.length, order[0]?.id, order.at(-1)?.id])

  async function save(format: string) {
    if (busy || !order.length || (format !== "fountain" && format !== "fdx")) return
    fail(undefined)
    setBusy(true)
    try {
      const content = await call<string>("export", {
        project: readingCopy(project, order, trail !== undefined),
        format,
        ...(scoped && !production ? { firstSceneNumber: start + 1 } : {}),
      })
      const suffix = scoped ? rangeLabel(start, order.length) : mode
      await download(project.title.slice(0, 94) + " – " + suffix, format, content)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  if (rehearsal && order.length)
    return (
      <TableRead
        {...{ project, order, start, current, jump }}
        visits={trail !== undefined}
        back={(index) => {
          select(index)
          rehearse(false)
          requestAnimationFrame(() => navigate(index))
        }}
      />
    )
  if (preview && order.length)
    return (
      <PagePreview
        project={project}
        order={order}
        start={start}
        visits={trail !== undefined}
        close={() => show(false)}
        jump={jump}
      />
    )
  return (
    <Modal.Backdrop
      isOpen
      className="read-layer"
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="readthrough" aria-label={t("read") + " · " + project.title}>
          <div className="read-bar row">
            <Icon label={t("close")} run={close}>
              <ArrowLeft />
            </Icon>
            <Icon label={t("showOutline")} run={() => toggle(!sidebar)} className={sidebar ? "chosen" : ""}>
              <PanelLeft />
            </Icon>
            <strong className="ellipsis">{project.title}</strong>
            <span className="spacer" />
            <div className="read-steps row">
              <Icon label={t("previous")} run={() => navigate(current - 1)} disabled={current === 0}>
                <ChevronLeft />
              </Icon>
              <span>
                {mode} · {selected ? number(start + current) : "0"} /{" "}
                {scoped ? project.scenes.length : order.length}
              </span>
              <Icon
                label={t("next")}
                run={() => navigate(current + 1)}
                disabled={current + 1 >= order.length}
              >
                <ChevronRight />
              </Icon>
            </div>
            <span className="spacer" />
            {selected && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("edit") + " · " + selected.title}
                  onPress={() => jump(selected.id)}
                >
                  <Pencil />
                  <span>{t("edit")}</span>
                </Button>
                {!busy && (
                  <Button size="sm" variant="ghost" aria-label={t("trTitle")} onPress={() => rehearse(true)}>
                    <AudioLines />
                    <span>{t("trTitle")}</span>
                  </Button>
                )}
                {!busy && (
                  <Button size="sm" variant="ghost" aria-label={t("spPages")} onPress={() => show(true)}>
                    <Printer />
                    <span>{t("spPages")}</span>
                  </Button>
                )}

                <Menu
                  style="read-export"
                  label={t("export")}
                  select={(id) =>
                    id === "pdf" ? show(true) : id === "subtitles" ? caption(true) : void save(id)
                  }
                  items={[
                    { id: "pdf", label: "PDF (.pdf)", icon: <FileText /> },
                    { id: "fountain", label: "Fountain (.fountain)", icon: <FileText /> },
                    { id: "fdx", label: "Final Draft (.fdx)", icon: <FileText /> },
                    { id: "subtitles", label: t("tmSubtitles"), icon: <FileText /> },
                  ]}
                >
                  {busy ? <Spinner aria-label={t("export")} size="sm" /> : <Download />}
                  <span>{t("export")}</span>
                </Menu>
              </>
            )}
          </div>
          {subtitles && (
            <SubtitleExport
              project={project}
              scenes={order.filter((s) => !s.omitted)}
              close={() => caption(false)}
            />
          )}
          {trail === undefined && (
            <RangeBar
              scenes={project.scenes}
              groups={groups}
              selection={selection}
              order={order}
              change={choose}
            />
          )}
          {!!error && (
            <div className="problem row" role="alert">
              {failure(t, error)}
              <Icon label={t("close")} run={() => fail(undefined)}>
                <X />
              </Icon>
            </div>
          )}
          {!selected ? (
            <p role="alert" className="problem">
              {valid ? t("empty") : t("invalid")}
            </p>
          ) : (
            <div className="read-layout">
              {sidebar && (
                <aside className="read-sidebar">
                  <div className="row search">
                    <Search size={15} />
                    <Input
                      aria-label={t("filterScenes")}
                      placeholder={t("filterScenes")}
                      value={query}
                      onChange={(e) => search(e.target.value)}
                    />
                    {query && (
                      <Icon label={t("clear")} run={() => search("")}>
                        <X />
                      </Icon>
                    )}
                  </div>
                  <nav ref={outline} aria-label={mode}>
                    {entries.map(({ scene, i, section }, j) => (
                      <div key={i}>
                        {section && section !== entries[j - 1]?.section && (
                          <h2 className="ellipsis" title={section}>
                            {section}
                          </h2>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          className={"scene-link" + (i === current ? " selected" : "")}
                          aria-current={i === current ? "location" : undefined}
                          onPress={() => navigate(i)}
                        >
                          <span className="ordinal">
                            {production ? (scene.productionNumber ?? "–") : number(start + i)}
                          </span>
                          <span className="ellipsis" title={scene.omitted ? "OMITTED" : scene.title}>
                            {scene.omitted ? "OMITTED" : scene.title}
                          </span>
                        </Button>
                      </div>
                    ))}
                    {!entries.length && <small>{t("noResults")}</small>}
                  </nav>
                </aside>
              )}
              <div
                className="read-scroll"
                role="region"
                aria-label={t("script")}
                ref={viewport}
                onScroll={onScroll}
                tabIndex={0}
              >
                <article className="read-page">
                  <h1>{project.title}</h1>
                  <div ref={chapters}>
                    {order.map((scene, index) => (
                      <Chapter
                        key={index}
                        scene={scene}
                        index={start + index}
                        cast={cast}
                        numbered={production ? !!scene.productionNumber : scoped}
                        visits={trail !== undefined}
                      />
                    ))}
                  </div>
                </article>
              </div>
            </div>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
