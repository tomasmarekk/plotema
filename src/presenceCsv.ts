import { castCell } from "./castModel.ts"
import type { Presence, Role, Scope } from "./presenceModel"
import type { StoryTest } from "./storyTests"

// The report is a production interchange file. Keep stable column names across
// locales and explicitly allowlist fields, including when a cast profile grows.
export function presenceCsv(
  scope: Scope,
  rows: Role[],
  report: Presence,
  perScene: boolean,
  test?: Pick<StoryTest, "testId" | "version">,
) {
  const csv: string[] = []
  const encode = new TextEncoder()
  let bytes = 3
  function write(fields: (string | number)[]) {
    const row = fields.map(castCell).join(",") + "\r\n"
    bytes += encode.encode(row).length
    if (bytes > 32 * 1024 * 1024) throw { code: "cpLimit" }
    csv.push(row)
  }
  const header = ["revision", "test_id", "test_version", "test_result", "character_id", "character"]
  const source = [
    report.revision,
    test?.testId ?? "",
    test?.version ?? "",
    report.result ? (report.result.passed ? "passed" : "diverged") : "",
  ]
  const metrics = ["lines", "addressed_lines", "words", "speech_ms", "estimated"]
  const at = (i: number) => (i < 0 ? "" : scope.visits[i].step + 1)
  if (perScene) {
    // One row per unique credit. Multiply line and word counts by visits
    // for the experience of a player, or sum once for a recording budget.
    write([
      ...header,
      "scene_id",
      "scene_number",
      "scene_title",
      "omitted",
      "first_visit",
      "last_visit",
      "visits",
      "scene_cast",
      "in_shot",
      ...metrics,
      "shared_actor",
    ])
    const people = new Map(rows.map((r) => [r.person, r.character]))
    for (const { data, scene, index, first, last, count } of scope.distinct) {
      for (const row of data.cast) {
        const person = people.get(row.person)
        if (person)
          write([
            ...source,
            person.id,
            person.name,
            scene.id,
            scene.productionNumber || index + 1,
            scene.title,
            +!!scene.omitted,
            at(first),
            at(last),
            count,
            +!!row.listed,
            +!!row.shot,
            row.lines ?? 0,
            row.listens ?? 0,
            row.words ?? 0,
            row.speechMs ?? 0,
            +!!row.estimated,
            +!!row.paired,
          ])
      }
    }
  } else {
    write([
      ...header,
      "scenes",
      "visits",
      "first_visit",
      "last_visit",
      "speaking_visits",
      "silent_visits",
      ...metrics,
      "shared_actor_visits",
      "all_lines_in_scope",
    ])
    for (const row of rows)
      write([
        ...source,
        row.character.id,
        row.character.name,
        row.scenes,
        row.visits,
        at(row.first),
        at(row.last),
        row.speaking,
        row.silent,
        row.lines,
        row.listens,
        row.words,
        row.speechMs,
        +row.estimated,
        row.paired,
        scope.lines,
      ])
  }
  return "\ufeff" + csv.join("")
}
