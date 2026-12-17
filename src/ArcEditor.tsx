import { useMemo, useState } from "react"
import { Button, Checkbox, Label, Slider } from "@heroui/react"
import { Trash2 } from "lucide-react"
import { useT } from "./i18n"
import { type ArcPoint, type Project, type CharacterArc, uid } from "./model"
import { arcIssue, level, sceneName, type ArcVisit } from "./characterArc"
import { Lookup } from "./RelationshipEditor"
import { Field, Popup } from "./ui"

export type ArcDraft =
  | { kind: "arc"; character: string; arc?: CharacterArc; storylineId?: string }
  | { kind: "point"; arc: CharacterArc; point?: ArcPoint; sceneId?: string; before: number }

type Props = {
  project: Project
  rows: ArcVisit[]
  edit: ArcDraft
  close: () => void
  save: (a: CharacterArc, p?: ArcPoint) => void
  remove: (a: CharacterArc, p?: ArcPoint) => void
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

export function ArcEditor({ project, rows, edit, save, remove, close }: Props) {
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
  const issue = arcIssue(project, arc, point)
  const stale = edit.arc && !project.characterArcs?.includes(edit.arc)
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
    if (edit.kind !== "point") return []
    const used = new Set(edit.arc.points.filter((p) => p.id !== edit.point?.id).map((p) => p.sceneId))
    return project.scenes.map((s, i) => ({
      id: s.id,
      name: sceneName(s, i),
      detail: used.has(s.id) ? t("caConflict") : s.omitted ? t("spOmitted") : s.heading,
      occupied: used.has(s.id),
    }))
  }, [project.scenes, edit, t])
  // Removing the original placement can change the arrival at the new scene.
  // An existing expectation is an author's decision, so only seed a new check.
  const sceneId = point?.sceneId
  const { before, repeat } = useMemo(() => {
    let before = base.arc.initial,
      visits = 0
    if (edit.kind === "point" && sceneId) {
      for (const row of rows) {
        if (row.scene.id === sceneId) visits++
        if (visits === 0 && row.point && row.point !== edit.point) before = row.point.value
      }
      if (sceneId === edit.sceneId) before = edit.before
    }
    return { before: visits ? before : base.arc.initial, repeat: visits > 1 }
  }, [rows, edit, base.arc, sceneId])
  const title = point ? t(original ? "relEditTurn" : "relAddTurn") : t(original ? "caEdit" : "caNew")
  if (confirmation)
    return (
      <Popup
        title={t(confirmation === "discard" ? "lfDiscard" : point ? "relDeleteTurn" : "caRemove")}
        close={() => confirm(undefined)}
        button={t(confirmation === "discard" ? "recDrop" : "delete")}
        danger
        disabled={confirmation === "delete" && !!stale}
        submit={() => (confirmation === "discard" ? close() : remove(base.arc, base.point))}
      >
        <strong>{(point ?? arc).title}</strong>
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
      wide
      title={title}
      close={() => (changed ? confirm("discard") : close())}
      button={t(original ? "save" : "create")}
      disabled={!!(issue || stale || !changed)}
      submit={() => {
        if (!issue && !stale) {
          if (point) save(arc, { ...point, title: point.title.trim() })
          else save({ ...arc, title: arc.title.trim(), low: arc.low.trim(), high: arc.high.trim() })
        }
      }}
    >
      <div className="ca-edit">
        <Field
          focus
          label={t(point ? "title" : "caName")}
          required
          value={value.title}
          change={(title) => (point ? patch({ ...point, title }) : set({ ...arc, title }))}
        />
        {point ? (
          <>
            <div className="ca-link">
              <Lookup
                label={t("scene")}
                scene
                selected={point.sceneId ?? ""}
                items={places}
                change={(sceneId) => patch({ ...point, sceneId: sceneId || undefined })}
              />
            </div>
            <Scale
              arc={arc}
              label={t("caEnd")}
              value={point.value}
              update={(n) => patch({ ...point, value: n })}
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
              <Lookup
                label={t("character")}
                selected={arc.characterId}
                items={cast}
                change={(characterId) => set({ ...arc, characterId })}
              />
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
