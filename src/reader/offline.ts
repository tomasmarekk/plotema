// The story is always data. The hash in the policy authorizes only the
// fixed reader script, never a title, translation or other project string.
export const labels = [
  "back",
  "rtRestart",
  "ending",
  "rtNoMore",
  "continue",
  "language",
  "theme",
  "light",
  "dark",
  "objJournal",
  "objActive",
  "objCompleted",
  "objFailed",
  "revision",
  "revSource",
  "choices",
  "rdFeedback",
  "rdHint",
  "rdQuestion",
  "rdProblem",
  "rdHighlight",
  "rdCapacity",
  "rdReplace",
  "rdRemove",
  "rdVisit",
  "noteAdd",
  "noteBody",
  "scene",
  "line",
  "objChoice",
  "cancel",
  "delete",
  "edit",
  "save",
  "rdSave",
  "rdLoad",
  "rdInvalid",
  "rdWrong",
  "rdHelp",
  "rdSize",
  "rdLimit",
  "source",
  "close",
  "settings",
  "rtTrace",
] as const
export type Words = Record<(typeof labels)[number], string>
export type Payload = { story: string; sha256: string; language: string; words: Words }
export type Bundle = { script: string; hash: string; style: string; wasm: string; source: string }

export function makeReader(bundle: Bundle, data: Payload) {
  const { script, hash, style, wasm, source } = bundle
  const json = JSON.stringify(data).replaceAll("<", "\\u003c")
  return `<!doctype html>
<html class="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; font-src data:; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>Plotema</title>
<style>${style}</style>
</head>
<body>
<main id="reader"><p id="loading">Plotema · JavaScript + WebAssembly</p></main>
<script id="story" type="application/json">${json}</script>
<script id="wasm" type="application/octet-stream">${wasm}</script>
<script id="source" type="application/octet-stream">${source}</script>
<script>${script}</script>
</body>
</html>`
}

export const reactions = {
  comment: "noteBody",
  question: "rdQuestion",
  problem: "rdProblem",
  highlight: "rdHighlight",
} as const
export type Reaction = keyof typeof reactions
export type Anchor = { kind: "scene" | "line" | "choice"; target: string }
export type Annotation = Anchor & { tag: Reaction; body: string }
export type Context = { sceneId: string; title: string; excerpt: string; fallback: boolean }
type Visit = { path: string[]; locale: string }
export type Note = Visit & Annotation
export type Route = Visit & { sha256: string } & (
    { format: "plotema-playtest-1"; notes?: never } | { format: "plotema-playtest-2"; notes: Note[] }
  )
const validId = (id: unknown) => typeof id === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(id)
function validVisit(value: Visit, locales: string[]) {
  return (
    Array.isArray(value.path) &&
    value.path.length <= 100000 &&
    value.path.every(validId) &&
    typeof value.locale === "string" &&
    (!value.locale || locales.includes(value.locale))
  )
}
function validNotes(notes: Note[], locales: string[]) {
  if (!Array.isArray(notes) || !notes.length || notes.length > 128) return false
  let steps = 0
  for (const n of notes) {
    if (
      !n ||
      Object.keys(n).length !== 6 ||
      !validVisit(n, locales) ||
      !validId(n.target) ||
      !["scene", "line", "choice"].includes(n.kind) ||
      typeof n.tag !== "string" ||
      !Object.hasOwn(reactions, n.tag) ||
      typeof n.body !== "string" ||
      !n.body.trim() ||
      n.body.length > 4000 ||
      Array.from(n.body).length > 2000 ||
      /[\uD800-\uDFFF]/u.test(n.body)
    )
      return false
    steps += n.path.length
    if (steps > 100000) return false
  }
  return new TextEncoder().encode(JSON.stringify(notes)).length <= 2 * 1024 * 1024
}
export async function readRoute(file: File, sha256: string, locales: string[]): Promise<Route> {
  if (file.size > 16 * 1024 * 1024) throw Error("invalid")
  const data = JSON.parse(await file.text())
  if (
    !data ||
    typeof data.sha256 !== "string" ||
    !validVisit(data, locales) ||
    (data.format === "plotema-playtest-1"
      ? Object.keys(data).length !== 4
      : data.format !== "plotema-playtest-2" ||
        Object.keys(data).length !== 5 ||
        !validNotes(data.notes, locales))
  )
    throw Error("invalid")
  if (data.sha256 !== sha256) throw Error("mismatch")
  return data
}
