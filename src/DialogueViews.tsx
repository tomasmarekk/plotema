import { useState, useMemo, useEffect } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { Bookmark, Check, Globe2, Plus, Save, Table2, Trash2, Users } from "lucide-react"
import { call, download, type Failure } from "./api"
import { useGridLabels, useT, failure, languages } from "./i18n"
import { uid, type Project } from "./model"
import type { DialogueRow } from "./grid"
import { freshView, type ViewState, type ViewSettings, type SavedView, type Catalog } from "./dialogueView"
import { Popup, Field, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"

type Props = {
  id: string
  state: ViewState
  valid: boolean
  close: () => void
  apply: (view: ViewState) => void
  saveAs: boolean
}

export function DialogueViews({ id, state: { current, settings }, valid, apply, close, saveAs }: Props) {
  const t = useT()
  const [mode, show] = useState<"list" | "create" | "update" | "delete">(saveAs ? "create" : "list")
  const [name, rename] = useState("")
  const [shared, share] = useState(false)
  const [items, set] = useState<SavedView[]>()
  const [search, find] = useState("")
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    let active = true
    call<SavedView[]>("viewList", { id })
      .then((rows) => {
        if (active) set(rows)
      })
      .catch((e) => {
        if (active) fail(e)
      })
    return () => {
      active = false
    }
  }, [id])
  const visible = (items ?? []).filter((v) =>
    [v.name, v.author].some((s) => s.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())),
  )
  const actions = { create: "dvSaveAs", update: "dvUpdate", delete: "dvRemove", list: "dvViews" } as const
  const editing = mode === "update" || mode === "delete"
  const title = t(actions[mode])
  const duplicate = items?.some(
    (v) =>
      v.canEdit &&
      (!editing || v.viewId !== current?.viewId) &&
      v.name.toLowerCase() === name.trim().toLowerCase(),
  )
  const invalid = !name.trim() || Array.from(name.trim()).length > 64 || duplicate
  async function submit() {
    const identity =
      editing && current
        ? { viewId: current.viewId, version: current.version }
        : { viewId: uid(), version: 0 }
    try {
      if (mode === "delete") {
        await call("viewDelete", { id, ...identity })
        apply({ settings })
      } else {
        const saved = await call<SavedView>("viewSave", {
          id,
          ...identity,
          name: name.trim(),
          shared,
          settings,
        })
        apply({ current: saved, settings: saved.settings })
      }
    } catch (e) {
      if ((e as Failure)?.code === "conflict") throw { code: "dvVersion" }
      throw e
    }
  }
  if (mode !== "list")
    return (
      <Popup
        key={mode}
        title={title}
        close={close}
        submit={submit}
        button={mode === "delete" ? t("delete") : t("save")}
        danger={mode === "delete"}
        disabled={mode !== "delete" && (!valid || !!invalid || !items)}
      >
        {mode === "delete" ? (
          <>
            <strong>{current?.name}</strong>
            <p>{t("dvDeleteHint")}</p>
          </>
        ) : (
          <>
            <Field label={t("name")} focus required value={name} change={rename} />
            <small className={invalid && name ? "danger" : ""}>{t("dvViewName")}</small>
            <div className="dv-check">
              <SelectionMark caption label={t("dvShared")} checked={shared} set={share} />
            </div>
            <small>{t("dvIdentity")}</small>
            <ViewSummary settings={settings} />
            {!valid && <p role="alert">{t("dvStale")}</p>}
            {!!error && <p role="alert">{failure(t, error)}</p>}
          </>
        )}
      </Popup>
    )
  return (
    <Popup key="list" wide title={title} close={close}>
      <div className="dv-editor dv-library">
        <div className="dv-line">
          <Button size="sm" isDisabled={!valid} onPress={() => show("create")}>
            <Plus />
            {t("dvSaveAs")}
          </Button>
          {current?.canEdit && (
            <>
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={!valid}
                onPress={() => {
                  rename(current.name)
                  share(current.shared)
                  show("update")
                }}
              >
                <Save />
                {t("dvUpdate")}
              </Button>
              <Button size="sm" variant="ghost" className="danger" onPress={() => show("delete")}>
                <Trash2 />
                {t("dvRemove")}
              </Button>
            </>
          )}
        </div>
        {(items?.length ?? 0) > 6 && (
          <Input
            aria-label={t("search")}
            placeholder={t("search")}
            value={search}
            onChange={(e) => find(e.target.value)}
          />
        )}
        <Button size="sm" className="dv-row" variant="ghost" onPress={() => apply({ settings: freshView() })}>
          <Table2 />
          {t("dvBase")}
          <span className="spacer" />
          <small>{t("dvReset")}</small>
        </Button>
        {!!error ? (
          <p role="alert">{failure(t, error)}</p>
        ) : !items ? (
          <Spinner aria-label={t("loading")} />
        ) : (
          <>
            <Windowed key={search} size={12} label={t("dvViews")} items={visible}>
              {(v) => (
                <Button
                  key={v.viewId}
                  size="sm"
                  className="dv-row"
                  variant={v.viewId === current?.viewId ? "tertiary" : "ghost"}
                  onPress={() => apply({ current: v, settings: v.settings })}
                >
                  {v.shared ? <Users /> : <Bookmark />}
                  <span className="dv-row-name">
                    <strong className="pg-clip" title={v.name}>
                      {v.name}
                    </strong>
                    <small className="pg-clip">
                      {t(v.shared ? "dvTeam" : "dvPersonal")} · {v.author}
                    </small>
                  </span>
                  <span className="spacer" />
                  <ViewSummary settings={v.settings} />
                  {v.viewId === current?.viewId && <Check />}
                </Button>
              )}
            </Windowed>
            {search && !visible.length && <p>{t("noResults")}</p>}
            <small>{t("dvIdentity")}</small>
          </>
        )}
      </div>
    </Popup>
  )
}

function ViewSummary({ settings: s }: { settings: ViewSettings }) {
  const t = useT(),
    l = useGridLabels()
  const filters =
    s.groups.reduce((n, g) => n + g.rules.length, 0) +
    [s.query, s.speaker, s.voice, s.status, s.since].filter(Boolean).length
  return (
    <span className="dv-summary">
      {s.locale && (
        <>
          <Globe2 />
          {languages[s.locale] ?? s.locale} ·{" "}
        </>
      )}
      {l("columns")} {s.columns.length} · {t("filter")} {filters}
      {s.since ? " · #" + s.since : ""}
    </span>
  )
}

type ReportProps = {
  project: Project
  rows: DialogueRow[]
  settings: ViewSettings
  defs: Catalog
  close: () => void
}
export function LineReport({ project, rows, settings, defs, close }: ReportProps) {
  const t = useT()
  const [chosen, pick] = useState(() => new Set(settings.columns.map((c) => c.id)))
  const columns = useMemo(
    () => settings.columns.filter((c) => chosen.has(c.id)).map((c) => c.id),
    [chosen, settings.columns],
  )
  const duplicate =
    new Set(columns.map((id) => (defs.get(id)?.field?.name ?? id).trim().toLowerCase())).size !==
    columns.length
  const [preview, set] = useState<{ data?: string; error?: unknown; columns: typeof columns }>()
  const args = { project, columns, locale: settings.locale || undefined }
  useEffect(() => {
    if (duplicate || !columns.length) return
    let active = true
    const timer = setTimeout(() => {
      call<string>("lineReport", { ...args, lineIds: rows.slice(0, 4).map((r) => r.id) })
        .then((data) => {
          if (active) set({ data, columns })
        })
        .catch((e) => {
          if (active) set({ error: e, columns })
        })
    }, 150)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [project, columns, rows, duplicate, settings.locale])
  async function submit() {
    const csv = await call<string>("lineReport", { ...args, lineIds: rows.map((r) => r.id) })
    if (
      await download([project.title, t("dvReport"), settings.locale].filter(Boolean).join(" - "), "csv", csv)
    )
      close()
  }
  const current = preview?.columns === columns ? preview : undefined
  return (
    <Popup
      wide
      title={t("dvReport") + " · " + rows.length + " " + t("lines")}
      close={close}
      submit={submit}
      button={t("export")}
      disabled={!current?.data || duplicate || !columns.length}
    >
      <div className="dv-editor dv-report">
        <p>
          {t("dvReportHint")} {t("dvOnly")}
        </p>
        <div className="dv-line">
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => pick(new Set(settings.columns.map((c) => c.id)))}
          >
            {t("all")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => pick(new Set())}>
            {t("clear")}
          </Button>
        </div>
        <div className="dv-checks">
          {settings.columns.map(({ id }) => {
            const name = defs.get(id)!.name
            return (
              <div key={id} className="dv-check">
                <SelectionMark
                  caption
                  label={name}
                  checked={chosen.has(id)}
                  set={(v) => {
                    const next = new Set(chosen)
                    if (v) next.add(id)
                    else next.delete(id)
                    pick(next)
                  }}
                />
              </div>
            )
          })}
        </div>
        {duplicate ? (
          <p role="alert">{t("dvHeader")}</p>
        ) : (
          !!columns.length && (
            <>
              <strong>
                {t("dvPreview")} · {Math.min(4, rows.length)} / {rows.length}
              </strong>
              {current?.data ? (
                <pre tabIndex={0} dir="auto">
                  {current.data}
                </pre>
              ) : current?.error ? (
                <p role="alert">{failure(t, current.error)}</p>
              ) : (
                <Spinner aria-label={t("loading")} />
              )}
            </>
          )
        )}
      </div>
    </Popup>
  )
}
