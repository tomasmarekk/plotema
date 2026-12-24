import { useMemo, useRef, useState } from "react"
import { Button, Input, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  Clapperboard,
  Download,
  File,
  FileInput,
  FolderOpen,
  GitFork,
  Headphones,
  Layers,
  LibraryBig,
  MessagesSquare,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Theater,
  Trash2,
  Tv,
  X,
} from "lucide-react"
import { call } from "./api"
import { PagedOption } from "./ScriptFormat"
import { type Project, type Summary, uid } from "./model"
import { type DraftProfile, copyDraftLinks, draftScenes, populateDraft, sceneCredits } from "./openingPlan"
import type { Entry } from "./projectAccess"
import { failure, useT } from "./i18n"
import { Field, Icon, Popup } from "./ui"
import { validTitle } from "./outline"
import { WorldSearch } from "./WorldLinks"
import { useResult } from "./useKnowledge"
import { Controls, TemplatePreview, firstScene } from "./TemplatePreview"
import { SourceControls, TemplateAction, type Task } from "./TemplateActions"
import {
  type Starter,
  type Template,
  type Stored,
  type Listing,
  type Adjustments,
  defaults,
  starter,
  linear,
  starterIds,
  starters,
  maxTemplateBytes,
} from "./projectTemplates"
import "./projectTemplates.css"

type Selection =
  | { kind: "builtin"; key: Starter }
  | { kind: "source" }
  | { kind: "library"; id: string }
  | { kind: "file"; template: Template; id: string }
type Props = {
  close: () => void
  active?: Summary
  shared?: boolean
  save?: (project: Project) => Promise<void>
  openPaged: (entry: Summary) => void
}

const marks = {
  blank: File,
  film: Clapperboard,
  series: Tv,
  novel: BookOpen,
  stage: Theater,
  audio: Headphones,
  fork: GitFork,
  hub: MessagesSquare,
}

export default function NewProject({ save, openPaged, close, active, shared = false }: Props) {
  const t = useT()
  const [title, rename] = useState("")
  const [paged, setPaged] = useState(false)
  const [selection, pick] = useState<Selection>(save ? { kind: "builtin", key: "blank" } : { kind: "source" })
  const [values, update] = useState<Adjustments>({})
  const [sequence, connect] = useState(true)
  const [query, search] = useState("")
  const [step, detail] = useState(false)
  const [opening, write] = useState(firstScene)
  const [profiles, setProfiles] = useState<DraftProfile[]>([])
  const [discard, ask] = useState(false)
  const [task, act] = useState<Task>()
  const [busy, wait] = useState(false)
  const [notice, inform] = useState("")
  const [error, warn] = useState("")
  const [version, refresh] = useState(0)
  const [listing, recheck] = useState(0)
  const [cycle, reload] = useState(0)
  const [sourceId, target] = useState(active?.id)
  const [options, edit] = useState(defaults)
  const file = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const fresh = () => refresh((n) => n + 1)
  const from = selection.kind === "source"
  const builtin = selection.kind === "builtin" ? selection.key : undefined
  const listRequest = useMemo(() => ({}), [version, listing])
  const list = useResult<Listing[]>("templateList", listRequest)
  const key = selection.kind === "library" ? selection.id : undefined
  const request = useMemo(() => (key ? { id: key } : undefined), [key, version])
  const loaded = useResult<Stored>("templateGet", request)
  const projectRequest = useMemo(() => (from ? {} : undefined), [from, cycle])
  const projects = useResult<(Summary & Partial<Pick<Entry, "access">>)[]>("list", projectRequest)
  const sources = useMemo(() => projects.data?.filter((p) => p.access !== "reviewer"), [projects.data])
  const source = sources?.find((p) => p.id === sourceId) ?? (sourceId ? undefined : sources?.[0])
  const defaultName = t("wtNew"),
    sceneLabel = t("scene"),
    choiceLabel = t("objChoice"),
    groupLabel = t("ptGroups")
  const extract = useMemo(
    () =>
      source
        ? {
            id: source.id,
            revision: source.revision,
            name: defaultName,
            description: "",
            sceneLabel,
            groupLabel,
            choiceLabel,
            ...options,
          }
        : undefined,
    [source, defaultName, sceneLabel, groupLabel, choiceLabel, options],
  )
  const copied = useResult<Template>("templateExtract", extract)
  const template = useMemo(() => {
    if (builtin) return starter(builtin, t, values, sequence)
    if (selection.kind === "file") return selection.template
    return from ? copied.data : loaded.data?.template
  }, [selection, builtin, values, sequence, from, copied.data, loaded.data, sceneLabel])
  const current = loaded.data
  const scope = builtin
    ? "starter:" + builtin
    : from
      ? "source:" + source?.id + ":" + source?.revision + ":" + options.outline
      : selection.kind === "file"
        ? "file:" + selection.id
        : "library:" + current?.id + ":" + current?.version
  const scenes = useMemo(
    () => (template ? draftScenes(template, scope, opening.name) : []),
    [template, scope, opening.name],
  )
  const credits = useMemo(() => sceneCredits(profiles, scenes), [profiles, scenes])
  const withData = !!template && !busy && !task
  const eligible =
    withData && validTitle(title) && (!opening.name.trim() || validTitle(opening.name.trim())) && !!save
  const problem = error || loaded.error || copied.error
  const heading = t(save ? "newProject" : "ptSave")
  const text = query.trim().toLowerCase()
  const presets = starterIds.filter((k) => starters[k].some((label) => t(label).toLowerCase().includes(text)))
  const saved = list.data?.filter((item) => (item.name + " " + item.description).toLowerCase().includes(text))
  function select(next: Selection) {
    warn("")
    inform("")
    detail(next.kind !== "source")
    pick(next)
  }
  function choose(id?: string) {
    target(id)
    edit(defaults)
    warn("")
  }
  function cancel() {
    if (pending.current) return
    if (profiles.length || Object.values(opening).some(Boolean)) ask(true)
    else close()
  }
  async function run(action: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    wait(true)
    warn("")
    inform("")
    try {
      await action()
    } catch (e) {
      detail(true)
      warn(failure(t, e))
    } finally {
      wait(false)
      pending.current = false
    }
  }
  function create() {
    if (!eligible || !template) return
    void run(async () => {
      const project = await call<Project>("templateBuild", { template, title: title.trim() })
      const first = project.scenes[0]
      if (opening.name.trim()) first.title = opening.name.trim()
      first.heading = opening.heading
      first.synopsis = opening.synopsis
      first.blocks[0].text = opening.action
      const draft = populateDraft(project, profiles, scenes)
      if (paged) openPaged(await call<Summary>("createPagedScript", { project: draft }))
      else await save(draft)
    })
  }
  function readFile(file: File) {
    void run(async () => {
      if (file.size > maxTemplateBytes) throw { code: "ptFileError" }
      const text = await file.text()
      try {
        const data = await call<Template>("templateImport", { text })
        select({ kind: "file", template: data, id: uid() })
      } catch (e) {
        if ((e as { code: string })?.code === "invalid") throw { code: "ptFileError" }
        throw e
      }
    })
  }
  function finished(item: Stored | null) {
    act(undefined)
    search("")
    fresh()
    if (!save && item) {
      close()
      return
    }
    if (item) {
      if (profiles.length) {
        const next = draftScenes(item.template, "library:" + item.id + ":" + item.version, opening.name)
        setProfiles(copyDraftLinks(profiles, scenes, next))
      }
      select({ kind: "library", id: item.id })
      inform(t("ptSavedHint"))
    } else {
      select({ kind: "builtin", key: "blank" })
      detail(false)
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open && !task && !discard) cancel()
      }}
    >
      <Modal.Container className="pt-shell" size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="pt-dialog" aria-label={heading}>
          <header className="pt-header pt-row">
            {step && save && (
              <Icon label={t("back")} className="pt-small" run={() => detail(false)}>
                <ArrowLeft />
              </Icon>
            )}
            <Modal.Heading>{heading}</Modal.Heading>
            <span className="spacer" />
            {busy && <Spinner size="sm" />}
            <Icon label={t("close")} run={cancel} disabled={busy}>
              <X />
            </Icon>
          </header>
          <div className="pt-content" data-step={step} data-source={from} inert={busy}>
            <aside className="pt-aside">
              {from ? (
                <SourceControls
                  projects={sources}
                  source={source}
                  choose={choose}
                  options={options}
                  edit={edit}
                  error={
                    projects.error ??
                    list.error ??
                    (sources?.length && sourceId && !source ? t("ptNoSource") : undefined)
                  }
                  reload={() => {
                    reload((n) => n + 1)
                    recheck((n) => n + 1)
                    // A different project can move to the top while the preview is open.
                    target(source?.id ?? sourceId)
                    warn("")
                  }}
                  back={
                    save
                      ? () => {
                          select({ kind: "builtin", key: "blank" })
                          detail(false)
                        }
                      : undefined
                  }
                />
              ) : (
                <>
                  <WorldSearch label={t("ptFind")} value={query} update={search} />
                  <div className="pt-catalogue">
                    {!!presets.length && <h3>{t("ptStarters")}</h3>}
                    {presets.map((k) => {
                      const Mark = marks[k]
                      return (
                        <Button
                          className="pt-entry"
                          size="sm"
                          variant="ghost"
                          key={k}
                          aria-pressed={k === builtin}
                          onPress={() => select({ kind: "builtin", key: k })}
                        >
                          <Mark />
                          <span>{t(starters[k][0])}</span>
                          {k === builtin && <Check />}
                        </Button>
                      )
                    })}
                    <div className="pt-row pt-library">
                      <h3>{t("ptSaved")}</h3>
                      <span className="spacer" />
                      {list.waiting ? (
                        <Spinner size="sm" />
                      ) : (
                        <Icon label={t("ptReload")} run={fresh}>
                          <RefreshCw />
                        </Icon>
                      )}
                    </div>
                    {list.error && <p role="alert">{list.error}</p>}
                    {saved?.map((x) => (
                      <Button
                        className="pt-entry"
                        key={x.id}
                        variant="ghost"
                        size="sm"
                        aria-pressed={key === x.id}
                        onPress={() => select({ kind: "library", id: x.id })}
                      >
                        <Layers />
                        <span dir="auto">{x.name}</span>
                        {key === x.id && <Check />}
                      </Button>
                    ))}
                    {saved && !saved.length && (
                      <p className="pt-empty">{t(text ? "noResults" : "ptEmpty")}</p>
                    )}
                  </div>
                  <div className="pt-links">
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => {
                        choose(active?.id)
                        select({ kind: "source" })
                      }}
                    >
                      <FolderOpen />
                      {t("ptFrom")}
                      <ChevronRight />
                    </Button>
                    <Button size="sm" variant="ghost" onPress={() => file.current?.click()}>
                      <FileInput />
                      {t("ptImport")}
                    </Button>
                    <Input
                      type="file"
                      ref={file}
                      hidden
                      accept=".json,application/json"
                      aria-label={t("ptFile")}
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        e.target.value = ""
                        if (f) readFile(f)
                      }}
                    />
                  </div>
                </>
              )}
            </aside>
            <section className="pt-detail">
              {notice && (
                <p role="status" className="pt-done">
                  <Check />
                  {notice}
                </p>
              )}
              {problem && <p role="alert">{problem}</p>}
              {(loaded.waiting || projects.waiting || copied.waiting) && (
                <Spinner aria-label={t("loading")} />
              )}
              {template && (
                <>
                  <div className="pt-summary">
                    <div className="pt-row">
                      {from ? (
                        <LibraryBig />
                      ) : selection.kind === "file" ? (
                        <FileInput />
                      ) : current ? (
                        <Layers />
                      ) : null}
                      <h2 dir="auto">{from ? source?.title : template.name}</h2>
                      <span className="spacer" />
                      {current && (
                        <>
                          <Icon label={t("ptRename")} run={() => act("edit")}>
                            <Pencil />
                          </Icon>
                          <Icon label={t("ptRemove")} run={() => act("remove")}>
                            <Trash2 />
                          </Icon>
                        </>
                      )}
                      <Icon label={t("ptExport")} run={() => act("export")}>
                        <Download />
                      </Icon>
                    </div>
                    {from ? (
                      <p>{t("ptReview")}</p>
                    ) : (
                      template.description && <p dir="auto">{template.description}</p>
                    )}
                    {selection.kind === "file" && <small>{t("ptShared")}</small>}
                    {builtin && (
                      <Controls
                        kind={builtin}
                        values={values}
                        update={update}
                        sequence={sequence}
                        connect={linear(builtin) ? connect : undefined}
                      />
                    )}
                  </div>
                  {save && <PagedOption value={paged} change={setPaged} />}
                  <TemplatePreview
                    key={builtin ?? key ?? source?.id ?? "import"}
                    template={template}
                    write={save ? write : undefined}
                    opening={opening}
                    cast={save ? { profiles, update: setProfiles, scenes, ...credits } : undefined}
                    startWriting={builtin === "blank"}
                  />
                </>
              )}
              {from && !template && !projects.waiting && !copied.waiting && <p>{t("ptChoose")}</p>}
            </section>
          </div>
          <div className="pt-footer">
            <div className="pt-row">
              {save ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => act("save")}
                  isDisabled={!withData || !list.data}
                >
                  <Save />
                  {t(current ? "vsCopy" : "ptCreate")}
                </Button>
              ) : (
                <small>{t(shared ? "ptSharedHint" : "ptPersonal")}</small>
              )}
              {from && (
                <Button size="sm" className="pt-small" variant="tertiary" onPress={() => detail(!step)}>
                  {t(step ? "ptChoose" : "dvPreview")}
                  <ArrowRight />
                </Button>
              )}
            </div>
            {save && (
              <div
                className="pt-title"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) {
                    e.preventDefault()
                    create()
                  }
                }}
              >
                <Field label={t("title")} required focus value={title} change={rename} />
              </div>
            )}
            <div className="pt-row">
              <Button size="sm" variant="tertiary" isDisabled={busy} onPress={cancel}>
                {t("cancel")}
              </Button>
              {save ? (
                <Button size="sm" isDisabled={!eligible} onPress={create}>
                  <Plus />
                  {t("create")}
                </Button>
              ) : (
                <Button size="sm" isDisabled={!withData || !list.data} onPress={() => act("save")}>
                  <Save />
                  {t("ptCreate")}
                </Button>
              )}
            </div>
          </div>
          {discard && (
            <Popup title={t("unsaved")} close={() => ask(false)} submit={close} button={t("recDrop")} danger>
              <p>{t(profiles.length ? "ptPeopleDiscard" : "ptDraft")}</p>
            </Popup>
          )}
          {task && template && (
            <TemplateAction
              task={task}
              shared={shared}
              template={template}
              library={list.data}
              libraryError={list.error}
              refresh={() => recheck((n) => n + 1)}
              current={current}
              finish={finished}
              close={() => act(undefined)}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
