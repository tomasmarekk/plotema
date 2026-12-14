import { useMemo, useState } from "react"
import { Checkbox, Chip, Input, Pagination, Spinner } from "@heroui/react"
import { Minus, Plus } from "lucide-react"
import { call } from "./api"
import { failure, languages, useT, useGridLabels } from "./i18n"

import { dialogueRows, editText, updateLines } from "./grid"
import type { Project } from "./model"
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
type Row = { id: string; before: string; after: string; status: Status }
type Preview = { locale: string; rows: Row[] }
const perPage = 12
export function TranslationImport({
  project,
  change,
  close,
}: {
  project: Project
  change: (p: Project) => void
  close: () => void
}) {
  const t = useT(),
    l = useGridLabels()
  const [preview, set] = useState<Preview>()
  const [selected, mark] = useState(new Set<string>())
  const [filter, show] = useState<Status | "all">("all")
  const [page, go] = useState(0)
  const [busy, wait] = useState(false)
  const [error, fail] = useState("")
  const source = useMemo(() => new Map(dialogueRows(project).map((row) => [row.id, row])), [project])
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
  async function load(file?: File) {
    go(0)
    set(undefined)
    mark(new Set())
    fail("")
    show("all")
    if (!file) return
    if (file.size > 8 * 1024 * 1024 || !file.name.toLowerCase().endsWith(".csv"))
      return fail(t("importError"))
    wait(true)
    try {
      const data = await file.arrayBuffer()
      let text: string
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(data)
      } catch {
        return fail(t("csvEncoding"))
      }
      const next = await call<Preview>("translations", { project, text })
      mark(new Set(next.rows.filter((r) => r.status === "ready").map((r) => r.id)))
      set(next)
    } catch (error) {
      fail(failure(t, error))
    } finally {
      wait(false)
    }
  }
  async function apply() {
    if (!preview) return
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
      close={close}
      submit={apply}
      disabled={!selected.size || busy}
      button={t("import") + " · " + selected.size}
    >
      <p>{t("translationHint")}</p>
      <Input
        type="file"
        accept=".csv"
        aria-label={t("chooseFile")}
        disabled={busy}
        onChange={(e) => void load(e.target.files?.[0])}
      />
      {busy && <Spinner />}
      {error && <p role="alert">{error}</p>}
      {preview && (
        <section className="impact">
          <div className="impact-row">
            <strong>
              {languages[preview.locale] ?? preview.locale} · {selected.size} / {preview.rows.length}
            </strong>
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
          {rows.slice(start, start + perPage).map(({ id, status, before, after }, i) => {
            const row = source.get(id)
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
                    {row?.scene.title} {row?.speaker?.name}
                  </small>
                  <code>{id}</code>
                </div>
                <p dir="auto">{row?.block.text}</p>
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
