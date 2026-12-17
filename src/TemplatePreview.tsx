import { useId, useMemo, useState } from "react"
import { Button, Checkbox, Label, NumberField } from "@heroui/react"
import {
  ArrowRight,
  Flag,
  FolderClosed,
  GitBranch,
  ListTree,
  ListChecks,
  Waypoints,
  PenLine,
  Users,
  MapPin,
} from "lucide-react"
import { type Key, useT } from "./i18n"
import { Field } from "./ui"
import { OpeningCast, type OpeningCastProps } from "./OpeningCast"
import { Windowed } from "./Windowed"
import { number } from "./model"
import {
  type Starter,
  type Template,
  type TemplateField,
  type Adjustments,
  preview,
  quantity,
  settings,
  sizes,
} from "./projectTemplates"

type Plan = ReturnType<typeof preview>
export function Controls({
  kind,
  values,
  update,
  sequence,
  connect,
}: {
  kind: Starter
  values: Adjustments
  update: (x: Adjustments) => void
  sequence: boolean
  connect?: (next: boolean) => void
}) {
  const t = useT()
  if (!sizes[kind] && !connect) return null
  return (
    <div className="pt-sizing">
      {sizes[kind]?.map((k) => {
        const [label, min, max] = settings[k]
        return (
          <NumberField
            key={k}
            minValue={min}
            maxValue={max}
            value={quantity(k, values)}
            onChange={(n) => update({ ...values, [k]: n })}
          >
            <Label>{t(label)}</Label>
            <NumberField.Group>
              <NumberField.DecrementButton />
              <NumberField.Input />
              <NumberField.IncrementButton />
            </NumberField.Group>
          </NumberField>
        )
      })}
      {connect && (
        <Checkbox className="pt-check" aria-label={t("ptSequence")} isSelected={sequence} onChange={connect}>
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            <Label>{t("ptSequence")}</Label>
          </Checkbox.Content>
        </Checkbox>
      )}
    </div>
  )
}

// For small graphs the scene numbers match the outline below. The full link
// list stays available for parallel choices, loops and disconnected sections.
function MapPreview({ plan, template }: { plan: Plan; template: Template }) {
  const marker = useId().replace(/:/g, "")
  const { levels, scenes, outgoing, reachable } = plan
  if (
    !template.links.length ||
    levels.length < 2 ||
    levels.length > 8 ||
    template.links.length > 40 ||
    levels.some((level) => level.length > 6) ||
    scenes.length !== reachable ||
    template.links.some((l) => l.from === l.to)
  )
    return null
  const gap = Math.min(168, 504 / (levels.length - 1))
  const width = 548
  const height = Math.max(100, Math.max(...levels.map((l) => l.length)) * 32 + 10)
  const points: Array<{ x: number; y: number }> = []
  levels.forEach((items, i) =>
    items.forEach((scene, j) => {
      points[scene] = {
        x: width / 2 + (i - (levels.length - 1) / 2) * gap,
        y: height / 2 + (j - (items.length - 1) / 2) * 32,
      }
    }),
  )
  const edges = new Set<string>()
  return (
    <svg className="pt-map" viewBox={"0 0 " + width + " " + height} aria-hidden="true">
      <defs>
        <marker
          id={marker}
          viewBox="0 0 6 6"
          refX="5.6"
          refY="3"
          markerWidth="5"
          markerHeight="5"
          orient="auto-start-reverse"
        >
          <path fill="currentColor" d="M0 0L6 3L0 6Z" />
        </marker>
      </defs>
      {template.links.map(({ from, to }) => {
        const key = from + "/" + to
        if (edges.has(key)) return null
        edges.add(key)
        const a = points[from],
          b = points[to]
        const sign = a.x < b.x ? 1 : -1
        const start = a.x + sign * 13,
          end = b.x - sign * 15
        const bend = (end - start) * 0.46
        const delta = sign * (outgoing[to].includes(from) ? 5 : 0)
        const d =
          "M" +
          start +
          " " +
          (a.y + delta) +
          " C" +
          (start + bend) +
          " " +
          (a.y + delta) +
          " " +
          (end - bend) +
          " " +
          (b.y + delta) +
          " " +
          end +
          " " +
          (b.y + delta)
        return (
          <path
            key={key}
            d={d}
            stroke="currentColor"
            strokeDasharray={sign < 0 ? "4 3" : undefined}
            strokeWidth="1.5"
            fill="none"
            markerEnd={"url(#" + marker + ")"}
          />
        )
      })}
      {points.map(({ x, y }, i) => (
        <g key={i} transform={"translate(" + x + " " + y + ")"} data-entry={i === template.start}>
          <rect x={-12} y={-11} width={24} height={22} rx={outgoing[i].length ? 7 : 11} />
          <text y={3.5} textAnchor="middle">
            {number(i)}
          </text>
        </g>
      ))}
    </svg>
  )
}

const labels: Record<TemplateField["kind"], Key> = {
  text: "text",
  paragraph: "wtParagraph",
  number: "varNumber",
  switch: "varSwitch",
  list: "varEnum",
}
function Fields({ items }: { items: TemplateField[] }) {
  const t = useT()
  return items.map(({ name, kind, options }, i) => (
    <div className="pt-field" key={i}>
      <span dir="auto">{name}</span>
      <small>{t(labels[kind])}</small>
      {options && (
        <div>
          {options.map((o, j) => (
            <span key={j} dir="auto">
              {o}
            </span>
          ))}
        </div>
      )}
    </div>
  ))
}

export const firstScene = { name: "", heading: "", synopsis: "", action: "" }
type Opening = typeof firstScene
type View = "outline" | "choices" | "storylines" | "wtFields" | "wrFirst" | "ptPeople"
export function TemplatePreview({
  template,
  write,
  opening,
  cast,
  startWriting,
}: {
  template: Template
  write?: (draft: Opening) => void
  opening: Opening
  cast?: OpeningCastProps
  startWriting: boolean
}) {
  const t = useT()
  const plan = useMemo(() => preview(template), [template])
  const { rows, scenes, outgoing } = plan
  const [selected, select] = useState<View>(startWriting ? "wrFirst" : "outline")
  const tabs = [
    ["outline", ListTree, scenes.length],
    ["choices", GitBranch, template.links.length],
    ["storylines", Waypoints, template.storylines.length],
    [
      "wtFields",
      ListChecks,
      template.lineFields.length + template.worldTemplates.reduce((n, x) => n + x.fields.length, 0),
    ],
  ] as const
  const visible = tabs.filter(
    ([id, , n]) => n > 0 || (id === "wtFields" && template.worldTemplates.length > 0),
  )
  const view =
    (selected === "wrFirst" && write) ||
    (selected === "ptPeople" && cast) ||
    visible.some(([id]) => id === selected)
      ? selected
      : "outline"
  const title = (i: number) => (
    <span className="pt-node">
      <small>{number(i)}</small>
      <bdi>{cast?.scenes[i].title ?? scenes[i]}</bdi>
    </span>
  )
  return (
    <div className="pt-preview">
      <div role="group" aria-label={t("dvPreview")} className="pt-views">
        {visible.map(([id, Mark, n]) => (
          <Button size="sm" key={id} variant="ghost" aria-pressed={view === id} onPress={() => select(id)}>
            <Mark />
            {t(id)} <small>{n}</small>
          </Button>
        ))}
        {write && (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={view === "wrFirst"}
            onPress={() => select("wrFirst")}
          >
            <PenLine />
            {t("wrFirst")}
            {Object.values(opening).some(Boolean) && <i />}
          </Button>
        )}
        {cast && (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={view === "ptPeople"}
            onPress={() => select("ptPeople")}
          >
            <Users />
            {t("ptPeople")}
            {!!cast.profiles.length && <small>{cast.profiles.length}</small>}
          </Button>
        )}
      </div>
      <div className="pt-paper" key={view}>
        {template.start !== 0 && view !== "choices" && (
          <div className="pt-tree" data-group="true">
            <Flag />
            {t("ptStart")}
            {title(template.start)}
          </div>
        )}
        {view === "ptPeople" && cast && <OpeningCast {...cast} />}
        {view === "wrFirst" && write && (
          <div className="pt-opening">
            <div className="pt-heading">
              <Field
                label={t("sceneName")}
                hint={scenes[0]}
                value={opening.name}
                change={(name) => write({ ...opening, name })}
              />
              <Field
                label={t("heading")}
                value={opening.heading}
                change={(heading) => write({ ...opening, heading })}
              />
            </div>
            <Field
              label={t("synopsis")}
              multi
              value={opening.synopsis}
              change={(synopsis) => write({ ...opening, synopsis })}
            />
            <div className="pt-manuscript">
              <Field
                label={t("ptFirstLine")}
                multi
                value={opening.action}
                change={(action) => write({ ...opening, action })}
              />
            </div>
            <small>{t("ptOpeningHint")}</small>
          </div>
        )}
        {(view === "choices" || view === "outline") && <MapPreview plan={plan} template={template} />}
        {view === "outline" && (
          <Windowed items={rows} size={36} label={t("outline")}>
            {({ index, node, depth, size }, i) => (
              <div
                className="pt-tree"
                key={i}
                data-group={node.type === "group"}
                style={{ paddingInlineStart: Math.min(depth, 6) * 16 + 14 }}
              >
                {node.type === "group" ? (
                  <>
                    <FolderClosed />
                    <strong dir="auto">{node.title}</strong>
                    <small>
                      {t(node.kind)} · {size}
                    </small>
                  </>
                ) : (
                  <>
                    <div className="pt-scene-summary">
                      {title(index)}
                      {cast && !!cast.profiles.length && (
                        <div className="pt-credits">
                          {cast.credits.get(cast.scenes[index].key)?.map((p) => (
                            <small key={p.id}>
                              {p.kind === "character" ? <i style={{ background: p.color }} /> : <MapPin />}
                              <bdi>{p.name}</bdi>
                            </small>
                          ))}
                        </div>
                      )}
                    </div>
                    {(template.links.length > 0 || template.start !== 0) && template.start === index && (
                      <Flag size={14} aria-label={t("ptStart")} />
                    )}
                    {outgoing[index].length > 0 && (
                      <small className="pt-count">
                        <GitBranch size={13} />
                        {outgoing[index].length}
                      </small>
                    )}
                  </>
                )}
              </div>
            )}
          </Windowed>
        )}
        {view === "choices" && (
          <>
            <div className="pt-tree">
              <Flag />
              {t("ptStart")}
              {title(template.start)}
            </div>
            <Windowed label={t("choices")} size={20} items={template.links}>
              {({ from, to, label }, i) => (
                <div className="pt-link" key={i}>
                  {title(from)}
                  <small>
                    <ArrowRight size={14} />
                    <bdi>{label || t("continue")}</bdi>
                  </small>
                  {title(to)}
                </div>
              )}
            </Windowed>
          </>
        )}
        {view === "storylines" && (
          <Windowed items={template.storylines} size={8} label={t("storylines")}>
            {(arc, i) => (
              <div className="pt-schema" key={i}>
                <div className="pt-tree" data-group="true">
                  <i style={{ backgroundColor: arc.color }} />
                  <strong dir="auto">{arc.title}</strong>
                  <small>
                    {t("scenes")} · {arc.scenes.length}
                  </small>
                </div>
                <Windowed items={arc.scenes} size={16} label={arc.title}>
                  {(scene) => (
                    <div key={scene} className="pt-tree">
                      {title(scene)}
                    </div>
                  )}
                </Windowed>
              </div>
            )}
          </Windowed>
        )}
        {view === "wtFields" && (
          <>
            {!!template.lineFields.length && (
              <div className="pt-schema">
                <strong>{t("lfManage")}</strong>
                <Fields items={template.lineFields} />
              </div>
            )}
            <Windowed items={template.worldTemplates} size={4} label={t("ptWorld")}>
              {(schema, i) => (
                <div key={i} className="pt-schema">
                  <div className="pt-tree" data-group="true">
                    <i style={{ backgroundColor: schema.color }} />
                    <strong dir="auto">{schema.name}</strong>
                    <small>{t("ptWorld")}</small>
                  </div>
                  <Fields items={schema.fields} />
                </div>
              )}
            </Windowed>
          </>
        )}
      </div>
    </div>
  )
}
