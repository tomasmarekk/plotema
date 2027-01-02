import { lazy, Suspense, useEffect, useState, type ComponentProps } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { invoke } from "@tauri-apps/api/core"
import {
  Archive,
  ArchiveRestore,
  BookOpen,
  Inbox,
  Folder,
  Plus,
  Upload,
  ChevronLeft,
  Copy,
  Table2,
  Waypoints,
} from "lucide-react"
import { importBundle } from "./media"
import ScreenplayReview, { inspectFile, type ScreenplayCopy } from "./ScreenplayExchange"
import { call, desktop, type TeamUser } from "./api"
import { BackupAccess, BackupButton } from "./BackupAccess"
import { CopyProject } from "./ScriptFormat"
import { example, exampleId } from "./example"
import { failure, useT } from "./i18n"
import { asCopy, type Project, type Summary } from "./model"
import { Icon, Popup } from "./ui"
import type { ScriptEntry, WritingVisit } from "./writingHistory"

const Browser = lazy(() => import("./ScriptBrowser"))
export function ScriptPreview(props: ComponentProps<typeof Browser>) {
  const t = useT()
  return (
    <Suspense fallback={<Spinner aria-label={t("loading")} />}>
      <Browser {...props} />
    </Suspense>
  )
}

const DraftRecovery = lazy(() => import("./DraftRecovery"))
const ArticyImport = lazy(() => import("./ArticyImport"))
const TwineImport = lazy(() => import("./TwineImport"))
const SheetImport = lazy(() => import("./SheetImport"))
const ScriptImport = lazy(() => import("./ScriptImport"))
const InboxDialog = lazy(() => import("./WritingInbox"))
export function WritingInbox(props: ComponentProps<typeof InboxDialog>) {
  const t = useT()
  return (
    <Suspense fallback={<Spinner aria-label={t("loading")} />}>
      <InboxDialog {...props} />
    </Suspense>
  )
}
const Creator = lazy(() => import("./NewProject"))
export function NewProject(props: ComponentProps<typeof Creator>) {
  const t = useT()
  return (
    <Suspense
      fallback={
        <div className="busy">
          <Spinner aria-label={t("loading")} />
        </div>
      }
    >
      <Creator {...props} />
    </Suspense>
  )
}

export function Library({
  initialPreview,
  resume,
  open,
  close,
  active,
  shared,
  user,
  inbox,
  updated,
}: {
  initialPreview?: ScriptEntry
  resume?: boolean
  updated?: ComponentProps<typeof Browser>["updated"]
  inbox?: () => void
  shared: boolean
  user?: TeamUser
  open: (p: Project | null, sceneId?: string, visit?: WritingVisit) => void
  close?: () => void
  active?: Project
}) {
  const t = useT()
  const [dialog, set] = useState<"new" | "import" | "paged" | "backup" | "drafts" | Summary>()
  const [preview, read] = useState<ScriptEntry | undefined>(initialPreview)
  const [copy, duplicate] = useState<Summary>()
  const [cycle, reload] = useState(0)
  const [archived, toggle] = useState(false)
  const [list, setList] = useState<Summary[]>()
  const [error, setError] = useState<unknown>()
  const [pending, setPending] = useState(false)
  useEffect(() => {
    let cancelled = false
    setList(undefined)
    call<Summary[]>("list", { archived })
      .then((l) => {
        if (!cancelled) setList(l)
      })
      .catch(setError)
    return () => {
      cancelled = true
    }
  }, [archived, cycle])
  const created = (entry: Summary) => {
    set(undefined)
    duplicate(undefined)
    toggle(false)
    reload((n) => n + 1)
    if (entry.paged) read(entry)
    else void run(async () => open(await call<Project>("get", { id: entry.id })))
  }
  const save = async (project: Project) => {
    open(await call<Project>("save", { project }))
  }
  const run = async (fn: () => Promise<void>) => {
    setPending(true)
    try {
      await fn()
    } catch (e) {
      setError(e)
    } finally {
      setPending(false)
    }
  }
  if (preview)
    return (
      <ScriptPreview
        entry={preview}
        user={user}
        close={() => {
          read(undefined)
          if (preview.paged) reload((n) => n + 1)
        }}
        resume={resume}
        open={(p, sceneId, _access, visit) => open(p, sceneId, visit)}
        updated={(previous, saved) => {
          updated?.(previous, saved)
          setList((rows) =>
            rows?.map((p) =>
              p.id === saved.id ? { ...p, revision: saved.revision, updatedAt: saved.updatedAt } : p,
            ),
          )
        }}
      />
    )
  if (copy)
    return <CopyProject entry={copy} close={() => { duplicate(undefined); reload((n) => n + 1) }} created={created} />
  if (dialog === "drafts")
    return (
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        <DraftRecovery close={() => set(undefined)} open={open} />
      </Suspense>
    )
  if (dialog === "backup") return <BackupAccess close={() => set(undefined)} />
  if (dialog === "new")
    return <NewProject openPaged={created} shared={shared} active={active} save={save} close={() => set(undefined)} />
  if (dialog === "import")
    return (
      <ImportProject
        save={save}
        close={() => set(undefined)}
        paged={desktop ? () => set("paged") : undefined}
        created={!desktop && (shared || (user && user.role !== "reviewer")) ? created : undefined}
      />
    )
  if (dialog === "paged")
    return (
      <Popup
        title={t("pgImport")}
        button={t("chooseFile")}
        close={() => set("import")}
        submit={async () => {
          const id = await invoke<string | null>("paged_script", { request: { action: "import" } })
          if (!id) return
          toggle(false)
          set(undefined)
          const rows = await call<Summary[]>("list")
          setList(rows)
          read(rows.find((p) => p.id === id))
        }}
      >
        <p>{t("pgScope")}</p>
      </Popup>
    )
  if (dialog)
    return (
      <Popup
        title={t("archive")}
        close={() => set(undefined)}
        button={t("archive")}
        submit={async () => {
          await call("archive", { id: dialog.id, revision: dialog.revision })
          set(undefined)
          if (active?.id === dialog.id) {
            const other = list?.find((p) => !p.paged && p.id !== dialog.id)
            open(other ? await call<Project>("get", { id: other.id }) : null)
          } else setList(list?.filter((p) => p.id !== dialog.id))
        }}
      >
        <b>{dialog.title}</b>
        {t("archiveHint")}
      </Popup>
    )
  return (
    <Popup title={t(archived ? "archived" : "projects")} close={pending ? undefined : close} wide>
      <div className="row wrap" data-plotema-library={pending ? undefined : "ready"}>
        <Button onPress={() => set("new")}>
          <Plus />
          {t("newProject")}
        </Button>
        <Button variant="secondary" onPress={() => set("import")}>
          <Upload />
          {t("import")}
        </Button>
        {inbox && !archived && (
          <Button variant="tertiary" onPress={inbox}>
            <Inbox />
            {t("ibTitle")}
          </Button>
        )}
        {desktop && !active && (
          <Button variant="tertiary" onPress={() => set("drafts")}>
            {t("drTitle")}
          </Button>
        )}
        <BackupButton run={() => set("backup")} />
        <span className="spacer" />
        <Button variant="ghost" onPress={() => toggle(!archived)}>
          {archived ? <ChevronLeft /> : <Archive />}
          {t(archived ? "projects" : "archived")}
        </Button>
      </div>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {!list && !error && <Spinner />}
      {list?.map((p) => (
        <div key={p.id} className="row library-item">
          <Button
            className="project-row"
            variant="ghost"
            isDisabled={pending}
            onPress={() =>
              void run(async () => {
                if (p.paged) {
                  if (archived) created(await call<Summary>("unarchive", { id: p.id, revision: p.revision }))
                  else read(p)
                  return
                }
                open(
                  await call<Project>(
                    archived ? "unarchive" : "get",
                    archived ? { id: p.id, revision: p.revision } : { id: p.id },
                  ),
                )
              })
            }
          >
            {archived ? <ArchiveRestore /> : p.paged ? <BookOpen /> : <Folder />}
            <span className="ellipsis">
              {p.title}
              <small>
                {archived ? t("unarchive") + " · " : p.paged ? t("pgPaged") + " · " : p.id === exampleId ? t("example") + " · " : ""}
                {new Date(p.updatedAt).toLocaleString()}
              </small>
            </span>
          </Button>
          {!archived && (
            <>
              {!p.paged && (
                <Icon label={t("pgBrowse") + " · " + p.title} disabled={pending} run={() => read(p)}>
                  <BookOpen />
                </Icon>
              )}
              <Icon label={t("duplicate") + " · " + p.title} disabled={pending} run={() => duplicate(p)}>
                <Copy />
              </Icon>
              <Icon label={t("archive")} disabled={pending} run={() => set(p)}>
                <Archive />
              </Icon>
            </>
          )}
        </div>
      ))}
      {!list?.length && list && <p>{t(archived ? "empty" : "noProjects")}</p>}
      {!archived && list && (
        <Button
          variant="ghost"
          isDisabled={pending}
          onPress={() =>
            void run(() => {
              const p = example()
              return save(
                asCopy(p, list.some((v) => v.title === p.title) ? p.title + " – " + t("copyTitle") : p.title),
              )
            })
          }
        >
          {t("example")}
        </Button>
      )}
    </Popup>
  )
}

async function readScreenplay(file: File) {
  if (file.size > 8 * 1024 * 1024) throw { code: "importError" }
  const bytes = await file.arrayBuffer()
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw { code: "oxEncoding" }
  }
}

export function ImportProject({
  save,
  close,
  comparing,
  paged,
  created,
}: {
  save: (project: Project) => Promise<void>
  close: () => void
  comparing?: boolean
  paged?: () => void
  created?: (entry: Summary) => void
}) {
  const t = useT()
  const [file, setFile] = useState<File>()
  const [sheet, show] = useState(false)
  const [script, showScript] = useState<"open" | "back">()
  const [paste, setPaste] = useState(false)
  const [twine, openTwine] = useState(false)
  const [articy, inspectFlow] = useState<string>()
  const [review, inspect] = useState(false)
  const [checked, flag] = useState<ScreenplayCopy>()
  const format = file?.name.split(".").pop()?.toLowerCase()
  const screenplay = format === "fdx" || format === "fountain"
  const title = file?.name.replace(/\.[^.]*$/, "") ?? ""
  if (script === "open" && created && !comparing)
    return (
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        <ScriptImport close={() => showScript("back")} created={created} />
      </Suspense>
    )
  if (articy)
    return (
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        <ArticyImport
          text={articy}
          save={save}
          comparing={comparing}
          close={close}
          back={() => inspectFlow(undefined)}
        />
      </Suspense>
    )
  if ((review || checked) && file && screenplay)
    return (
      <ScreenplayReview
        initial={checked}
        read={async () => ({ title, format, text: await readScreenplay(file) })}
        confirm={({ project }) => save(project)}
        button={t(comparing ? "compare" : "import")}
        close={close}
        back={() => {
          flag(undefined)
          inspect(false)
        }}
      />
    )
  const story = !!file && /\.(tw|twee|html|htm)$/i.test(file.name)
  const table = !!file && /\.(xlsx|csv|tsv)$/i.test(file.name)
  if (sheet || paste || twine) {
    const Wizard = twine ? TwineImport : SheetImport
    return (
      <Suspense
        fallback={
          <div className="busy">
            <Spinner aria-label={t("loading")} />
          </div>
        }
      >
        <Wizard
          comparing={comparing}
          file={paste ? undefined : file}
          save={save}
          close={() => {
            openTwine(false)
            show(false)
            setFile(undefined)
            setPaste(false)
          }}
        />
      </Suspense>
    )
  }
  return (
    <Popup
      title={t(comparing ? "cdTitle" : "import")}
      button={t(
        table || story || file?.name.toLowerCase().endsWith(".articy.json")
          ? "continue"
          : comparing
            ? "compare"
            : "import",
      )}
      disabled={!file}
      close={close}
      submit={async () => {
        if (!file) return
        if (story) return openTwine(true)
        if (table) return show(true)
        if (format === "plotema") return save(await importBundle(file, comparing))
        if (!["fountain", "json", "fdx"].includes(format ?? "") || file.size > 8 * 1024 * 1024)
          throw { code: "importError" }
        if (format === "fdx") {
          const result = await inspectFile({ text: await readScreenplay(file), format, title })
          if (result.issues) return flag(result)
          return save(result.project)
        }
        const text = await readScreenplay(file)
        if (format === "json") {
          let source
          try {
            source = JSON.parse(text)
          } catch {
            throw { code: "importError" }
          }
          if (source?.Project && Array.isArray(source.Packages)) return inspectFlow(text)
        }
        await save(await call<Project>("import", { text, format, title }))
      }}
    >
      <p>{t(comparing ? "cdFile" : "importHint")}</p>
      <small>.plotema · {t("projectBundle")}</small>
      <small>.xlsx · .csv · .tsv — {t("siImport")}</small>
      <small>.json — articy:draft</small>
      <small>.twee · .tw · .html · .htm — {t("twImport")}</small>
      <Input
        type="file"
        accept=".plotema,.json,.fountain,.fdx,.xlsx,.csv,.tsv,.twee,.tw,.html,.htm"
        aria-label={t("chooseFile")}
        ref={(input) => {
          if (input && file && !input.files?.length) {
            const files = new DataTransfer()
            files.items.add(file)
            input.files = files.files
          }
        }}
        onChange={(e) => setFile(e.target.files?.[0])}
      />
      {file && screenplay && (
        <Button type="button" variant="secondary" onPress={() => inspect(true)}>
          {t("oxReview")}
        </Button>
      )}
      {!comparing && (paged || created) && (
        <Button
          type="button"
          variant="secondary"
          className={created ? "sf-upload-link" : undefined}
          autoFocus={script === "back"}
          onFocus={() => { if (script === "back") showScript(undefined) }}
          onPress={paged ?? (() => showScript("open"))}
        >
          <BookOpen />
          {t("pgImport")} · .jsonl
        </Button>
      )}
      <Button type="button" variant="secondary" onPress={() => setPaste(true)}>
        <Table2 />
        {t("siPaste")}
      </Button>
      <Button
        type="button"
        variant="secondary"
        onPress={() => {
          setPaste(true)
          openTwine(true)
        }}
      >
        <Waypoints />
        {t("twPaste")}
      </Button>
    </Popup>
  )
}
