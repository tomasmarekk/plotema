import assert from "node:assert/strict"
import test from "node:test"
import {
  changes,
  columns,
  inspectMetric,
  matchingLines,
  matchesMetric,
  pairRows,
  rowIndex,
  tags,
  value,
  viewColumns,
  visibleGroups,
  workloadStatus,
  workloadText,
} from "../src/workloadModel.ts"

const locale = "es-MX"
const tr = (text, status) => ({ translations: { "es-mx": { text, status } } })
const say = (id, speaker, text, meta) => ({ id, kind: "dialogue", speaker, text, meta })
const stage = (id, title, status, blocks, extra) => ({ id, title, status, blocks, ...extra })
const role = (id, name, actor) => ({ id, name, profile: { actor } })

function drafts() {
  const pilot = role("pilot", "Jun", "Rin Faulk")
  const keeper = role("keeper", "Asha", "Quinn Dale")
  const signal = say("signal", "keeper", "Lanterns!", { status: "draft", ...tr("¡Faroles!", "draft") })
  const tower = say("tower", "pilot", "I see two.", { voice: "recorded", ...tr(" \t ", "final") })
  const prior = {
    revision: 3,
    characters: [pilot, { ...keeper, name: "Ash" }, role("guide", "Ferryman", "Cy Ames")],
    scenes: [
      stage("beach", "Landing", "final", [
        { ...signal, meta: { ...signal.meta, assignee: "Team North" } },
        tower,
      ]),
      stage(
        "reef",
        "Outer reef",
        "review",
        [
          say("storm", "pilot", "Wait for dusk.", tr("Espera aquí.", "final")),
          say("bridge", "pilot", "Keep watch.", tr("Vigila.", "draft")),
          say("lost", "guide", "Go now.", { voice: "recorded" }),
        ],
        { productionNumber: "03B" },
      ),
    ],
  }
  const current = {
    revision: 6,
    characters: [keeper, pilot],
    scenes: [
      stage("beach", "Landfall", "final", [
        { id: "pause", kind: "action", text: "A flash of red." },
        say("storm", "keeper", "Head inland now.", { voice: "pickup", ...tr("Ve adentro.", "final") }),
        { ...signal, meta: { ...signal.meta, assignee: "Team East" } },
        tower,
      ]),
      stage("reef", "Outer reef", "review", [
        say("bridge", "pilot", "Keep watch.", { voice: "recorded", ...tr("Haz guardia.", "review") }),
        say("scratch", "", "Go now."),
      ]),
    ],
  }
  return { current, prior }
}

// Fixture values represent Rust's wire format. Both drafts have 5 speeches and 11
// words. Identical text on two independent IDs still represents two different cues.
function credit(id, group, priorGroup, words, targetWords, speechMs, flags) {
  return {
    id,
    group,
    priorGroup,
    words,
    targetWords,
    speechMs,
    estimated: false,
    edited: false,
    recast: false,
    moved: false,
    ...flags,
  }
}

function counts(values) {
  return {
    lines: 0,
    words: 0,
    targetWords: 0,
    speechMs: 0,
    estimated: 0,
    draft: 0,
    review: 0,
    final: 0,
    missing: 0,
    pending: 0,
    recorded: 0,
    pickup: 0,
    beforeLines: 0,
    beforeWords: 0,
    added: 0,
    removed: 0,
    edited: 0,
    recast: 0,
    moved: 0,
    entered: 0,
    left: 0,
    ...values,
  }
}

const report = {
  revision: 6,
  baseline: 3,
  groupBy: "speaker",
  locale,
  includeOmitted: false,
  scoped: false,
  lines: [
    credit("storm", 0, 1, 3, 2, 1600, { edited: true, recast: true, moved: true }),
    credit("signal", 0, 0, 1, 1, 1000, { estimated: true }),
    credit("tower", 1, 1, 3, 0, 2000),
    credit("bridge", 1, 1, 2, 2, 1350, { edited: true, estimated: true }),
    credit("scratch", 2, undefined, 2, 0, 850, { estimated: true }),
    credit("lost", undefined, 3, 2, 0, 1100, { estimated: true }),
  ],
  groups: [
    {
      key: "keeper",
      label: "Asha",
      counts: counts({
        lines: 2,
        words: 4,
        targetWords: 3,
        speechMs: 2600,
        estimated: 1,
        draft: 1,
        final: 1,
        pending: 1,
        pickup: 1,
        beforeLines: 1,
        beforeWords: 1,
        edited: 1,
        recast: 1,
        moved: 1,
        entered: 1,
      }),
    },
    {
      key: "pilot",
      label: "Jun",
      counts: counts({
        lines: 2,
        words: 5,
        targetWords: 2,
        speechMs: 3350,
        estimated: 1,
        review: 1,
        missing: 1,
        recorded: 2,
        beforeLines: 3,
        beforeWords: 8,
        edited: 1,
        left: 1,
      }),
    },
    {
      key: "",
      label: "",
      counts: counts({ lines: 1, words: 2, speechMs: 850, estimated: 1, missing: 1, pending: 1, added: 1 }),
    },
    { key: "guide", label: "Ferryman", counts: counts({ beforeLines: 1, beforeWords: 2, removed: 1 }) },
  ],
  totals: counts({
    lines: 5,
    words: 11,
    targetWords: 5,
    speechMs: 6800,
    estimated: 3,
    draft: 1,
    review: 1,
    final: 1,
    missing: 2,
    pending: 2,
    recorded: 2,
    pickup: 1,
    beforeLines: 5,
    beforeWords: 11,
    added: 1,
    removed: 1,
    edited: 2,
    recast: 1,
    moved: 1,
    entered: 1,
    left: 1,
  }),
}

function compare(data = report) {
  const { prior, current } = drafts()
  return pairRows(data, rowIndex(current), rowIndex(prior))
}

const ids = (rows) => rows.map((r) => r.line.id)

test("pairing follows reported order, stable paragraph IDs and each version's own speakers", () => {
  const { prior, current } = drafts()
  const index = rowIndex(current)
  assert.equal(index.has("pause"), false)
  const rows = pairRows(report, index, rowIndex(prior))
  assert.deepEqual(ids(rows), ["storm", "signal", "tower", "bridge", "scratch", "lost"])
  const [storm, signal, , , added, cut] = rows
  assert.equal(storm.prior.scene.id, "reef")
  assert.equal(storm.current.scene.id, "beach")
  assert.equal(storm.prior.speaker.name, "Jun")
  assert.equal(storm.current.speaker.name, "Asha")
  assert.equal(signal.prior.speaker.name, "Ash")
  assert.deepEqual(tags(signal, null), [])
  assert.equal(added.current.speaker, undefined)
  assert.equal(added.current.block.text, cut.prior.block.text)
  assert.equal(added.prior, undefined)
  assert.equal(cut.current, undefined)
  assert.deepEqual(tags(added, null), ["added"])
  assert.deepEqual(tags(cut, null), ["removed"])
})

test("a transfer belongs to the old group's exits and new group's arrivals, with overlapping reasons", () => {
  const rows = compare()
  const [storm] = rows
  const match = (group, metric) => ids(matchingLines(rows, group, metric, locale, ""))
  assert.deepEqual(match(1, "left"), ["storm"])
  assert.deepEqual(match(0, "entered"), ["storm"])
  assert.deepEqual(match(1, "removed"), [])
  assert.deepEqual(match(0, "added"), [])
  assert.deepEqual(match(3, "removed"), ["lost"])
  assert.deepEqual(match(2, "added"), ["scratch"])
  assert.deepEqual(match(1, "beforeLines"), ["storm", "tower", "bridge"])
  assert.deepEqual(match(0, "beforeLines"), ["signal"])
  assert.deepEqual(match(1, "edited"), ["bridge"])
  assert.deepEqual(match(0, "recast"), ["storm"])
  assert.deepEqual(match(0, "moved"), ["storm"])
  assert.deepEqual(new Set(tags(storm, null)), new Set(["entered", "left", "edited", "recast", "moved"]))
  assert.equal(tags(storm, 0).includes("left"), false)
  assert.equal(tags(storm, 1).includes("entered"), false)
})

test("a change of assignee alone moves work without recasting, and a new actor can keep the same role", () => {
  const { prior, current } = drafts()
  const first = rowIndex(prior),
    last = rowIndex(current)
  const [transfer] = pairRows(
    { groupBy: "assignee", lines: [credit("signal", 1, 0, 1, 1, 1000)] },
    last,
    first,
  )
  assert.deepEqual(tags(transfer, 1), ["entered"])
  assert.deepEqual(tags(transfer, 0), ["left"])
  assert.equal(matchesMetric(transfer, "recast", null, locale), false)
  const revised = {
    ...current,
    characters: current.characters.map((c) => (c.id === "keeper" ? role(c.id, c.name, "Kit Lake") : c)),
  }
  const [recast] = pairRows(
    { groupBy: "speaker", lines: [credit("signal", 0, 0, 1, 1, 1000, { recast: true })] },
    rowIndex(revised),
    first,
  )
  assert.equal(recast.current.speaker.profile.actor, "Kit Lake")
  assert.deepEqual(tags(recast, 0), ["recast"])
  assert.equal(matchesMetric(recast, "entered", 0, locale), false)
})

test("a scoped comparison drops out-of-scope sides even when the IDs still resolve in both drafts", () => {
  const { prior, current } = drafts()
  prior.scenes[0].blocks[0] = say("signal", "keeper", " \t ")
  current.scenes[1].omitted = true
  const lines = [credit("signal", 0, undefined, 1, 1, 1000), credit("bridge", undefined, 1, 2, 1, 1350)]
  const rows = pairRows({ ...report, scoped: true, lines }, rowIndex(current), rowIndex(prior))
  assert.deepEqual(ids(rows), ["signal", "bridge"])
  assert.equal(rows[0].prior, undefined)
  assert.equal(rows[1].current, undefined)
  assert.deepEqual(ids(matchingLines(rows, null, "lines", locale, "")), ["signal"])
  assert.deepEqual(ids(matchingLines(rows, null, "beforeLines", locale, "")), ["bridge"])
  assert.deepEqual(ids(matchingLines(rows, null, "both", locale, "Haz guardia")), [])
  assert.deepEqual(ids(matchingLines(rows, null, "removed", locale, "Vigila")), ["bridge"])
  assert.deepEqual(pairRows({ lines: [] }, rowIndex(current)), [])
})

test("missing and partial translations change approval counts while recording states belong to the source", () => {
  const rows = compare()
  const match = (metric, lang = locale) => ids(matchingLines(rows, null, metric, lang, ""))
  assert.deepEqual(match("missing"), ["tower", "scratch"])
  assert.deepEqual(match("translated"), ["storm", "signal", "bridge"])
  assert.deepEqual(match("notFinal"), ["signal", "tower", "bridge", "scratch"])
  assert.deepEqual(match("notFinal", ""), ["signal", "bridge", "scratch"])
  assert.deepEqual(match("final", ""), ["storm", "tower"])
  assert.deepEqual(match("review", ""), ["bridge", "scratch"])
  assert.deepEqual(match("draft", ""), ["signal"])
  assert.deepEqual(match("review"), ["bridge"])
  assert.deepEqual(match("estimated"), ["signal", "bridge", "scratch"])
  assert.deepEqual(match("remaining"), ["storm", "signal", "scratch"])
  assert.deepEqual(match("pickup"), ["storm"])
  assert.deepEqual(match("recorded"), ["tower", "bridge"])
  for (const key of ["remaining", "pickup", "recorded", "pending"])
    assert.deepEqual(match(key), match(key, ""))
})

test("control-only translations count as missing, matching the engine's blank test", () => {
  const { current } = drafts()
  current.scenes[0].blocks[3] = say("tower", "pilot", "I see two.", tr(" \u0085\t", "final"))
  const rows = pairRows({ lines: [credit("tower", 0, undefined, 3, 0, 2000)] }, rowIndex(current))
  assert.equal(workloadText(rows[0].current, locale), "")
  assert.equal(workloadStatus(rows[0].current, locale), "missing")
  assert.equal(matchesMetric(rows[0], "missing", 0, locale), true)
  assert.equal(matchesMetric(rows[0], "translated", 0, locale), false)
  assert.equal(matchesMetric(rows[0], "final", null, locale), false)
})

test("translated punctuation and non-Latin wording remain available even when a target has zero words", () => {
  const { current } = drafts()
  const block = current.scenes[0].blocks[3]
  const words = "  船を見つけた。\n戻ろう。"
  block.meta.translations = { ja: { text: words, status: "review" }, fr: { text: "…", status: "final" } }
  const [row] = pairRows({ lines: [credit("tower", 0, undefined, 3, 0, 2000)] }, rowIndex(current))
  assert.equal(workloadText(row.current, "JA"), words)
  assert.equal(workloadStatus(row.current, "ja"), "review")
  assert.equal(workloadStatus(row.current, "fr"), "final")
  assert.equal(matchesMetric(row, inspectMetric("targetWords"), null, "fr"), true)
  assert.equal(workloadStatus(row.current, "de"), "missing")
})

test("the detail search checks both snapshots in the selected language without broadening the metric", () => {
  const rows = compare()
  const find = (text, metric = "both", lang = locale) => ids(matchingLines(rows, null, metric, lang, text))
  assert.deepEqual(find("  STORM  "), ["storm"])
  assert.deepEqual(find("EsPeRa"), ["storm"])
  assert.deepEqual(find("EsPeRa", "both", "fr"), [])
  assert.deepEqual(find("faroles"), ["signal"])
  assert.deepEqual(find("03b"), ["storm", "bridge", "lost"])
  assert.deepEqual(find("landfall", "pickup"), ["storm"])
  assert.deepEqual(find("cy ames"), ["lost"])
  assert.deepEqual(find("Ferryman", "lines"), [])
  assert.deepEqual(find("go now"), ["scratch", "lost"])
  assert.deepEqual(find("go now", "added"), ["scratch"])
})

test("zero net words and lines can conceal cuts, new lines and recording changes", () => {
  const rows = compare()
  assert.equal(value(report.totals, "delta"), 0)
  assert.equal(value(report.totals, "wordDelta"), 0)
  assert.equal(value(report.totals, "remaining"), 3)
  assert.equal(value(report.totals, "notFinal"), 4)
  assert.equal(value(report.groups[0].counts, "wordDelta"), 3)
  assert.equal(value(report.groups[1].counts, "delta"), -1)
  assert.equal(value(report.groups[3].counts, "wordDelta"), -2)
  assert.deepEqual(ids(matchingLines(rows, null, inspectMetric("delta"), locale, "")), [
    "storm",
    "signal",
    "tower",
    "bridge",
    "scratch",
    "lost",
  ])
  assert.deepEqual(ids(matchingLines(rows, 1, inspectMetric("wordDelta"), locale, "")), [
    "storm",
    "tower",
    "bridge",
  ])
  assert.deepEqual(ids(matchingLines(rows, null, "edited", locale, "")), ["storm", "bridge"])
})

test("every numeric group total reconciles with the report and the rows exposed by its drill", () => {
  const rows = compare()
  const previousWords = { storm: 3, signal: 1, tower: 3, bridge: 2, lost: 2 }
  for (const column of Object.keys(columns)) {
    const sum = report.groups.reduce((n, g) => n + value(g.counts, column), 0)
    assert.equal(sum, value(report.totals, column), column)
    for (const group of [null, 0, 1, 2, 3]) {
      const counts = group === null ? report.totals : report.groups[group].counts
      const matches = matchingLines(rows, group, inspectMetric(column), locale, "")
      const context = column + " in group " + String(group)
      assert.equal(new Set(ids(matches)).size, matches.length, context)
      if (column === "delta" || column === "wordDelta") {
        const net = matches.reduce((n, { current, prior, line }) => {
          const now = current && (group === null || line.group === group)
          const then = prior && (group === null || line.priorGroup === group)
          return (
            n +
            (now ? (column === "delta" ? 1 : line.words) : 0) -
            (then ? (column === "delta" ? 1 : previousWords[line.id]) : 0)
          )
        }, 0)
        assert.equal(net, value(counts, column), context)
      } else if (column === "beforeWords") {
        assert.equal(
          matches.reduce((n, row) => n + previousWords[row.line.id], 0),
          counts.beforeWords,
          context,
        )
      } else if (["speechMs", "words", "targetWords"].includes(column)) {
        assert.equal(
          matches.reduce((n, row) => n + row.line[column], 0),
          value(counts, column),
          context,
        )
      } else assert.equal(matches.length, value(counts, column), context)
    }
  }
})

test("sorting keeps group indexes stable for drill-down, including tied values and numeric labels", () => {
  const groups = report.groups.map((g, index) => ({
    ...g,
    index,
    name: ["Chapter 10", "Chapter 2", "Unassigned", "Épilogue"][index],
  }))
  const sort = (column, direction, term = "") =>
    visibleGroups(groups, term, { column, direction }, "en").map((g) => g.index)
  assert.deepEqual(sort("group", "ascending", "chapter"), [1, 0])
  assert.deepEqual(sort("lines", "descending"), [0, 1, 2, 3])
  assert.deepEqual(sort("delta", "ascending"), [1, 3, 0, 2])
  assert.deepEqual(sort("remaining", "descending", " KeEpEr "), [0])
  assert.deepEqual(sort("group", "ascending", "ÉPI"), [3])
  assert.deepEqual(sort("lines", "ascending", "No role"), [])
  assert.deepEqual(
    groups.map((g) => g.index),
    [0, 1, 2, 3],
  )
})

test("view columns distinguish source-only, localized and comparative reports", () => {
  const source = viewColumns("overview", "", false)
  assert.ok(source.includes("words") && source.includes("speechMs"))
  for (const key of ["delta", "missing", "targetWords"]) assert.ok(!source.includes(key))
  const localized = viewColumns("overview", locale, true)
  for (const key of ["delta", "missing", "targetWords"]) assert.ok(localized.includes(key))
  assert.ok(!viewColumns("progress", "", true).includes("missing"))
  assert.ok(viewColumns("progress", locale, false).includes("missing"))
  for (const key of [...changes, "delta", "wordDelta", "beforeLines"])
    assert.ok(viewColumns("changes", "", true).includes(key))
})
