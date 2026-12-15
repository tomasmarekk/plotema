import { useMemo, useState } from "react"
import { Button, Label, NumberField, Tooltip } from "@heroui/react"
import {
  Check,
  Move,
  MapPinPlus,
  Pentagon,
  Route,
  X,
  Undo2,
  PenTool,
  Crosshair,
  Plus,
  Trash2,
} from "lucide-react"
import { Field, Popup, Picker, Icon } from "./ui"
import { useT } from "./i18n"
import { worldTargets, worldKindKeys } from "./worldModel"
import { Lookup } from "./KnowledgeEditor"
import type { Floor, Project, MapPoint, MapMark, MapLink } from "./model"
import type { Plot } from "./AtlasCanvas"
import {
  geometryValid,
  positionVertex,
  minimum,
  floorProblem,
  markProblem,
  paints,
  markTypes,
} from "./atlasModel"

type Exit = { close: () => void }
export function FloorForm({
  project,
  row,
  save,
  close,
}: Exit & { project: Project; row: Floor; save: (value: Floor) => void }) {
  const t = useT(),
    [name, write] = useState(row.name)
  const problem = floorProblem(project, { ...row, name })
  return (
    <Popup
      title={t(row.name ? "atRename" : "atNew")}
      close={close}
      disabled={!!problem}
      submit={() => save({ ...row, name: name.trim() })}
    >
      <Field label={t("name")} focus required value={name} change={write} />
      {problem && name && <p role="alert">{t(problem)}</p>}
      <small>{t("atFloorHint")}</small>
    </Popup>
  )
}
export function MarkForm({
  project,
  mark,
  save,
  close,
}: Exit & { project: Project; mark: MapMark; save: (value: MapMark) => void }) {
  const t = useT(),
    [value, set] = useState(mark)
  const options = useMemo(
    () =>
      [...worldTargets(project).values()]
        .filter(
          (i) => i.kind === "scene" || i.kind === "entry" || i.kind === "location" || i.kind === "character",
        )
        .map((i) => ({
          id: i.kind + ":" + i.target,
          label: i.name,
          detail: t(worldKindKeys[i.kind]) + " · " + (i.detail || i.target),
          link: { kind: i.kind as MapLink["kind"], target: i.target },
        })),
    [project],
  )
  const problem = markProblem(project, value)
  const selected = value.link ? value.link.kind + ":" + value.link.target : ""
  return (
    <Popup title={t(markTypes[mark.kind])} close={close} disabled={!!problem} submit={() => save(value)}>
      <Field
        label={t("name")}
        focus
        required
        value={value.label}
        change={(label) => set({ ...value, label })}
      />
      <div className="at-palette" role="group" aria-label={t("color")}>
        {[...new Set([...paints, mark.color])].map((color) => (
          <Button
            type="button"
            key={color}
            size="sm"
            isIconOnly
            style={{ backgroundColor: color }}
            aria-label={t("color") + " " + color}
            aria-pressed={value.color === color}
            onPress={() => set({ ...value, color })}
          >
            {value.color === color && <Check size={16} />}
          </Button>
        ))}
      </div>
      <div className="row at-target">
        <Lookup
          key={selected}
          label={t("wlibLinkTo")}
          placeholder={t("none")}
          selected={selected}
          rows={options}
          choose={(id) => {
            const item = options.find((o) => o.id === id)
            if (item) set({ ...value, label: value.label || item.label, link: item.link })
          }}
        />
        {value.link && (
          <Icon label={t("detach")} run={() => set({ ...value, link: undefined })}>
            <X />
          </Icon>
        )}
      </div>
      <Field multi label={t("notes")} value={value.notes} change={(notes) => set({ ...value, notes })} />
      {problem && (value.label || problem !== "atNameHint") && <p role="alert">{t(problem)}</p>}
    </Popup>
  )
}
const icons = { pin: MapPinPlus, spot: MapPinPlus, zone: Pentagon, path: Route }
export function PlotTools({
  draft,
  adjust,
  finish,
  project,
  close,
}: Exit & { project: Project; draft: Plot; adjust: (next: Plot) => void; finish: (next: Plot) => void }) {
  const t = useT(),
    [coords, enter] = useState<"insert" | "edit">()
  const { points, kind, at, mark } = draft
  const point = points[at]
  const min = kind === "pin" ? 1 : minimum[kind]
  const more = kind !== "pin" && kind !== "spot"
  const ready = kind === "pin" ? !!point : geometryValid(kind, points)
  const issue = mark && ready ? markProblem(project, { ...mark, points }) : undefined
  const Image = icons[kind]
  function remove(i: number) {
    const keep = points.filter((_, idx) => idx !== i)
    adjust({ ...draft, points: keep, at: Math.max(0, Math.min(i, keep.length - 1)) })
  }
  return (
    <>
      <div className="at-plot">
        <Image size={16} />
        <div className="at-instruction">
          <strong dir="auto">
            {draft.scene?.title ?? mark?.label ?? t(markTypes[kind as keyof typeof markTypes])}
          </strong>
          <small>{t(mark ? "atDrag" : more ? "atDrawHint" : "atPlaceHint")}</small>
        </div>
        {more && !!points.length && (
          <div className="at-vertices">
            <Picker
              label={t("atVertex")}
              options={Object.fromEntries(points.map((_, i) => [String(i), String(i + 1)]))}
              value={String(at)}
              change={(v) => adjust({ ...draft, at: Number(v) })}
            />
          </div>
        )}
        {more && (
          <small>
            {points.length} / {min}+
          </small>
        )}
        {more && !!points.length && (
          <Tooltip delay={400}>
            <Button
              size="sm"
              variant="ghost"
              isIconOnly
              aria-pressed={!!draft.all}
              className="tool"
              aria-label={t("atAllPoints")}
              onPress={() => adjust({ ...draft, all: !draft.all })}
            >
              <Move />
            </Button>
            <Tooltip.Content>{t("atAllPoints")}</Tooltip.Content>
          </Tooltip>
        )}
        {point && (
          <Icon label={t("atCoordinates")} run={() => enter("edit")}>
            <PenTool />
          </Icon>
        )}
        {(!point || more) && (
          <Icon
            label={more ? t("atAddPoint") : t("atCoordinates")}
            disabled={points.length >= 128}
            run={() => enter("insert")}
          >
            {more ? <Plus /> : <Crosshair />}
          </Icon>
        )}
        {more && !!points.length && (!mark || points.length > min) && (
          <Icon label={t(mark ? "accessRemove" : "undo")} run={() => remove(mark ? at : points.length - 1)}>
            {mark ? <Trash2 /> : <Undo2 />}
          </Icon>
        )}
        {(more || mark) && (
          <Button size="sm" isDisabled={!ready || !!issue} onPress={() => finish(draft)}>
            <Check size={14} />
            {t("atFinish")}
          </Button>
        )}
        <Icon label={t("cancel")} run={close}>
          <X />
        </Icon>
      </div>
      {issue && <small role="alert">{t(issue)}</small>}
      {more && points.length >= min && !ready && (
        <small className="at-invalid" role="alert">
          {t("atInvalid")}
        </small>
      )}
      {coords && (
        <Coordinates
          point={coords === "edit" ? point : undefined}
          close={() => enter(undefined)}
          save={(p) => {
            enter(undefined)
            const pos = coords === "edit" ? at : mark ? at + 1 : points.length
            const next = coords === "edit" ? positionVertex(points, pos, p, draft.all) : points.slice()
            if (coords === "insert") next.splice(pos, 0, p)
            const changed = { ...draft, points: next, at: pos }
            if (more) adjust(changed)
            else finish(changed)
          }}
        />
      )}
    </>
  )
}

function Coordinates({ point, save, close }: Exit & { point?: MapPoint; save: (p: MapPoint) => void }) {
  const t = useT()
  const [value, set] = useState(() => ({ x: (point?.x ?? 0.5) * 100, y: (point?.y ?? 0.5) * 100 }))
  return (
    <Popup
      title={t("atCoordinates")}
      close={close}
      disabled={![value.x, value.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 100)}
      submit={() => save({ x: value.x / 100, y: value.y / 100 })}
    >
      <div className="at-coords">
        {(["x", "y"] as const).map((axis) => (
          <NumberField
            key={axis}
            value={value[axis]}
            minValue={0}
            maxValue={100}
            step={0.01}
            formatOptions={{ maximumFractionDigits: 2 }}
            onChange={(v) => set((old) => ({ ...old, [axis]: v }))}
          >
            <Label>{axis.toUpperCase() + " %"}</Label>
            <NumberField.Group>
              <NumberField.DecrementButton />
              <NumberField.Input />
              <NumberField.IncrementButton />
            </NumberField.Group>
          </NumberField>
        ))}
      </div>
      <small>{t("atOrigin")}</small>
    </Popup>
  )
}
