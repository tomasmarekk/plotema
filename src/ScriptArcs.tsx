import { useEffect, useMemo, useState, type CSSProperties } from "react"
import { Button, SearchField, Spinner } from "@heroui/react"
import { ArrowUpRight, ChartSpline, Pencil, Plus, TriangleAlert } from "lucide-react"
import { call, type Failure } from "./api"
import { ArcChart } from "./ArcChart"
import { ArcEditor, type ArcBackup, type ArcDraft } from "./ArcEditor"
import { arcSequence, level, sceneName, type ArcSource } from "./characterArc"
import { useT } from "./i18n"
import type { ArcPoint, Character, CharacterArc, Project } from "./model"
import { Lookup } from "./RelationshipEditor"
import type { SceneRow } from "./SceneLookup"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./character-arcs.css"

type Sheet = Pick<ArcSource, "storylines" | "arcCount" | "pointCount"> & {
  revision: number
  arcs: CharacterArc[]
  scenes: SceneRow[]
}
type Receipt = Pick<Project, "id" | "revision" | "updatedAt"> & { arcId: string; pointId: string | null }
type Props = {
  id: string
  revision: number
  character: Character
  current: SceneRow
  backup: ArcBackup
  stale: boolean
  busy: boolean
  wait: (value: boolean) => void
  visit: (scene: SceneRow) => void
  fail: (error: unknown) => void
  saved: (r: Receipt) => void
}

function change(edit: ArcDraft, remove: boolean, arc: CharacterArc, point?: ArcPoint) {
  if (remove)
    return point
      ? { kind: "removePoint", arcId: arc.id, pointId: point.id }
      : { kind: "removeArc", arcId: arc.id }
  if (edit.kind === "point" && point) {
    const { title, sceneId, value, expected, motivation, action, outcome } = point
    return {
      kind: "point",
      arcId: arc.id,
      pointId: edit.point?.id,
      title,
      sceneId,
      value,
      expected,
      motivation,
      action,
      outcome,
    }
  }
  const { title, description, initial, low, high, storylineId } = arc
  return { kind: "arc", arcId: edit.arc?.id, title, description, initial, low, high, storylineId }
}

export default function ScriptArcs({
  id,
  revision,
  character,
  current,
  backup,
  stale,
  busy,
  wait,
  visit,
  fail,
  saved,
}: Props) {
  const t = useT()
  const characterId = character.id
  const [data, show] = useState<Sheet>()
  const [selected, select] = useState<string>()
  const [cursor, focus] = useState<string>()
  const [edit, open] = useState<ArcDraft>()
  const [query, search] = useState("")
  useEffect(() => {
    let live = true
    let timer: number | undefined
    async function load(attempt: number) {
      try {
        const sheet = await call<Sheet | { pending: true }>("scriptCharacterArcs", {
          id,
          revision,
          characterId,
          background: attempt < 20,
        })
        if (!live) return
        if ("pending" in sheet)
          timer = window.setTimeout(() => void load(attempt + 1), Math.min(250, 80 + 40 * attempt))
        else show(sheet)
      } catch (error) {
        if (live) fail(error)
      }
    }
    void load(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [id, revision, characterId, fail])

  const arc = data?.arcs.find((a) => a.id === selected) ?? data?.arcs[0]
  const options = useMemo(() => {
    const names = new Map(data?.storylines?.map((s) => [s.id, s.title]))
    return (
      data?.arcs.map((a) => ({
        id: a.id,
        name: a.title,
        detail: a.storylineId ? names.get(a.storylineId) : undefined,
      })) ?? []
    )
  }, [data])
  const { locations, rows, points } = useMemo(() => {
    const locations = new Map(data?.scenes.map((s) => [s.id, s]))
    locations.set(current.id, current)
    if (!data || !arc) return { locations, rows: [], points: [] }
    // Preserve absolute numbering even when a thousand unchanged scenes separate two turns.
    const linked = new Set(arc.points.map((p) => p.sceneId))
    const scenes = data.scenes
      .filter((s) => linked.has(s.id))
      .map((s) => ({ ...s, productionNumber: s.number ?? undefined }))
    const sequence = arcSequence({ scenes }, arc)
    const rows = sequence.rows.map((row) => ({ ...row, index: row.scene.position }))
    return { locations, rows, points: [...rows.map((row) => row.point!), ...sequence.outside] }
  }, [current, data, arc])
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return !needle
      ? points
      : points.filter((p) => {
          const scene = locations.get(p.sceneId ?? "")
          return [p.title, p.motivation, p.action, p.outcome, scene?.title, scene?.number].some((s) =>
            s?.toLocaleLowerCase().includes(needle),
          )
        })
  }, [points, query, locations])
  if (!data || data.revision !== revision) return <Spinner size="sm" aria-label={t("loading")} />
  const position = Math.max(
    0,
    rows.findIndex((r) => r.point?.id === cursor),
  )
  const active = cursor ?? rows[0]?.point?.id
  const draft = (point?: ArcPoint) => {
    if (!arc) return
    const sceneId = point
      ? point.sceneId
      : !current.omitted && !arc.points.some((p) => p.sceneId === current.id)
        ? current.id
        : undefined
    const spot = locations.get(sceneId ?? "")
    const before = spot ? (rows.findLast((r) => r.index < spot.position)?.after ?? arc.initial) : arc.initial
    open({ kind: "point", arc, point, sceneId, before })
  }
  async function submit(remove: boolean, a: CharacterArc, p?: ArcPoint) {
    if (!edit || stale || busy) return
    wait(true)
    try {
      const receipt = await call<Receipt>("saveScriptArc", {
        id,
        revision,
        characterId,
        change: change(edit, remove, a, p),
      })
      select(receipt.arcId)
      focus(remove ? undefined : (receipt.pointId ?? undefined))
      search("")
      open(undefined)
      if (receipt.revision !== revision) saved(receipt)
    } catch (e) {
      if ((e as Failure)?.code === "conflict") fail(e)
      else throw e
    } finally {
      wait(false)
    }
  }
  const create = (
    <Button
      size="sm"
      variant={arc ? "secondary" : "primary"}
      isDisabled={stale || busy}
      onPress={() => open({ kind: "arc", character: characterId })}
    >
      <Plus size={15} />
      {t("caNew")}
    </Button>
  )
  return (
    <section
      className="sk-arcs"
      aria-label={t("caTitle")}
      style={{ "--ca-accent": character.color } as CSSProperties}
    >
      {!arc ? (
        <div className="sk-arc-empty">
          <ChartSpline size={30} />
          <p>{t("caNewHint")}</p>
          {create}
        </div>
      ) : (
        <>
          <div className="row sk-arc-picker">
            <Lookup
              label={t("caName")}
              selected={arc.id}
              items={options}
              change={(key) => {
                select(key)
                focus(undefined)
                search("")
              }}
            />
            <Icon
              label={t("caEdit")}
              disabled={busy || stale}
              run={() => open({ kind: "arc", arc, character: characterId })}
            >
              <Pencil size={15} />
            </Icon>
            {create}
          </div>
          {!!arc.description && (
            <p className="sk-purpose" dir="auto">
              {arc.description}
            </p>
          )}
          {!!rows.length && (
            <div className="sk-graph">
              <div className="row spread">
                <strong>{t("caOrder")}</strong>
                <small className="ellipsis">
                  {arc.low || "−5"} → {arc.high || "+5"}
                </small>
              </div>
              <ArcChart
                rows={rows}
                position={position}
                move={(i) => {
                  search("")
                  focus(rows[i].point?.id)
                }}
                edit={(row) => draft(row.point)}
                zoom={64}
                path={false}
              />
              <small>{t("caCaution")}</small>
            </div>
          )}
          <div className="row spread sk-turn-head">
            <strong>
              {t("relTurns")} · {points.length}
            </strong>
            <Button size="sm" isDisabled={busy || stale} onPress={() => draft()}>
              <Plus size={15} />
              {t("relAddTurn")}
            </Button>
          </div>
          {points.length > 6 && (
            <SearchField aria-label={t("relTurns")} value={query} onChange={search} fullWidth>
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder={t("relTurns")} />
                <SearchField.ClearButton aria-label={t("clear")} />
              </SearchField.Group>
            </SearchField>
          )}
          {points.length === 0 ? (
            <small>{t("arEmpty")}</small>
          ) : filtered.length === 0 ? (
            <small>{t("noResults")}</small>
          ) : (
            <Windowed
              items={filtered}
              label={t("relTurns")}
              size={8}
              cursor={{
                index: Math.max(
                  0,
                  filtered.findIndex((p) => p.id === active),
                ),
                select: (p) => focus(p.id),
              }}
            >
              {(p) => {
                const scene = locations.get(p.sceneId ?? "")
                const row = scene && !scene.omitted ? rows.find((r) => r.point === p) : undefined
                const place = scene
                  ? sceneName({ ...scene, productionNumber: scene.number ?? undefined }, scene.position)
                  : t("relUnplaced")
                return (
                  <div key={p.id} className="sk-turn-wrap" data-current={active === p.id}>
                    <div className="row sk-turn">
                      <Button variant="ghost" className="sk-turn-name" onPress={() => focus(p.id)}>
                        <span className="ellipsis">{p.title}</span>
                        <small className="ellipsis">
                          {scene?.omitted ? t("spOmitted") + " · " : ""}
                          {place}
                        </small>
                      </Button>
                      <div className="sk-turn-value">
                        <strong>
                          {row ? level(row.before) + " → " : ""}
                          {level(p.value)}
                        </strong>
                        {row?.mismatch && (
                          <small title={t("caMismatch")}>
                            <TriangleAlert size={12} aria-label={t("caMismatch")} />
                            {t("caExpected")} {level(p.expected!)}
                          </small>
                        )}
                      </div>
                      <Icon
                        label={t("relEditTurn") + " · " + p.title}
                        disabled={busy || stale}
                        run={() => draft(p)}
                      >
                        <Pencil size={15} />
                      </Icon>
                      {scene && (
                        <Icon label={t("issueScene") + " · " + place} run={() => visit(scene)}>
                          <ArrowUpRight size={16} />
                        </Icon>
                      )}
                    </div>
                    {active === p.id && (p.motivation || p.action || p.outcome) && (
                      <dl className="sk-turn-notes">
                        {p.motivation && (
                          <>
                            <dt>{t("caWhy")}</dt>
                            <dd dir="auto">{p.motivation}</dd>
                          </>
                        )}
                        {p.action && (
                          <>
                            <dt>{t("caDoes")}</dt>
                            <dd dir="auto">{p.action}</dd>
                          </>
                        )}
                        {p.outcome && (
                          <>
                            <dt>{t("caResult")}</dt>
                            <dd dir="auto">{p.outcome}</dd>
                          </>
                        )}
                      </dl>
                    )}
                  </div>
                )
              }}
            </Windowed>
          )}
        </>
      )}
      {edit && (
        <ArcEditor
          edit={edit}
          rows={rows}
          project={{
            id,
            revision,
            characters: [character],
            scenes: [],
            characterArcs: data.arcs,
            storylines: data.storylines,
            arcCount: data.arcCount,
            pointCount: data.pointCount,
          }}
          paged={{ id, revision, current, locations, backup, stale, busy }}
          close={() => open(undefined)}
          save={(a, p) => submit(false, a, p)}
          remove={(a, p) => submit(true, a, p)}
        />
      )}
    </section>
  )
}
