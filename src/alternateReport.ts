import type { Translate } from "./i18n"
import type { Emphasis } from "./model"
import { byline } from "./historyModel.ts"
import {
  pages,
  compareAlternates,
  alternateEmphasis,
  lineNumber,
  type Alternate,
  type AltFilter,
  type FetchPage,
  type LineRow,
} from "./alternateModel.ts"

const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")

function wording(text: string, marks?: readonly Emphasis[]) {
  if (!marks?.length) return escape(text)
  let html = ""
  let at = 0
  for (const mark of marks) {
    html += escape(text.slice(at, mark.start))
    let part = escape(text.slice(mark.start, mark.end))
    if (mark.bold) part = "<strong>" + part + "</strong>"
    if (mark.italic) part = "<em>" + part + "</em>"
    if (mark.underline) part = "<u>" + part + "</u>"
    html += part
    at = mark.end
  }
  return html + escape(text.slice(at))
}

export function includesAlternate(a: Alternate, filter: AltFilter) {
  return filter === "altMine"
    ? a.owned
    : filter === "altTeam"
      ? a.shared
      : filter === "altPreferred"
        ? a.preferred
        : true
}

// Keep the report independent from screenplay output and from delivery builds.
// Fetch in bounded pages, checking visibility again at export time.
// Keep the same library snapshot across every batch of a scene export.
// A project-wide sheet can stream the library once in cursor order.
async function* reportPages(fetch: FetchPage, head: number, version: number, ids: string[], scoped?: boolean) {
  if (!ids.length) return
  if (ids.length === 1 || !scoped) {
    yield* pages(fetch, head, ids.length === 1 ? ids[0] : undefined, version)
    return
  }
  for (let i = 0; i < ids.length; i += 256) {
    const lineIds = ids.slice(i, i + 256)
    yield* pages((options) => fetch({ ...options, lineIds }), head, undefined, version)
  }
}

export async function comparisonSheet(
  fetchPage: FetchPage,
  options: {
    title: string
    head: number
    version: number
    rows: LineRow[]
    scoped?: boolean
    filter: AltFilter
    notes: boolean
    language: string
    t: Translate
  },
) {
  const { title, head, version, rows, filter, notes, language, t } = options
  if (rows.some((r) => r.truncated)) throw { code: "alternateConflict" }
  const ids = new Map(rows.map((r) => [r.id, r.text]))
  const grouped = new Map<string, (Alternate & { changed: boolean })[]>()
  const encoder = new TextEncoder()
  const limit = 12 * 1024 * 1024
  let bytes = 0
  for await (const page of reportPages(fetchPage, head, version, [...ids.keys()], options.scoped)) {
    for (const a of page.items) {
      if (!ids.has(a.lineId) || !includesAlternate(a, filter)) continue
      bytes += encoder.encode(a.text).length + (notes ? encoder.encode(a.note).length : 0)
      bytes += (a.emphasis?.length ?? 0) * 24
      if (bytes > limit) throw { code: "alternateLimit" }
      const group = grouped.get(a.lineId) ?? []
      group.push({ ...a, changed: a.baseText !== ids.get(a.lineId), baseText: "", note: notes ? a.note : "" })
      grouped.set(a.lineId, group)
    }
  }
  const label = (key: Parameters<Translate>[0]) => escape(t(key))
  const out: string[] = []
  function add(html: string) {
    bytes += encoder.encode(html).length
    if (bytes > limit) throw { code: "alternateLimit" }
    out.push(html)
  }
  bytes = 0
  add(`<!doctype html><html lang="${escape(language)}"><head><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
 <meta name="viewport" content="width=device-width, initial-scale=1">
 <title>${escape(title)} — ${label("altReport")}</title>
 <style>
 @page { margin: 18mm }
 body { color:#1b2233; background:white; font: 14px/1.5 system-ui,sans-serif; margin:34px auto; max-width:790px; padding:0 20px; overflow-wrap:anywhere }
 header { border-bottom:2px solid #222b3b; padding-bottom:18px }
 h1,h2,p {margin:0}
 h1 {font-size:26px; letter-spacing:-.03em}
 h2 {margin-top:24px; font-size:17px}
 h2,small,b {break-after:avoid}
 small {display:block; color:#4e5872; margin-bottom:5px}
 article {padding:12px 0; border-bottom:1px solid #d5dae5;break-inside:avoid}
 p {font:16px/1.52 ui-monospace,monospace;white-space:pre-wrap}
 aside {font-size:12px;color:#434c61;margin-top:8px;white-space:pre-wrap}
 .main {border-left:3px solid #394d89;padding-left:13px}
 @media print {body{margin:0;max-width:none;padding:0} header {break-inside:avoid}}
 </style></head><body><header><small>Plotema · ${label("altReport")} · ${label("revision")} ${head}</small><h1>${escape(title)}</h1></header>`)
  for (const line of rows) {
    const group = grouped.get(line.id)
    if (!group?.length) continue
    const info = [lineNumber(line), line.scene?.title ?? t("revMissing"), line.cue]
      .filter(Boolean)
      .join(" · ")
    add(`<section><h2 dir="auto">${escape(info)}</h2><small>${escape(line.id)}</small>`)
    if (line.scene)
      add(
        `<article class="main"><small>${label("altMain")}</small><p dir="auto">${wording(line.text || (line.kind === "choices" ? t("continue") : "—"), line.emphasis)}</p></article>`,
      )
    for (const [i, a] of group.sort(compareAlternates).entries()) {
      const meta = [
        String(i + 1).padStart(2, "0"),
        byline(a.author, t),
        a.shared ? t("altTeam") : t("altPersonal"),
        a.preferred ? t("altPreferred") : "",
        line.kind !== a.kind
          ? t("revKind")
          : line.scene && a.changed && a.text !== line.text
            ? t("altChanged")
            : "",
      ].filter(Boolean)
      add(
        `<article><small>${escape(meta.join(" · "))}</small><p dir="auto">${wording(a.text || (a.kind === "choices" ? t("continue") : "—"), alternateEmphasis(line, a))}</p>${a.note ? '<aside dir="auto">' + escape(a.note) + "</aside>" : ""}</article>`,
      )
    }
    add("</section>")
  }
  add("</body></html>")
  return out.join("")
}
