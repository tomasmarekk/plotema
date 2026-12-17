import { arcCsvWriter, level, sceneName } from "./characterArc.ts"
import type { Translate } from "./i18n"
import type { Project } from "./model"
import type { RunResult, StoryTest, TestIndex } from "./storyTests"

type Reading = number | boolean | string
type Example = {
  test: number
  step: number
  actual: Reading
  origin?: { id: string; step: number }
}
export type RuleRef = {
  kind: "fact" | "arc" | "track"
  id: string
  eventId: string
  expected: Reading
}
type Check = RuleRef & {
  passed: number
  failed: number
  failure?: Example
  success?: Example
}
export type SuiteContinuity =
  | { limited: true; complete: false }
  | {
      complete: boolean
      through: number[]
      checks: Check[]
      passed: number
      failed: number
      untested: number
    }

export const ruleKinds = { arc: "caTitle", fact: "knowledge", track: "wctTitle" } as const
export const ruleFilters = ["all", "qrReview", "qaBoth", "qaPassed", "acUntested"] as const
export type RuleFilter = (typeof ruleFilters)[number]

type Anchor = {
  scene?: string
  block?: string
  line?: number
  person?: string
  turn?: string
}
type Owner = {
  name: string
  subject?: string
  states?: Map<string, string>
  events: Map<string, Anchor>
}

export const ruleKey = ({ kind, id, eventId }: RuleRef) => JSON.stringify([kind, id, eventId])
export function ruleIndex(p: Project, index: TestIndex, t: Translate) {
  const entries = new Map(p.world?.entries.map((e) => [e.id, e.name]))
  const owners: Record<Check["kind"], Map<string, Owner>> = {
    arc: new Map(),
    fact: new Map(),
    track: new Map(),
  }
  const lines = new Map<string, Anchor>()
  for (const scene of p.scenes)
    scene.blocks.forEach((b, i) => lines.set(b.id, { scene: scene.id, line: i + 1, block: b.id }))
  const anchor = (block?: string): Anchor => (block ? (lines.get(block) ?? {}) : {})
  for (const arc of p.characterArcs ?? [])
    owners.arc.set(arc.id, {
      name: arc.title,
      subject: index.cast.get(arc.characterId),
      events: new Map(
        arc.points.map((point) => [
          point.id,
          { scene: point.sceneId, turn: point.title, person: arc.characterId },
        ]),
      ),
    })
  for (const fact of p.facts ?? [])
    owners.fact.set(fact.id, {
      name: fact.title,
      events: new Map(fact.events.map((e) => [e.id, { ...anchor(e.blockId), person: e.characterId }])),
    })
  for (const track of p.worldTracks ?? [])
    owners.track.set(track.id, {
      name: track.title,
      subject: entries.get(track.entryId),
      states: new Map(track.states.map((state) => [state.id, state.label])),
      events: new Map(track.events.map((e) => [e.id, anchor(e.blockId)])),
    })
  function locate(at: Anchor) {
    const ref = at.scene ? index.scenes.get(at.scene) : undefined
    const scene = ref ? sceneName(ref.scene, ref.index) : t("relUnplaced")
    const position = [scene, at.line ? t("line") + " " + at.line : at.turn].filter(Boolean).join(" · ")
    return { ...at, order: ref?.index ?? Infinity, position }
  }
  return (rule: RuleRef) => {
    const { id, eventId, kind } = rule
    const owner = owners[kind].get(id)!
    const at = locate(owner.events.get(eventId)!)
    const subject = owner.subject ?? (at.person && index.cast.get(at.person)) ?? ""
    const value = (v: Reading) =>
      typeof v === "boolean"
        ? t(v ? "keKnows" : "keUnaware")
        : typeof v === "number"
          ? level(v)
          : owner.states!.get(v)!

    return {
      name: owner.name,
      at,
      subject,
      expected: value(rule.expected),
      value,
      origin: (id: string) => locate(owner.events.get(id)!),
    }
  }
}

export function suiteRules(
  p: Project,
  index: TestIndex,
  tests: StoryTest[],
  results: RunResult[],
  checks: Check[],
  t: Translate,
) {
  // Example indices refer to the ordered run, independent of the current
  // selection and of the order in which saved tests appear on screen.
  const byId = new Map(tests.map((test) => [test.testId, test]))
  const ordered = results.map((result) => byId.get(result.testId)!)
  const lookup = ruleIndex(p, index, t)
  return checks
    .map((check) => {
      const { passed, failed } = check
      const { name, at, subject, expected, value, origin } = lookup(check)
      const example = (e?: Example) =>
        e && {
          test: ordered[e.test],
          step: e.step,
          actual: value(e.actual),
          origin: e.origin && { ...origin(e.origin.id), step: e.origin.step },
        }
      return {
        key: ruleKey(check),
        check,
        name,
        subject,
        at,
        expected,
        failure: example(check.failure),
        success: example(check.success),
        flags: {
          all: true,
          qrReview: failed > 0,
          qaBoth: failed > 0 && passed > 0,
          qaPassed: passed > 0 && !failed,
          acUntested: !passed && !failed,
        },
      }
    })
    .sort(
      (a, b) =>
        Number(b.flags.qrReview) - Number(a.flags.qrReview) ||
        Number(b.flags.qaBoth) - Number(a.flags.qaBoth) ||
        a.at.order - b.at.order ||
        (a.at.line ?? 0) - (b.at.line ?? 0),
    )
}
export type Rule = ReturnType<typeof suiteRules>[number]
export function filterRules(rules: Rule[], query: string, category: string, scope: RuleFilter) {
  const needle = query.trim().toLocaleLowerCase()
  const counts = { all: 0, qrReview: 0, qaBoth: 0, qaPassed: 0, acUntested: 0 }
  const rows = []
  for (const rule of rules) {
    if (category !== "all" && category !== ruleKinds[rule.check.kind]) continue
    if (
      needle &&
      ![
        rule.name,
        rule.subject,
        rule.at.position,
        rule.expected,
        rule.check.id,
        rule.check.eventId,
        rule.failure?.actual,
        rule.failure?.test.name,
        rule.success?.test.name,
        rule.failure?.origin?.position,
        rule.success?.origin?.position,
      ].some((s) => s?.toLocaleLowerCase().includes(needle))
    )
      continue
    for (const key of ruleFilters) if (rule.flags[key]) counts[key]++
    if (rule.flags[scope]) rows.push(rule)
  }
  return { counts, rows }
}

export function rulesCsv(project: Project, rules: Rule[], t: Translate) {
  const { write, data } = arcCsvWriter()
  const examples = (label: string) =>
    ["Test ID", t("qaName"), t("cpStep"), t("qaActual"), t("caVia")].map((column) => label + " · " + column)
  write([
    "Project ID",
    t("revision"),
    t("type"),
    "ID",
    "Event ID",
    t("title"),
    t("acSubject"),
    "Scene ID",
    "Block ID",
    t("scene"),
    t("qaExpected"),
    t("qaFailed"),
    t("qaPassed"),
    ...examples(t("qaFailed")),
    ...examples(t("qaPassed")),
  ])
  function cells(e: Rule["failure"]) {
    return [
      e?.test.testId,
      e?.test.name,
      e && e.step + 1,
      e?.actual,
      e && (e.origin ? e.origin.step + 1 + " · " + e.origin.position : t("wctInitial")),
    ]
  }
  for (const { check, name, subject, at, expected, failure, success } of rules) {
    write([
      project.id,
      project.revision,
      t(ruleKinds[check.kind]),
      check.id,
      check.eventId,
      name,
      subject,
      at.scene,
      at.block,
      at.position,
      expected,
      check.failed,
      check.passed,
      ...cells(failure),
      ...cells(success),
    ])
  }
  return "\ufeff" + data.join("")
}
