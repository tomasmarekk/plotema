import { useState, useEffect, type ReactNode } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { Bookmark, Check, Plus, Save, Table2, Trash2, Users } from "lucide-react"
import { call, type Failure } from "./api"
import { useT, failure } from "./i18n"
import { uid } from "./model"
import type { SavedView, ViewPreset, ViewState } from "./dialogueView"
import { Popup, Field, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import "./dialogueViews.css"

type Props<T> = {
  library: "view" | "castView"
  id: string
  state: ViewState<T>
  apply: (view: ViewState<T>) => void
  valid: boolean
  close: () => void
  saveAs: boolean
  summary: (settings: T) => ReactNode
  presets: ViewPreset<T>[]
  sharingHint?: string
}

export function TableViews<T>({
  library,
  id,
  state: { current, preset, settings },
  valid,
  apply,
  close,
  saveAs,
  summary,
  presets,
  sharingHint,
}: Props<T>) {
  const t = useT()
  const [mode, show] = useState<"list" | "create" | "update" | "delete">(saveAs ? "create" : "list")
  const [name, rename] = useState("")
  const [shared, share] = useState(false)
  const [items, set] = useState<SavedView<T>[]>()
  const [search, find] = useState("")
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    let active = true
    call<SavedView<T>[]>(library + "List", { id })
      .then((rows) => {
        if (active) set(rows)
      })
      .catch((e) => {
        if (active) fail(e)
      })
    return () => {
      active = false
    }
  }, [id, library])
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
        await call(library + "Delete", { id, ...identity })
        apply({ settings })
      } else {
        const saved = await call<SavedView<T>>(library + "Save", {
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
            {shared && sharingHint && <small>{sharingHint}</small>}
            {summary(settings)}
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
        {presets.map((item, i) => (
          <Button
            key={item.label}
            size="sm"
            className="dv-row"
            variant={item.label === preset?.label ? "tertiary" : "ghost"}
            aria-current={item.label === preset?.label || undefined}
            onPress={() => apply({ preset: item, settings: item.settings })}
          >
            <Table2 />
            {t(item.label)}
            <span className="spacer" />
            {i === 0 ? <small>{t("dvReset")}</small> : summary(item.settings)}
            {item.label === preset?.label && <Check />}
          </Button>
        ))}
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
                  aria-current={v.viewId === current?.viewId || undefined}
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
                  {summary(v.settings)}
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
