import { useMemo, useState } from "react"
import { Button, Input, Spinner, Label, TextField } from "@heroui/react"
import { Search, TriangleAlert } from "lucide-react"
import { Popup, Picker, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { call, download } from "./api"
import { failure, useT } from "./i18n"
import { acceptTags, needsReview, type Index, type Row } from "./breakdownIndex"
import { tagLimit } from "./breakdownModel"
import { breakdownRequest } from "./scriptBreakdownModel"
import type { Project, ProductionElement, TagAnchor } from "./model"

type Report = { project: Project; rows: Row[]; close: () => void }
export function BreakdownReport({ project, rows, close }: Report) {
  const t = useT()
  const [format, setFormat] = useState("sheets")
  const [notes, setNotes] = useState(false)
  const [quotes, setQuotes] = useState(false)
  const pending = rows.filter(needsReview).length
  const omitted = rows.filter((row) => row.check.omitted).length
  return (
    <Popup
      title={t("bdReport")}
      close={close}
      button={t("export") + " · " + rows.length}
      disabled={!rows.length}
      submit={async () => {
        const { action, payload } = breakdownRequest(project, {
          kind: "breakdownReport",
          ids: rows.map((r) => r.tag.id),
          format,
          notes,
          quotes,
        })
        const result = await call<{ count: number; content: string }>(action, payload)
        if (result.count !== rows.length) throw { code: "conflict" }
        if (
          await download(
            project.title + " - " + t("bdTitle"),
            format === "sheets" ? "html" : "csv",
            result.content,
          )
        )
          close()
      }}
    >
      <Picker
        label={t("format")}
        value={format}
        options={{ sheets: t("bdPrint"), csv: t("bdCSV") }}
        change={setFormat}
      />
      <p>{t("bdReportHint")}</p>
      <div className="bd-counts">
        <strong>
          {t("bdReportRows")} · {rows.length}
        </strong>
        {!!pending && (
          <span className="bd-warn">
            <TriangleAlert />
            {t("bdReviewCount")} · {pending}
          </span>
        )}
        {!!omitted && (
          <span>
            {t("spOmitted")} · {omitted}
          </span>
        )}
      </div>
      <SelectionMark caption checked={notes} set={setNotes} label={t("bdNotes")} />
      <SelectionMark caption checked={quotes} set={setQuotes} label={t("bdQuotes")} />
      <small>{t("bdSafe")}</small>
    </Popup>
  )
}
type Suggestion = {
  matches: Required<TagAnchor>[]
  contexts?: { before: string; after: string; line: number }[]
  truncated: boolean
}
type Propose = {
  project: Project
  item: ProductionElement
  index: Index
  scope?: ReadonlySet<string>
  omitted: boolean
  close: () => void
  apply: (next: Project) => void
}
export function Mentions({ project, item, index, scope, omitted, apply, close }: Propose) {
  const t = useT()
  const [phrase, edit] = useState("")
  const [busy, wait] = useState(false)
  const [result, set] = useState<(Suggestion & { source: Project })>()
  const [error, fail] = useState("")
  const [marked, mark] = useState(new Set<number>())
  const [serial, reset] = useState(0)
  const ids = useMemo(
    () =>
      project.scenes.filter((s) => (omitted || !s.omitted) && (!scope || scope.has(s.id))).map((s) => s.id),
    [scope, project, omitted],
  )
  const matches = result?.matches ?? []
  const full = (project.breakdown?.length ?? 0) + marked.size > tagLimit
  async function run() {
    if (!ids.length || busy) return
    wait(true)
    fail("")
    mark(new Set())
    set(undefined)
    try {
      const { action, payload } = breakdownRequest(project, {
        kind: "breakdownSuggest",
        elementId: item.id,
        sceneIds: ids,
        phrase: phrase.trim() || undefined,
      })
      const data = await call<Suggestion>(action, payload)
      if (project.paged && data.contexts?.length !== data.matches.length) throw { code: "invalid" }
      set({ ...data, source: project })
      reset((n) => n + 1)
    } catch (error) {
      fail(failure(t, error))
    } finally {
      wait(false)
    }
  }
  return (
    <Popup
      wide
      title={t("bdSuggestions")}
      button={t("bdUse") + " · " + marked.size}
      disabled={!marked.size || busy || full}
      close={close}
      submit={() => {
        const next = acceptTags(
          project,
          item.id,
          matches.filter((_, i) => marked.has(i)),
          result,
        )
        if (next === project) throw { code: "conflict" }
        apply(next)
      }}
    >
      <div className="bd-suggest">
        <div className="bd-row">
          <strong dir="auto">{item.name}</strong>
          <span className="spacer" />
          <small>
            {ids.length} {t("scenes")}
          </small>
        </div>
        <div className="bd-row">
          <TextField
            fullWidth
            value={phrase}
            isDisabled={busy}
            onChange={(s) => {
              edit(s)
              set(undefined)
              mark(new Set())
              fail("")
            }}
          >
            <Label>{t("bdPhrase")}</Label>
            <Input
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.stopPropagation()
                  void run()
                }
              }}
            />
          </TextField>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            isDisabled={busy || !ids.length || new TextEncoder().encode(phrase.trim()).length > 4096}
            onPress={() => void run()}
          >
            <Search />
            {t("bdScan")}
          </Button>
        </div>
        <small>{t("bdNames")}</small>
        {busy && <Spinner aria-label={t("bdCheck")} />}
        {error && <p role="alert">{error}</p>}
        {result &&
          (!matches.length ? (
            <p role="status">{t("bdNoMatches")}</p>
          ) : (
            <>
              <div className="bd-row">
                <SelectionMark
                  label={t("bdSelectAll")}
                  checked={marked.size === matches.length}
                  partial={!!marked.size && marked.size < matches.length}
                  set={(v) => mark(v ? new Set(matches.map((_, i) => i)) : new Set())}
                />
                <strong>
                  {t("bdResults")} · {matches.length}
                </strong>
                <span className="spacer" />
                <small>
                  {t("bdCount")} · {marked.size}
                </small>
              </div>
              {result.truncated && <p className="bd-warn">{t("bdCap")}</p>}
              <div className="bd-proposals" key={serial}>
                <Windowed items={matches} size={24} label={t("bdResults")}>
                  {(a, i) => {
                    const place = index.scenes.get(a.sceneId)!
                    const context = result.contexts?.[i]
                    const line = context?.line ?? index.lines.get(a.blockId)
                    const b = place.scene.blocks[(line ?? 1) - 1]
                    const label = place.label + " · " + place.scene.title + " / " + line
                    return (
                      <Button
                        key={i}
                        size="sm"
                        variant="ghost"
                        type="button"
                        className="bd-match"
                        aria-pressed={marked.has(i)}
                        onPress={() =>
                          mark((old) => {
                            const next = new Set(old)
                            if (!next.delete(i)) next.add(i)
                            return next
                          })
                        }
                      >
                        <small>{label}</small>
                        <span dir="auto">
                          {context?.before ?? b.text.slice(Math.max(0, a.start - 55), a.start)}
                          <mark>{a.quote}</mark>
                          {context?.after ?? b.text.slice(a.start + a.quote.length, a.start + a.quote.length + 65)}
                        </span>
                      </Button>
                    )
                  }}
                </Windowed>
              </div>
              <small>{t("bdMany")}</small>
              {full && (
                <div role="alert" className="bd-warn">
                  {t("bdLimit")}
                </div>
              )}
            </>
          ))}
      </div>
    </Popup>
  )
}
