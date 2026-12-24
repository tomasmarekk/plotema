import { useState } from "react"
import { Button, Checkbox, Label } from "@heroui/react"
import { AlertCircle, ArrowLeft, RefreshCw } from "lucide-react"
import { call, download } from "./api"
import { failure, useT, type Key } from "./i18n"
import { Field, Icon, Popup } from "./ui"
import { Lookup } from "./KnowledgeEditor"
import type { Summary } from "./model"
import {
  type Listing,
  type Template,
  type Stored,
  type ExtractOptions,
  configure,
  templateProblem,
} from "./projectTemplates"

export type Task = "save" | "edit" | "remove" | "export"
type Props = {
  task: Task
  template: Template
  current?: Stored
  library?: Listing[]
  refresh: () => void
  libraryError?: string
  shared: boolean
  finish: (result: Stored | null) => void
  close: () => void
}

function Toggle({
  label,
  checked,
  change,
  disabled = false,
}: {
  label: string
  checked: boolean
  change: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <Checkbox
      className="pt-check"
      aria-label={label}
      isSelected={checked}
      isDisabled={disabled}
      onChange={change}
    >
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        <Label>{label}</Label>
      </Checkbox.Content>
    </Checkbox>
  )
}

export function TemplateAction({
  task,
  template,
  current,
  library,
  refresh,
  libraryError,
  shared,
  finish,
  close,
}: Props) {
  const t = useT()
  const [name, rename] = useState(
    task === "save" && !current ? template.name : task === "edit" ? template.name : "",
  )
  const [description, describe] = useState(template.description)
  const [target, pick] = useState("")
  const [confirm, approve] = useState(false)
  const [error, warn] = useState<string>()
  const existing = task === "edit" ? current : library?.find((x) => x.id === target)
  const trouble = (e: unknown) =>
    ["conflict", "not_found"].includes((e as { code: string })?.code) ? t("ptHistory") : failure(t, e)
  if (task === "remove" && current)
    return (
      <Popup
        title={t("ptRemove")}
        button={t("delete")}
        close={close}
        danger
        submit={async () => {
          try {
            await call("templateDelete", { id: current.id, version: current.version })
            finish(null)
          } catch (e) {
            warn(trouble(e))
          }
        }}
      >
        <strong dir="auto">{template.name}</strong>
        <p>{t("ptRemoveHint")}</p>
        {error && <p role="alert">{error}</p>}
      </Popup>
    )
  if (task === "export")
    return (
      <Popup
        title={t("ptExport")}
        button={t("export")}
        close={close}
        submit={async () => {
          if (await download(template.name, "plotema-template.json", JSON.stringify(template))) close()
        }}
      >
        <strong dir="auto">{template.name}</strong>
        <p>{t("ptExportHint")}</p>
      </Popup>
    )
  const problem = library && templateProblem(library, name, description, existing?.id)
  const replace = !!existing && "name" in existing && task === "save"
  const disabled = !library || !!problem || (replace && !confirm)
  return (
    <Popup
      title={t(task === "edit" ? "ptRename" : "ptCreate")}
      button={t(replace ? "ptReplace" : "save")}
      disabled={disabled}
      close={close}
      submit={async () => {
        if (disabled) return
        try {
          const data = await call<Stored>("templateSave", {
            template: { ...template, name: name.trim(), description },
            ...(existing && { id: existing.id, version: existing.version }),
          })
          finish(data)
        } catch (e) {
          warn(trouble(e))
        }
      }}
    >
      {task === "save" && library && library.length > 0 && (
        <Lookup
          label={t("ptSaved")}
          rows={[{ id: ":", label: t("vsCopy") }, ...library.map((x) => ({ id: x.id, label: x.name }))]}
          selected={target || ":"}
          choose={(id) => {
            const item = library.find((x) => x.id === id)
            pick(item?.id ?? "")
            rename(item?.name ?? (current ? "" : template.name))
            approve(false)
            warn(undefined)
          }}
        />
      )}
      {task === "save" && (
        <>
          {libraryError && <p role="alert">{libraryError}</p>}
          <Button
            size="sm"
            variant="ghost"
            isDisabled={!library && !libraryError}
            onPress={() => {
              pick("")
              approve(false)
              warn(undefined)
              refresh()
            }}
          >
            <RefreshCw size={14} />
            {t("ptReload")}
          </Button>
        </>
      )}
      <Field label={t("ptName")} required focus value={name} change={rename} />
      <Field label={t("description")} multi value={description} change={describe} />
      {replace && (
        <>
          <p>{t("ptReplaceHint")}</p>
          <Toggle label={t("ptReplace") + " · " + existing.name} checked={confirm} change={approve} />
        </>
      )}
      <small>{t(shared ? "ptSharedHint" : "ptPersonal")}</small>
      {problem && name && <p role="alert">{t(problem)}</p>}
      {error && <p role="alert">{error}</p>}
    </Popup>
  )
}

const switches: [keyof ExtractOptions, Key][] = [
  ["outline", "ptOutline"],
  ["names", "ptNames"],
  ["links", "ptLinks"],
  ["labels", "ptLabels"],
  ["storylines", "ptArc"],
  ["lineFields", "lfManage"],
  ["worldTemplates", "ptWorld"],
]

export function SourceControls({
  source,
  projects,
  error,
  reload,
  choose,
  options,
  edit,
  back,
}: {
  source?: Summary
  projects?: Summary[]
  error?: string
  reload: () => void
  choose: (id: string) => void
  options: ExtractOptions
  edit: (x: ExtractOptions) => void
  back?: () => void
}) {
  const t = useT()
  return (
    <div className="pt-source">
      <div className="pt-row">
        {back && (
          <Button size="sm" variant="ghost" onPress={back}>
            <ArrowLeft />
            {t("worldTemplates")}
          </Button>
        )}
        <span className="spacer" />
        <Icon label={t("accessRefresh")} run={reload}>
          <RefreshCw />
        </Icon>
      </div>
      {!!projects?.length && (
        <Lookup
          key={source?.id}
          label={t("ccSource")}
          selected={source?.id ?? ""}
          rows={projects.map((p) => ({
            id: p.id,
            label: p.title,
            detail: (p.paged ? t("pgPaged") + " · " : "") + t("revision") + " " + p.revision + " · " + p.id,
          }))}
          choose={choose}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {projects?.length === 0 && <p>{t("ptNoSource")}</p>}
      {source && (
        <>
          <h3>{t("ptChoose")}</h3>
          <small>{t("ptAnon")}</small>
          <div className="pt-checks">
            {switches.map(([key, label]) => (
              <div key={key} data-child={key === "names" || key === "labels"}>
                <Toggle
                  label={t(label)}
                  checked={options[key]}
                  disabled={
                    key === "labels"
                      ? !options.links
                      : (key === "links" || key === "names") && !options.outline
                  }
                  change={(next) => edit(configure(options, key, next))}
                />
              </div>
            ))}
          </div>
          {options.links && (
            <p className="pt-hint">
              <AlertCircle />
              {t("ptLinkHint")}
            </p>
          )}
          <small>{t("ptNoCopy")}</small>
        </>
      )}
    </div>
  )
}
