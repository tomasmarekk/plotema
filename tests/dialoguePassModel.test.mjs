import assert from "node:assert/strict"
import test from "node:test"
import {
  editIssue,
  editLine,
  excerpt,
  passLines,
  passRequest,
  passText,
  segments,
  visibleLines,
} from "../src/dialoguePassModel.ts"
import { initialRange, presenceScope } from "../src/presenceModel.ts"

const project = {
  title: "Night train",
  revision: 12,
  characters: [
    { id: "lead", name: "Noémie", profile: { actor: "Performer credit" } },
    { id: "peer", name: "Éli" },
    { id: "guide", name: "Inés" },
  ],
  scenes: [
    {
      id: "gate",
      title: "Entrée",
      notes: "Scene notes",
      blocks: [
        { id: "walk", kind: "action", speaker: "lead", text: "Waits." },
        { id: "ticket", kind: "dialogue", speaker: "lead", text: "My ticket.", meta: { listener: "peer" } },
        { id: "blank", kind: "dialogue", speaker: "lead", text: " \u00a0\n\t" },
        { id: "unassigned", kind: "dialogue", speaker: "", text: "Wait!" },
        { id: "silent", kind: "parenthetical", speaker: "lead", text: "quietly" },
        { id: "wave", kind: "dialogue", speaker: "guide", text: "Wait!", meta: { listener: "lead" } },
      ],
    },
    {
      id: "platform",
      title: "Platform",
      blocks: [
        {
          id: "call",
          kind: "dialogue",
          speaker: "lead",
          text: "Wait at the cafe\u0301!",
          meta: { listener: "guide", direction: "After a pause", translations: { de: { text: "Warte!" } } },
        },
        { id: "answer", kind: "dialogue", speaker: "peer", text: "Wait?", meta: { listener: "guide" } },
        { id: "alone", kind: "dialogue", speaker: "lead", text: "…" },
        { id: "absent", kind: "dialogue", speaker: "unknown", text: "No role." },
      ],
    },
    {
      id: "cut",
      title: "Cut",
      blocks: [{ id: "hidden", kind: "dialogue", speaker: "lead", text: "Cut line." }],
    },
  ],
}
const cast = new Map(project.characters.map((c) => [c.id, c]))
const scope = presenceScope(
  project,
  {
    visits: ["platform", "gate", "cut", "platform", "platform"],
    scenes: project.scenes.map(({ id }) => ({
      sceneId: id,
      omitted: id === "cut",
      cast: [],
      unassigned: 0,
    })),
  },
  initialRange,
  [],
)
const lines = (compare = "", listener = "") => passLines(scope, cast, "lead", compare, listener)
const ids = (rows) => rows.map((r) => r.block.id)

test("repeated visits retain one editor per source line in first-visit order", () => {
  const { mine, all } = lines()
  assert.deepEqual(ids(all), ["call", "answer", "alone", "ticket", "wave"])
  assert.deepEqual(
    mine.map(({ block, position, index, visits }) => [block.id, position, index, visits]),
    [
      ["call", 1, 0, 3],
      ["alone", 1, 2, 3],
      ["ticket", 0, 1, 1],
    ],
  )
  assert.deepEqual(passLines({ distinct: [] }, cast, "lead", "", ""), { mine: [], all: [] })
})

test("listener filters apply to the selected voice and the comparison cast", () => {
  assert.deepEqual(ids(lines("peer").all), ["call", "answer", "alone", "ticket"])
  assert.deepEqual(ids(lines("guide").all), ["call", "alone", "ticket", "wave"])
  const addressed = lines("peer", "guide")
  assert.deepEqual(ids(addressed.mine), ["call"])
  assert.deepEqual(ids(addressed.all), ["call", "answer"])
  assert.deepEqual(ids(lines("", "lead").all), ["wave"])
  assert.deepEqual(ids(lines("peer", "lead").all), [])
})

test("text filtering uses original dialogue, scene title, speaker or line ID within the hit scope", () => {
  const rows = lines()
  const hits = new Map(["wave", "call", "answer", "hidden"].map((id) => [id, [[0, 4]]]))
  assert.deepEqual(ids(visibleLines(rows, "  ")), ["call", "alone", "ticket"])
  assert.deepEqual(ids(visibleLines(rows, "WAIT")), ["call"])
  assert.deepEqual(ids(visibleLines(rows, " CAFÉ ")), ["call"])
  assert.deepEqual(ids(visibleLines(rows, "entree")), ["ticket"])
  assert.deepEqual(ids(visibleLines(rows, "Noemie")), ["call", "alone", "ticket"])
  assert.deepEqual(ids(visibleLines(rows, "ALONE")), ["alone"])
  assert.deepEqual(ids(visibleLines(rows, "Warte")), [])
  assert.deepEqual(ids(visibleLines(rows, "", hits)), ["call", "answer", "wave"])
  assert.deepEqual(ids(visibleLines(rows, "eli", hits)), ["answer"])
  assert.deepEqual(ids(visibleLines(rows, "platform", hits)), ["call", "answer"])
  assert.deepEqual(ids(visibleLines(rows, "wait", new Map())), [])
})

test("editing again replaces a draft and reverting to the exact source removes only that change", () => {
  const [call, , ticket] = lines().mine
  const original = call.block.text
  const first = editLine(new Map(), call, "First try.")
  const both = editLine(first, ticket, "My pass.")
  const revised = editLine(both, call, "Last try.")
  assert.equal(first.size, 1)
  assert.equal(both.get("call").text, "First try.")
  assert.equal(revised.size, 2)
  assert.equal(revised.get("call").text, "Last try.")
  assert.equal(call.block.text, original)
  const undone = editLine(revised, call, original)
  assert.deepEqual([...undone.keys()], ["ticket"])
  assert.equal(editLine(undone, ticket, ticket.block.text).size, 0)
})

test("the API and text handoff include each pending line once and omit unrelated production data", () => {
  const [call, , ticket] = lines().mine
  const drafts = editLine(editLine(new Map(), call, "Wait here.\nPlease."), ticket, "My pass.")
  assert.deepEqual(passRequest("lead", drafts), {
    characterId: "lead",
    edits: [
      { lineId: "call", text: "Wait here.\nPlease." },
      { lineId: "ticket", text: "My pass." },
    ],
  })
  assert.equal(
    passText(project, drafts),
    [
      "Night train · #12",
      "Platform · Noémie · call\n- Wait at the cafe\u0301!\n+ Wait here.\nPlease.",
      "Entrée · Noémie · ticket\n- My ticket.\n+ My pass.\n",
    ].join("\n\n"),
  )
})

test("reject blank or control-bearing edits and enforce the 1,000 distinct-line boundary", () => {
  const [call] = lines().mine
  for (const invalid of ["", "  ", "\u0085\u3000", "\t\r\n", "Wait\u0000", "Can\u0085you?"]) {
    assert.equal(editIssue(editLine(new Map(), call, invalid)), "vpInvalid")
  }
  assert.equal(editIssue(editLine(new Map(), call, "🎥\r\n\tWait.")), undefined)
  const many = new Map(
    Array.from({ length: 1_000 }, (_, i) => {
      const block = { ...call.block, id: "line" + i }
      return [block.id, { line: { ...call, block }, text: "Try again." }]
    }),
  )
  assert.equal(editIssue(many), undefined)
  assert.equal(editIssue(editLine(many, call, "Too many.")), "vpLimit")
})

test("UTF-16 spans from normalized words paint their union without duplicating text", () => {
  const text = "🎥 E\u0301, é É!"
  const ranges = [
    [3, 8],
    [7, 10],
  ]
  assert.deepEqual(segments(text, ranges), [
    { text: "🎥 ", mark: false },
    { text: "E\u0301, é É", mark: true },
    { text: "!", mark: false },
  ])
  assert.deepEqual(
    segments("風雪、風雪", [
      [0, 1],
      [1, 2],
      [3, 5],
    ]),
    [
      { text: "風雪", mark: true },
      { text: "、", mark: false },
      { text: "風雪", mark: true },
    ],
  )
  assert.deepEqual(excerpt(text, ranges), { leading: false, trailing: false, parts: segments(text, ranges) })
})

test("excerpts expand clipping boundaries around surrogate pairs and clip long matches", () => {
  assert.deepEqual(excerpt("p🎥abVALUE🌊z", [[5, 10]], 9), {
    leading: true,
    trailing: true,
    parts: [
      { text: "🎥ab", mark: false },
      { text: "VALUE", mark: true },
      { text: "🌊", mark: false },
    ],
  })
  const piece = excerpt(
    "prefix abcdefghijkl end",
    [
      [7, 19],
      [20, 23],
    ],
    9,
  )
  assert.deepEqual(piece.parts, [
    { text: "ix ", mark: false },
    { text: "abcdef", mark: true },
  ])
  assert.deepEqual(excerpt("Waiting", [], 4), {
    leading: false,
    trailing: true,
    parts: [{ text: "Wait", mark: false }],
  })
})
