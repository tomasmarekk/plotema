import { useEffect, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowLeft, FileText, Folder, MessageSquareText } from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { FdxReview, withNotes, type Example, type Issues } from "./FdxReview"
import { Emphasized } from "./Emphasized"
import type { Project, Scene, OutlineItem } from "./model"
import { outlineTree } from "./outline"
import { Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./screenplayExchange.css"

const draftDefaults = { sections: false, summaries: false, branchNotes: true }
type Options = typeof draftDefaults
type Format = "fdx" | "fountain"

function assess(project: Project, format: Format) {
  let groups = 0,
    depth = 0,
    nested = false,
    ambiguous = false,
    markers = false,
    groupSummaries = false
  const unsafe = (value: string) => format === "fountain" && (value.includes("[[") || value.includes("/*"))
  let summaryMarkers = false
  function walk(items: OutlineItem[], level: number) {
    for (const node of items) {
      if (node.type === "scene") {
        ambiguous ||= level < depth
      } else {
        groups++
        depth = level + 1
        nested ||= depth > 3
        markers ||= unsafe(node.title)
        summaryMarkers ||= unsafe(node.summary)
        groupSummaries ||= !!node.summary.trim()
        walk(node.children, depth)
      }
    }
  }
  walk(outlineTree(project), 0)
  const problem: Key | undefined = ambiguous
    ? "oxClosing"
    : format === "fdx" && nested
      ? "oxDepth"
      : markers
        ? "oxMarkers"
        : undefined
  const visible = project.scenes.filter((s) => !s.omitted)
  return {
    groups,
    problem,
    groupSummaries,
    summaryMarkers,
    synopses: visible.some((s) => !!s.synopsis.trim()),
    unsafeScene: visible.some((s) => unsafe(s.synopsis)),
  }
}

export function useDraftOptions(project: Project, format: string) {
  const t = useT()
  const [settings, set] = useState(draftDefaults)
  const report = useMemo(
    () => (format === "fdx" || format === "fountain" ? assess(project, format) : undefined),
    [project, format],
  )
  if (!report) return {}
  const { groups, problem, synopses, groupSummaries, summaryMarkers, unsafeScene } = report
  const sections = settings.sections && !!groups && !problem
  const canSummarize = synopses || (sections && groupSummaries)
  const blocked = unsafeScene || (sections && summaryMarkers)
  const summaries = settings.summaries && canSummarize && !blocked
  const options = { sections, summaries, branchNotes: settings.branchNotes }
  const mark = (key: keyof Options, label: Key) => (
    <SelectionMark
      caption
      label={t(label)}
      checked={options[key]}
      set={(value) => set({ ...settings, [key]: value })}
    />
  )
  const controls = (
    <div className="ox-controls">
      {!!groups && (problem ? <small>{t(problem)}</small> : mark("sections", "oxSections"))}
      {canSummarize &&
        (blocked ? (
          <small>{t("oxMarkers")}</small>
        ) : (
          mark("summaries", sections && groupSummaries ? "oxSummaries" : "oxSynopses")
        ))}
      {mark("branchNotes", "oxBranches")}
      <small>{t("oxPrivate")}</small>
    </div>
  )
  return { options, controls }
}

type DraftFile = { format: Format; text: string; title: string }
export type ScreenplayCopy = { text: string; project: Project; issues?: Issues }

export async function inspectFile(file: DraftFile): Promise<ScreenplayCopy> {
  if (new TextEncoder().encode(file.text).length > 8 * 1024 * 1024) throw { code: "oxSize" }
  if (file.format === "fdx") {
    const { project, issues } = await call<{ project: Project; issues: Issues }>("inspectFdx", file)
    return { project, text: file.text, issues: Object.keys(issues).length ? issues : undefined }
  }
  return { project: await call<Project>("import", file), text: file.text }
}

export default function ScreenplayReview({
  read,
  initial,
  confirm,
  back,
  close,
  button,
}: {
  read: () => Promise<DraftFile>
  initial?: ScreenplayCopy
  confirm: (copy: ScreenplayCopy) => Promise<void>
  back: () => void
  close: () => void
  button: string
}) {
  const t = useT()
  const [copy, show] = useState(initial)
  const [picks, choose] = useState(() => new Set<Example>())
  const [scene, focus] = useState<number | "preview">()
  const current = useMemo(
    () => (copy?.issues ? { ...copy, project: withNotes(copy.project, picks, copy.issues) } : copy),
    [copy, picks],
  )
  const [saving, save] = useState(false)
  const [error, fail] = useState<unknown>()
  // Capture a single draft on entry. Download the exact text we parsed,
  // or import the parsed project with the same scene and character IDs.
  const [load] = useState(() => read)
  useEffect(() => {
    if (initial) return
    let active = true
    void load()
      .then(async (file) => {
        if (!active) return
        const preview = await inspectFile(file)
        if (active) show(preview)
      })
      .catch((err) => {
        if (active) fail(err)
      })
    return () => {
      active = false
    }
  }, [load, initial])
  return (
    <Popup
      wide
      title={copy ? t("oxReview") + " · " + copy.project.title : t("oxReview")}
      close={close}
      button={button}
      disabled={!current}
      leading={
        <Button type="button" variant="secondary" onPress={back} isDisabled={saving}>
          <ArrowLeft />
          {t("back")}
        </Button>
      }
      submit={async () => {
        if (!current) return
        save(true)
        try {
          await confirm(current)
        } finally {
          save(false)
        }
      }}
    >
      {current ? (
        <>
          {current.issues && (
            <FdxReview
              project={current.project}
              issues={current.issues}
              picks={picks}
              choose={choose}
              script={scene !== undefined}
              showScript={focus}
              busy={saving}
            />
          )}
          {(!current.issues || scene !== undefined) && (
            <Reader
              project={current.project}
              initial={typeof scene === "number" ? current.project.scenes[scene].id : undefined}
            />
          )}
        </>
      ) : error ? (
        <p role="alert">{failure(t, error)}</p>
      ) : (
        <Spinner aria-label={t("loading")} />
      )}
    </Popup>
  )
}

const fields = {
  credit: "spCredit",
  authors: "spAuthors",
  source: "spSource",
  draftDate: "spDraftDate",
  contact: "spContact",
  notes: "spNotes",
} as const
type Row = {
  id: string
  title: string
  number?: string
  depth: number
  kind: "cover" | "group" | "scene"
  summary: string
  scene?: Scene
}

function indexDraft(project: Project) {
  const cast = new Map(project.characters.map((person) => [person.id, person.name]))
  const rows: Row[] = [
    {
      id: "cover",
      title: project.title,
      depth: 0,
      kind: "cover",
      summary: Object.values(project.titlePage ?? {}).join("\n"),
    },
  ]
  let cursor = 0,
    dialogue = 0,
    groups = 0
  function visit(items: OutlineItem[], depth: number) {
    for (const node of items) {
      if (node.type === "group") {
        groups++
        rows.push({ id: "group/" + node.id, title: node.title, depth, kind: "group", summary: node.summary })
        visit(node.children, depth + 1)
      } else {
        const scene = project.scenes[cursor++]
        for (const block of scene.blocks) if (block.kind === "dialogue") dialogue++
        rows.push({
          id: "scene/" + node.id,
          title: scene.title,
          depth,
          number: scene.productionNumber || String(cursor).padStart(2, "0"),
          kind: "scene",
          summary: scene.synopsis,
          scene,
        })
      }
    }
  }
  visit(outlineTree(project), 0)
  return { cast, rows, dialogue, groups }
}

function Reader({ project, initial }: { project: Project; initial?: string }) {
  const t = useT()
  const { cast, rows, dialogue, groups } = useMemo(() => indexDraft(project), [project])
  const [query, search] = useState("")
  const [choice, select] = useState(initial ? "scene/" + initial : "")
  const term = query.trim().toLowerCase()
  const results = useMemo(() => {
    if (!term) return rows
    const match = (text?: string) => text?.toLowerCase().includes(term)
    return rows.filter(
      ({ title, number, summary, scene }) =>
        match(title) ||
        match(number) ||
        match(summary) ||
        match(scene?.heading) ||
        match(scene?.notes) ||
        scene?.blocks.some((b) => match(b.text) || match(cast.get(b.speaker)) || match(b.cueExtension)),
    )
  }, [rows, cast, term])
  const current =
    results.find((row) => row.id === choice) ?? ((!term && results.find((row) => row.scene)) || results[0])
  const scene = current?.scene
  const blocks = scene?.blocks ?? []
  const start = term
    ? blocks.findIndex((b) =>
        [b.text, cast.get(b.speaker), b.cueExtension].some((v) => v?.toLowerCase().includes(term)),
      )
    : 0
  return (
    <div
      className="ox-reader"
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault()
      }}
    >
      <div className="ox-top">
        <WorldSearch
          label={t("search")}
          value={query}
          update={(v) => {
            search(v)
            select("")
          }}
        />
        <div className="ox-counts">
          {[
            [t("bmFolders"), groups],
            [t("scenes"), project.scenes.length],
            [t("characters"), cast.size],
            [t("wgtLines"), dialogue],
          ].map(([label, n]) => (
            <span key={label}>
              <b>{n}</b> {label}
            </span>
          ))}
        </div>
      </div>
      <div className="ox-columns">
        <nav aria-label={t("outline")} key={term}>
          {!results.length && <p role="status">{t("noResults")}</p>}
          <Windowed
            items={results}
            label={t("outline")}
            size={40}
            cursor={{ index: results.indexOf(current), select: (row) => select(row.id) }}
          >
            {(row) => (
              <Button
                key={row.id}
                type="button"
                size="sm"
                variant="ghost"
                aria-current={row === current ? "true" : undefined}
                className={"ox-item ox-" + row.kind}
                style={{ paddingInlineStart: 9 + Math.min(row.depth, 6) * 11 }}
                onPress={() => select(row.id)}
              >
                {row.kind === "cover" ? (
                  <FileText />
                ) : row.kind === "group" ? (
                  <Folder />
                ) : (
                  <small>{row.number}</small>
                )}
                <span title={row.title}>{row.kind === "cover" ? t("spTitlePage") : row.title}</span>
                {row.scene?.notes && <MessageSquareText aria-label={t("notes")} />}
              </Button>
            )}
          </Windowed>
        </nav>
        {current && (
          <article key={current.id + ":" + term} aria-label={current.title}>
            <small>
              {current.kind === "cover"
                ? t("spTitlePage")
                : current.kind === "group"
                  ? t("outline")
                  : t("scene") + " " + current.number}
            </small>
            <h3>{current.title}</h3>
            {current.kind === "cover"
              ? Object.entries(fields).map(([key, label]) => {
                  const value = project.titlePage?.[key as keyof typeof fields]
                  return (
                    value && (
                      <section key={key}>
                        <small>{t(label)}</small>
                        {value}
                      </section>
                    )
                  )
                })
              : current.summary && (
                  <section>
                    <small>{t("synopsis")}</small>
                    {current.summary}
                  </section>
                )}
            {scene?.notes && (
              <section className="ox-notes">
                <small>{t("notes")}</small>
                {scene.notes}
              </section>
            )}
            {scene && (
              <div className="ox-body">
                {scene.heading && scene.heading !== scene.title && <strong>{scene.heading}</strong>}
                <Windowed items={blocks} size={80} initialIndex={start} label={t("script")}>
                  {(b, i) => (
                    <div key={b.id} className={"ox-" + b.kind}>
                      {b.speaker &&
                        (i % 80 === 0 ||
                          blocks[i - 1]?.speaker !== b.speaker ||
                          blocks[i - 1]?.cueExtension !== b.cueExtension ||
                          b.pageBreakBefore) && (
                          <b>
                            {cast.get(b.speaker)} {b.cueExtension}
                          </b>
                        )}
                      <Emphasized text={b.text} emphasis={b.emphasis} />
                    </div>
                  )}
                </Windowed>
              </div>
            )}
          </article>
        )}
      </div>
    </div>
  )
}
