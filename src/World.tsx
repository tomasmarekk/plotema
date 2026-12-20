import { entryTrackCount, trackTargetUses } from "./worldTrackModel"
import { useVisibleRecord } from "./useNavigation"
import { useId, useContext, useMemo, useRef, useState, type CSSProperties } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  Boxes,
  ChevronDown,
  Download,
  Ellipsis,
  Globe2,
  ListFilter,
  LibraryBig,
  Waypoints,
  Network,
  PanelRight,
  Pencil,
  Plus,
  Table2,
  Trash2,
  X,
} from "lucide-react"
import { type WorldTemplate, type WorldEntry, type WorldLink, type Status, uid } from "./model"
import { Language, failure, useT, useGridLabels, type Key } from "./i18n"
import { call, download } from "./api"
import { tabPanel, Field, Icon, Menu, Picker, Popup } from "./ui"
import { Bar, Resize } from "./Panels"
import {
  entryProblem,
  blankEntry,
  removeEntry,
  removeTemplate,
  storeEntry,
  storeTemplate,
  worldBacklinks,
} from "./worldModel"
import { byName, worldRows, type WorldSort, type WorldBatch, updateWorldRows, validTag } from "./worldGrid"
import { WorldTemplateDialog } from "./WorldTemplates"
import { WorldTable, pageSize } from "./WorldTable"
import { WorldNetwork } from "./WorldNetwork"
import { WorldInspector, type WorldForm } from "./WorldInspector"
import { WorldSearch, useWorldRecords, WorldLinkDialog } from "./WorldLinks"
import "./world.css"

const filters = ["all", "draft", "review", "final", "worldUnlinked"] as const
type EditProps = {
  template?: WorldTemplate
  entry?: WorldEntry
  mode: "create" | "rename" | "copy"
  close: () => void
  save: (e: WorldEntry) => void
}
function EntryDialog({ template, entry, mode, close, save }: EditProps) {
  const { project } = useWorldRecords()
  const t = useT()
  const [name, write] = useState(entry ? entry.name + (mode === "copy" ? " – " + t("copyTitle") : "") : "")
  const [id] = useState(uid)
  const [type, pick] = useState(template?.id ?? project.world!.templates[0].id)
  const value: WorldEntry = entry
    ? {
        ...entry,
        id: mode === "copy" ? id : entry.id,
        name,
        status: mode === "copy" ? "draft" : entry.status,
      }
    : blankEntry(id, type, name)
  const problem = entryProblem(project, value)
  return (
    <Popup
      title={t(mode === "create" ? "worldNew" : mode === "copy" ? "duplicate" : "rename")}
      close={close}
      button={t(mode === "rename" ? "save" : "create")}
      disabled={!!problem}
      submit={() => {
        if (!problem) save(value)
      }}
    >
      <Field focus required label={t("name")} value={name} change={write} />
      {!entry && (
        <Picker
          label={t("worldTemplate")}
          options={Object.fromEntries(project.world!.templates.map((temp) => [temp.id, temp.name]))}
          value={type}
          change={pick}
        />
      )}
      {problem && (name.trim() || problem === "worldLimit") && <small role="alert">{t(problem)}</small>}
    </Popup>
  )
}
function TemplateList({
  templates,
  counts,
  type,
  choose,
  show,
}: {
  templates: WorldTemplate[]
  counts: Map<string, number>
  type: string
  choose: (id: string) => void
  show: (v: WorldForm) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const term = query.trim().toLocaleLowerCase()
  return (
    <aside className="world-types">
      <div className="row spread world-types-head">
        <h2>{t("worldTemplates")}</h2>
        <Icon label={t("wtNew")} run={() => show({ mode: "newTemplate" })}>
          <Plus />
        </Icon>
      </div>
      {templates.length > 10 && <WorldSearch label={t("worldFindType")} value={query} update={search} />}
      <div className="world-type-list">
        <div data-active={!type} className="row">
          <Button size="sm" variant="ghost" onPress={() => choose("")} aria-label={t("worldAll")}>
            <Boxes />
            <span className="ellipsis">{t("worldAll")}</span>
            <small>{counts.get("") ?? 0}</small>
          </Button>
        </div>
        {templates
          .filter((temp) => temp.name.toLocaleLowerCase().includes(term))
          .map((temp) => (
            <div key={temp.id} data-active={type === temp.id} className="row">
              <Button variant="ghost" size="sm" aria-label={temp.name} onPress={() => choose(temp.id)}>
                <i className="world-dot" style={{ background: temp.color }} />
                <span className="ellipsis" title={temp.name}>
                  {temp.name}
                </span>
                <small>{counts.get(temp.id) ?? 0}</small>
              </Button>
              <Menu
                style="world-extra"
                label={t("more") + " · " + temp.name}
                select={(action) =>
                  show({ mode: action === "edit" ? "editTemplate" : "removeTemplate", template: temp })
                }
                items={[
                  { id: "edit", label: t("wtEdit"), icon: <Pencil /> },
                  { id: "delete", label: t("delete"), danger: true, icon: <Trash2 /> },
                ]}
              >
                <Ellipsis />
              </Menu>
            </div>
          ))}
      </div>
    </aside>
  )
}

function DetachedReferences({ id }: { id: string }) {
  const { project, paged } = useWorldRecords()
  const t = useT()
  const counts = paged
    ? paged.references.get(id)
    : {
        states: trackTargetUses(project, "entry", id),
        marks: project.mapMarks?.filter((m) => m.link?.kind === "entry" && m.link.target === id).length ?? 0,
        elements: project.elements?.filter((e) => e.entryId === id).length ?? 0,
      }
  if (!counts) return null
  return (
    <>
      {counts.states > 0 && (
        <small>
          {t("wctStates")} · {counts.states}
        </small>
      )}
      {counts.marks > 0 && (
        <small>
          {t("atMarks")} · {counts.marks}
        </small>
      )}
      {counts.elements > 0 && (
        <small>
          {t("bdShelf")} · {counts.elements}
        </small>
      )}
    </>
  )
}

export function World({ initial, remember }: { initial: string; remember: (id: string) => void }) {
  const { project, change, open, library, continuity, paged } = useWorldRecords()
  const t = useT(),
    language = useContext(Language)
  const [form, show] = useState<WorldForm>()
  const l = useGridLabels()
  const [marks, setMarks] = useState<Set<string>>(new Set())
  const [batchTag, askTag] = useState<"add" | "remove">()
  const [tag, setTag] = useState("")
  const [type, category] = useState("")
  const [selected, select] = useState(initial)
  const [panel, tab] = useState("worldOverview")
  const panelId = useId()
  const [mode, view] = useState("worldTable")
  const [hidden, hide] = useState(false)
  const [visible, reveal] = useState(!!initial)
  const [width, resize] = useState(365)
  const [query, search] = useState("")
  const [filter, restrict] = useState<Key>("all")
  const [sort, order] = useState<WorldSort>(byName)
  const [busy, block] = useState(false)
  const [error, warn] = useState<unknown>()
  const templates = project.world?.templates ?? [],
    entries = project.world?.entries ?? []
  const templatesById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates])
  const template = templatesById.get(type)
  const activeType = template?.id ?? ""
  const refs = useMemo(() => worldBacklinks(entries), [entries])
  const counts = useMemo(() => {
    const map = new Map<string, number>([["", entries.length]])
    for (const e of entries) map.set(e.templateId, (map.get(e.templateId) ?? 0) + 1)
    return map
  }, [entries])
  const rows = useMemo(
    () => worldRows(entries, templatesById, refs, activeType, filter, query, sort, t),
    [entries, templatesById, refs, activeType, filter, query, sort, language],
  )
  // Bulk operations always follow the visible filter, even after undo or a row edit.
  const marked = useMemo(
    () => new Set(rows.filter((r) => marks.has(r.entry.id)).map((r) => r.entry.id)),
    [rows, marks],
  )
  function mark(ids: string[], checked: boolean) {
    const next = new Set(marked)
    for (const id of ids)
      if (checked) next.add(id)
      else next.delete(id)
    setMarks(next)
  }
  function batch(patch: WorldBatch) {
    const next = updateWorldRows(project, marked, patch)
    if (next !== project) change(next)
    askTag(undefined)
    setMarks(new Set())
  }
  const index = Math.max(
    0,
    rows.findIndex((r) => r.entry.id === selected),
  )
  const current = rows[index]
  const entry = current?.entry
  useVisibleRecord("world", "entry", entry?.id)
  const page = Math.floor(index / pageSize)
  const center = useRef<HTMLDivElement>(null)
  function pick(id: string, openPanel = true) {
    select(id)
    remember(id)
    if (openPanel) {
      hide(false)
      reveal(true)
    }
  }
  function clear() {
    setMarks(new Set())
    restrict("all")
    search("")
    order(byName)
  }
  function choose(id: string) {
    category(id)
    clear()
    view("worldTable")
    pick("", false)
    reveal(false)
    tab("worldOverview")
  }
  function jump(id: string) {
    clear()
    category("")
    pick(id)
  }
  function close() {
    show(undefined)
  }
  function saveEntry(e: WorldEntry) {
    const next = storeEntry(project, e)
    if (next === project) throw { code: "invalid" }
    change(next)
    if (activeType && e.templateId !== activeType) category(e.templateId)
    clear()
    pick(e.id)
    tab("worldOverview")
    close()
  }
  function saveTemplate(temp: WorldTemplate) {
    const next = storeTemplate(project, temp)
    if (next === project) throw { code: "invalid" }
    change(next)
    choose(temp.id)
    if (entry?.templateId === temp.id) pick(entry.id)
    close()
  }
  function edit(source: WorldEntry, edge: WorldLink) {
    show({ mode: "link", source, edge })
  }
  async function exportRows() {
    if (!rows.length || busy) return
    block(true)
    warn(undefined)
    try {
      const ids = rows.filter((r) => !marked.size || marked.has(r.entry.id)).map((r) => r.entry.id)
      const csv = paged
        ? await call<string>("scriptWorldCsv", { id: project.id, revision: project.revision, ids })
        : await call<string>("worldCsv", { project, ids })
      await download(project.title + " – " + (template?.name ?? t("world")), "csv", csv)
    } catch (e) {
      warn(e)
    } finally {
      block(false)
    }
  }
  const noData = !templates.length
  return (
    <section className="world" style={{ "--world-detail": width + "px" } as CSSProperties}>
      {!noData && (
        <TemplateList templates={templates} type={activeType} counts={counts} choose={choose} show={show} />
      )}
      <div className="world-center" ref={center}>
        {noData ? (
          <div className="world-empty">
            <Globe2 />
            <h2>{t("world")}</h2>
            <p>{t("worldIntro")}</p>
            <Button size="sm" onPress={() => show({ mode: "newTemplate" })}>
              <Plus />
              {t("wtNew")}
            </Button>
            {library && (
              <Button size="sm" variant="ghost" onPress={library}>
                <LibraryBig />
                {t("wlibOpen")}
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="row world-tools">
              <Menu
                style="world-type-chooser"
                label={t("worldTemplates")}
                items={[
                  { id: "", label: t("worldAll") },
                  ...templates.map((o) => ({ id: o.id, label: o.name })),
                  { id: "+", label: t("wtNew"), icon: <Plus /> },
                ]}
                select={(id) => (id === "+" ? show({ mode: "newTemplate" }) : choose(id))}
              >
                <span className="ellipsis">{template?.name ?? t("worldAll")}</span>
                <ChevronDown />
              </Menu>
              <Button size="sm" variant="secondary" onPress={() => show({ mode: "create" })}>
                <Plus />
                {t("worldNew")}
              </Button>
              {continuity && (
                <Icon label={t("wctTitle")} run={() => continuity()}>
                  <Waypoints />
                </Icon>
              )}
              {library && (
                <Icon label={t("wlibOpen")} run={library}>
                  <LibraryBig />
                </Icon>
              )}
              <span className="spacer" />
              <Menu
                style="world-filter"
                valueLabel={t(filter)}
                label={t("filter")}
                select={(id) => {
                  setMarks(new Set())
                  restrict(id as Key)
                  pick("", false)
                  reveal(false)
                }}
                items={filters.map((id) => ({ id, label: t(id) }))}
              >
                <ListFilter />
                <span className="ellipsis">{t(filter)}</span>
                <ChevronDown />
              </Menu>
              <WorldSearch
                label={t("worldSearch")}
                value={query}
                update={(v) => {
                  setMarks(new Set())
                  search(v)
                  pick("", false)
                  reveal(false)
                }}
              />
              {busy ? (
                <Spinner size="sm" />
              ) : (
                <Icon
                  label={marked.size ? l("exportSelected") : t("worldCsv")}
                  disabled={!rows.length || paged?.dirty}
                  run={exportRows}
                >
                  <Download />
                </Icon>
              )}
            </div>
            {!!error && (
              <div className="row world-error" role="alert">
                {failure(t, error)}
                <Icon label={t("close")} run={() => warn(undefined)}>
                  <X />
                </Icon>
              </div>
            )}
            <Bar
              panelId={panelId}
              label={t("world")}
              tabs={[
                ["worldTable", <Table2 />],
                ["worldNetwork", <Network />],
              ]}
              value={mode}
              set={(id) => {
                setMarks(new Set())
                view(id)
                reveal(false)
              }}
            >
              {template && (
                <Menu
                  label={t("more") + " · " + template.name}
                  style="world-type-tools"
                  items={[
                    { id: "edit", label: t("wtEdit"), icon: <Pencil /> },
                    { id: "delete", label: t("delete"), danger: true, icon: <Trash2 /> },
                  ]}
                  select={(id) => show({ mode: id === "edit" ? "editTemplate" : "removeTemplate", template })}
                >
                  <span className="ellipsis">{template.name}</span>
                  <ChevronDown />
                </Menu>
              )}
              <Icon
                label={t("toggleInspector")}
                disabled={!entry}
                run={() => {
                  const compact = (center.current?.parentElement?.clientWidth ?? 0) <= 940
                  if (compact) {
                    hide(false)
                    reveal(!visible || hidden)
                  } else hide(!hidden)
                }}
              >
                <PanelRight />
              </Icon>
            </Bar>
            {!!marked.size && (
              <div className="row world-batch">
                <b>
                  {l("selected")} · {marked.size}
                </b>
                {marked.size < rows.length && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => setMarks(new Set(rows.map((r) => r.entry.id)))}
                  >
                    {l("selectAll")}
                  </Button>
                )}
                <span className="spacer" />
                <Menu
                  label={t("status")}
                  select={(status) => batch({ action: "status", status: status as Status })}
                  items={["draft", "review", "final"].map((id) => ({ id, label: t(id as Status) }))}
                >
                  {t("status")}
                  <ChevronDown />
                </Menu>
                <Menu
                  label={t("tags")}
                  select={(action) => {
                    setTag("")
                    askTag(action as "add" | "remove")
                  }}
                  items={[
                    { id: "add", label: t("worldAddTag") },
                    { id: "remove", label: t("worldRemoveTag") },
                  ]}
                >
                  {t("tags")}
                  <ChevronDown />
                </Menu>
                <Icon label={t("clear")} run={() => setMarks(new Set())}>
                  <X />
                </Icon>
              </div>
            )}
            <div className="work-panel" {...tabPanel(panelId, mode)}>
              {mode === "worldNetwork" && entry ? (
                <WorldNetwork
                  project={project}
                  entry={entry}
                  open={(k, id) => (k === "entry" ? jump(id) : open(k, id))}
                  edit={edit}
                  link={() => show({ mode: "link", source: entry })}
                />
              ) : (
                <WorldTable
                  rows={rows}
                  marked={marked}
                  mark={mark}
                  template={template}
                  sort={sort}
                  order={order}
                  select={pick}
                  page={page}
                  turn={(i) => pick(rows[i * pageSize].entry.id, false)}
                  selected={entry?.id ?? ""}
                />
              )}
            </div>
          </>
        )}
      </div>
      {batchTag && (
        <Popup
          title={t(batchTag === "add" ? "worldAddTag" : "worldRemoveTag") + " · " + marked.size}
          close={() => askTag(undefined)}
          disabled={!validTag(tag) || !marked.size}
          submit={() => batch({ action: batchTag, tag })}
        >
          <Field label={t("worldTag")} focus required value={tag} change={setTag} />
          <small>{t("worldOneTag")}</small>
        </Popup>
      )}
      {current && !hidden && (
        <>
          <Resize
            axis="x"
            reverse
            label={t("details")}
            value={width}
            resize={resize}
            min={306}
            max={Math.max(365, Math.min(640, innerWidth * 0.45))}
          />
          <div className="world-side" data-open={visible}>
            <WorldInspector
              key={current.entry.id}
              entry={current.entry}
              template={current.template}
              incoming={refs.get("entry:" + current.entry.id) ?? []}
              panel={panel}
              tab={tab}
              show={show}
              hide={() => hide(true)}
            />
          </div>
        </>
      )}
      {form && (form.mode === "newTemplate" || form.mode === "editTemplate") && (
        <WorldTemplateDialog project={project} original={form.template} close={close} save={saveTemplate} />
      )}
      {form?.mode === "removeTemplate" &&
        form.template &&
        ((counts.get(form.template.id) ?? 0) > 0 ? (
          <Popup title={form.template.name} close={close}>
            {t("worldRemoveTemplate")}
          </Popup>
        ) : (
          <Popup
            title={t("delete") + " · " + form.template.name}
            close={close}
            button={t("delete")}
            danger
            submit={() => {
              const id = form.template!.id
              change(removeTemplate(project, id))
              if (activeType === id) choose("")
              close()
            }}
          >
            {t("removeReference")}
          </Popup>
        ))}
      {form && (form.mode === "create" || form.mode === "copy" || form.mode === "rename") && (
        <EntryDialog template={template} mode={form.mode} entry={form.entry} save={saveEntry} close={close} />
      )}
      {form?.mode === "delete" &&
      form.entry &&
      (paged?.protected.has(form.entry.id) || entryTrackCount(project, form.entry.id) > 0) ? (
        <Popup
          title={t("delete") + " · " + form.entry.name}
          close={close}
          button={continuity && t("wctTitle")}
          submit={continuity && (() => continuity(form.entry!.id))}
        >
          <p>{t("wctProtected")}</p>
        </Popup>
      ) : (
        form?.mode === "delete" &&
        form.entry && (
          <Popup
            title={t("delete") + " · " + form.entry.name}
            danger
            close={close}
            button={t("delete")}
            submit={() => {
              change(removeEntry(project, form.entry!.id))
              pick(rows[index + 1]?.entry.id ?? rows[index - 1]?.entry.id ?? "", false)
              close()
            }}
          >
            <p>{t("removeReference")}</p>
            <DetachedReferences id={form.entry.id} />
            <small>
              {t("worldIncoming")} · {refs.get("entry:" + form.entry.id)?.length ?? 0}　{t("worldOutgoing")} ·{" "}
              {form.entry.links.length}
            </small>
          </Popup>
        )
      )}
      {form?.mode === "link" && <WorldLinkDialog source={form.source} edge={form.edge} close={close} />}
    </section>
  )
}
