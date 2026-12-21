import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Checkbox, Chip, Input, Pagination, Spinner } from "@heroui/react"
import { FileUp, Minus, Plus } from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, languages, useT, useGridLabels } from "./i18n"

import { dialogueRows, editText, updateLines } from "./grid"
import { uid, type Project } from "./model"
import type { SavedRevision } from "./ScriptRewrite"
import { Popup, Menu } from "./ui"
import "./impact.css"

const labels = {
  ready: "csvReady",
  conflict: "csvConflict",
  stale: "csvStale",
  unknown: "csvUnknown",
  unchanged: "csvUnchanged",
  empty: "csvEmpty",
} as const
type Status = keyof typeof labels
type Row = {
  id: string
  before: string
  after: string
  status: Status
  context?: { scene: string; speaker: string; source: string }
}
type Preview = { locale: string; rows: Row[] }
type Script = {
  id: string
  revision: number
  saved: (receipt: SavedRevision, base: number) => void
  refresh: () => void
  denied: () => void
}
type Props = { close: () => void } & (
  | { project: Project; change: (p: Project) => void; script?: never }
  | { project?: never; change?: never; script: Script }
)
const perPage = 12

export function TranslationImport({ project, change, close, script }: Props) {
  const t = useT(),
    l = useGridLabels()
  const [preview, set] = useState<Preview>()
  const [selected, mark] = useState(new Set<string>())
  const [filter, show] = useState<Status | "all">("all")
  const [page, go] = useState(0)
  const [busy, wait] = useState(false)
  const [error, fail] = useState("")
  const [revision, version] = useState(script?.revision)
  const [conflict, outdated] = useState(false)
  const [reviewed, snapshot] = useState(project)
  const stale = conflict || (!!preview && project !== reviewed)
  const input = useRef<HTMLInputElement>(null)
  const [filename, name] = useState("")
  const csv = useRef("")
  const attempt = useRef<{ key: string; requestId: string } | null>(null)
  const task = useRef<AbortController | null>(null)
  useEffect(() => () => task.current?.abort(), [])
  const source = useMemo(
    () => project && new Map(dialogueRows(project).map((row) => [row.id, row])),
    [project],
  )
  const counts = useMemo(() => {
    const counts = new Map<Status, number>()
    for (const row of preview?.rows ?? []) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
    return counts
  }, [preview])
  const rows = useMemo(
    () => preview?.rows.filter((r) => filter === "all" || r.status === filter) ?? [],
    [preview, filter],
  )
  const start = page * perPage
  function report(error: unknown) {
    const code = (error as Failure)?.code
    if (script && code === "forbidden") return script.denied()
    if (script && code === "conflict") outdated(true)
    fail(failure(t, error))
  }
  async function load(file?: File, reload = false) {
    if (busy) return
    go(0)
    set(undefined)
    mark(new Set())
    fail("")
    show("all")
    if (!file && !reload) return
    if (file && (file.size > 8 * 1024 * 1024 || !file.name.toLowerCase().endsWith(".csv")))
      return fail(t("importError"))
    const controller = new AbortController()
    task.current = controller
    const { signal } = controller
    wait(true)
    try {
      if (file) {
        const data = await file.arrayBuffer()
        if (signal.aborted) return
        try {
          csv.current = new TextDecoder("utf-8", { fatal: true }).decode(data)
        } catch {
          return fail(t("csvEncoding"))
        }
      }
      let base = revision
      if (script && reload) {
        const latest = await call<{ revision: number }>("scriptPage", { id: script.id }, signal)
        base = latest.revision
        version(base)
        outdated(false)
      }
      const next = await call<Preview>(script ? "scriptTranslationCsvPreview" : "translations", {
        ...(script ? { id: script.id, revision: base } : { project }),
        text: csv.current,
      }, signal)
      if (signal.aborted) return
      attempt.current = null
      snapshot(project)
      mark(new Set(next.rows.filter((r) => r.status === "ready").map((r) => r.id)))
      set(next)
    } catch (error) {
      if (!signal.aborted) report(error)
    } finally {
      wait(false)
    }
  }

  async function apply() {
    if (!preview || stale || busy) return
    if (script) {
      if (!revision) return
      const picked = preview.rows.filter((r) => selected.has(r.id))
      const unit = ({ id }: Row) => ({ kind: "block" as const, id })
      const keys = picked.map(unit)
      const overrides = picked.filter((r) => r.status === "conflict").map(unit)
      const key = JSON.stringify([revision, keys, overrides])
      if (attempt.current?.key !== key) attempt.current = { key, requestId: uid() }
      wait(true)
      fail("")
      try {
        const receipt = await commitScriptRevision<SavedRevision>("applyScriptTranslationCsv", {
          id: script.id,
          revision,
          text: csv.current,
          locale: preview.locale,
          selected: keys,
          overrides,
          requestId: attempt.current.requestId,
        })
        if (receipt.id !== script.id || receipt.revision !== revision + 1) throw { code: "conflict" }
        script.saved(receipt, revision)
      } catch (error) {
        report(error)
      } finally {
        wait(false)
      }
      return
    }
    const changes = new Map(
      preview.rows
        .filter((r) => (r.status === "ready" || r.status === "conflict") && selected.has(r.id))
        .map((r) => [r.id, r.after]),
    )
    const next = updateLines(project, new Set(changes.keys()), (b) =>
      editText(b, changes.get(b.id)!, preview.locale),
    )
    await call("validate", { project: next })
    change(next)
    close()
  }
  return (
    <Popup
      title={t("translations")}
      wide
      close={() => {
        close()
        if (script && (revision !== script.revision || conflict)) script.refresh()
      }}
      leading={conflict && (
        <Button size="sm" variant="tertiary" isDisabled={busy} onPress={() => void load(undefined, true)}>
          {t("latest")}
        </Button>
      )}
      submit={apply}
      disabled={!selected.size || busy || stale}
      button={t("import") + " · " + selected.size}
    >
      <p>{t("translationHint")}</p>
      <div className="impact-file">
        <Input
          ref={input}
          hidden
          type="file"
          accept=".csv"
          aria-label={t("chooseFile")}
          disabled={busy || conflict}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ""
            if (!file) return
            name(file.name)
            void load(file)
          }}
        />
        <Button size="sm" variant="tertiary" isDisabled={busy || conflict} onPress={() => input.current?.click()}>
          <FileUp />
          {t("chooseFile")}
        </Button>
        <span className="ellipsis" dir="auto" title={filename}>{filename}</span>
      </div>
      {busy && <Spinner />}
      {(stale || error) && (
        <p role="alert">{conflict ? t("readerNewer") : stale ? t("staleEdit") : error}</p>
      )}
      {preview && (
        <section className="impact" inert={busy || stale}>
          <div className="impact-row">
            <strong>
              {languages[preview.locale] ?? preview.locale} · {selected.size} / {preview.rows.length}
            </strong>
            {script && <small>{t("revision")} {revision}</small>}
            <Menu
              label={t("filter")}
              select={(key) => {
                show(key as Status | "all")
                go(0)
              }}
              items={[
                { id: "all", label: t("all") + " · " + preview.rows.length },
                ...Array.from(counts, ([key, count]) => ({ id: key, label: t(labels[key]) + " · " + count })),
              ]}
            >
              {filter === "all" ? t("filter") : t(labels[filter])} ▾
            </Menu>
            {rows.length > perPage && (
              <Pagination size="sm" aria-label={t("lines")}>
                <Pagination.Summary>
                  {start + 1}–{Math.min(rows.length, start + perPage)} / {rows.length}
                </Pagination.Summary>
                <Pagination.Content>
                  <Pagination.Item>
                    <Pagination.Previous
                      aria-label={l("previous")}
                      isDisabled={!page}
                      onPress={() => go(page - 1)}
                    >
                      <Pagination.PreviousIcon />
                    </Pagination.Previous>
                  </Pagination.Item>
                  <Pagination.Item>
                    <Pagination.Next
                      aria-label={l("next")}
                      isDisabled={start + perPage >= rows.length}
                      onPress={() => go(page + 1)}
                    >
                      <Pagination.NextIcon />
                    </Pagination.Next>
                  </Pagination.Item>
                </Pagination.Content>
              </Pagination>
            )}
          </div>
          {rows.slice(start, start + perPage).map(({ id, status, before, after, context }, i) => {
            const row = source?.get(id)
            const speaker = context?.speaker ?? row?.speaker?.name
            const ready = status === "ready",
              conflict = status === "conflict"
            return (
              <article key={i + "-" + id}>
                <div className="impact-row">
                  <Checkbox
                    aria-label={t(labels[status]) + " · " + id}
                    isDisabled={!ready && !conflict}
                    isSelected={selected.has(id)}
                    onChange={(v) => {
                      const next = new Set(selected)
                      if (v) next.add(id)
                      else next.delete(id)
                      mark(next)
                    }}
                  >
                    <Checkbox.Content>
                      <Checkbox.Control>
                        <Checkbox.Indicator />
                      </Checkbox.Control>
                    </Checkbox.Content>
                  </Checkbox>
                  <Chip
                    size="sm"
                    variant="soft"
                    color={
                      ready ? "success" : conflict ? "warning" : status === "stale" ? "danger" : "default"
                    }
                  >
                    {t(labels[status])}
                  </Chip>
                  <small>
                    <bdi>{context?.scene ?? row?.scene.title}</bdi>
                    {speaker && <> · <bdi>{speaker}</bdi></>}
                  </small>
                  <code>{id}</code>
                </div>
                <p dir="auto">{context?.source ?? row?.block.text}</p>
                {before && before !== after && (
                  <div className="impact-line" data-previous="true">
                    <Minus size={14} />
                    <div className="impact-text" dir="auto">
                      {before}
                    </div>
                  </div>
                )}
                {after && (
                  <div className="impact-line">
                    <Plus size={14} />
                    <div className="impact-text" dir="auto">
                      {after}
                    </div>
                  </div>
                )}
              </article>
            )
          })}
        </section>
      )}
    </Popup>
  )
}
