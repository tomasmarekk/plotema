import { arcChanges } from "./characterArc.ts"
import { linkChanges } from "./relationshipModel.ts"
import { objectiveHistory } from "./objectiveModel.ts"
import { formatStoryTime } from "./chronologyModel.ts"
import { sceneStart, groupIndex, outlineTree } from "./outline.ts"
import type { Key, Translate } from "./i18n"
import type { Project, Scene, Variable } from "./model"
import { types, valueLabel, variableIndex } from "./stateModel.ts"
import { worldHistory } from "./worldHistory.ts"
import { floorHistory } from "./floorModel.ts"
import { lineKinds } from "./lineFields.ts"
import { titleFields, titleKeys } from "./screenplaySetup.ts"
import { dualLayout } from "./dualDialogue.ts"

function sceneChanges(before: Scene | undefined, scene: Scene, t: Translate) {
  const details = [scene.title]
  const change = (key: Key, a: string, b: string) => {
    if (a !== b) details.push(t(key) + " " + (before ? a + " → " : "") + b)
  }
  const flag = (value?: boolean) => t(value ? "onValue" : "offValue")
  change(
    "spNumber",
    before?.productionNumber ?? t("spUnassigned"),
    scene.productionNumber ?? t("spUnassigned"),
  )
  change("spOmitted", flag(before?.omitted), flag(scene.omitted))
  change("spBreak", flag(before?.pageBreakBefore), flag(scene.pageBreakBefore))
  const removed: number[] = [],
    added: number[] = []
  for (let i = 0; i < Math.max(before?.blocks.length ?? 0, scene.blocks.length); i++) {
    const old = !!before?.blocks[i]?.pageBreakBefore
    if (old !== !!scene.blocks[i]?.pageBreakBefore) (old ? removed : added).push(i + 1)
  }
  const positions = (list: number[]) =>
    list.length
      ? list.slice(0, 8).join(", ") + (list.length > 8 ? " … +" + (list.length - 8) : "")
      : t("none")
  change("spManual", positions(removed), positions(added))
  function pairs(s?: Scene) {
    if (!s?.blocks.some((b) => b.dualWith)) return t("none")
    const layout = dualLayout(s.blocks)
    const active = layout.pairs.map((p) => p.left + 1 + " + " + (p.right + 1))
    for (let i = 0; i < s.blocks.length; i++)
      if (layout.paused(i)) active.push(i + 1 + " (" + t("dualPending") + ")")
    return active.slice(0, 8).join(", ") + (active.length > 8 ? " … +" + (active.length - 8) : "")
  }
  change("dualTitle", pairs(before), pairs(scene))
  return details.join(" · ")
}

export function projectChanges(a: Project, b: Project, t: Translate) {
  const previous = new Map(a.scenes.map((s, i) => [s.id, { s, i }]))
  const rows: { key: Key; name: string }[] = []
  // Identify the affected credits without putting contact details into the outline summary.
  for (const field of titleFields) {
    const previous = a.titlePage?.[field] ?? "",
      current = b.titlePage?.[field] ?? ""
    if (previous !== current)
      rows.push({
        key: !previous ? "added" : !current ? "removed" : "edited",
        name: t("spTitlePage") + " · " + t(field === "notes" ? "notes" : titleKeys[field]),
      })
  }
  b.scenes.forEach((s, i) => {
    const from = previous.get(s.id)
    if (!from || i !== from.i || JSON.stringify(s) !== JSON.stringify(from.s))
      rows.push({ key: from ? "edited" : "added", name: sceneChanges(from?.s, s, t) })
    previous.delete(s.id)
  })
  for (const { s } of previous.values()) rows.push({ key: "removed", name: sceneChanges(undefined, s, t) })
  const variables = variableIndex(a.variables)
  const domain = (v: Variable) =>
    v.kind === "number"
      ? v.min + "…" + v.max
      : v.kind === "enum"
        ? v.options?.join(" / ")
        : t("offValue") + " / " + t("onValue")
  for (const v of b.variables ?? []) {
    const old = variables.get(v.id)
    variables.delete(v.id)
    const changedDomain =
      old &&
      (old.kind !== v.kind ||
        old.min !== v.min ||
        old.max !== v.max ||
        JSON.stringify(old.options) !== JSON.stringify(v.options))
    if (
      old &&
      !changedDomain &&
      old.name === v.name &&
      old.description === v.description &&
      old.initial === v.initial
    )
      continue
    const name = old && old.name !== v.name ? old.name + " → " + v.name : v.name
    const fields = [t("ruleVariable") + " · " + name]
    if (!old || old.kind !== v.kind) fields.push(t(types[v.kind]))
    const value = valueLabel(v, v.initial, t)
    const before = old && valueLabel(old, old.initial, t)
    if (before !== value) fields.push(t("initialValue") + " " + (old ? before + " → " : "") + value)
    if (old && changedDomain) fields.push(t("varDomain") + " " + domain(old) + " → " + domain(v))
    if (old && v.description !== old.description) fields.push(t("description"))
    rows.push({ key: old ? "edited" : "added", name: fields.join(" · ") })
  }
  for (const v of variables.values()) rows.push({ key: "removed", name: t("ruleVariable") + " · " + v.name })
  rows.push(...worldHistory(a, b, t))
  rows.push(...floorHistory(a, b, t))
  const fields = new Map(a.lineFields?.map((field) => [field.id, field]))
  for (const field of b.lineFields ?? []) {
    const old = fields.get(field.id)
    fields.delete(field.id)
    if (JSON.stringify(old) === JSON.stringify(field)) continue
    const name = old && old.name !== field.name ? old.name + " → " + field.name : field.name
    rows.push({
      key: old ? "edited" : "added",
      name: [t("lfManage"), name, t(lineKinds[field.kind]), field.options?.map((o) => o.name).join(" / ")]
        .filter(Boolean)
        .join(" · "),
    })
  }
  for (const field of fields.values()) rows.push({ key: "removed", name: t("lfManage") + " · " + field.name })
  if (a.calendarOrigin !== b.calendarOrigin)
    rows.push({ key: "calendarOrigin", name: (a.calendarOrigin || "—") + " → " + (b.calendarOrigin || "—") })
  const events = new Map(a.events?.map((e) => [e.id, e]))
  const when = (value: number | undefined, origin?: string) =>
    value === undefined ? t("unscheduled") : formatStoryTime(value, origin, t("storyDay"))
  for (const event of b.events ?? []) {
    const old = events.get(event.id)
    events.delete(event.id)
    if (JSON.stringify(old) === JSON.stringify(event)) continue
    const name = old && old.title !== event.title ? old.title + " → " + event.title : event.title
    const time =
      (old && old.start !== event.start ? when(old.start, a.calendarOrigin) + " → " : "") +
      when(event.start, b.calendarOrigin)
    rows.push({
      key: old ? "edited" : "added",
      name: [t("chronology"), name, event.branch, time].filter(Boolean).join(" · "),
    })
  }
  for (const old of events.values()) rows.push({ key: "removed", name: t("chronology") + " · " + old.title })
  rows.push(...arcChanges(a, b, t))
  rows.push(...linkChanges(a, b, t))
  rows.push(...objectiveHistory(a, b, t))
  for (const key of ["storylines", "locations", "assets"] as const) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key]))
      rows.push({
        key,
        name: String(b[key]?.length ?? 0),
      })
  }
  if (sceneStart(a) !== sceneStart(b))
    rows.push({ key: "start", name: b.scenes.find((s) => s.id === sceneStart(b))!.title })
  if (JSON.stringify(a.outline) !== JSON.stringify(b.outline)) {
    const before = new Map(groupIndex(outlineTree(a)).map((e) => [e.group.id, e]))
    for (const entry of groupIndex(outlineTree(b))) {
      const old = before.get(entry.group.id)
      if (
        !old ||
        old.start !== entry.start ||
        old.count !== entry.count ||
        old.parent !== entry.parent ||
        old.group.title !== entry.group.title ||
        old.group.kind !== entry.group.kind ||
        old.group.summary !== entry.group.summary
      )
        rows.push({ key: entry.group.kind, name: entry.path.join(" / ") })
      before.delete(entry.group.id)
    }
    for (const old of before.values()) rows.push({ key: "removed", name: old.path.join(" / ") })
  }
  if (a.title !== b.title) rows.push({ key: "projectName", name: b.title })
  if (JSON.stringify(a.characters) !== JSON.stringify(b.characters))
    rows.push({ key: "characters", name: b.characters.map((c) => c.name).join(", ") })
  return rows
}
