import { useMemo, useState, useRef, useEffect } from "react"
import { Button, Modal, Spinner, Input } from "@heroui/react"
import { ArrowRight, Check, CircleAlert, FileAudio, Link2, Replace, Unlink, Upload, X } from "lucide-react"
import { useT, failure, type Key } from "./i18n"
import type { Project, Asset } from "./model"
import { call } from "./api"
import { localReplacement, uploadMedia, mimeTypes } from "./media"
import { Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { assetKind } from "./assetType"
import { AssetGlyph, AssetList, AssetMedia, KindFilter, SampleMedia, type Meter, type Report } from "./AssetBrowser"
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
import { PagedCandidates, usePagedLinks, type LinkMode, type PagedLinks } from "./PagedLinks"
import { Pager } from "./ScriptRoster"
import type { CatalogItem } from "./mediaCheckModel"
import "./assetLinks.css"

function CompareFile({
  asset,
  label,
  file,
  mime,
  report,
}: {
  asset?: CatalogItem
  label: string
  file?: File
  mime?: string
  report?: Report
}) {
  const t = useT()
  return (
    <section className="ar-sample">
      <small>{label}</small>
      <div>
        {asset ? (
          assetKind(asset.mime) === "document" || (!file && isImage(asset)) ? (
            <AssetMedia asset={asset} />
          ) : (
            <SampleMedia key={asset.hash} asset={asset} file={file} report={report} />
          )
        ) : (
          <AssetGlyph mime={mime ?? "image/png"} />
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

type Assets = {
  asset: CatalogItem
  mode: LinkMode
  close: () => void
} & (
  | { project: Project; index: AssetIndex; finish: (project: Project, target: string) => void; paged?: undefined }
  | { paged: PagedLinks; project?: undefined; index?: undefined; finish?: undefined }
)

export function AssetLinks({ project, asset, index, mode, close, finish, paged }: Assets) {
  const t = useT()
  const [picked, choose] = useState<CatalogItem>()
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
  const replace = mode === "replace"
  const detach = mode === "detach"
  const title = t(detach ? "arDetach" : replace ? "arReplace" : "arAttach")
  const action = t(detach ? "detach" : replace ? "arApply" : "attach")
  const candidates = useMemo(
    () => (project?.assets ?? []).filter((a) => compatible(asset, a)),
    [project?.assets, asset],
  )
  const target = replace ? (local?.asset ?? picked) : asset
  function selectFile(file?: CatalogItem) {
    preview(undefined)
    duplicate(false)
    choose(file)
    warn(undefined)
  }
  async function loadFile(file: File) {
    selectFile()
    read(true)
    try {
      const next = await localReplacement(file, asset)
      if (next.hash === asset.hash) {
        duplicate(true)
        return
      }
      const match = paged
        ? (await call<{ asset?: Asset }>("scriptCharacters", {
            id: paged.id, revision: paged.revision, view: { kind: "file", hash: next.hash },
          })).asset
        : candidates.find((a) => a.hash === next.hash)
      if (match) choose(match)
      else preview({ file, asset: next })
    } catch (e) {
      warn(e)
    } finally {
      read(false)
    }
  }
  const remote = usePagedLinks(paged, asset.id, mode, target, local, query, kind, only)
  const { page } = remote
  useEffect(() => {
    if (only && page?.selected === 0 && !remote.pending) limit(false)
  }, [only, page, remote.pending])
  const rows = useMemo(
    () => !index ? [] : (mode === "attach" ? unlinked(index, asset.id) : (index.uses.get(asset.id) ?? [])),
    [index, mode, asset.id],
  )
  const known = useMemo(
    () => new Set(page ? page.rows.filter((r) => r.known).map((r) => refKey(r.ref)) :
      index?.uses.get(target?.id ?? "")?.map((r) => refKey(r.ref))),
    [index, target, page],
  )
  const chosen = rows.filter((r) => selected.has(refKey(r.ref)))
  const count = page?.selected ?? chosen.length
  const total = page?.total ?? rows.length
  const hasPlans = page?.plans ?? chosen.some((r) => r.ref.kind === "floor" || r.primary === "arMap")
  const hasCues = page ? page.maxStart != null : chosen.some((r) => r.ref.kind === "cue")
  const [length, measure] = useState<Meter>()
  const tooShort = (row: MediaUse) =>
    !!length &&
    length.hash === target?.hash &&
    row.offset != null &&
    (row.offset >= length.duration || row.offset + (row.duration ?? 0) > length.duration)
  const duration = length?.hash === target?.hash ? length?.duration : undefined
  const pastEnd = duration != null && (page
    ? page.maxStart != null && page.maxStart >= duration
    : chosen.some((row) => row.offset != null && row.offset >= duration))
  const short = page ? !!duration && (pastEnd || page.maxEnd > duration) : chosen.filter(tooShort).length
  const filters = useMemo(() => {
    const values: Partial<Record<LinkKind | "all", Key>> = { all: "all" }
    for (const key of page?.kinds ?? []) values[key] = linkKinds[key]
    if (kind !== "all") values[kind] = linkKinds[kind]
    for (const { ref } of rows) values[ref.kind] = linkKinds[ref.kind]
    return values
  }, [rows, page, kind])
  const term = query.normalize("NFC").toLowerCase().trim()
  const visible = page?.rows ?? rows.filter(
    (row) =>
      (!only || selected.has(refKey(row.ref))) &&
      (kind === "all" || row.ref.kind === kind) &&
      (!term || usesText(row).includes(term) || t(linkKinds[row.ref.kind]).toLowerCase().includes(term)),
  )
  const matches = page?.matches ?? visible.length
  const marked = page?.marked ?? visible.filter((row) => selected.has(refKey(row.ref))).length
  const selectedKeys = page ? new Set(page.rows.filter((row) => row.selected).map((row) => refKey(row.ref))) : selected
  const mark = (group: MediaUse[], value: boolean) => {
    if (paged) {
      warn(undefined)
      remote.mark(group[0].ref, value)
      return
    }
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
  const canSave = !busy && !reading && !!target && !!count && !pastEnd && !remote.pending && !remote.error
  async function apply() {
    if (!canSave || !target) return
    wait(true)
    warn(undefined)
    try {
      if (paged) return await remote.apply()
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
        source: mode === "attach" ? undefined : asset.id,
        target: detach ? undefined : targetId,
        detach: detach || undefined,
        links: chosen.map((r) => r.ref),
      })
      finish(result, targetId)
    } catch (e) {
      warn(e)
      wait(false)
    }
  }
  const Mark = detach ? Unlink : replace ? Replace : Link2
  const issue = error ?? remote.error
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
              <div className="ar-compare" data-audio={assetKind(asset.mime) === "audio"}>
                <CompareFile asset={asset} label={t(replace ? "findBefore" : "file")} />
                {replace && (
                  <>
                    <ArrowRight />
                    <CompareFile
                      asset={target}
                      file={local?.file}
                      mime={asset.mime}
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
                        .filter((m) => assetKind(m) === assetKind(asset.mime))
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
                  {paged ? (
                    <PagedCandidates pin={paged} excludeId={asset.id} selected={target?.id} choose={selectFile} />
                  ) : candidates.length ? (
                    <AssetList assets={candidates} selected={target?.id} select={selectFile} />
                  ) : (
                    <p>{t("fileTypes")}</p>
                  )}
                </div>
              ) : (
                <p>{t(detach ? "arDetachHint" : "arAttachHint")}</p>
              )}
            </aside>
            <section className="ar-uses">
              <div className="ar-controls">
                <div className="row">
                  <strong>
                    {t(mode === "attach" ? "arDest" : "usage")} · {total}
                  </strong>
                  <span className="spacer" />
                  <Button
                    size="sm"
                    variant={only ? "secondary" : "ghost"}
                    aria-pressed={only}
                    isDisabled={!count}
                    onPress={() => {
                      reset()
                      limit(!only)
                    }}
                  >
                    {t("cnSelected")} <b>{count}</b>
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
                {!!matches && (!paged || !only) && (
                  <SelectionMark
                    label={t("arPick")}
                    checked={marked === matches}
                    partial={!!marked && marked < matches}
                    set={(v) => paged ? remote.markMatches(v) : mark(visible, v)}
                    caption
                  />
                )}
                {page && matches > page.pageSize ? (
                  <Pager roster step={page.pageSize} offset={remote.offset} count={matches} move={remote.move} />
                ) : <small>{matches}</small>}
                {remote.pending && <Spinner size="sm" aria-label={t("loading")} />}
                <span className="spacer" />
                {(!!count || (!!remote.error && remote.canClear)) && (
                  <Button size="sm" variant="ghost" onPress={() => { if (paged) { remote.clear(); limit(false) } else mark(chosen, false) }}>
                    {t("cbClear")}
                  </Button>
                )}
              </div>
              <div className="ar-scroll" key={kind + "/" + query + "/" + only + "/" + remote.offset}>
                {!visible.length && !remote.pending && !remote.error && (
                  <div className="ar-none">
                    <p>{t(total ? "noResults" : "arNone")}</p>
                    {!!total && (
                      <Button size="sm" variant="tertiary" onPress={reset}>
                        {t("ctClear")}
                      </Button>
                    )}
                  </div>
                )}
                <Windowed items={visible} size={paged ? 40 : 30} label={t("usage")}>
                  {(row) => {
                    const key = refKey(row.ref),
                      active = selectedKeys.has(key)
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
                            {row.offset != null && (
                              <small>
                                <FileAudio />
                                {t("arOffset")} · {(row.offset / 1000).toFixed(3)} s
                                {row.duration != null &&
                                  " · " + t("eventDuration") + " " + (row.duration / 1000).toFixed(3) + " s"}
                              </small>
                            )}
                            {tooShort(row) && (
                              <span className="ar-short">
                                <CircleAlert />
                                {t("arShort")}
                              </span>
                            )}
                            {(row.primary || (replace && known.has(key))) && (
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
          {!!issue && (
            <div role="alert" className="ar-issue">
              <CircleAlert />
              {failure(t, issue)}
            </div>
          )}
          <Modal.Footer className="row ar-footer">
            <div>
              <strong>
                {t("findChosen")} · {count} / {total}
              </strong>
              <p>
                {!!page?.merging && <span>{t("arMerge")} · {page.merging} · </span>}
                {detach ? t(hasCues ? "arDetachCue" : "arDetachHint") : short ? (
                  <span className="ar-short">
                    {t("arShort")}{typeof short === "number" && " · " + short}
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
              aria-label={action}
            >
              {busy ? <Spinner size="sm" /> : <Check />}
              {action} · {count}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
