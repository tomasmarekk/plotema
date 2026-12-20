import { useEffect, useRef, useState } from "react"
import { Spinner } from "@heroui/react"
import { call, commitScriptRevision } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Asset } from "./model"
import { fileBase64 } from "./media"
import { AssetResults, type ListedAsset } from "./AssetBrowser"
import { refKey, type LinkKind, type MediaRef, type MediaUse } from "./assetIndex"
import type { CatalogItem } from "./mediaCheckModel"
import { WorldSearch } from "./WorldLinks"
import { Pager } from "./ScriptRoster"

type Pin = { id: string; revision: number }
type Filter = { kind?: LinkKind; query: string }
type Pick = { row: MediaRef; checked: boolean; at: number }
type Selection = { groups: { filter: Filter; checked: boolean }[]; picks: Pick[] }
type Results<T> = { rows: T[]; pageSize: number; matches: number; total: number }
type LinkPage = Results<MediaUse & { known: boolean; selected: boolean }> & {
  selected: number
  marked: number
  merging: number
  kinds: LinkKind[]
  plans: boolean
  maxStart: number | null
  maxEnd: number
}
export type LinkWrite = Pin & {
  assetId: string
  target?: string
  detach?: boolean
  upload?: Asset
  selection: Selection
  expected: number
}
export type LinkMode = "attach" | "replace" | "detach"
export type SavedLinks = { revision: number; count: number; target: CatalogItem; mode: LinkMode }
export type PagedLinks = Pin & { finish: (changes: SavedLinks) => void }
const empty: Selection = { groups: [], picks: [] }

// Preserve keyboard focus while the selected counts are recomputed. A
// previous response can never authorize Apply for a different selection.
function useResults<T>(action: string, input: object | undefined, view: string, query: string) {
  const request = input && JSON.stringify(input)
  const [last, set] = useState<{ request: string; view: string; value?: T; error?: unknown }>()
  const search = useRef("")
  useEffect(() => {
    if (!request) return
    let live = true
    const delay = query && query !== search.current ? 150 : 0
    const timer = window.setTimeout(() => {
      search.current = query
      call<T>(action, JSON.parse(request))
        .then((value) => { if (live) set({ request, view, value }) })
        .catch((error) => { if (live) set({ request, view, error }) })
    }, delay)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [action, request, view, query])
  return {
    result: last?.view === view ? last.value : undefined,
    error: last && last.request === request ? last.error : undefined,
    pending: !!request && last?.request !== request,
  }
}

export function PagedCandidates({ pin, excludeId, selected, choose }: {
  pin: Pin
  excludeId: string
  selected?: string
  choose: (asset: ListedAsset) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [offset, move] = useState(0)
  const payload = { id: pin.id, revision: pin.revision, query, offset, excludeId }
  const view = JSON.stringify(payload)
  const { result, error } = useResults<Results<ListedAsset>>("scriptAssets", payload, view, query)
  return (
    <div className="asset-list">
      <WorldSearch label={t("filter")} value={query} update={(s) => { search(s); move(0) }} />
      <div className="ar-list" key={view}>
        {error ? <p role="alert">{failure(t, error)}</p> : !result ? <Spinner size="sm" aria-label={t("loading")} /> :
          result.rows.length ? <AssetResults paged matches={result.rows} selected={selected} select={choose} /> :
            <small>{t("noResults")}</small>}
      </div>
      {result && result.matches > result.pageSize && <Pager roster step={result.pageSize} offset={offset}
        count={result.matches} move={move} />}
    </div>
  )
}

export function usePagedLinks(
  remote: PagedLinks | undefined, assetId: string, mode: LinkMode, target: CatalogItem | undefined,
  local: { asset: Asset; file: File } | undefined, query: string, kind: LinkKind | "all", only: boolean,
) {
  const [selection, select] = useState(empty)
  const filter: Filter = { query, kind: kind === "all" ? undefined : kind }
  const key = JSON.stringify([query, kind, only])
  const [position, set] = useState({ key, offset: 0 })
  const offset = position.key === key ? position.offset : 0
  const move = (offset: number) => set({ key, offset })
  const pin = remote && { id: remote.id, revision: remote.revision }
  const payload = pin && { ...pin, assetId, replace: mode !== "attach", selection, filter, only, offset,
    target: mode === "replace" && !local ? target?.id : undefined }
  const { result: page, error, pending } = useResults<LinkPage>(
    "scriptLinkPage", payload, JSON.stringify([pin, assetId, mode, key, offset]), query,
  )
  const receipt = useRef<{ key: string; requestId: string } | undefined>(undefined)
  useEffect(() => {
    if (position.key !== key) set({ key, offset: 0 })
    else if (!pending && page && offset && offset >= page.matches)
      set({ key, offset: Math.floor(Math.max(0, page.matches - 1) / page.pageSize) * page.pageSize })
  }, [position.key, key, page, pending, offset])

  function mark(row: MediaRef, checked: boolean) {
    select((prev) => ({
      groups: prev.groups,
      picks: [...prev.picks.filter((p) => refKey(p.row) !== refKey(row)), { row, at: prev.groups.length, checked }],
    }))
  }
  function markMatches(checked: boolean) {
    // All matches, including records that have never been sent to this tab.
    select((prev) => {
      const current = !filter.query.trim() && !filter.kind ? empty : prev
      if (current === empty && !checked) return empty
      // Repeating the same filter supersedes its earlier rule. Keep each
      // per-record exception in chronological order among the other rules.
      const prior = current.groups.findIndex((g) =>
        g.filter.kind === filter.kind && g.filter.query.trim() === filter.query.trim())
      const picks = prior < 0 ? current.picks : current.picks.map((p) => p.at > prior ? { ...p, at: p.at - 1 } : p)
      const groups = current.groups.filter((_, i) => i !== prior)
      return { picks, groups: [...groups, { filter, checked }] }
    })
  }
  async function apply() {
    if (!remote || !pin || !target || !page?.selected || pending || error) return
    const input: LinkWrite = { ...pin, assetId, selection, expected: page.selected,
      target: mode === "replace" ? target.id : undefined, detach: mode === "detach" || undefined, upload: local?.asset }
    const key = JSON.stringify(input)
    if (!receipt.current || receipt.current.key !== key) receipt.current = { key, requestId: uid() }
    if (local) {
      const uploaded = await call<PickFile>("putAsset", { mime: local.asset.mime, base64: await fileBase64(local.file) })
      if (uploaded.hash !== target.hash || uploaded.bytes !== target.bytes || uploaded.mime !== target.mime)
        throw { code: "invalid" }
    }
    const result = await commitScriptRevision<{ revision: number }>("saveScriptLinks", {
      ...input, requestId: receipt.current.requestId,
    })
    remote.finish({ revision: result.revision, count: page.selected, target, mode })
  }
  const canClear = !!selection.groups.length || !!selection.picks.length
  return { page, pending, error, offset, move, mark, markMatches, canClear, clear: () => select(empty), apply }
}

type PickFile = { hash: string; bytes: number; mime: string }
