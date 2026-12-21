import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import { Button, Input, Slider, Spinner } from "@heroui/react"
import { ArrowUpRight, AudioLines, Download, FileText, Image as Picture, SlidersHorizontal, ChevronDown, Check } from "lucide-react"
import { failure, useT, type Key } from "./i18n"
import { assetKind } from "./assetType"
import type { Asset } from "./model"
import type { CatalogItem } from "./mediaCheckModel"
import { downloadDocument, mediaUrl, mimeTypes, type AssetWave, type MediaProgress } from "./media"
import { envelope } from "./takePlayerModel"
import { formatClock } from "./timing"
import { Menu, Popup } from "./ui"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"
import {
  isImage as image,
  filterAssets,
  mediaSize,
  linkKinds,
  type AssetFilter,
  type AssetLocation,
  type AssetPlace,
  type AssetIndex,
  type MediaUse,
  usesText,
} from "./assetIndex"

export function MediaUpload({ submit, close }: {
  submit: (files: File[], report: (progress: MediaProgress) => void) => Promise<void>
  close: () => void
}) {
  const t = useT()
  const [progress, report] = useState<MediaProgress>()
  const [selection, set] = useState<File[]>([])
  return (
    <Popup
      title={t("addAsset")}
      close={close}
      disabled={!selection.length}
      submit={async () => {
        report({ step: "saving", current: 0, total: selection.length })
        try {
          await submit(selection, report)
          close()
        } finally {
          report(undefined)
        }
      }}
      button={t("add") + " · " + selection.length}
    >
      <p>{t("fileTypes")}</p>
      <Input
        type="file"
        multiple
        disabled={!!progress}
        accept={mimeTypes.join(",")}
        aria-label={t("chooseFile")}
        onChange={(e) => set(Array.from(e.target.files ?? []))}
      />
      {progress ? (
        <div className="row" role="status">
          <Spinner size="sm" aria-label={t(progress.step)} />
          {t(progress.step)} {progress.current} / {progress.total}
        </div>
      ) : (
        <Windowed items={selection} size={12} label={t("assets")}>
          {(file, i) => (
            <div className="row spread" key={i}>
              <span className="ellipsis" dir="auto" title={file.name}>{file.name}</span>
              <small>{(file.size / 1024).toFixed(1)} KiB</small>
            </div>
          )}
        </Windowed>
      )}
    </Popup>
  )
}

export function AssetGlyph({ mime, size = 16 }: { mime: string; size?: number }) {
  const Mark = { image: Picture, audio: AudioLines, document: FileText }[assetKind(mime)]
  return <Mark size={size} />
}

export function DocumentDownload({ asset, inRow }: { asset: CatalogItem; inRow?: boolean }) {
  const t = useT()
  const [busy, wait] = useState(false)
  const [error, fail] = useState<unknown>()
  async function save() {
    wait(true)
    fail(undefined)
    try {
      await downloadDocument(asset)
    } catch (reason) {
      fail(reason)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="row wrap document-download">
      <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void save()}
        aria-label={t("documentDownload") + " · " + asset.name}>
        {busy ? <Spinner size="sm" /> : <Download />}
        {t("documentDownload")}
      </Button>
      {!inRow && <small>{asset.mime === "application/pdf" ? "PDF" : "TXT"} · {mediaSize(asset.bytes)}</small>}
      {!!error && <small role="alert">{failure(t, error)}</small>}
    </div>
  )
}

type PreviewProps = { className?: string; audioFallback?: ReactNode }
export function AssetMedia({ asset, ...props }: PreviewProps & { asset?: CatalogItem }) {
  const t = useT()
  if (asset && assetKind(asset.mime) === "document") return <FileText aria-label={asset.name} />
  // A cut replaces the old frame immediately, even before passive effect cleanup.
  return asset?.hash ? (
    <MediaSource key={asset.hash} asset={asset} {...props} />
  ) : (
    <small>{t("mediaMissing")}</small>
  )
}
function MediaSource({ asset, className = "", audioFallback }: PreviewProps & { asset: CatalogItem }) {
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
  if (error && url && !image(asset) && audioFallback)
    return (
      <div className="row wrap">
        <small role="status">{t("tmAudioError")}</small>
        {audioFallback}
      </div>
    )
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

function Thumbnail({ asset }: { asset: CatalogItem }) {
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
      {image(asset) ? visible && <AssetMedia asset={asset} /> : <AssetGlyph mime={asset.mime} />}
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
      valueLabel={t(items[value])}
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
export const assetFilters: Record<AssetFilter, Key> = {
  all: "all",
  image: "image",
  audio: "audio",
  document: "documents",
  unused: "varUnused",
  ...linkKinds,
}
export function AssetOutside({ name, reveal }: { name: string; reveal: () => void }) {
  const t = useT()
  return (
    <div className="ar-outside">
      <div role="status">
        <small>{t("erHidden")}</small>
        <strong className="ellipsis" dir="auto" title={name}>{name}</strong>
      </div>
      <Button size="sm" variant="tertiary" onPress={reveal}>
        {t("ctClear")}
      </Button>
    </div>
  )
}

export function AssetList({
  assets,
  select,
  selected,
  index,
  autoSelect,
  position,
  usage,
  resume,
}: {
  position?: AssetLocation
  usage?: AssetPlace["usage"]
  resume?: AssetPlace
  autoSelect?: boolean
  assets: Asset[]
  select: (a: Asset, query: string) => void
  selected?: string
  index?: AssetIndex
}) {
  const t = useT()
  const [query, search] = useState(resume?.query ?? "")
  const [filter, set] = useState<AssetFilter>(resume?.filter ?? "all")
  const reveal = useRef("")
  const matches = filterAssets(assets, index, filter, query)
  const outsideFilter = !!selected && !matches.some((asset) => asset.id === selected)
  const hidden = outsideFilter && assets.find((asset) => asset.id === selected)
  const filtered = !!query || filter !== "all"
  useLayoutEffect(() => {
    if (position) position.current = { focus: selected ?? "", filter, query, detail: !!selected, outsideFilter, usage }
  }, [position, selected, filter, query, outsideFilter, usage])
  function update(text: string, kind: AssetFilter) {
    search(text)
    set(kind)
    if (autoSelect) {
      const results = filterAssets(assets, index, kind, text)
      const match = results.find((a) => a.id === selected) ?? results[0]
      if (match) select(match, text)
    }
  }
  return (
    <div className="asset-list">
      <WorldSearch label={t(index ? "arSearch" : "filter")} value={query} update={(s) => update(s, filter)} />
      {index && (
        <div className="row ar-filter">
          <KindFilter items={assetFilters} value={filter} set={(kind) => update(query, kind)} label={t("arFilter")} />
          <small>
            {matches.length} / {assets.length}
          </small>
        </div>
      )}
      {hidden && (
        <AssetOutside name={hidden.name} reveal={() => {
          reveal.current = hidden.id
          search("")
          set("all")
        }} />
      )}
      <div className="ar-list" key={filter + "/" + query}>
        <AssetResults matches={matches} select={(a) => select(a, query)} selected={selected}
          index={index} query={query} reveal={reveal} />
        {!matches.length && (!index || filtered) && (
          <div className="ar-none">
            <small>{t("noResults")}</small>
            {!hidden && filtered && (
              <Button size="sm" variant="tertiary" onPress={() => update("", "all")}>
                {t("ctClear")}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function UsageRow({ row, open }: { row: MediaUse; open?: () => void }) {
  const t = useT()
  const label = (
    <span>
      <small>
        {t(linkKinds[row.ref.kind])}
        {row.primary && " · " + t(row.primary)}
        {row.ref.kind === "cue" && row.duration != null && (
          <span className="ar-cue-time"> · {formatClock(row.offset ?? 0)} – {formatClock((row.offset ?? 0) + row.duration)}</span>
        )}
      </small>
      <span className="ellipsis" dir="auto" title={row.label}>
        {row.label}
      </span>
      {row.detail && (
        <small className="ellipsis" dir="auto" title={row.detail}>
          {row.detail}
        </small>
      )}
    </span>
  )
  if (!open) return <div className="ar-open">{label}</div>
  return (
    <Button size="sm" variant="ghost" className="ar-open" onPress={open}>
      {label}
      <ArrowUpRight />
    </Button>
  )
}

export type ListedAsset = CatalogItem & { usage: number; example?: MediaUse; matchedUse: boolean }

export function AssetResults<T extends Asset | ListedAsset>({
  matches,
  select,
  selected,
  index,
  query = "",
  paged = false,
  reveal,
}: {
  matches: T[]
  select: (asset: T) => void
  selected?: string
  index?: AssetIndex
  query?: string
  paged?: boolean
  reveal?: RefObject<string>
}) {
  const t = useT()
  const term = query.trim().normalize("NFC").toLowerCase()
  const current = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    // Restore focus only for an explicit reveal, once its page has mounted.
    if (!reveal?.current || reveal.current !== selected || !current.current) return
    reveal.current = ""
    current.current.focus()
    current.current.scrollIntoView({ block: "nearest" })
  }, [matches, selected, reveal])
  return (
    <Windowed
      items={matches}
      size={paged ? Math.max(matches.length, 1) : 12}
      label={t("assets")}
      initialIndex={matches.findIndex((a) => a.id === selected)}
    >
      {(a) => {
        const uses = index?.uses.get(a.id)
        const total = "usage" in a ? a.usage : index && (uses?.length ?? 0)
        const example = "example" in a ? a.example :
          (term && uses?.find((row) => usesText(row).includes(term))) || uses?.[0]
        return (
          <Button
            className="ar-file"
            ref={a.id === selected ? current : undefined}
            variant="ghost"
            key={a.id}
            onPress={() => select(a)}
            aria-pressed={a.id === selected}
          >
            {paged ? (
              <span className="ar-tile" aria-hidden="true">
                <AssetGlyph mime={a.mime} size={17} />
              </span>
            ) : <Thumbnail asset={a} />}
            <span className="ar-file-label">
              <strong className="ellipsis" dir="auto" title={a.name}>
                {a.name}
              </strong>
              {example && <small className="ar-context ellipsis" dir="auto" title={example.label}>{example.label}</small>}
              <small>
                {a.mime === "text/plain" ? "TXT" : a.mime.split("/")[1].toUpperCase()} · {mediaSize(a.bytes)}
              </small>
            </span>
            {total !== undefined && (
              <span className="ar-total" aria-label={t("usage") + " · " + total}>{total}</span>
            )}
          </Button>
        )
      }}
    </Windowed>
  )
}

export type Meter = { hash: string; duration: number }
export type Report = (value: Meter) => void
export function SampleMedia({ asset, file, report, seekable }: {
  asset: CatalogItem
  file?: File
  report?: Report
  seekable?: boolean
}) {
  const t = useT()
  const audio = useRef<HTMLAudioElement>(null)
  const [position, seek] = useState(0)
  const [url, show] = useState("")
  const [info, meter] = useState<AssetWave>()
  const [missing, fail] = useState(false)
  const [unsupported, reject] = useState(false)
  const hash = asset.hash
  useEffect(() => {
    let active = true
    let object = ""
    const load = async () => {
      try {
        const source = file
          ? URL.createObjectURL(file)
          : await mediaUrl(hash, undefined, (data) => {
              if (!active || !data) return
              meter(data)
              report?.({ hash, duration: data.durationMs })
            })
        if (!active) URL.revokeObjectURL(source)
        else {
          object = source
          show(source)
        }
      } catch {
        if (active) fail(true)
      }
    }
    void load()
    return () => {
      active = false
      if (object) URL.revokeObjectURL(object)
    }
  }, [hash, file, report])
  if (missing) return <small>{t("mediaMissing")}</small>
  if (!url) return <Spinner size="sm" />
  if (image(asset)) return <img src={url} alt={asset.name} onError={() => fail(true)} />
  const wave = info && (
    <svg viewBox={"0 0 " + info.peaks.length + " 510"} preserveAspectRatio="none" aria-hidden="true">
      <path d={envelope(info.peaks)} stroke="currentColor" strokeWidth={0.8} />
    </svg>
  )
  return (
    <div className="ar-sound">
      {info && (
        <>
          {seekable && info.durationMs > 0 ? (
            <Slider className="ar-wave" aria-label={t("tmAudioPosition")} minValue={0} maxValue={info.durationMs}
              step={1} value={Math.min(position, info.durationMs)}
              onChange={(v) => {
                const player = audio.current
                if (!player) return
                // Keep the visual cursor usable even in webviews without an
                // audio backend. They can still show the verified PCM peaks.
                seek(Number(v))
                if (!unsupported) player.currentTime = Number(v) / 1000
              }}>
              <Slider.Track>
                {wave}
                <Slider.Thumb aria-valuetext={formatClock(position)} />
              </Slider.Track>
            </Slider>
          ) : wave}
          {seekable && <output className="ar-clock">{formatClock(position)} / {formatClock(info.durationMs)}</output>}
          <small>
            {(info.durationMs / 1000).toFixed(3)} s · {info.sampleRate / 1000} kHz · {info.channels} ch
          </small>
        </>
      )}
      <audio
        ref={audio}
        aria-label={asset.name}
        onTimeUpdate={seekable && !unsupported ? (e) => seek(Math.round(e.currentTarget.currentTime * 1000)) : undefined}
        src={url}
        controls
        preload="metadata"
        hidden={unsupported}
        onLoadedMetadata={(e) => {
          const duration = e.currentTarget.duration
          if (!info && Number.isFinite(duration) && duration > 0)
            report?.({ hash, duration: Math.round(duration * 1000) })
        }}
        onError={() => reject(true)}
      />
      {unsupported && <small role="status">{t("arPlayer")}</small>}
    </div>
  )
}

export function AssetPreview({ asset }: { asset: CatalogItem }) {
  if (assetKind(asset.mime) === "document") return <DocumentDownload key={asset.hash} asset={asset} />
  return image(asset)
    ? <AssetMedia asset={asset} />
    : <SampleMedia key={asset.id + "/" + asset.hash} asset={asset} seekable />
}
