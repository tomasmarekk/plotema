import { sceneStart, groupIndex, outlineTree } from "./outline.ts"
import type { Key, Translate } from "./i18n"
import type { Project, Variable } from "./model"
import { types, valueLabel, variableIndex } from "./stateModel.ts"
import { worldHistory } from "./worldHistory.ts"
import { lineKinds } from "./lineFields.ts"

export function projectChanges(a: Project, b: Project, t: Translate) {
  const previous = new Map(a.scenes.map((s, i) => [s.id, { s, i }]))
  const rows: { key: Key; name: string }[] = []
  b.scenes.forEach((s, i) => {
    const from = previous.get(s.id)
    if (!from || i !== from.i || JSON.stringify(s) !== JSON.stringify(from.s))
      rows.push({ key: from ? "edited" : "added", name: s.title })
    previous.delete(s.id)
  })
  for (const { s } of previous.values()) rows.push({ key: "removed", name: s.title })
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
  for (const key of ["storylines", "locations", "assets", "relationships"] as const) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key]))
      rows.push({
        key: key === "relationships" ? "castRelationships" : key,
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
