import { useEffect, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { ArrowLeft, FileCheck2, Images, X } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { AssetPreview, AssetResults, KindFilter, UsageRow, assetFilters, type ListedAsset } from "./AssetBrowser"
import { mediaSize, refKey, type AssetFilter, type MediaUse } from "./assetIndex"
import MediaCheck from "./MediaCheck"
import { Pager } from "./ScriptRoster"
import { Icon } from "./ui"
import { WorldSearch } from "./WorldLinks"
import "./assets.css"
import "./assetLinks.css"
import "./script-assets.css"

type Pin = { id: string; revision: number }
type Props = Pin & {
  title: string
  close: () => void
  navigate: (usage: MediaUse) => void
}
type Selection = { query: string; offset: number }
type Request = Pin & Selection & { assetId?: string; filter?: AssetFilter }
type Page<T> = { rows: T[]; matches: number; total: number; pageSize: number; description?: string }
const start = { query: "", offset: 0 }
const searchTerm = (s: string) => Array.from(s).slice(0, 192).join("")

// Keep search controls mounted. An old reply must never supply navigation
// targets for another asset, query, page or revision.
function usePage<T>({ id, revision, query, offset, filter, assetId }: Request): { page?: Page<T>; error?: unknown } {
  const key = JSON.stringify([id, revision, query, offset, filter, assetId])
  const [result, receive] = useState<{ key: string; page?: Page<T>; error?: unknown }>()
  useEffect(() => {
    let live = true
    const timer = window.setTimeout(() => {
      call<Page<T>>("scriptAssets", { id, revision, query, offset, filter, assetId })
        .then((page) => { if (live) receive({ key, page }) })
        .catch((error) => { if (live) receive({ key, error }) })
    }, query && !offset ? 160 : 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [key, id, revision, query, offset, filter, assetId])
  return result?.key === key ? result : {}
}

function Usage({
  id, revision, asset, initial, navigate,
}: Pin & Pick<Props, "navigate"> & { asset: ListedAsset; initial: string }) {
  const t = useT()
  const [selection, select] = useState<Selection>({ query: initial, offset: 0 })
  const { page, error } = usePage<MediaUse>({ id, revision, assetId: asset.id, ...selection })
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => { if (list.current) list.current.scrollTop = 0 }, [page])
  return (
    <aside className="media-info">
      <h2>{t("usage")} · {asset.usage}</h2>
      {(asset.usage > 1 || selection.query) && (
        <WorldSearch label={t("arFind")} value={selection.query}
          update={(s) => select({ query: searchTerm(s), offset: 0 })} />
      )}
      <div className="pg-media-uses" ref={list}>
        {error ? <p role="alert">{failure(t, error)}</p> : !page ? <Spinner size="sm" aria-label={t("loading")} /> :
          page.rows.length ? page.rows.map((row) => (
            <UsageRow
              key={refKey(row.ref)}
              row={row}
              open={["scene", "cue", "character", "panel"].includes(row.ref.kind) ? () => navigate(row) : undefined}
            />
          )) : <small>{t(selection.query ? "noResults" : "varUnused")}</small>}
      </div>
      {page && (page.matches > page.pageSize || !!selection.query) && (
        <Pager roster step={page.pageSize} count={page.matches} offset={selection.offset}
          move={(offset) => select({ ...selection, offset })} />
      )}
      {page?.description && <p className="pg-media-description" dir="auto">{page.description}</p>}
      <div className="pg-media-hash"><small>SHA-256</small><code>{asset.hash}</code></div>
    </aside>
  )
}

export default function ScriptAssets({ id, title, revision, close, navigate }: Props) {
  const t = useT()
  const [selection, select] = useState<Selection & { filter: AssetFilter }>({ ...start, filter: "all" })
  const [active, pick] = useState("")
  const [checking, check] = useState(false)
  const { page, error } = usePage<ListedAsset>({ id, revision, ...selection })
  const asset = page?.rows.find((a) => a.id === active) ?? page?.rows[0]
  const update = (patch: Partial<typeof selection>) => {
    select({ ...selection, offset: 0, ...patch })
    pick("")
  }
  return (
    <Modal.Backdrop isOpen isDismissable={false} isKeyboardDismissDisabled={checking}
      onOpenChange={(v) => { if (!v && !checking) close() }}>
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="pg-media-dialog" aria-label={t("assets")}>
          <header className="pg-media-bar row">
            <Images size={17} />
            <strong>{t("assets")}</strong>
            <span className="ellipsis">{title}</span>
            <small>{t("revision")} {revision}</small>
            <div className="spacer" />
            <Button size="sm" variant="secondary" aria-label={t("mcCheck")} onPress={() => check(true)}>
              <FileCheck2 size={15} /><span>{t("mcCheck")}</span>
            </Button>
            <Icon label={t("close")} run={close}><X /></Icon>
          </header>
          <section className="media-workbench" data-detail={!!active}>
            <aside className="media-index">
              <div className="asset-list">
                <WorldSearch label={t("arSearch")} value={selection.query} update={(s) => update({ query: searchTerm(s) })} />
                <div className="row ar-filter">
                  <KindFilter items={assetFilters} value={selection.filter}
                    set={(filter) => update({ filter })} label={t("arFilter")} />
                  <small>{page && page.matches + " / " + page.total}</small>
                </div>
                <div className="ar-list" key={JSON.stringify(selection)}>
                  {error ? <p role="alert">{failure(t, error)}</p> : !page ? <Spinner size="sm" aria-label={t("loading")} /> :
                    page.matches ? (
                      <AssetResults paged matches={page.rows} selected={asset?.id} select={(a) => pick(a.id)} />
                    ) : (
                      <div className="ar-none">
                        <small>{t("noResults")}</small>
                        {(selection.query || selection.filter !== "all") && (
                          <Button size="sm" variant="tertiary" onPress={() => update({ ...start, filter: "all" })}>
                            {t("ctClear")}
                          </Button>
                        )}
                      </div>
                    )}
                </div>
                {page && page.matches > page.pageSize && (
                  <Pager roster step={page.pageSize} offset={selection.offset} count={page.matches}
                    move={(offset) => update({ offset })} />
                )}
              </div>
            </aside>
            {asset ? (
              <>
                <div className="media-stage">
                  <div className="row">
                    <Button className="pg-media-back" size="sm" variant="ghost" onPress={() => pick("")}>
                      <ArrowLeft />{t("back")}
                    </Button>
                    <strong className="ellipsis" dir="auto" title={asset.name}>{asset.name}</strong>
                    <span className="spacer" />
                    <small>{asset.mime} · {mediaSize(asset.bytes)}</small>
                  </div>
                  <div className="media-preview"><AssetPreview asset={asset} /></div>
                </div>
                <Usage id={id} revision={revision} key={asset.id} asset={asset} navigate={navigate}
                  initial={asset.matchedUse && asset.usage > 1 ? selection.query : ""} />
              </>
            ) : <div className="media-empty"><Images size={32} /><strong>{t("assets")}</strong></div>}
          </section>
          {checking && <MediaCheck id={id} revision={revision} close={() => check(false)} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
