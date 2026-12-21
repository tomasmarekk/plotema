import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, ProgressBar, Spinner } from "@heroui/react"
import { FileCheck2, FolderOpen, Pause, Play, X } from "lucide-react"
import { call } from "./api"
import { assetKind } from "./assetType"
import { AssetGlyph, DocumentDownload, AssetMedia, KindFilter } from "./AssetBrowser"
import { mediaSize, type AssetIndex } from "./assetIndex"
import { failure, useT, type Key } from "./i18n"
import { checkFiles, createFileScan, type CatalogItem, type CheckState } from "./mediaCheckModel"
import { checkLibrary, chooseLibrary, forgetLibrary, savedLibrary, supportsLibraries, type Library } from "./mediaLibrary"
import { Popup, Icon } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./media-check.css"

type Props = {
  id: string
  revision: number
  local?: CatalogItem[]
  index?: AssetIndex
  close: () => void
}
type Page = { rows: CatalogItem[]; total: number }
const types = { all: "all", audio: "audio", image: "image", document: "documents" } as const
type Filter = keyof typeof types | CheckState
const checks = {
  mcMatch: "mcMatch",
  mcRenamed: "mcRenamed",
  mcChanged: "mcChanged",
  mcMissing: "mcMissing",
  mcUnknown: "mcUnknown",
} as const satisfies Record<CheckState, Key>

// Opening the last visible row can put its controls below the dialog.
// The player can change size again once its media finishes loading.
function revealPreview(element: HTMLDivElement | null) {
  if (!element) return
  const observer = new ResizeObserver(() => element.scrollIntoView({ block: "nearest" }))
  observer.observe(element)
  return () => observer.disconnect()
}

export default function MediaCheck(props: Props) {
  // A local catalog is captured when the dialog opens. Saving the working
  // document must not cancel an in-flight comparison. Remote pages belong
  // to a specific revision and must never reuse another revision's results.
  const source = props.local ? undefined : props.revision
  return <Comparison key={JSON.stringify([props.id, source])} {...props} remoteRevision={source} />
}

function Comparison({ id, revision, local, index, close, remoteRevision }: Props & { remoteRevision?: number }) {
  const t = useT()
  const [items, show] = useState<CatalogItem[] | undefined>(() => local?.map((asset) => {
    const cue = index?.uses.get(asset.id)?.find((row) => row.ref.kind === "cue")
    return cue ? { ...asset, cue } : asset
  }))
  const [loading, load] = useState("")
  const [error, fail] = useState<unknown>()
  const [query, search] = useState("")
  const [filter, choose] = useState<Filter>("all")
  const [report, publish] = useState<Awaited<ReturnType<typeof checkFiles>>>()
  const [progress, count] = useState<{ done: number; total: number; paused: boolean }>()
  const [active, preview] = useState("")
  const [library, remember] = useState<Library | null>()
  const [libraryError, warn] = useState(false)
  const [updating, updateFolder] = useState(false)
  const supported = supportsLibraries()
  useEffect(() => {
    if (!supported) return
    let live = true
    void savedLibrary(id).then((value) => {
      if (live) remember(value ?? null)
    }).catch(() => {
      if (live) warn(true)
    })
    return () => { live = false }
  }, [id, supported])
  const file = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const job = useRef<ReturnType<typeof createFileScan> | null>(null)
  useEffect(() => {
    let live = true
    folder.current?.setAttribute("webkitdirectory", "")
    async function catalog() {
      if (remoteRevision === undefined) return
      const all: CatalogItem[] = []
      while (live) {
        const { rows, total } = await call<Page>("scriptMediaPage", {
          id, revision: remoteRevision, offset: all.length, withCues: true,
        })
        if (!live) return
        all.push(...rows)
        if (all.length === total) {
          show(all)
          return
        }
        if (!rows.length || all.length > total) throw { code: "storage" }
        load(all.length + " / " + total)
      }
    }
    void catalog().catch((e) => {
      if (live) fail(e)
    })
    return () => {
      live = false
      job.current?.abort()
    }
  }, [id, remoteRevision])

  function reset() {
    job.current?.abort()
    warn(false)
    publish(undefined)
    count(undefined)
    choose("all")
    search("")
    preview("")
  }
  async function changeFolder(forget: boolean) {
    updateFolder(true)
    try {
      if (forget) {
        await forgetLibrary(id)
        remember(null)
      } else {
        const picked = await chooseLibrary(id)
        if (!picked) return
        remember(picked)
      }
      reset()
      fail(undefined)
    } catch {
      warn(true)
    } finally {
      updateFolder(false)
    }
  }

  async function verify(input?: HTMLInputElement) {
    const files = input?.files
    if (!items || (input ? !files?.length : !library)) return
    const total = files?.length ?? 0
    reset()
    fail(undefined)
    const run = createFileScan()
    job.current = run
    // Release the selection immediately on Cancel, including during a slow
    // disk read. A new scan may start before that read finally resolves.
    if (input) run.signal.addEventListener("abort", () => { input.value = "" }, { once: true })
    const update = (done: number) => count({ done, total, paused: !!run.waiting() })
    update(0)
    try {
      const result = files
        ? await checkFiles(items, files, run.signal, update, run.waiting)
        : await checkLibrary(id, library!, items, run, update)
      if (!run.signal.aborted) publish(result)
    } catch (e) {
      if (!run.signal.aborted) {
        if (input) fail(e)
        else warn(true)
      }
    } finally {
      if (job.current === run) {
        if (input) input.value = ""
        job.current = null
        if (!run.signal.aborted) count(undefined)
      }
    }
  }

  const rows = useMemo(() => {
    const key = query.trim().normalize("NFC").toLowerCase()
    return (items ?? []).filter((a) => {
      const match = report?.matches.get(a.id)
      if (filter === "audio" || filter === "image" || filter === "document") {
        if (assetKind(a.mime) !== filter) return false
      } else if (filter !== "all" && match?.state !== filter) return false
      return (
        !key || [a.name, a.cue?.label, a.cue?.detail, match?.name, a.hash].some((s) => s?.normalize("NFC").toLowerCase().includes(key))
      )
    })
  }, [items, filter, query, report])
  const result = useMemo(() => {
    const matchedHashes = new Set<string>()
    let same = 0
    let bytes = 0
    for (const a of items ?? []) {
      bytes += a.bytes
      if (report?.matches.get(a.id)?.copies) {
        same++
        matchedHashes.add(a.hash)
      }
    }
    return { same, bytes, shared: same > matchedHashes.size }
  }, [items, report])
  const selected = useRef<HTMLButtonElement>(null)
  const pick = (a: Filter) => {
    choose(a)
    preview("")
  }
  return (
    <Popup title={t("mcCheck")} close={close} wide>
      <div className="media-check">
        <div className="mc-summary row">
          <div className="mc-caption">
            <strong>
              {t("assets")} · {items?.length ?? loading}
            </strong>
            <small>
              {mediaSize(result.bytes)} · {t("revision")} {revision}
            </small>
          </div>
          {progress ? (
            <div className="mc-actions row">
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  const paused = !progress.paused
                  job.current?.setPaused(paused)
                  count({ ...progress, paused })
                }}
              >
                {progress.paused ? <Play size={15} /> : <Pause size={15} />}
                {t(progress.paused ? "continue" : "tmPause")}
              </Button>
              <Button size="sm" variant="ghost" onPress={reset}>
                {t("cancel")}
              </Button>
            </div>
          ) : (
            <div className="mc-actions row">
              <Button
                size="sm"
                variant="secondary"
                isDisabled={updating || !items?.length}
                onPress={() => file.current?.click()}
              >
                <FileCheck2 size={15} />
                {t("mcFiles")}
              </Button>
              <Button size="sm" isDisabled={updating || !items?.length} onPress={() => folder.current?.click()}>
                <FolderOpen size={15} />
                {t("mcFolder")}
              </Button>
            </div>
          )}
        </div>
        <div hidden>
          <Input
            type="file"
            multiple
            aria-label={t("mcFiles")}
            ref={file}
            onChange={(e) => void verify(e.target)}
          />
          <Input
            type="file"
            multiple
            aria-label={t("mcFolder")}
            ref={folder}
            onChange={(e) => void verify(e.target)}
          />
        </div>
        <small>{t("mcHelp")}</small>
        {supported && library !== undefined && !progress && (
          <div className="mc-library row">
            <div className="mc-caption">
              {library && <strong dir="auto">{library.name || t("mcFolder")}</strong>}
              <small>{t(library ? "mcSavedHere" : "mcRememberHelp")}</small>
            </div>
            <div className="mc-actions row">
              {library && (
                <Button size="sm" isDisabled={updating || !items?.length} onPress={() => void verify()}>
                  <FileCheck2 size={15} />
                  {t("mcScan")}
                </Button>
              )}
              <Button size="sm" variant="secondary" isDisabled={updating || !items?.length} onPress={() => void changeFolder(false)}>
                {!library && <FolderOpen size={15} />}
                {t(library ? "mcRemap" : "mcRemember")}
              </Button>
              {library && (
                <Button size="sm" variant="ghost" isDisabled={updating} onPress={() => void changeFolder(true)}>
                  {t("mcForget")}
                </Button>
              )}
            </div>
          </div>
        )}
        {libraryError && <p role="alert">{t("mcReconnect")}</p>}
        {!!error && <p role="alert">{failure(t, error)}</p>}
        {!error && !items && (
          <div className="row" role="status">
            <Spinner size="sm" />
            {loading || t("loading")}
          </div>
        )}
        {progress && (
          <ProgressBar
            aria-label={progress.paused ? t("mcCheck") + " · " + t("glPaused") : t("mcCheck")}
            valueLabel={progress.total ? progress.done + " / " + progress.total : String(progress.done)}
            isIndeterminate={!progress.total}
            value={progress.total ? progress.done : undefined}
            maxValue={progress.total || undefined}
            className="mc-progress"
            size="sm"
          >
            <span>{t(progress.paused ? "glPaused" : "mcSelectedFiles")}</span>
            <span>{progress.done}{progress.total ? " / " + progress.total : ""}</span>
            <ProgressBar.Track>
              <ProgressBar.Fill />
            </ProgressBar.Track>
          </ProgressBar>
        )}
        {report && (
          <div role="status" className="mc-total row">
            <strong>
              {t("mcMatchedAssets")} · {result.same} / {items?.length}
            </strong>
            <small>
              {t("mcSelectedFiles")} · {report.files}
            </small>
            {!!report.failed && (
              <small>
                {t("mcUnknown")} · {report.failed}
              </small>
            )}
            <span className="spacer" />
            <Icon label={t("clear")} run={reset}>
              <X />
            </Icon>
            {result.shared && <small className="mc-shared">{t("mcSharedContent")}</small>}
          </div>
        )}
        {items && (
          <>
            <div className="mc-tools row">
              <WorldSearch
                label={t("filter")}
                value={query}
                update={(v) => {
                  search(v)
                  preview("")
                }}
              />
              {report ? (
                <KindFilter<Filter>
                  label={t("arFilter")}
                  items={{ ...types, ...checks }}
                  value={filter}
                  set={pick}
                />
              ) : (
                <KindFilter<keyof typeof types>
                  label={t("arFilter")}
                  items={types}
                  value={filter === "audio" || filter === "image" || filter === "document" ? filter : "all"}
                  set={pick}
                />
              )}
              <small>
                {rows.length} / {items.length}
              </small>
            </div>
            <div className="mc-list">
              <Windowed key={JSON.stringify([filter, query])} items={rows} size={10} label={t("assets")}>
                {(a) => {
                  const hit = report?.matches.get(a.id)
                  const expanded = active === a.id
                  return (
                    <Fragment key={a.id}>
                      <Button
                        ref={expanded ? selected : undefined}
                        variant={expanded ? "secondary" : "ghost"}
                        className="mc-item"
                        aria-pressed={expanded}
                        onPress={() => preview(expanded ? "" : a.id)}
                      >
                        <AssetGlyph mime={a.mime} />
                        <span>
                          {a.cue && (
                            <bdi className="ellipsis" title={a.cue.label + (a.cue.detail ? " · " + a.cue.detail : "")}>
                              {a.cue.label}{a.cue.detail && " · " + a.cue.detail}
                            </bdi>
                          )}
                          <bdi className="ellipsis" title={a.name}>
                            {a.name}
                          </bdi>
                          <small className="ellipsis" title={a.hash}>
                            {a.mime} · {mediaSize(a.bytes)} · {a.hash.slice(0, 12)}
                          </small>
                        </span>
                        {hit && (
                          <span data-check={hit.state}>
                            <bdi>
                              {t(hit.state)}
                              {hit.copies > 1 ? " × " + hit.copies : ""}
                            </bdi>
                            {hit.name && (
                              <small className="ellipsis" title={hit.name}>
                                {hit.name}
                              </small>
                            )}
                          </span>
                        )}
                      </Button>
                      {expanded && (
                        <div ref={revealPreview} className="mc-preview">
                          {assetKind(a.mime) === "document" ? <DocumentDownload asset={a} /> : <AssetMedia asset={a} />}
                          <Icon label={t("close")} run={() => {
                            selected.current?.focus()
                            preview("")
                          }}>
                            <X />
                          </Icon>
                        </div>
                      )}
                    </Fragment>
                  )
                }}
              </Windowed>
              {!rows.length && <p>{t("noResults")}</p>}
            </div>
          </>
        )}
      </div>
    </Popup>
  )
}
