import { Button } from "@heroui/react"
import { TriangleAlert } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { call } from "./api"
import { Emphasized } from "./Emphasized"
import {
  bindPerson,
  cutExcerpt,
  insertionPoint,
  span,
  type CutInsert,
  type CutPreview,
  type InsertCut,
  type SavedPassage,
} from "./cutModel"
import { failure, useT, type Key } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { number, sceneLabel, type Project, type Scene, type Block } from "./model"
import { caption } from "./passageModel"
import { Popup } from "./ui"
import { Windowed } from "./Windowed"
import "./cut-form.css"

type Props = {
  project: Project
  scene: Scene
  active: string
  data: SavedPassage
  mode: "copy" | "restore"
  insert: InsertCut
  cancel: () => void
  done: (target: Scene, id: string) => void
}

type Result = { request: CutInsert; preview?: CutPreview; error?: unknown }

export function CutInsertDialog({ project, scene, active, data, mode, insert, cancel, done }: Props) {
  const t = useT(),
    { summary } = data
  const [request, change] = useState<CutInsert>(() => ({
    cutId: summary.cutId,
    version: summary.version,
    mode,
    bindings: [],
    destination: mode === "copy" ? insertionPoint(scene, active) : undefined,
  }))
  const [result, receive] = useState<Result>()
  const [locked, lock] = useState(false)
  const ready = result?.request === request
  const check = ready ? result?.preview : undefined
  const restoring = request.mode === "restore"
  const dest = request.destination
  const target = project.scenes.find((s) => s.id === (dest?.sceneId ?? summary.sceneId))
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const scenes = useMemo(
    () =>
      project.scenes.map((s, i) => ({
        id: s.id,
        label: sceneLabel(s, i) + " · " + s.title,
        detail: s.heading,
      })),
    [project],
  )
  const positions = useMemo(() => {
    const items =
      target?.blocks.map((b, i) => ({
        id: "at-" + b.id,
        label: number(i) + " · " + (caption(b, cast) || t(b.kind)),
      })) ?? []
    items.push({ id: "end", label: t("pgEnd") })
    return items
  }, [target, cast, t])
  const options = useMemo(
    () => [
      { id: "none", label: t("cutUnassigned") },
      ...project.characters.map((c) => ({ id: "id-" + c.id, label: c.name, detail: c.id })),
    ],
    [project.characters, t],
  )
  const title = t(restoring ? "cutRestore" : "cutInsert")
  useEffect(() => {
    let alive = true
    call<CutPreview>("cutInsertPreview", { id: project.id, revision: project.revision, ...request }).then(
      (preview) => {
        if (alive) receive({ request, preview })
      },
      (error) => {
        if (alive) receive({ request, error })
      },
    )
    return () => {
      alive = false
    }
  }, [request, project])
  const unavailable = restoring && check?.restoreIssue
  const missing = (check ?? result?.preview)?.missing ?? []
  return (
    <Popup
      wide
      title={title}
      button={title}
      disabled={!check?.canApply || locked}
      close={cancel}
      submit={async () => {
        if (!check?.canApply) return
        lock(true)
        try {
          const saved = await insert(project.revision, request)
          const destination = saved.scenes.find((s) => s.id === check.sceneId)!
          done(destination, destination.blocks[check.index].id)
        } finally {
          lock(false)
        }
      }}
    >
      <div className="passage-form" inert={locked}>
        <div className="passage-source">
          <strong dir="auto">{summary.title}</strong>
          <span>
            {summary.sceneTitle} · {span(summary.index, summary.count)}
          </span>
        </div>
        {dest && (
          <div className="passage-target">
            <Lookup
              label={t("pgTo")}
              rows={scenes}
              selected={dest.sceneId}
              choose={(sceneId) => {
                if (sceneId !== dest.sceneId) change({ ...request, destination: { sceneId } })
              }}
            />
            <Lookup
              key={dest.sceneId}
              label={t("pgPoint")}
              rows={positions}
              selected={dest.beforeId ? "at-" + dest.beforeId : "end"}
              choose={(key) =>
                change({
                  ...request,
                  destination: { sceneId: dest.sceneId, beforeId: key === "end" ? undefined : key.slice(3) },
                })
              }
            />
          </div>
        )}
        {unavailable ? (
          <div className="passage-warnings">
            <p role="alert">
              {t(
                unavailable === "inUse"
                  ? "cutInUse"
                  : unavailable === "gap"
                    ? "cutGap"
                    : unavailable === "scene"
                      ? "cutSceneGone"
                      : "cutRestoreNotReady",
              )}
            </p>
            <Button
              variant="tertiary"
              size="sm"
              onPress={() => change({ ...request, mode: "copy", destination: insertionPoint(scene, active) })}
            >
              {t("cutInsert")}
            </Button>
          </div>
        ) : (
          <>
            {missing.length > 0 && (
              <div className="cut-mapping">
                <strong>{t("cutNoPerson")}</strong>
                <p className="passage-note">{t("cutMap")}</p>
                <Windowed label={t("cutNoPerson")} items={missing} size={8}>
                  {(person) => {
                    const match = request.bindings.find((b) => b.sourceId === person.id)
                    return (
                      <div key={person.id}>
                        <Lookup
                          label={person.name}
                          placeholder={t("speaker")}
                          rows={options}
                          selected={match ? (match.targetId ? "id-" + match.targetId : "none") : ""}
                          choose={(key) =>
                            change(bindPerson(request, person.id, key === "none" ? "" : key.slice(3)))
                          }
                        />
                        <small>
                          {t("cutSpeakers")} {person.speakers} · {t("cutListeners")} {person.listeners}
                        </small>
                      </div>
                    )
                  }}
                </Windowed>
              </div>
            )}
            {check && target && (
              <>
                <Position {...{ target, cast, data, check, request }} />
                <p className="passage-note">{t(restoring ? "cutRestoreHint" : "pgClone")}</p>
                <Consequences {...{ project, data, check, restoring, target }} />
              </>
            )}
          </>
        )}
        {!ready && <span role="status">{t("loading")}</span>}
        {ready && !!result.error && <p role="alert">{failure(t, result.error)}</p>}
      </div>
    </Popup>
  )
}
function Position({
  target,
  cast,
  data,
  check,
  request,
}: {
  target: Scene
  cast: Map<string, string>
  data: SavedPassage
  check: CutPreview
  request: CutInsert
}) {
  const t = useT()
  const { index } = check
  const before = target.blocks[index - 1],
    after = target.blocks[index]
  const { blocks } = data
  const source = new Map(data.characters.map((c) => [c.id, cast.get(c.id) ?? c.name]))
  for (const { sourceId, targetId } of request.bindings) source.set(sourceId, cast.get(targetId) ?? "")
  function row(b: Block, i: number, names = cast) {
    const speaker = names.get(b.speaker)
    return (
      <div>
        <span>{number(i)}</span>
        <span className="ellipsis" dir="auto">
          {b.emphasis?.length ? (
            <>
              {speaker && speaker + " · "}
              <Emphasized {...cutExcerpt(b, 140)} />
            </>
          ) : (
            caption(b, names) || t(b.kind)
          )}
        </span>
      </div>
    )
  }
  return (
    <div className="passage-place">
      {before ? row(before, index - 1) : <small>{t("pgStart")}</small>}
      <section>
        {row(blocks[0], index, source)}
        {blocks.length > 2 && <small>+ {blocks.length - 2}</small>}
        {blocks.length > 1 && row(blocks[blocks.length - 1], index + blocks.length - 1, source)}
      </section>
      {after ? row(after, index + blocks.length) : <small>{t("pgEnd")}</small>}
    </div>
  )
}

function Consequences({
  data,
  check,
  restoring,
  target,
}: {
  project: Project
  data: SavedPassage
  check: CutPreview
  restoring: boolean
  target: Scene
}) {
  const t = useT(),
    d = check.impact
  const stats: [Key, number][] = [
    ["dialogue", d.dialogue],
    ["pgTranslations", d.translations],
    ["recorded", d.recorded],
    ["pgAudio", d.audio],
  ]
  if (restoring) stats.push(["pgPanels", d.panels], ["pgAnchors", d.breakdown])
  const warnings: Key[] = []
  if (target.omitted) warnings.push("pgHidden")
  else if (data.omitted) warnings.push("pgVisible")
  if (restoring && (d.panels || d.breakdown)) warnings.push("cutRestoreLinks")
  const impact: [Key, number][] = [
    ["pgReview", d.reviews],
    ["pgPickups", d.pickups],
    ["pgTranslation", d.translationReviews],
    ["cutFields", d.droppedFields],
    ["cutAudio", d.droppedAudio],
    ["cutBlank", d.unassigned],
    ["cutRemovedListeners", d.removedListeners],
    ["cutFacts", d.knowledge],
    ["wctDetached", d.worldEvents ?? 0],
  ]
  const affected = new Set(check.affectedIds)
  if (affected.size) warnings.push("cutCheck")
  const changed = affected.size ? [...target.blocks, ...data.blocks].filter((b) => affected.has(b.id)) : []
  function counts(items: [Key, number][]) {
    return items.some(([, n]) => n) ? (
      <dl className="passage-stats">
        {items.map(([k, n]) =>
          n ? (
            <div key={k}>
              <dt>{t(k)}</dt>
              <dd>{n}</dd>
            </div>
          ) : null,
        )}
      </dl>
    ) : null
  }
  return (
    <>
      {counts(stats)}
      {(warnings.length > 0 || impact.some(([, n]) => n)) && (
        <div className="passage-warnings" role="status">
          {warnings.map((k) => (
            <p key={k}>
              <TriangleAlert size={15} />
              {t(k)}
            </p>
          ))}
          {changed.length > 0 && (
            <Windowed label={t("cutCheck")} items={changed} size={5}>
              {(b) => (
                <div className="passage-affected" key={b.id} dir="auto">
                  {b.text ? <Emphasized {...cutExcerpt(b, 160)} /> : t(b.kind)}
                </div>
              )}
            </Windowed>
          )}
          {counts(impact)}
        </div>
      )}
    </>
  )
}
