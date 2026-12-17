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

export type Route = { format: "plotema-playtest-1"; sha256: string; path: string[]; locale: string }
export async function readRoute(file: File, sha256: string, locales: string[]): Promise<Route> {
  if (file.size > 16 * 1024 * 1024) throw Error("invalid")
  const data = JSON.parse(await file.text())
  if (
    !data ||
    data.format !== "plotema-playtest-1" ||
    typeof data.sha256 !== "string" ||
    Object.keys(data).length !== 4 ||
    !Array.isArray(data.path) ||
    data.path.length > 100000 ||
    !data.path.every((id: unknown) => typeof id === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(id)) ||
    typeof data.locale !== "string"
  )
    throw Error("invalid")
  if (data.sha256 !== sha256) throw Error("mismatch")
  if (data.locale !== "" && !locales.includes(data.locale)) throw Error("invalid")
  return data
}
