import { useEffect, useState, type ComponentType } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { BookOpen, ChevronDown, ChevronLeft, ChevronRight, GitCompare, Search } from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import type { Project } from "./model"
import type { LineTarget, Revision } from "./historyModel"
import { Stamp } from "./RevisionParts"
import { RevisionImpact } from "./RevisionImpact"
import { Icon } from "./ui"

type SceneRow = {
  id: string
  title: string
  heading: string
  before: number | null
  after: number | null
  change: "added" | "removed" | "edited" | "moved" | "editedMoved" | "read"
  blocks: number
  choices: number
}
type Page = {
  total: number
  matches: number
  rows: SceneRow[]
  pageSize: number
  fields: string[]
}
type Props = {
  row: Revision
  other?: Revision
  project: Project
  reading: boolean
  read: (value: boolean) => void
  inspect: (line: LineTarget) => void
  preview: ComponentType<{ project: Project; embedded: boolean }>
  structure: ComponentType<{ before: Project; after: Project }>
}

const sections: Record<string, Key> = {
  title: "title", titlePage: "spTitlePage", characters: "characters", characterArcs: "caTitle",
  storylines: "storylines", relationships: "castRelationships", outline: "outline", variables: "variables",
  locations: "locations", floors: "locations", mapMarks: "locations", assets: "assets", glossary: "locGlossary",
  world: "world", worldTracks: "world", facts: "knowledge", objectives: "objectives", events: "chronology",
  calendarOrigin: "chronology", breakdown: "breakdown", elements: "breakdown", lineFields: "dialogue",
  responses: "dialogue", startSceneId: "map", writingTerms: "script",
}

function Detail({
  row, a, b, project, inspect, preview: Preview, structure: Structure,
}: Pick<Props, "project" | "inspect" | "preview" | "structure"> & { row: SceneRow; a: number; b?: number }) {
  const t = useT()
  const [pair, load] = useState<[Project, Project | undefined]>()
  const [error, fail] = useState<unknown>()
  const { id, revision } = project
  useEffect(() => {
    let active = true
    const scene = (sourceRevision: number, position: number | null) =>
      position === null
        ? Promise.resolve<Project>({ id, revision: sourceRevision, title: "", updatedAt: 0, characters: [], scenes: [] })
        : call<Project>("scriptRevisionScene", { id, revision, sourceRevision, sceneId: row.id })
    Promise.all([scene(a, row.before), b ? scene(b, row.after) : undefined])
      .then((value) => { if (active) load(value) })
      .catch((e) => { if (active) fail(e) })
    return () => { active = false }
  }, [id, revision, row.id, a, b])
  if (error) return <p role="alert">{failure(t, error)}</p>
  if (!pair) return <Spinner size="sm" aria-label={t("loading")} />
  const [before, after] = pair
  if (!after) return <Preview project={before} embedded />
  return (
    <>
      <RevisionImpact before={before} after={after} inspect={(lineId) => inspect({ lineId, fromRevision: a })} />
      {!!before.scenes.length && !!after.scenes.length && <Structure before={before} after={after} />}
    </>
  )
}

export function ScriptRevision({ project, row, other, reading, read, ...detail }: Props) {
  const t = useT()
  const [query, search] = useState("")
  const [offset, turn] = useState(0)
  const [page, receive] = useState<Page>()
  const [error, fail] = useState<unknown>()
  const [selected, open] = useState("")
  const { id, revision } = project
  const sourceRevision = row.revision
  const compareRevision = reading ? undefined : other?.revision
  const a = Math.min(sourceRevision, compareRevision ?? sourceRevision)
  const b = compareRevision && Math.max(sourceRevision, compareRevision)
  const reset = () => {
    turn(0)
    search("")
  }
  useEffect(() => {
    let active = true
    receive(undefined)
    fail(undefined)
    const timer = window.setTimeout(() => {
      call<Page>("scriptRevisionPage", { id, revision, sourceRevision, compareRevision, query, offset })
        .then((result) => {
          if (!active) return
          open(result.rows[0]?.id ?? "")
          receive(result)
        })
        .catch((e) => { if (active) fail(e) })
    }, query && !offset ? 160 : 0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [id, revision, sourceRevision, compareRevision, query, offset])
  const label = (change: SceneRow["change"]) =>
    change === "editedMoved" ? t("edited") + " · " + t("revMoved") : t(change === "moved" ? "revMoved" : change)
  const fields = [...new Set(page?.fields.map((key) => t(sections[key] ?? "ibProject")))]
  return (
    <div className="rev-scroll">
      <div className="rev-page">
        <Stamp row={row} />
        {other && (
          <div className="rev-modes row">
            <Button variant={!reading ? "secondary" : "ghost"} size="sm" aria-pressed={!reading}
              onPress={() => { reset(); read(false) }}>
              <GitCompare />{t("changes")} · #{Math.min(row.revision, other.revision)} → #{Math.max(row.revision, other.revision)}
            </Button>
            <Button variant={reading ? "secondary" : "ghost"} size="sm" aria-pressed={reading}
              onPress={() => { reset(); read(true) }}>
              <BookOpen />{t("script")} · #{row.revision}
            </Button>
          </div>
        )}
        {!!fields.length && <p className="rev-sections"><strong>{t("ibProject")}</strong> · {fields.join(" · ")}</p>}
        <div className="rev-scene-tools row">
          <div className="search row">
            <Search size={14} />
            <Input aria-label={t("spSearch")} placeholder={t("spSearch")} value={query}
              onChange={(e) => { search(e.target.value.slice(0, 192)); turn(0) }} />
          </div>
          {page && (
            <>
              <small>{page.matches ? offset + 1 + "–" + (offset + page.rows.length) + " / " + page.matches : 0}</small>
              <Icon label={t("readerPrevPage")} disabled={offset === 0} run={() => turn(offset - page.pageSize)}><ChevronLeft /></Icon>
              <Icon label={t("readerNextPage")} disabled={offset + page.pageSize >= page.matches} run={() => turn(offset + page.pageSize)}><ChevronRight /></Icon>
            </>
          )}
        </div>
        {error ? <p role="alert">{failure(t, error)}</p> : !page ? <Spinner size="sm" aria-label={t("loading")} /> : (
          <>
            {!page.matches && <p className="rev-empty">{query ? t("noResults") : fields.length ? t("scenes") + " · 0" : t("revNoChanges")}</p>}
            {page.rows.map((scene) => {
              const active = selected === scene.id
              const old = scene.before === null ? "" : scene.before + 1
              const next = scene.after === null ? "" : scene.after + 1
              const number = old && next && old !== next ? old + " → " + next : next || old
              return (
                <section key={scene.id} className="rev-scene">
                  <Button variant={active ? "secondary" : "ghost"} className="rev-scene-label"
                    aria-expanded={active} onPress={() => open(active ? "" : scene.id)}>
                    <small>{number}</small>
                    <span className="ellipsis"><strong dir="auto">{scene.title}</strong>
                      {scene.heading && <small dir="auto">{scene.heading}</small>}
                    </span>
                    <small>{reading ? t("lines") + " · " + scene.blocks : label(scene.change)}</small>
                    <ChevronDown />
                  </Button>
                  {active && <div className="rev-scene-body">
                    <Detail {...detail} project={project} row={scene} a={a} b={b} />
                  </div>}
                </section>
              )
            })}
          </>
        )}
      </div>
    </div>
  )
}
