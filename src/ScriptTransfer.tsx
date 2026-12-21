import { useEffect, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { invoke } from "@tauri-apps/api/core"
import { call, desktop, downloadScript, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Popup } from "./ui"

type Props = {
  id: string
  revision: number
  title: string
  close: (refresh?: boolean) => void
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
  progress: (value: string) => void,
) {
  const parts: Blob[] = []
  let offset = 0
  let count: number | undefined
  for (;;) {
    const part = await call<Part>("scriptTransfer", { id, revision, offset }, signal)
    signal.throwIfAborted()
    count ??= part.count
    if (
      part.id !== id || part.revision !== revision || part.offset !== offset || part.count !== count ||
      !Number.isSafeInteger(count) || !Number.isSafeInteger(part.next) || part.next <= offset ||
      part.next > count || !part.text.endsWith("\n")
    ) throw { code: "conflict" }
    parts.push(new Blob([part.text]))
    offset = part.next
    if (offset === count) return parts
    progress(offset + " / " + count)
  }
}

export function ScriptTransfer({ id, revision, title, close }: Props) {
  const t = useT()
  const controller = useRef<AbortController | null>(null)
  const [progress, update] = useState<string>()
  const [error, fail] = useState<unknown>()
  const stale = (error as Failure)?.code === "conflict"
  useEffect(() => () => controller.current?.abort(), [id, revision])
  const cancel = () => {
    controller.current?.abort()
    close(stale)
  }
  async function save() {
    if (controller.current) return
    const job = new AbortController()
    controller.current = job
    fail(undefined)
    update("")
    try {
      const parts = await collect(id, revision, job.signal, update)
      if (!job.signal.aborted) {
        downloadScript(title, parts)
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
  if (progress !== undefined)
    return (
      <Popup title={heading} close={cancel}>
        {summary}
        <div className="row" role="status">
          <Spinner aria-hidden="true" />
          {progress ? t("scenes") + " " + progress : t("loading")}
        </div>
        <Button type="button" variant="secondary" onPress={cancel}>{t("cancel")}</Button>
      </Popup>
    )
  return (
    <Popup
      title={heading}
      button={t(stale ? "mergeUpdate" : error ? "retry" : "export")}
      close={cancel}
      submit={async () => {
        if (stale) return close(true)
        if (!desktop) {
          void save()
          return
        }
        const saved = await invoke<string | null>("paged_script", {
          request: { action: "export", id, revision },
        })
        if (saved) close()
      }}
    >
      {summary}
      <p>{t("pgTransfer")}</p>
      {!!error && <p role="alert">{failure(t, error)}</p>}
    </Popup>
  )
}
