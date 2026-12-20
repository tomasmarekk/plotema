import { Button, Modal, SearchField, Spinner } from "@heroui/react"
import { ArrowLeft, Check, ChevronDown, ClipboardList, ListFilter, Pencil, RefreshCw, X } from "lucide-react"
import { useContext, useEffect, useLayoutEffect, useMemo, useState } from "react"
import { call, type Failure } from "./api"
import { changes, summary, type Slice, type Task } from "./assignments"
import { Language, failure, useT } from "./i18n"
import { AssignmentRows, EditForm, filters, type Edit } from "./SceneAssignments"
import { Pager } from "./ScriptRoster"
import { useToday } from "./TargetForm"
import { Icon, Menu, SelectionMark } from "./ui"
import type { UnsentEdits } from "./sceneDraft"
import "./script-assignments.css"

type Props = {
  id: string
  revision: number
  title: string
  current?: string
  account?: string
  unsentEdits?: UnsentEdits
  close: () => void
  visit?: (scene: string) => void
}
type View = { offset: number; query: string; filter: Slice; locate?: string }
type Page = { offset: number; pageSize: number; matches: number; rows: Task[] }
type Draft = { rows: Task[]; edit: Edit }
const conflict = (e: unknown) => (e as Failure)?.code === "conflict"
const draft = (rows: Task[]): Draft => ({ rows, edit: { ids: rows.map((row) => row.id), patch: {} } })

export default function ScriptAssignments({
  id,
  revision,
  title,
  current,
  account,
  unsentEdits,
  close,
  visit,
}: Props) {
  const t = useT()
  const language = useContext(Language)
  const today = useToday()
  const formatter = useMemo(() => new Intl.DateTimeFormat(language, { dateStyle: "medium" }), [language])
  const date = (s: string) => (s ? formatter.format(new Date(s + "T12:00:00")) : "—")
  const count = (n: number) => n.toLocaleString(language)
  // An inspector opens just its own scene. The schedule can navigate the whole script.
  const single = !visit && current
  const [view, show] = useState<View>({ query: "", filter: "all", offset: 0, locate: current })
  const [page, receive] = useState<Page>()
  const [pending, change] = useState<Draft>()
  const [selected, select] = useState(new Map<string, Task>())
  const [busy, wait] = useState(false)
  const [saved, report] = useState(0)
  const [error, warn] = useState<unknown>()
  const [discard, confirm] = useState(false)
  const editing = !!pending
  const patch = useMemo(() => pending && changes(pending.rows, pending.edit.patch), [pending])
  const dirty = !!patch?.scenes.length

  useEffect(() => {
    if (editing) return
    let active = true
    receive(undefined)
    warn(undefined)
    const timer = window.setTimeout(
      () => {
        const request = single ? { ids: [single] } : view
        void call<Page>("sceneAssignments", { id, revision, view: { ...request, today } })
          .then((result) => {
            if (!active) return
            if (single) change(draft(result.rows))
            else receive(result)
          })
          .catch((e) => {
            if (active) warn(e)
          })
      },
      view.query && !view.offset ? 160 : 0,
    )
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [id, revision, view, today, single, editing])

  useLayoutEffect(() => {
    if (!dirty) return
    function guard(e: Event) {
      e.preventDefault()
      if (e.type === "plotema:before-close" && !busy) confirm(true)
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    const previous = unsentEdits?.current
    if (unsentEdits) {
      unsentEdits.current = () =>
        JSON.stringify(
          {
            assignment: { id, revision, edit: patch },
            ...(previous ? { scene: JSON.parse(previous()) } : {}),
          },
          null,
          2,
        )
    }
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
      if (unsentEdits) unsentEdits.current = previous
    }
  }, [busy, dirty, id, revision, patch, unsentEdits])

  function finish() {
    if (!editing || single) return close()
    confirm(false)
    change(undefined)
    warn(undefined)
  }

  function dismiss() {
    if (busy) return
    if (dirty) confirm(true)
    else finish()
  }

  function pick(ids: string[], checked: boolean) {
    const next = new Map(selected)
    const keys = new Set(ids)
    for (const row of page?.rows ?? []) {
      if (!keys.has(row.id)) continue
      if (checked) next.set(row.id, row)
      else next.delete(row.id)
    }
    select(next)
    report(0)
  }

  async function apply() {
    if (!pending || !dirty || busy) return
    wait(true)
    warn(undefined)
    try {
      await call("assignScenes", { id, revision, edit: patch })
      report(patch.scenes.length)
      select(new Map())
      finish()
    } catch (e) {
      if (!conflict(e)) return warn(e)
      // A changed script also rejects the read. Keep the author's draft in either case.
      try {
        const refreshed = new Map<string, Task>()
        const { ids } = pending.edit
        for (let i = 0; i < ids.length; i += 40) {
          const result = await call<Page>("sceneAssignments", {
            id,
            revision,
            view: { today, ids: ids.slice(i, i + 40) },
          })
          for (const row of result.rows) refreshed.set(row.id, row)
        }
        const rows = pending.rows.map((row) => refreshed.get(row.id)!)
        const changed = new Set(rows.filter((r, i) => r.version !== pending.rows[i].version).map((r) => r.id))
        rows.sort((a, b) => Number(changed.has(b.id)) - Number(changed.has(a.id)))
        change({ rows, edit: { ...pending.edit, changed, ids: rows.map((r) => r.id) } })
        select((prior) => new Map(Array.from(prior, ([key, row]) => [key, refreshed.get(key) ?? row])))
      } catch (readError) {
        warn(readError)
      }
    } finally {
      wait(false)
    }
  }

  const list = page?.rows ?? []
  const visible = list.filter((row) => selected.has(row.id)).length
  const chosen = Array.from(selected.values()).sort((a, b) => a.index - b.index)
  const totals = summary(chosen)
  const navigate = (next: Partial<View>) => {
    show({ ...view, locate: undefined, offset: 0, ...next })
    receive(undefined)
    report(0)
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy && !dirty}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open) dismiss()
      }}
    >
      <Modal.Container className="ax-shell" size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="ax-dialog sa-paged" aria-label={t("axTitle")}>
          <Modal.Header className="ax-head">
            {editing && !single ? (
              <Icon label={t("back")} run={dismiss} disabled={busy}>
                <ArrowLeft />
              </Icon>
            ) : (
              <ClipboardList size={18} />
            )}
            <Modal.Heading>{t(editing ? "axEdit" : "axTitle")}</Modal.Heading>
            <small className="ellipsis">
              {title} · #{revision}
            </small>
            <span className="spacer" />
            {!editing && (
              <Icon label={t("saRefresh")} run={() => show({ ...view })}>
                <RefreshCw />
              </Icon>
            )}
            {(!editing || single) && (
              <Icon label={t("close")} run={dismiss} disabled={busy}>
                <X />
              </Icon>
            )}
          </Modal.Header>
          {!!error && (
            <div className="ax-warning" role="alert">
              {conflict(error) ? t("axStale") : failure(t, error)}
            </div>
          )}
          {pending ? (
            <EditForm
              project={{ id, revision }}
              busy={busy || discard}
              edit={pending.edit}
              rows={pending.rows}
              change={(edit) => change({ ...pending, edit })}
              account={account}
              date={date}
            />
          ) : (
            <div className="ax-grid">
              {!single && (
                <div className="sa-page-tools">
                  <SearchField
                    aria-label={t("axFilter")}
                    value={view.query}
                    onChange={(query) => navigate({ query })}
                  >
                    <SearchField.Group>
                      <SearchField.SearchIcon />
                      <SearchField.Input maxLength={160} placeholder={t("axFilter")} />
                      <SearchField.ClearButton aria-label={t("clear")} />
                    </SearchField.Group>
                  </SearchField>
                  <Menu
                    label={t("filter")}
                    valueLabel={t(filters[view.filter])}
                    select={(filter) => navigate({ filter: filter as Slice })}
                    items={(Object.keys(filters) as Slice[])
                      .filter((key) => key !== "mine" || account)
                      .map((key) => ({
                        id: key,
                        label: t(filters[key]),
                        icon: key === view.filter ? <Check /> : undefined,
                      }))}
                  >
                    <ListFilter />
                    <span className="ellipsis">{t(filters[view.filter])}</span>
                    <ChevronDown />
                  </Menu>
                  {page && (
                    <Pager
                      roster
                      count={page.matches}
                      step={page.pageSize}
                      offset={page.offset}
                      move={(offset) => navigate({ offset })}
                    />
                  )}
                </div>
              )}
              {!!list.length && (
                <div className="ax-line ax-legend">
                  <SelectionMark
                    label={t("axPage")}
                    checked={visible === list.length}
                    partial={visible > 0 && visible < list.length}
                    set={(v) =>
                      pick(
                        list.map((r) => r.id),
                        v,
                      )
                    }
                  />
                  <div className="ax-columns">
                    <span>{t("scene")}</span>
                    <span>{t("axWriter")}</span>
                    <span>{t("wgtDeadline")}</span>
                    <span>{t("pcWords")}</span>
                    <span>{t("wgtLines")}</span>
                  </div>
                </div>
              )}
              <div className="ax-rows" key={JSON.stringify(view)}>
                {!page && !error && (
                  <div className="ax-empty">
                    <Spinner aria-label={t("loading")} />
                  </div>
                )}
                {page && !list.length && <div className="ax-empty">{t("noResults")}</div>}
                {page && (
                  <AssignmentRows
                    list={list}
                    selected={selected}
                    current={current}
                    pick={pick}
                    start={([key]) => change(draft(list.filter((r) => r.id === key)))}
                    write={([key]) => visit?.(key)}
                    today={today}
                    date={date}
                    busy={busy}
                  />
                )}
              </div>
            </div>
          )}
          <Modal.Footer className="ax-footer">
            {discard ? (
              <>
                <b role="alert">{t("axDiscard")}</b>
                <span className="spacer" />
                <Button variant="secondary" size="sm" onPress={() => confirm(false)}>
                  {t("wcKeep")}
                </Button>
                <Button variant="danger" size="sm" onPress={finish}>
                  {t("recDrop")}
                </Button>
              </>
            ) : pending ? (
              <>
                <span>
                  {t("changes")} · {count(patch!.scenes.length)} / {count(pending.rows.length)}
                </span>
                <span className="spacer" />
                <Button size="sm" variant="secondary" isDisabled={busy} onPress={dismiss}>
                  {t("cancel")}
                </Button>
                <Button size="sm" isDisabled={busy || !dirty || conflict(error)} onPress={() => void apply()}>
                  <Check />
                  {t("accessSave")}
                </Button>
              </>
            ) : (
              !single && (
                <>
                  {chosen.length ? (
                    <>
                      <Icon label={t("lkReset")} run={() => select(new Map())}>
                        <X />
                      </Icon>
                      <div className="ax-pair sa-selection">
                        <b>
                          {t("takeSelected")} · {count(chosen.length)}{" "}
                          {visible < chosen.length &&
                            " · " + t("axOffPage") + " " + count(chosen.length - visible)}
                        </b>
                        <small>
                          {t("pcWords")} · {count(totals.words)} &nbsp; {t("wgtLines")} ·{" "}
                          {count(totals.lines)}
                        </small>
                      </div>
                    </>
                  ) : (
                    saved > 0 && (
                      <span role="status" className="ax-saved">
                        <Check />
                        {t("axSaved")} · {count(saved)}
                      </span>
                    )
                  )}
                  <span className="spacer" />
                  <Button
                    size="sm"
                    isDisabled={!chosen.length || !!error}
                    onPress={() => change(draft(chosen))}
                  >
                    <Pencil />
                    {t("axEdit")}
                  </Button>
                </>
              )
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
