import { useLayoutEffect, useMemo, useState } from "react"
import { Button, Checkbox, Label, Slider } from "@heroui/react"
import { Download, Link2, Trash2, Unlink } from "lucide-react"
import { failure, useT } from "./i18n"
import { download } from "./api"
import { type ArcPoint, type CharacterArc, type Project, uid } from "./model"
import { useArcImpact } from "./ArcImpact"
import { arcIssue, level, sceneName, type ArcScene, type ArcSource, type ArcVisit } from "./characterArc"
import { Lookup } from "./RelationshipEditor"
import { SceneLookup, type SceneRow } from "./SceneLookup"
import { Field, Icon, Popup } from "./ui"

export type ArcDraft =
  | { kind: "arc"; character: string; arc?: CharacterArc; storylineId?: string }
  | { kind: "point"; arc: CharacterArc; point?: ArcPoint; sceneId?: string; before: number }

export type ArcBackup = { current?: object }
type Props = {
  project: ArcSource & Pick<Project, "id" | "revision">
  rows: ArcVisit<ArcScene>[]
  paged?: {
    id: string
    revision: number
    current: SceneRow
    locations: Map<string, SceneRow>
    backup: ArcBackup
    stale: boolean
    busy: boolean
  }
  edit: ArcDraft
  close: () => void
  save: (a: CharacterArc, p?: ArcPoint) => void | Promise<void>
  remove: (a: CharacterArc, p?: ArcPoint) => void | Promise<void>
}

function Scale({
  label,
  value,
  update,
  arc,
}: {
  label: string
  value: number
  update: (n: number) => void
  arc: CharacterArc
}) {
  return (
    <section className="ca-scale">
      <div className="row spread">
        <strong>{label}</strong>
        <b>{level(value)}</b>
      </div>
      <Slider
        aria-label={label}
        minValue={-5}
        maxValue={5}
        step={1}
        value={value}
        onChange={(v) => update(Number(v))}
      >
        <Slider.Track>
          <Slider.Fill />
          <Slider.Thumb aria-valuetext={level(value)} />
        </Slider.Track>
      </Slider>
      <div className="row spread">
        <small className="ellipsis">−5 · {arc.low}</small>
        <small className="ellipsis">{arc.high} · +5</small>
      </div>
    </section>
  )
}

export function ArcEditor({ project, rows, edit, save, remove, close, paged }: Props) {
  const t = useT()
  const original = edit.kind === "point" ? edit.point : edit.arc
  const [base] = useState(() => ({
    arc:
      edit.arc ??
      ({
        id: uid(),
        characterId: edit.kind === "arc" ? edit.character : "",
        storylineId: edit.kind === "arc" ? edit.storylineId : undefined,
        title: "",
        description: "",
        low: "",
        high: "",
        initial: 0,
        points: [],
      } as CharacterArc),
    point:
      edit.kind === "point"
        ? (edit.point ??
          ({
            id: uid(),
            sceneId: edit.sceneId,
            title: "",
            motivation: "",
            action: "",
            outcome: "",
            value: edit.before,
          } as ArcPoint))
        : undefined,
  }))
  const [arc, set] = useState(base.arc)
  const [point, patch] = useState(base.point)
  const [confirmation, confirm] = useState<"delete" | "discard">()
  const changed = point ? JSON.stringify(point) !== JSON.stringify(base.point) : arc !== base.arc
  const [picking, choose] = useState(false)
  const [picked, pick] = useState<SceneRow>()
  const [error, fail] = useState<unknown>()
  const [levelEdited, markLevel] = useState(false)
  const spot = picked ?? (point?.sceneId ? paged?.locations.get(point.sceneId) : undefined)
  const issue = arcIssue(spot ? { ...project, scenes: [spot] } : project, arc, point)
  const stale = paged?.stale || (edit.arc && !project.characterArcs?.includes(edit.arc))
  useLayoutEffect(() => {
    if (!paged || !changed) return
    // A revoked editor may retain their own changes, never the entire arc or cast.
    const fields = Object.fromEntries(
      Object.entries(point ?? arc)
        .filter(
          ([key, value]) =>
            !["id", "characterId", "points"].includes(key) &&
            (!original || Reflect.get(original, key) !== value),
        )
        .map(([key, value]) => [key, value ?? null]),
    )
    paged.backup.current = {
      id: paged.id,
      revision: paged.revision,
      characterId: arc.characterId,
      arcId: edit.arc?.id,
      pointId: edit.kind === "point" ? edit.point?.id : undefined,
      kind: edit.kind,
      fields,
    }
    function requestClose(event: Event) {
      event.preventDefault()
      if (!paged?.busy) {
        choose(false)
        confirm("discard")
      }
    }
    window.addEventListener("plotema:before-close", requestClose)
    return () => {
      window.removeEventListener("plotema:before-close", requestClose)
      paged.backup.current = undefined
    }
  }, [changed, paged, edit, original, arc, point])
  const cast = useMemo(
    () =>
      project.characters.map((c) => ({ id: c.id, name: c.name, detail: c.profile?.role, color: c.color })),
    [project.characters],
  )
  const stories = useMemo(
    () => project.storylines?.map((s) => ({ id: s.id, name: s.title, color: s.color })) ?? [],
    [project.storylines],
  )
  const places = useMemo(() => {
    if (paged || edit.kind !== "point") return []
    const used = new Set(edit.arc.points.filter((p) => p.id !== edit.point?.id).map((p) => p.sceneId))
    return project.scenes.map((s, i) => ({
      id: s.id,
      name: sceneName(s, i),
      detail: used.has(s.id) ? t("caConflict") : s.omitted ? t("spOmitted") : s.heading,
      occupied: used.has(s.id),
    }))
  }, [project.scenes, edit, t, paged])
  // Removing the original placement can change the arrival at the new scene.
  // An existing expectation is an author's decision, so only seed a new check.
  const sceneId = point?.sceneId
  const { before, repeat } = useMemo(() => {
    let before = base.arc.initial,
      visits = 0
    if (edit.kind === "point" && sceneId) {
      if (spot) {
        for (const row of rows) {
          if (row.index >= spot.position) break
          if (row.point && row.point !== edit.point) before = row.point.value
        }
        return { before, repeat: false }
      }
      for (const row of rows) {
        if (row.scene.id === sceneId) visits++
        if (visits === 0 && row.point && row.point !== edit.point) before = row.point.value
      }
      if (sceneId === edit.sceneId) before = edit.before
    }
    return { before: visits ? before : base.arc.initial, repeat: visits > 1 }
  }, [rows, edit, base.arc, sceneId, spot])
  const title = point ? t(original ? "relEditTurn" : "relAddTurn") : t(original ? "caEdit" : "caNew")
  const impact = useArcImpact({
    id: project.id,
    revision: project.revision,
    original: edit.arc,
    arc,
    point,
    remove: confirmation === "delete",
    busy: paged?.busy,
  })
  if (impact.dialog) return impact.dialog
  if (picking && paged && point)
    return (
      <Popup key="placement" title={t("relPlacement")} close={() => choose(false)}>
        <SceneLookup
          id={paged.id}
          revision={paged.revision}
          start={point.sceneId ?? paged.current.id}
          selected={point.sceneId}
          fail={fail}
          pick={(row) => {
            pick(row)
            const arrival = rows.findLast((r) => r.index < row.position)?.after ?? arc.initial
            patch({ ...point, sceneId: row.id, value: original || levelEdited ? point.value : arrival })
            choose(false)
          }}
        />
        {!!error && <p role="alert">{failure(t, error)}</p>}
      </Popup>
    )
  if (confirmation)
    return (
      <Popup
        key={confirmation}
        leading={confirmation === "delete" && !stale && impact.leading}
        title={t(confirmation === "discard" ? "lfDiscard" : point ? "relDeleteTurn" : "caRemove")}
        close={() => confirm(undefined)}
        button={t(confirmation === "discard" ? "recDrop" : "delete")}
        danger
        disabled={confirmation === "delete" && !!stale}
        submit={() => (confirmation === "discard" ? close() : remove(base.arc, base.point))}
      >
        <strong>{(point ?? arc).title}</strong>
        {confirmation === "delete" && stale && <p role="alert">{t("pgChanged")}</p>}
        {confirmation === "delete" && !point && (
          <p>
            {t("caDeleteHint")} · {arc.points.length} {t("relTurns")}
          </p>
        )}
      </Popup>
    )
  const value = point ?? arc
  return (
    <Popup
      key="edit"
      wide
      title={title}
      close={() => (changed ? confirm("discard") : close())}
      button={t(original ? "save" : "create")}
      disabled={!!(issue || stale || !changed)}
      leading={
        paged && stale && changed ? (
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              void download(title, "txt", JSON.stringify(paged.backup.current, null, 2)).catch(fail)
            }
          >
            <Download size={14} />
            {t("export")}
          </Button>
        ) : (
          !stale && issue !== "caConflict" && impact.leading
        )
      }
      submit={() => {
        if (!issue && !stale) {
          if (point) return save(arc, { ...point, title: point.title.trim() })
          return save({ ...arc, title: arc.title.trim(), low: arc.low.trim(), high: arc.high.trim() })
        }
      }}
    >
      <div className="ca-edit" inert={paged?.busy}>
        <Field
          focus
          label={t(point ? "title" : "caName")}
          required
          value={value.title}
          change={(title) => (point ? patch({ ...point, title }) : set({ ...arc, title }))}
        />
        {point ? (
          <>
            {paged ? (
              <div className="ca-link">
                <Label>{t("scene")}</Label>
                <div className="row sk-placement">
                  <Button
                    variant="secondary"
                    onPress={() => {
                      fail(undefined)
                      choose(true)
                    }}
                  >
                    <Link2 size={15} />
                    <span className="ellipsis">
                      {spot
                        ? sceneName({ ...spot, productionNumber: spot.number ?? undefined }, spot.position)
                        : t("relUnplaced")}
                    </span>
                  </Button>
                  {point.sceneId && (
                    <Icon
                      label={t("arcUnlink")}
                      run={() => {
                        pick(undefined)
                        patch({ ...point, sceneId: undefined })
                      }}
                    >
                      <Unlink size={15} />
                    </Icon>
                  )}
                </div>
              </div>
            ) : (
              <div className="ca-link">
                <Lookup
                  label={t("scene")}
                  scene
                  selected={point.sceneId ?? ""}
                  items={places}
                  change={(sceneId) => patch({ ...point, sceneId: sceneId || undefined })}
                />
              </div>
            )}
            <Scale
              arc={arc}
              label={t("caEnd")}
              value={point.value}
              update={(n) => {
                markLevel(true)
                patch({ ...point, value: n })
              }}
            />
            <Checkbox
              isSelected={point.expected !== undefined}
              onChange={(enabled) => patch({ ...point, expected: enabled ? before : undefined })}
            >
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Label>{t("caCheck")}</Label>
              </Checkbox.Content>
            </Checkbox>
            {point.expected !== undefined && (
              <Scale
                arc={arc}
                label={t("caExpected")}
                value={point.expected}
                update={(expected) => patch({ ...point, expected })}
              />
            )}
            {repeat && <small>{t("caRevisit")}</small>}
            <div className="pair">
              <Field
                label={t("caWhy")}
                value={point.motivation}
                change={(motivation) => patch({ ...point, motivation })}
                multi
              />
              <Field
                label={t("caDoes")}
                value={point.action}
                change={(action) => patch({ ...point, action })}
                multi
              />
            </div>
            <Field
              label={t("caResult")}
              value={point.outcome}
              change={(outcome) => patch({ ...point, outcome })}
              multi
            />
          </>
        ) : (
          <>
            <div className="pair">
              {paged ? (
                <div className="ca-link">
                  <Label>{t("character")}</Label>
                  <strong className="ellipsis">{cast[0].name}</strong>
                </div>
              ) : (
                <Lookup
                  label={t("character")}
                  selected={arc.characterId}
                  items={cast}
                  change={(characterId) => set({ ...arc, characterId })}
                />
              )}
              <div className="ca-link">
                <Lookup
                  label={t("arcOne")}
                  scene
                  selected={arc.storylineId ?? ""}
                  items={stories}
                  change={(storylineId) => set({ ...arc, storylineId: storylineId || undefined })}
                />
              </div>
            </div>
            <Field
              multi
              label={t("caPurpose")}
              value={arc.description}
              change={(description) => set({ ...arc, description })}
            />
            <div className="pair">
              <Field label={t("caLow") + " (−5)"} value={arc.low} change={(low) => set({ ...arc, low })} />
              <Field
                label={t("caHigh") + " (+5)"}
                value={arc.high}
                change={(high) => set({ ...arc, high })}
              />
            </div>
            <small>{t("caScale")}</small>
            <Scale
              arc={arc}
              label={t("caStart")}
              value={arc.initial}
              update={(initial) => set({ ...arc, initial })}
            />
          </>
        )}
        {!!error && <p role="alert">{failure(t, error)}</p>}
        {(stale || (issue && (issue !== "caValidation" || value.title || changed))) && (
          <p role="alert">{t(stale ? "conflict" : issue!)}</p>
        )}
        {original && (
          <Button size="sm" variant="ghost" className="ca-remove" onPress={() => confirm("delete")}>
            <Trash2 />
            {t(point ? "relDeleteTurn" : "caRemove")}
          </Button>
        )}
      </div>
    </Popup>
  )
}
