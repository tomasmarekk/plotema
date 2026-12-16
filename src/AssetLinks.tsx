import { useMemo, useState, useRef, useEffect } from "react"
import { Button, Modal, Spinner, Input } from "@heroui/react"
import { ArrowRight, Check, CircleAlert, FileAudio, Image, Link2, Replace, Upload, X } from "lucide-react"
import { useT, failure, type Key } from "./i18n"
import type { Project, Asset } from "./model"
import { call } from "./api"
import { localReplacement, uploadMedia, mimeTypes, mediaUrl, type AssetWave } from "./media"
import { envelope } from "./takePlayerModel"
import { Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { AssetList, AssetMedia, KindFilter } from "./AssetBrowser"
import {
  linkKinds,
  refKey,
  usesText,
  unlinked,
  compatible,
  isImage,
  mediaSize,
  type AssetIndex,
  type MediaUse,
  type LinkKind,
} from "./assetIndex"
import "./assetLinks.css"

type Meter = { hash: string; duration: number }
type Report = (value: Meter) => void
function SampleMedia({ asset, file, report }: { asset: Asset; file?: File; report?: Report }) {
  const t = useT()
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
  if (isImage(asset)) return <img src={url} alt={asset.name} onError={() => fail(true)} />
  return (
    <div className="ar-sound">
      {info && (
        <>
          <svg viewBox={"0 0 " + info.peaks.length + " 510"} preserveAspectRatio="none" aria-hidden="true">
            <path d={envelope(info.peaks)} stroke="currentColor" strokeWidth={0.8} />
          </svg>
          <small>
            {(info.durationMs / 1000).toFixed(3)} s · {info.sampleRate / 1000} kHz · {info.channels} ch
          </small>
        </>
      )}
      <audio
        aria-label={asset.name}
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
function CompareFile({
  asset,
  label,
  file,
  audio,
  report,
}: {
  asset?: Asset
  label: string
  file?: File
  audio?: boolean
  report?: Report
}) {
  const t = useT()
  return (
    <section className="ar-sample">
      <small>{label}</small>
      <div>
        {asset ? (
          !file && isImage(asset) ? (
            <AssetMedia asset={asset} />
          ) : (
            <SampleMedia key={asset.hash} asset={asset} file={file} report={report} />
          )
        ) : audio ? (
          <FileAudio />
        ) : (
          <Image />
        )}
      </div>
      <strong title={asset?.name} dir="auto">
        {asset?.name ?? t("arChoose")}
      </strong>
      {asset && (
        <small>
          {asset.mime} · {mediaSize(asset.bytes)}
        </small>
      )}
    </section>
  )
}

export function AssetLinks({
  project,
  asset,
  index,
  replace,
  close,
  finish,
}: {
  project: Project
  asset: Asset
  index: AssetIndex
  replace: boolean
  close: () => void
  finish: (project: Project, target: string) => void
}) {
  const t = useT()
  const [targetId, choose] = useState("")
  const picker = useRef<HTMLInputElement>(null)
  const [local, preview] = useState<{ asset: Asset; file: File }>()
  const [reading, read] = useState(false)
  const [same, duplicate] = useState(false)
  const [query, search] = useState("")
  const [kind, filter] = useState<LinkKind | "all">("all")
  const [only, limit] = useState(false)
  const [selected, select] = useState(new Set<string>())
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)
  const title = t(replace ? "arReplace" : "arAttach")
  const candidates = useMemo(
    () => (project.assets ?? []).filter((a) => compatible(asset, a)),
    [project.assets, asset],
  )
  const target = replace ? (local?.asset ?? candidates.find((a) => a.id === targetId)) : asset
  function selectFile(id: string) {
    preview(undefined)
    duplicate(false)
    choose(id)
    warn(undefined)
  }
  async function loadFile(file: File) {
    selectFile("")
    read(true)
    try {
      const next = await localReplacement(file, asset)
      if (next.hash === asset.hash) {
        duplicate(true)
        return
      }
      const match = candidates.find((a) => a.hash === next.hash)
      if (match) choose(match.id)
      else preview({ file, asset: next })
    } catch (e) {
      warn(e)
    } finally {
      read(false)
    }
  }
  const rows = useMemo(
    () => (replace ? (index.uses.get(asset.id) ?? []) : unlinked(index, asset.id)),
    [index, replace, asset.id],
  )
  const known = useMemo(
    () => new Set(index.uses.get(target?.id ?? "")?.map((r) => refKey(r.ref))),
    [index, target],
  )
  const chosen = rows.filter((r) => selected.has(refKey(r.ref)))
  const hasPlans = chosen.some((r) => r.ref.kind === "floor" || r.primary === "arMap")
  const hasCues = chosen.some((r) => r.ref.kind === "cue")
  const [length, measure] = useState<Meter>()
  const tooShort = (row: MediaUse) =>
    !!length &&
    length.hash === target?.hash &&
    row.offset !== undefined &&
    (row.offset >= length.duration || row.offset + (row.duration ?? 0) > length.duration)
  const short = chosen.filter(tooShort).length
  const filters = useMemo(() => {
    const values: Partial<Record<LinkKind | "all", Key>> = { all: "all" }
    for (const { ref } of rows) values[ref.kind] = linkKinds[ref.kind]
    return values
  }, [rows])
  const term = query.toLowerCase().trim()
  const visible = rows.filter(
    (row) =>
      (!only || selected.has(refKey(row.ref))) &&
      (kind === "all" || row.ref.kind === kind) &&
      (!term || usesText(row).includes(term) || t(linkKinds[row.ref.kind]).toLowerCase().includes(term)),
  )
  const marked = visible.filter((row) => selected.has(refKey(row.ref))).length
  const mark = (group: MediaUse[], value: boolean) => {
    const next = new Set(selected)
    for (const row of group) {
      const k = refKey(row.ref)
      if (value) next.add(k)
      else next.delete(k)
    }
    select(next)
    if (!next.size) limit(false)
    warn(undefined)
  }
  const reset = () => {
    search("")
    filter("all")
    limit(false)
  }
  const canSave = !busy && !reading && !!target && !!chosen.length
  async function apply() {
    if (!canSave || !target) return
    wait(true)
    warn(undefined)
    try {
      let draft = project,
        targetId = target.id
      if (local) {
        const uploaded = await uploadMedia(project, [local.file])
        draft = uploaded.next
        targetId = uploaded.attached[0]
        if (draft.assets?.find((a) => a.id === targetId)?.hash !== target.hash) throw { code: "invalid" }
      }
      const result = await call<Project>("assetLinks", {
        project: draft,
        source: replace ? asset.id : undefined,
        target: targetId,
        links: chosen.map((r) => r.ref),
      })
      finish(result, targetId)
    } catch (e) {
      warn(e)
      wait(false)
    }
  }
  const Mark = replace ? Replace : Link2
  return (
    <Modal.Backdrop
      className="proof-layer"
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(value) => {
        if (!value && !busy) close()
      }}
    >
      <Modal.Container placement="center" className="ar-shell">
        <Modal.Dialog aria-label={title} className="ar-desk">
          <header className="row ar-bar">
            <Mark size={18} />
            <h2>{title}</h2>
            <span className="spacer" />
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </header>
          <div className="ar-body" inert={busy}>
            <aside className="ar-select" data-compare={replace}>
              <div className="ar-compare" data-audio={!isImage(asset)}>
                <CompareFile asset={asset} label={t(replace ? "findBefore" : "file")} />
                {replace && (
                  <>
                    <ArrowRight />
                    <CompareFile
                      asset={target}
                      file={local?.file}
                      audio={!isImage(asset)}
                      report={measure}
                      label={t("findAfter")}
                    />
                  </>
                )}
              </div>
              {replace ? (
                <div className="ar-candidates" inert={reading}>
                  <div className="row ar-upload">
                    <strong>{t("arChoose")}</strong>
                    <Input
                      type="file"
                      hidden
                      ref={picker}
                      accept={mimeTypes
                        .filter((m) => m.startsWith(isImage(asset) ? "image/" : "audio/"))
                        .join(",")}
                      aria-label={t("chooseFile")}
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ""
                        if (file) void loadFile(file)
                      }}
                    />
                    <Button size="sm" variant="secondary" onPress={() => picker.current?.click()}>
                      {reading ? <Spinner size="sm" /> : <Upload />}
                      {t("chooseFile")}
                    </Button>
                  </div>
                  {same && <p role="alert">{t("arSame")}</p>}
                  {candidates.length ? (
                    <AssetList assets={candidates} selected={target?.id} select={(a) => selectFile(a.id)} />
                  ) : (
                    <p>{t("fileTypes")}</p>
                  )}
                </div>
              ) : (
                <p>{t("arAttachHint")}</p>
              )}
            </aside>
            <section className="ar-uses">
              <div className="ar-controls">
                <div className="row">
                  <strong>
                    {t(replace ? "usage" : "arDest")} · {rows.length}
                  </strong>
                  <span className="spacer" />
                  <Button
                    size="sm"
                    variant={only ? "secondary" : "ghost"}
                    aria-pressed={only}
                    isDisabled={!chosen.length}
                    onPress={() => {
                      reset()
                      limit(!only)
                    }}
                  >
                    {t("cnSelected")} <b>{chosen.length}</b>
                  </Button>
                </div>
                <div className="row ar-fields">
                  <WorldSearch label={t("arFind")} value={query} update={search} />
                  <KindFilter
                    items={filters as Record<LinkKind | "all", Key>}
                    value={kind}
                    set={filter}
                    label={t("type")}
                  />
                </div>
              </div>
              <div className="row ar-batch">
                {!!visible.length && (
                  <SelectionMark
                    label={t("arPick")}
                    checked={marked === visible.length}
                    partial={!!marked && marked < visible.length}
                    set={(v) => mark(visible, v)}
                    caption
                  />
                )}
                <small>{visible.length}</small>
                <span className="spacer" />
                {!!chosen.length && (
                  <Button size="sm" variant="ghost" onPress={() => mark(chosen, false)}>
                    {t("cbClear")}
                  </Button>
                )}
              </div>
              <div className="ar-scroll" key={kind + "/" + query + "/" + only}>
                {!visible.length && (
                  <div className="ar-none">
                    <p>{t(rows.length ? "noResults" : "arNone")}</p>
                    {!!rows.length && (
                      <Button size="sm" variant="tertiary" onPress={reset}>
                        {t("ctClear")}
                      </Button>
                    )}
                  </div>
                )}
                <Windowed items={visible} size={30} label={t("usage")}>
                  {(row) => {
                    const key = refKey(row.ref),
                      active = selected.has(key)
                    const label = t(linkKinds[row.ref.kind]) + " · " + row.label
                    return (
                      <div className="ar-use" key={key} data-mark={active}>
                        <SelectionMark label={label} checked={active} set={(v) => mark([row], v)} />
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={label}
                          aria-pressed={active}
                          onPress={() => mark([row], !active)}
                        >
                          <span className="ar-role">{t(linkKinds[row.ref.kind])}</span>
                          <span className="ar-label">
                            <strong dir="auto">{row.label}</strong>
                            {row.detail && <small dir="auto">{row.detail}</small>}
                            {row.offset !== undefined && (
                              <small>
                                <FileAudio />
                                {t("arOffset")} · {(row.offset / 1000).toFixed(3)} s
                                {row.duration !== undefined &&
                                  " · " + t("eventDuration") + " " + (row.duration / 1000).toFixed(3) + " s"}
                              </small>
                            )}
                            {tooShort(row) && (
                              <span className="ar-short">
                                <CircleAlert />
                                {t("arShort")}
                              </span>
                            )}
                            {(row.primary || known.has(key)) && (
                              <span className="ar-tags">
                                {row.primary && <span>{t(row.primary)}</span>}
                                {replace && known.has(key) && <span>{t("arMerge")}</span>}
                              </span>
                            )}
                          </span>
                        </Button>
                      </div>
                    )
                  }}
                </Windowed>
              </div>
            </section>
          </div>
          {!!error && (
            <div role="alert" className="ar-issue">
              <CircleAlert />
              {failure(t, error)}
            </div>
          )}
          <Modal.Footer className="row ar-footer">
            <div>
              <strong>
                {t("findChosen")} · {chosen.length} / {rows.length}
              </strong>
              <p>
                {short ? (
                  <span className="ar-short">
                    {t("arShort")} · {short}
                  </span>
                ) : (
                  t(hasPlans ? "arMapHint" : hasCues ? "arCueHint" : replace ? "arKeep" : "arAttachHint")
                )}
              </p>
            </div>
            <span className="spacer" />
            <Button size="sm" variant="secondary" isDisabled={busy} onPress={close}>
              {t("cancel")}
            </Button>
            <Button
              size="sm"
              isDisabled={!canSave}
              onPress={() => void apply()}
              aria-label={t(replace ? "arApply" : "attach")}
            >
              {busy ? <Spinner size="sm" /> : <Check />}
              {t(replace ? "arApply" : "attach")} · {chosen.length}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
