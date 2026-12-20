import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { ArrowLeft, ArrowRight, FileSpreadsheet, FileUp, TriangleAlert, X } from "lucide-react"
import { useMemo, useState } from "react"
import { call, download, desktop } from "./api"
import { useT, failure } from "./i18n"
import { fileBase64 } from "./media"
import type { Character } from "./model"
import { Icon, Menu, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import {
  type ApplySheet,
  type CastData,
  type Column,
  type Source,
  type Review,
  type Report,
  canSelect,
  label,
  reviewSelection,
  states,
} from "./castSheetModel"

export type Batch = {
  kind: "paste" | "fill" | "export" | "workbook"
  rows: Character[]
  cols: Column[]
  active: Column
  text?: string
}
interface Props<T extends CastData> {
  batch: Batch
  flush: () => Promise<T>
  apply: ApplySheet<T>
  close: () => void
  saved: (count: number, draft: T) => void
}

const title = { paste: "cwPaste", fill: "cwFill", workbook: "xrPick", export: "cwExport" } as const

export function SheetBatch<T extends CastData>({ batch, flush, apply, close, saved }: Props<T>) {
  const t = useT()
  const { kind, rows, cols } = batch
  const [review, set] = useState<Review>()
  const [value, edit] = useState(batch.text ?? "")
  const [blanks, fill] = useState(true)
  const [column, choose] = useState(batch.active)
  const [file, pick] = useState<File>()
  const [query, filter] = useState("")
  const [busy, wait] = useState(false)
  const [warning, warn] = useState("")
  const [selected, mark] = useState(new Set<number>())
  const [attention, issues] = useState(false)
  const [accepted, limit] = useState(false)
  const result = review?.report
  const [names, current] = useState(new Map<string, string>())
  const index = useMemo(() => result?.edits.map((e, i) => ({ e, i })) ?? [], [result])
  const visible = useMemo(() => {
    if (!result) return []
    const key = query.trim().toLocaleLowerCase()
    return index.filter(({ e, i }) => {
      if ((attention && e.state === "ready") || (accepted && !selected.has(i))) return false
      const [id, name] = result.people[e.person]
      return (
        !key ||
        [id, name, names.get(id), label(result.fields[e.field], t), e.current, e.proposed, e.before].some(
          (v) => v?.toLocaleLowerCase().includes(key),
        )
      )
    })
  }, [attention, accepted, selected, result, query, index, names, t])
  const ready = visible.filter(({ e }) => e.state === "ready")
  const checked = ready.filter(({ i }) => selected.has(i)).length
  const bad = kind === "export" && (rows.length * cols.length > 100000 || rows.length > 20000)
  const invalidFile = kind === "workbook" && file && (!file.size || file.size > 8 * 1024 * 1024)
  const disabled =
    busy ||
    (review
      ? !selected.size
      : kind === "workbook"
        ? !file || !!invalidFile
        : kind === "paste"
          ? !value
          : kind === "fill"
            ? !value.trim() && blanks
            : bad)
  async function run() {
    if (disabled) return
    wait(true)
    warn("")
    try {
      if (review) {
        const updated = await apply(review.revision, reviewSelection(review, selected), review.report)
        saved(selected.size, updated)
        return
      }
      const project = await flush()
      const { id, revision } = project
      const ids = rows.map((c) => c.id)
      if (kind === "export") {
        const data = await call<string>("castSheetExport", { id, revision, ids, columns: cols })
        if (await download(project.title + " - " + t("cwTable"), "xlsx", data)) close()
        return
      }
      const source: Source =
        kind === "workbook"
          ? { kind, data: await fileBase64(file!) }
          : kind === "paste"
            ? { kind, text: value, ids, columns: cols }
            : { kind, column, ids, value, blanks }
      const report = await call<Report>("castSheetPreview", { id, revision, source })
      current(new Map(project.characters.map((c) => [c.id, c.name])))
      set({ report, revision, source })
      mark(new Set())
      filter("")
      issues(false)
      limit(false)
    } catch (error) {
      const code = (error as { code?: string })?.code
      warn(
        code === "conflict"
          ? t("wrStale")
          : code === "invalid" && !review
            ? t(kind === "workbook" ? "cwBad" : kind === "paste" ? "gpWidth" : "cwLimits")
            : failure(t, error),
      )
    } finally {
      wait(false)
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Modal.Container
        size={result ? "lg" : "md"}
        placement="center"
        scroll="inside"
        className={result ? "cw-batch wide" : "cw-batch"}
      >
        <Modal.Dialog aria-busy={busy}>
          <Modal.Header>
            {result && (
              <Icon
                label={t("back")}
                disabled={busy}
                run={() => {
                  set(undefined)
                  warn("")
                }}
              >
                <ArrowLeft />
              </Icon>
            )}
            <Modal.Heading>{t(result ? "altReview" : title[kind])}</Modal.Heading>
            <span className="spacer" />
            {busy ? (
              <Spinner size="sm" aria-label={t("loading")} />
            ) : (
              <Icon label={t("close")} run={close}>
                <X />
              </Icon>
            )}
          </Modal.Header>
          <Modal.Body inert={busy}>
            {result ? (
              <>
                <div className="cw-metrics row wrap">
                  <span>
                    {t("revision")} {result.revision}{result.revision !== review.revision && " → " + review.revision}
                  </span>
                  <span>
                    {t("characters")} · {result.people.length}
                  </span>
                  {!!result.hidden && (
                    <span>
                      {t("xrSkipped")} · {result.hidden}
                    </span>
                  )}
                  <span className="spacer" />
                  <span>
                    {t("wrIncluded")} · {selected.size} / {index.length}
                  </span>
                </div>
                {index.length > 0 ? (
                  <>
                    <div className="cw-controls row wrap">
                      <WorldSearch label={t("filter")} value={query} update={filter} />
                      <Menu
                        label={t("filter")}
                        items={[
                          { id: "all", label: t("all") },
                          { id: "attention", label: t("qrReview") },
                          { id: "selected", label: t("takeSelected") },
                        ]}
                        select={(s) => {
                          issues(s === "attention")
                          limit(s === "selected")
                        }}
                      >
                        {t(attention ? "qrReview" : accepted ? "takeSelected" : "all")} · {visible.length}
                      </Menu>
                      <span className="spacer" />
                      {ready.length > 0 && (
                        <SelectionMark
                          label={t("wrSelect")}
                          caption
                          checked={checked === ready.length}
                          partial={!!checked && checked < ready.length}
                          set={(v) => {
                            const next = new Set(selected)
                            for (const { i } of ready)
                              if (v) next.add(i)
                              else next.delete(i)
                            mark(next)
                          }}
                        />
                      )}
                    </div>
                    <div className="cw-review">
                      {!visible.length && <p>{t("wrNoMatch")}</p>}
                      <Windowed
                        items={visible}
                        size={16}
                        label={t("altReview")}
                        key={JSON.stringify([query, attention, accepted])}
                      >
                        {({ e, i }) => {
                          const [id, name] = result.people[e.person],
                            now = names.get(id)
                          const title = label(result.fields[e.field], t)
                          return (
                            <section key={i} className="cw-proposal" data-selected={selected.has(i)}>
                              <div className="cw-who">
                                {canSelect(e) ? (
                                  <SelectionMark
                                    label={t("wrChoose") + " · " + name + " · " + title}
                                    checked={selected.has(i)}
                                    set={(v) => {
                                      const next = new Set(selected)
                                      if (v) next.add(i)
                                      else next.delete(i)
                                      mark(next)
                                    }}
                                  />
                                ) : (
                                  <TriangleAlert />
                                )}
                                <div>
                                  <strong dir="auto">
                                    {name}
                                    {now && name !== now && " → " + now}
                                  </strong>
                                  <span>{title}</span>
                                  <small>
                                    {t("siRow")} {e.row} · {id}
                                  </small>
                                </div>
                              </div>
                              <div className="cw-values">
                                {e.current !== e.before && (
                                  <div>
                                    <small>{t("wrSource")}</small>
                                    <p dir="auto">{e.before || "—"}</p>
                                  </div>
                                )}
                                <div>
                                  <small>{t("cwCurrent")}</small>
                                  <p dir="auto">{e.current || "—"}</p>
                                </div>
                                <ArrowRight />
                                <div>
                                  <small data-warning={e.state !== "ready"}>
                                    {e.state === "ready" || e.state === "clear" ? t("cwProposed") : t(states[e.state])}
                                  </small>
                                  <p dir="auto">
                                    {e.proposed === null
                                      ? t("siFormula")
                                      : e.proposed?.trim()
                                        ? e.proposed
                                        : t("lfClear")}
                                  </p>
                                </div>
                              </div>
                            </section>
                          )
                        }}
                      </Windowed>
                    </div>
                  </>
                ) : (
                  <p>{t("xrNone")}</p>
                )}
              </>
            ) : kind === "workbook" ? (
              <>
                <p>{t("cwReturn")}</p>
                <label className="cw-file">
                  <input
                    type="file"
                    accept=".xlsx"
                    aria-label={t("xrPick")}
                    onChange={(e) => {
                      pick(e.target.files?.[0])
                      warn("")
                    }}
                  />
                  <FileUp />
                  <strong>{file?.name ?? t("xrPick")}</strong>
                  <small>Excel · XLSX · 8 MiB</small>
                </label>
                {!desktop && <small>{t("siServer")}</small>}
                {invalidFile && <p role="alert">{t("cwBad")}</p>}
              </>
            ) : (
              <>
                {kind === "export" ? (
                  <>
                    <p>{t("cwShare")}</p>
                    <div className="cw-columns-list">
                      {cols.map((c) => (
                        <span key={c}>{label(c, t)}</span>
                      ))}
                    </div>
                  </>
                ) : kind === "paste" ? (
                  <>
                    <p>{t("cwPasteHelp")}</p>
                    <small>
                      {t("cwStart")} · {rows[0].name} / {label(cols[0], t)}
                    </small>
                    <TextArea
                      autoFocus
                      rows={7}
                      aria-label={t("gpSource")}
                      value={value}
                      onChange={(e) => edit(e.target.value)}
                    />
                    {!desktop && <small>{t("gpServer")}</small>}
                  </>
                ) : (
                  <>
                    <Menu
                      label={t("dvColumn")}
                      items={cols.map((id) => ({ id, label: label(id, t) }))}
                      select={(id) => choose(id as Column)}
                    >
                      {t("dvColumn")} · {label(column, t)}
                    </Menu>
                    <TextArea
                      autoFocus
                      rows={3}
                      aria-label={t("castValue")}
                      placeholder={blanks ? t("castValue") : t("lfClear")}
                      value={value}
                      onChange={(e) => edit(e.target.value)}
                    />
                    <SelectionMark label={t("cwBlanks")} checked={blanks} caption set={fill} />
                  </>
                )}
                <div className="cw-scope">
                  <strong>
                    {t("characters")} · {rows.length}
                  </strong>
                  <Windowed items={rows} label={t("characters")} size={8}>
                    {(c) => (
                      <span key={c.id} dir="auto">
                        {c.name} <small>{c.id}</small>
                      </span>
                    )}
                  </Windowed>
                </div>
                {bad && <p role="alert">{t("cwLimits")}</p>}
              </>
            )}
          </Modal.Body>
          <Modal.Footer>
            {warning ? <p role="alert">{warning}</p> : result && <small>{t("xrApply")}</small>}
            <span className="spacer" />
            <Button size="sm" variant="tertiary" isDisabled={busy} onPress={close}>
              {t("cancel")}
            </Button>
            <Button size="sm" isDisabled={disabled} onPress={() => void run()}>
              {!review && kind === "export" && <FileSpreadsheet />}
              {review
                ? t("wrApply") + " · " + selected.size
                : t(kind === "export" ? "wlExport" : "wrCompare")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
