import type { Key, Translate } from "./i18n"
import { sameEmphasis } from "./emphasis.ts"
import type { Block, Project } from "./model"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel.ts"
import { priorLabel } from "./priorChoices.ts"
import { dualLayout } from "./dualDialogue.ts"
import { lineValueLabel, valueOfField } from "./lineFields.ts"

type Value = {
  emphasis?: Block["emphasis"]
  label: Key
  value: string
  ref?: string
  locale?: string
  name?: string
}

// Use the snapshot directly for inspection so that the sparse index does not
// have to duplicate translated text, production data or rule definitions.
function lineFields(project: Project, id: string, t: Translate) {
  const values = new Map<string, Value>()
  const put = (label: Key, value?: string, ref?: string, locale?: string) => {
    if (!value && !ref) return
    values.set(label + "-" + (locale?.toLowerCase() ?? ""), { label, value: value ?? "", ref, locale })
  }
  for (const scene of project.scenes) {
    const i = scene.blocks.findIndex((b) => b.id === id)
    const j = i < 0 ? scene.choices.findIndex((c) => c.id === id) : -1
    if (i < 0 && j < 0) continue
    put("scene", scene.title, scene.id)
    put("spNumber", scene.productionNumber ?? t("spUnassigned"))
    put("spOmitted", t(scene.omitted ? "onValue" : "offValue"))
    put("spBreak", t(scene.pageBreakBefore ? "onValue" : "offValue"))
    put("position", String(1 + Math.max(i, j)))
    if (j >= 0) {
      const choice = scene.choices[j]
      const { condition, effect } = choiceLabels(
        { ...choice, once: false, prior: undefined },
        variableIndex(project.variables),
        t,
      )
      for (const [locale, translation] of Object.entries(choice.translations ?? {})) {
        put("translation", translation.text, undefined, locale)
        put("status", t(translation.status), undefined, locale)
      }
      put("type", t("choices"))
      put("text", choice.label || t("continue"), choice.label ? "label" : "auto")
      put("target", project.scenes.find((s) => s.id === choice.target)?.title, choice.target)
      put("hcOnce", t(choice.once ? "onValue" : "offValue"))
      if (choice.prior)
        put(
          "hcPrior",
          priorLabel(choice.prior, choiceNames(project, t), t),
          choice.prior.tests.map(({ choice }) => choice).join(", "),
        )
      put(
        "condition",
        condition,
        choice.logic?.tests.length ? JSON.stringify([choice.logic.mode, choice.logic.tests]) : undefined,
      )
      put("effect", effect, choice.logic?.effects.length ? JSON.stringify(choice.logic.effects) : undefined)
    } else {
      const { kind, speaker, text, meta, timing } = scene.blocks[i]
      if (timing?.durationMs != null) put("tmSpan", String(timing.durationMs))
      if (timing?.gapMs != null) put("tmGap", String(timing.gapMs))
      if (timing?.audioId)
        put("tmClip", project.assets?.find((a) => a.id === timing.audioId)?.name, timing.audioId)
      if (timing?.offsetMs != null) put("tmOffset", String(timing.offsetMs))
      put("spManual", t(scene.blocks[i].pageBreakBefore ? "onValue" : "offValue"))
      const cast = (name?: string) => project.characters.find((c) => c.id === name)?.name
      const pair = dualLayout(scene.blocks).paired[i]
      if (pair) {
        const partner = scene.blocks[i < pair.mid ? pair.right : pair.left]
        put("dualTitle", cast(partner.speaker), partner.id)
      } else if (scene.blocks[i].dualWith) put("dualTitle", t("dualPending"), scene.blocks[i].dualWith)
      put("type", t(kind))
      if (text) values.set("text-", { label: "text", value: text, emphasis: scene.blocks[i].emphasis })
      put("speakerLabel", cast(speaker), speaker)
      put("listener", cast(meta?.listener), meta?.listener)
      put("direction", meta?.direction)
      if (kind === "dialogue" && scene.blocks[i - 1]?.kind === "parenthetical")
        put("parenthetical", scene.blocks[i - 1].text)
      put("assignee", meta?.assignee)
      put("tags", meta?.tags)
      for (const field of project.lineFields ?? []) {
        const raw = valueOfField(scene.blocks[i], field.id)
        if (raw === undefined) continue
        values.set("field/" + field.id, {
          label: "lfField",
          name: field.name,
          value: lineValueLabel(field, raw, t) || t("lfEmptyText"),
          ref: field.kind === "list" ? String(raw) : undefined,
        })
      }
      put("status", t(meta?.status ?? scene.status), t(meta?.status ? "line" : "scene"))
      if (kind === "dialogue" || meta?.voice) put("voice", t(meta?.voice ?? "pending"))
      for (const [locale, translation] of Object.entries(meta?.translations ?? {})) {
        put("translation", translation.text, undefined, locale)
        put("status", t(translation.status), undefined, locale)
      }
    }
    break
  }
  return values
}

export function inspectLine(before: Project, after: Project, id: string, t: Translate) {
  const was = lineFields(before, id, t)
  const now = lineFields(after, id, t)
  return [...new Set([...was.keys(), ...now.keys()])].flatMap((key) => {
    const a = was.get(key),
      b = now.get(key)
    const styled = !sameEmphasis(a?.emphasis, b?.emphasis)
    if (!styled && a?.value === b?.value && a?.ref === b?.ref) return []
    const display = (field?: Value) =>
      !field ? undefined : a?.value === b?.value && field.ref ? field.value + " · " + field.ref : field.value
    const { label, locale, name } = (b ?? a)!
    return [
      {
        key,
        label: styled && a?.value === b?.value ? ("emphasis" as const) : label,
        locale,
        name,
        before: display(a),
        after: display(b),
        ...(a?.emphasis ? { beforeMarks: a.emphasis } : {}),
        ...(b?.emphasis ? { afterMarks: b.emphasis } : {}),
      },
    ]
  })
}

// Preview the affected current approvals. Rust repeats the check against the
// exact saved head inside the restore transaction.
export function affectedApprovals(project: Project, id: string, replacement: string, locale: string) {
  const changes: {
    id: string
    status: boolean
    pickup: boolean
    locales: string[]
    kind: Block["kind"] | "choices"
    speaker: string
  }[] = []
  for (const scene of project.scenes) {
    const i = scene.blocks.findIndex((b) => b.id === id)
    if (i < 0) {
      const choice = scene.choices.find((c) => c.id === id)
      if (!choice) continue
      const locales = locale
        ? [locale]
        : Object.entries(choice.translations ?? {})
            .filter(([, v]) => v.status === "final")
            .map(([tag]) => tag)
      if (locales.length)
        changes.push({ id, kind: "choices", speaker: "", status: false, pickup: false, locales })
      break
    }
    const line = scene.blocks[i]
    if (!locale && line.text === replacement) break
    const affected = [line]
    if (
      !locale &&
      line.kind === "parenthetical" &&
      line.text.trim() !== replacement.trim() &&
      scene.blocks[i + 1]?.kind === "dialogue"
    )
      affected.push(scene.blocks[i + 1])
    for (const b of affected) {
      const status = !locale && (b.meta?.status ?? scene.status) === "final"
      const pickup = !locale && b.meta?.voice === "recorded"
      const targets = b.meta?.translations ?? {}
      const locales = locale ? [locale] : Object.keys(targets).filter((l) => targets[l].status === "final")
      if (status || pickup || locales.length)
        changes.push({
          id: b.id,
          kind: b.kind,
          speaker: project.characters.find((c) => c.id === b.speaker)?.name ?? "",
          status,
          pickup,
          locales,
        })
    }
    break
  }
  return changes
}
