import assert from "node:assert/strict"
import test from "node:test"
import catalog from "../src/messages.json" with { type: "json" }
import { composePlans, planHtml } from "../src/planSheets.ts"

const t = (key) => {
  const label = catalog.ui[key]?.en
  assert.ok(label, "Unknown label " + key)
  return label
}

// Keep pagination reproducible in Node without a canvas or installed fonts.
const measure = (value, size, bold) =>
  Array.from(value).reduce((w, c) => w + (c.codePointAt(0) > 0x2e80 ? 1 : 0.53), 0) * size * (bold ? 1.06 : 1)

const compose = (source, paper = "a4", grid = true) => composePlans(source, paper, grid, t, measure)
const point = (x, y) => ({ x, y })
const spot = (key, label) => ({ key, label, kind: "spot", points: [point(0.5, 0.5)], color: "#49875b" })
const imageUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const artwork = {
  kind: "asset",
  hash: "c41fe9ad".repeat(8),
  mime: "image/png",
  bytes: Buffer.from(imageUrl.split(",")[1], "base64").length,
}

function source(floors, choices = []) {
  const marks = floors.flatMap((f) => f.marks)
  const scenes = floors.flatMap((f) => f.scenes)
  return {
    request: {
      id: "internal-serial",
      revision: 64,
      locationId: "internal-site",
      floorIds: floors.map((f, i) => (f.name ? "internal-floor-" + i : "")),
      sceneIds: scenes.map((s) => "internal-scene-" + s.key),
      markIds: marks.map((m) => "internal-position-" + m.key + ".png"),
      artwork: floors.some((f) => f.artwork),
      links: marks.some((m) => m.link),
      choices: choices.length > 0,
      notes: marks.some((m) => m.notes !== undefined),
    },
    packet: { revision: 64, location: "Lock & Quay", floors, choices },
    images: floors.map((f) => (f.artwork ? { url: imageUrl, width: 1, height: 1 } : undefined)),
  }
}

function rehearsal() {
  return source(
    [
      {
        name: "",
        artwork,
        scenes: [
          { key: 1, number: "#07B", title: "A bell rings", pin: point(0, 0) },
          { key: 2, number: "12", title: "An arrival", pin: point(1, 1) },
        ],
        marks: [
          {
            ...spot(3, "West <gate>"),
            notes: "Set the latch & leave.",
            link: { kind: "character", name: "Lee & Yao" },
          },
          {
            key: 4,
            kind: "path",
            label: "Crossing",
            points: [point(0.25, 0.5), point(0.5, 0.9), point(0.75, 0.5)],
            color: "#ecad43",
            notes: "",
          },
          {
            key: 5,
            kind: "zone",
            label: "Public quay",
            points: [point(0.1, 0.7), point(0.8, 0.7), point(0.2, 0.9)],
            color: "#5e99a7",
            notes: "",
          },
        ],
      },
      { name: "Upper gallery", scenes: [{ key: 6, number: "18", title: "A distant reply" }], marks: [] },
    ],
    [
      { from: 1, to: 2, conditional: true },
      { from: 2, to: 6, conditional: false },
    ],
  )
}

const textRuns = (svg) => Array.from(svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g), (m) => m[1])
const words = (pages) => pages.flatMap((p) => textRuns(p.svg)).join(" ")

function assertOffline(html) {
  assert.doesNotMatch(html, /<(?:script|iframe|object|embed|link|form)\b/i)
  assert.doesNotMatch(html, /\b(?:src|href)=(?!["']data:image\/(?:png|jpeg);base64,)|@import\b/i)
  assert.doesNotMatch(html, /internal-|\.png\b|data:application\//i)
  assert.ok(!html.includes(artwork.hash), "A source asset hash leaked into the packet")
}

test("the complete packet preserves floor order and only embeds the prepared raster on its own floor", () => {
  const input = rehearsal()
  const before = structuredClone(input)
  const pages = compose(input)
  assert.deepEqual(input, before)
  assert.deepEqual(compose(input), pages)
  assert.deepEqual(
    pages.map((p) => [p.floor, p.name, p.continuation]),
    [
      [0, t("atMain"), false],
      [1, "Upper gallery", false],
    ],
  )
  const [main, gallery] = pages
  assert.ok(main.svg.includes(imageUrl))
  assert.doesNotMatch(gallery.svg, /<image\b/)
  assert.match(main.svg, /<polygon\b/)
  assert.match(main.svg, /<polyline\b/)
  for (const page of pages) {
    assert.ok(page.width > page.height)
    assert.match(page.svg, /<svg\b/)
    assert.match(page.svg, /<\/svg>$/)
    assert.match(page.svg, /Lock &amp; Quay/)
    assertOffline(page.svg)
  }
  const captions = words(pages)
  for (const label of [
    "#07B",
    "A bell rings",
    "An arrival",
    "West &lt;gate&gt;",
    "Set the latch &amp; leave.",
    "Lee &amp; Yao",
    "Crossing",
    "Public quay",
    "A distant reply",
  ]) {
    assert.ok(captions.includes(label), "Missing " + label)
  }
})

test("the export rejects external and unsupported artwork even when the expected raster metadata is present", () => {
  for (const url of [
    "https://example.invalid/plot.png",
    "file:///local/plan.png",
    "blob:temporary",
    "data:text/plain;base64,UGxhbg==",
    "data:image/svg+xml;base64,PHN2Zy8+",
    "data:image/png;base64,",
    "data:image/jpeg;base64,AA==#fragment",
  ]) {
    const input = rehearsal()
    input.images[0].url = url
    assert.throws(() => compose(input), { code: "lpImage" })
  }
})

test("the scene key identifies gated and cross-floor connections, unplaced scenes and real grid positions", () => {
  const [main, gallery] = compose(rehearsal())
  const labels = textRuns(main.svg)
  assert.ok(labels.includes("→ 2*"))
  assert.ok(labels.includes("→ 6"))
  assert.ok(labels.includes(t("lpCondition")))
  assert.ok(labels.some((label) => label.includes("#07B") && label.includes("A1")))
  assert.ok(labels.some((label) => label.includes("12") && label.includes("H6")))
  assert.ok(labels.some((label) => label.includes(t("atSpot")) && label.includes("E4")))
  assert.ok(labels.some((label) => label.includes(t("atPath")) && label.includes("C4")))
  assert.ok(labels.some((label) => label.includes(t("atZone")) && label.includes("D5")))
  assert.match(main.svg, /stroke-dasharray="5 5"/)
  assert.ok(textRuns(gallery.svg).some((label) => label.includes("18") && label.includes(t("relUnplaced"))))
  assert.ok(!textRuns(gallery.svg).includes(t("lpCondition")))
  const plain = compose(rehearsal(), "a4", false)
  assert.doesNotMatch(words(plain), /\b(?:A1|H6|E4|C4|D5)\b/)
  assert.match(words(plain), /→ 2\*/)
  assert.match(words(plain), /#07B/)
})

test("reduced disclosure packets contain only selected names and have no dependency on a previous export", () => {
  const full = rehearsal()
  const allowed = full.packet.floors[0]
  const { kind, points, color, label } = allowed.marks[0]
  const input = source([
    { name: "", scenes: [allowed.scenes[0]], marks: [{ kind, key: 2, points, color, label }] },
  ])
  const preview = compose(full)
  assert.match(words(preview), /Lee &amp; Yao/)
  const limited = compose(input)
  const file = planHtml(limited, "a4", "Front entrance", "en")
  assertOffline(file)
  assert.match(file, /West &lt;gate&gt;/)
  assert.match(file, /A bell rings/)
  assert.doesNotMatch(
    file,
    /<image\b|data:image\/|Lee|latch|Upper gallery|An arrival|A distant reply|Crossing|→/,
  )
  assert.ok(!file.includes(t("lpCondition")))
  assert.deepEqual(compose(full), preview)
})

test("a standalone landscape document embeds the preview sheets in order and escapes arbitrary labels", () => {
  const input = rehearsal()
  const location = `Rail <&> "One" 'Two'`
  input.packet.location = location
  input.packet.floors[1].name = "East & West"
  input.packet.floors[1].scenes[0].title = "Break </text> by <dawn>"
  for (const paper of ["a4", "letter"]) {
    const pages = compose(input, paper)
    const file = planHtml(pages, paper, "Plan </title> & <script>", "pt-BR")
    assertOffline(file)
    assert.match(file, /<html lang="pt-BR">/)
    assert.match(file, /<title>Plan &lt;\/title&gt; &amp; &lt;script&gt;<\/title>/)
    assert.match(file, /Rail &lt;&amp;&gt; &quot;One&quot; &apos;Two&apos;/)
    assert.match(file, /East &amp; West/)
    assert.match(file, /Break &lt;\/text&gt; by &lt;dawn&gt;/)
    assert.match(file, /http-equiv="Content-Security-Policy"/i)
    assert.match(file, /default-src 'none'/)
    assert.match(file, /img-src data:/)
    assert.match(file, /base-uri 'none'/)
    assert.match(file, /form-action 'none'/)
    assert.match(file, new RegExp("@page\\s*\\{[^}]*size:\\s*" + paper + "\\s+landscape", "i"))
    assert.match(file, /break-before:\s*page/)
    assert.deepEqual(
      Array.from(file.matchAll(/<article>([\s\S]*?)<\/article>/g), (m) => m[1]),
      pages.map((p) => p.svg),
    )
    for (const [i, page] of pages.entries()) {
      const ratio = paper === "a4" ? 297 / 210 : 11 / 8.5
      assert.ok(Math.abs(page.width / page.height - ratio) < 0.002)
      const labels = textRuns(page.svg)
      assert.ok(labels.includes(t("revision") + " 64"))
      assert.ok(labels.includes(t("lpScale")))
      assert.ok(labels.includes(t("spPage") + " " + (i + 1) + " / 2"))
    }
  }
})

test("a long location name leaves the floor identifiable on the printed page, independent of SVG metadata", () => {
  const input = rehearsal()
  input.packet.location = "Western docks and the cathedral square behind the old city interchange "
    .repeat(3)
    .trim()
  const pages = compose(input)
  assert.ok(words([pages[0]]).includes(t("atMain")))
  assert.ok(words([pages[1]]).includes("Upper gallery"))
})

test("a long label and notes continue without losing the last word or breaking a grapheme", () => {
  const unit = "e\u0301"
  const label = unit.repeat(80) + " Lantern"
  const notes = "台本".repeat(90) + "\r\n" + "Exit by the rail. ".repeat(160) + "\nFinal bell"
  assert.ok(Buffer.byteLength(label) <= 256 && Buffer.byteLength(notes) <= 4096)
  const input = source([
    { name: "Dock", artwork, scenes: [], marks: [{ ...spot(1, label), notes }] },
    { name: "Cellar", scenes: [], marks: [] },
  ])
  for (const paper of ["a4", "letter"]) {
    const pages = compose(input, paper)
    const main = pages.filter((p) => p.floor === 0)
    assert.ok(main.length >= 2)
    assert.equal(main[0].continuation, false)
    assert.ok(main.slice(1).every((p) => p.continuation && !p.svg.includes(imageUrl)))
    assert.ok(textRuns(main.at(-1).svg).includes("Final bell"))
    assert.ok(textRuns(main.at(-1).svg).includes("1"))
    assert.ok(words(main.slice(1)).includes(t("lpMore")))
    const labels = main.flatMap((p) => textRuns(p.svg))
    assert.ok(
      labels.every((v) => !v.startsWith("\u0301")),
      "An accent was separated from its base character",
    )
    assert.ok(labels.join("").includes(unit.repeat(80)))
    assert.ok(labels.join("").includes("台本".repeat(90)))
    assert.equal(
      (
        labels
          .join("")
          .replace(/\s/g, "")
          .match(/Exitbytherail\./g) ?? []
      ).length,
      160,
    )
    assert.equal(pages.at(-1).floor, 1)
    assert.equal(pages.at(-1).continuation, false)
    assert.ok(textRuns(pages.at(-1).svg).includes(t("lpBlank")))
  }
})

test("all 250 coincident annotations receive one full key entry and keep their original grid reference", () => {
  const marks = Array.from({ length: 250 }, (_, i) =>
    spot(i + 1, "Call sign " + String(i + 1).padStart(3, "0")),
  )
  const input = source([{ name: "Orchestra", scenes: [], marks }])
  const pages = compose(input)
  assert.ok(pages.length > 2)
  assert.ok(pages.slice(1).every((p) => p.continuation && p.floor === 0))
  const labels = pages.flatMap((p) => textRuns(p.svg))
  assert.deepEqual(
    labels.filter((label) => label.startsWith("Call sign ")),
    marks.map((m) => m.label),
  )
  assert.equal(labels.filter((label) => label.includes(t("atSpot")) && label.endsWith("E4")).length, 250)
  assert.ok(words([pages.at(-1)]).includes("Call sign 250"))
  for (const p of pages) {
    for (const [, attributes] of p.svg.matchAll(/<text\b([^>]*)>/g)) {
      const attr = (name) => Number(attributes.match(new RegExp("\\b" + name + '="([^"]*)"'))?.[1])
      const x = attr("x"),
        y = attr("y")
      assert.ok(x >= 0 && x <= p.width && y > 0 && y < p.height)
      if (attributes.includes('textLength="')) assert.ok(x + attr("textLength") <= p.width)
    }
  }
})

test("excessive continuation pages stop with a size warning instead of producing a partial packet", () => {
  const marks = Array.from({ length: 16 }, (_, i) => ({
    ...spot(i + 1, "Scene " + i),
    notes: "\n".repeat(4000) + "Hold",
  }))
  assert.throws(() => compose(source([{ name: "Loft", scenes: [], marks }])), { code: "lpBig" })
})
