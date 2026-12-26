import { useContext, useEffect, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { invoke } from "@tauri-apps/api/core"
import { call, desktop, downloadScript, scriptUploadLimit, type Failure } from "./api"
import { mediaSize } from "./assetIndex"
import { failure, Language, useT } from "./i18n"
import { Popup, SelectionMark } from "./ui"

type Props = {
  id: string
  revision: number
  title: string
  close: (refresh?: boolean) => void
}

type Catalog = {
  id: string
  revision: number
  assets: number
  files: number
  bytes: number
}

type Part = {
  id: string
  revision: number
  offset: number
  next: number
  count: number
  text: string
}

// Blob parts avoid a document-sized JS string. Never publish a partial
// script, including after a cancelled request or a change of access.
async function collect(
  id: string,
  revision: number,
  signal: AbortSignal,
  includeMedia: boolean,
  progress: (offset: number, count: number) => void,
) {
  const parts: Blob[] = []
  let offset = 0
  let bytes = 0
  let count: number | undefined
  for (;;) {
    const part = await call<Part>("scriptTransfer", { id, revision, offset, includeMedia: includeMedia || undefined }, signal)
    signal.throwIfAborted()
    count ??= part.count
    if (
      part.id !== id || part.revision !== revision || part.offset !== offset || part.count !== count ||
      !Number.isSafeInteger(count) || !Number.isSafeInteger(part.next) || part.next <= offset ||
      part.next > count || !part.text.endsWith("\n")
    ) throw { code: "conflict" }
    const blob = new Blob([part.text])
    bytes += blob.size
    if (includeMedia && bytes > scriptUploadLimit) throw { code: "pgBundleSize" }
    parts.push(blob)
    offset = part.next
    if (offset === count) return parts
    progress(offset, count)
  }
}

export function ScriptTransfer({ id, revision, title, close }: Props) {
  const t = useT()
  const locale = useContext(Language)
  const [includeMedia, include] = useState(false)
  const [catalog, describe] = useState<Catalog>()
  const controller = useRef<AbortController | null>(null)
  const [progress, update] = useState<string>()
  const [error, fail] = useState<unknown>()
  const stale = (error as Failure)?.code === "conflict"
  useEffect(() => () => controller.current?.abort(), [id, revision])
  const cancel = () => {
    controller.current?.abort()
    close(stale)
  }
  async function selectMedia(checked: boolean) {
    controller.current?.abort()
    controller.current = null
    include(checked)
    describe(undefined)
    fail(undefined)
    if (!checked) return
    const job = new AbortController()
    controller.current = job
    try {
      const info = await call<Catalog>("scriptTransfer", { id, revision, summary: true }, job.signal)
      if (info.id !== id || info.revision !== revision) throw { code: "conflict" }
      if (!job.signal.aborted) describe(info)
    } catch (e) {
      if (!job.signal.aborted) fail(e)
    } finally {
      if (controller.current === job) controller.current = null
    }
  }
  async function save() {
    if (controller.current) return
    const job = new AbortController()
    controller.current = job
    fail(undefined)
    update("")
    try {
      const files = catalog?.files ?? 0
      const parts = await collect(id, revision, job.signal, includeMedia, (next, count) => {
        if (next <= files) update(t("pgMediaFiles") + " " + next + " / " + files)
        else update(t("scenes") + " " + (next - files) + " / " + (count - files))
      })
      if (!job.signal.aborted) {
        downloadScript(title, parts, includeMedia)
        close()
      }
    } catch (e) {
      if (!job.signal.aborted) fail(e)
    } finally {
      if (controller.current === job) controller.current = null
      if (!job.signal.aborted) update(undefined)
    }
  }
  const heading = t("export") + " · .jsonl"
  const summary = <strong>{title} · {t("revision")} {revision}</strong>
  const tooLarge = catalog && catalog.bytes > 128 * 1024 * 1024
  if (progress !== undefined)
    return (
      <Popup title={heading} close={cancel}>
        {summary}
        <div className="row" role="status">
          <Spinner aria-hidden="true" />
          {progress || t("loading")}
        </div>
        <Button type="button" variant="secondary" onPress={cancel}>{t("cancel")}</Button>
      </Popup>
    )
  return (
    <Popup
      title={heading}
      button={t(stale ? "mergeUpdate" : error ? "retry" : "export")}
      close={cancel}
      disabled={!stale && (!!tooLarge || (includeMedia && !catalog && !error))}
      submit={async () => {
        if (stale) return close(true)
        if (includeMedia && !catalog) return selectMedia(true)
        if (!desktop) {
          void save()
          return
        }
        const saved = await invoke<string | null>("paged_script", {
          request: { action: "export", id, revision, includeMedia },
        })
        if (saved) close()
      }}
    >
      {summary}
      <SelectionMark label={t("pgIncludeMedia")} checked={includeMedia} set={selectMedia} caption />
      <p>{t(includeMedia ? "pgWithFiles" : "pgTransfer")}</p>
      {includeMedia && !catalog && !error && <Spinner aria-label={t("loading")} />}
      {catalog && (
        <small role="status">
          {t("assets")} {catalog.assets.toLocaleString(locale)} · {t("pgMediaFiles")} {catalog.files.toLocaleString(locale)} · {mediaSize(catalog.bytes)}
        </small>
      )}
      {tooLarge && <p role="alert">{t("bundleLimit")}</p>}
      {!!error && <p role="alert">{failure(t, error)}</p>}
    </Popup>
  )
}
