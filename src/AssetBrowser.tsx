import { useEffect, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { AudioLines, SlidersHorizontal, ChevronDown, Check } from "lucide-react"
import { useT, type Key } from "./i18n"
import type { Asset } from "./model"
import type { CatalogItem } from "./mediaCheckModel"
import { mediaUrl } from "./media"
import { Menu } from "./ui"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"
import {
  isImage as image,
  filterAssets,
  mediaSize,
  linkKinds,
  type AssetFilter,
  type AssetIndex,
} from "./assetIndex"

export function AssetMedia({ asset, className = "" }: { asset?: CatalogItem; className?: string }) {
  const t = useT()
  // A cut replaces the old frame immediately, even before passive effect cleanup.
  return asset?.hash ? (
    <MediaSource key={asset.hash} asset={asset} className={className} />
  ) : (
    <small>{t("mediaMissing")}</small>
  )
}
function MediaSource({ asset, className }: { asset: CatalogItem; className: string }) {
  const [url, set] = useState(""),
    [error, fail] = useState(false)
  const t = useT(),
    hash = asset.hash
  useEffect(() => {
    let active = true,
      source = ""
    mediaUrl(hash)
      .then((value) => {
        source = value
        if (active) set(value)
        else URL.revokeObjectURL(value)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
      if (source) URL.revokeObjectURL(source)
    }
  }, [hash])
  if (error) return <small>{t("mediaMissing")}</small>
  if (!url) return <Spinner size="sm" />
  return image(asset) ? (
    <img src={url} alt={asset.name} className={className} draggable={false} onError={() => fail(true)} />
  ) : (
    <audio
      aria-label={asset.name}
      controls
      src={url}
      preload="metadata"
      className={className}
      onError={() => fail(true)}
    />
  )
}

function Thumbnail({ asset }: { asset: Asset }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [visible, show] = useState(false)
  useEffect(() => {
    if (!image(asset) || !ref.current) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        show(true)
        observer.disconnect()
      }
    })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [asset])
  return (
    <span className="ar-tile" aria-hidden="true" ref={ref}>
      {image(asset) ? visible && <AssetMedia asset={asset} /> : <AudioLines />}
    </span>
  )
}

export function KindFilter<T extends string>({
  items,
  value,
  set,
  label,
}: {
  items: Record<T, Key>
  value: T
  set: (value: T) => void
  label: string
}) {
  const t = useT()
  return (
    <Menu
      label={label}
      style="ar-kind"
      select={(v) => set(v as T)}
      items={(Object.keys(items) as T[]).map((id) => ({
        id,
        label: t(items[id]),
        icon: id === value ? <Check size={14} /> : undefined,
      }))}
    >
      <SlidersHorizontal size={14} />
      <span className="ellipsis">{t(items[value])}</span>
      <ChevronDown size={14} />
    </Menu>
  )
}
const filters: Record<AssetFilter, Key> = {
  all: "all",
  image: "image",
  audio: "audio",
  unused: "varUnused",
  ...linkKinds,
}
export function AssetList({
  assets,
  select,
  selected,
  index,
}: {
  assets: Asset[]
  select: (a: Asset) => void
  selected?: string
  index?: AssetIndex
}) {
  const t = useT()
  const [query, search] = useState("")
  const [filter, set] = useState<AssetFilter>("all")
  const matches = filterAssets(assets, index, filter, query)
  const reset = () => {
    search("")
    set("all")
  }
  return (
    <div className="asset-list">
      <WorldSearch label={t(index ? "arSearch" : "filter")} value={query} update={search} />
      {index && (
        <div className="row ar-filter">
          <KindFilter items={filters} value={filter} set={set} label={t("arFilter")} />
          <small>
            {matches.length} / {assets.length}
          </small>
        </div>
      )}
      <div className="ar-list" key={filter + "/" + query}>
        <AssetResults matches={matches} select={select} selected={selected} index={index} />
        {!matches.length && (
          <div className="ar-none">
            <small>{t("noResults")}</small>
            {(!!query || filter !== "all") && (
              <Button size="sm" variant="tertiary" onPress={reset}>
                {t("ctClear")}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function AssetResults({
  matches,
  select,
  selected,
  index,
}: {
  matches: Asset[]
  select: (asset: Asset) => void
  selected?: string
  index?: AssetIndex
}) {
  const t = useT()
  return (
    <Windowed
      items={matches}
      size={12}
      label={t("assets")}
      initialIndex={matches.findIndex((a) => a.id === selected)}
    >
      {(a) => (
        <Button
          className="ar-file"
          variant="ghost"
          key={a.id}
          onPress={() => select(a)}
          aria-pressed={a.id === selected}
        >
          <Thumbnail asset={a} />
          <span className="ar-file-label">
            <strong className="ellipsis" dir="auto" title={a.name}>
              {a.name}
            </strong>
            <small>
              {a.mime.split("/")[1].toUpperCase()} · {mediaSize(a.bytes)}
            </small>
          </span>
          {index && (
            <span className="ar-total" aria-label={t("usage") + " · " + (index.uses.get(a.id)?.length ?? 0)}>
              {index.uses.get(a.id)?.length ?? 0}
            </span>
          )}
        </Button>
      )}
    </Windowed>
  )
}
