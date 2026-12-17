import { useContext, useEffect, useState } from "react"
import { Button, ListBox, Modal, Spinner } from "@heroui/react"
import { invoke } from "@tauri-apps/api/core"
import { ArrowLeft, CheckCircle2, Copy, Download, FileClock, GitMerge, Save, Trash2 } from "lucide-react"
import { call, download } from "./api"
import type {
  DraftList,
  DraftRequest,
  DraftRow,
  DraftView,
  ResumedScene,
  SceneDraftView,
} from "./draftJournal"
import SceneWriter from "./SceneWriter"
import { SceneDraftPreview } from "./SceneDraftPreview"
import { failure, Language, useT } from "./i18n"
import { MergeEditor } from "./MergeEditor"
import { Comparison } from "./MergeSummary"
import { asCopy, type Project } from "./model"
import { Icon, Popup } from "./ui"
import "./draft-recovery.css"

type Props = { close: () => void; open: (p: Project) => void }
type Detail = DraftView & { base?: Project; row: DraftRow }

function request<T>(request: DraftRequest) {
  return invoke<T>("draft_recovery", { request })
}
function reference({ token, digest }: DraftRow) {
  return { token, digest }
}

export default function DraftRecovery({ open, close }: Props) {
  const t = useT()
  const locale = useContext(Language)
  const [list, show] = useState<DraftList>()
  const [selected, select] = useState("")
  const [detail, preview] = useState<Detail | (SceneDraftView & { row: DraftRow })>()
  const [resumed, resume] = useState<ResumedScene>()
  const [loading, wait] = useState(true)
  const [busy, block] = useState(false)
  const [issue, fail] = useState<unknown>()
  const [version, refresh] = useState(0)
  const [confirming, confirm] = useState(false)
  const [merging, merge] = useState(false)
  const [completed, finish] = useState<Project>()
  const current = list?.entries.find((row) => row.token === selected)
  const selectedDraft = detail && detail.row === current ? detail : undefined
  const view = selectedDraft && "project" in selectedDraft ? selectedDraft : undefined
  const scene = selectedDraft && "script" in selectedDraft ? selectedDraft : undefined
  const stale = view && view.latest !== view.project.revision

  useEffect(() => {
    let active = true
    wait(true)
    fail(undefined)
    show(undefined)
    request<DraftList>({ kind: "list" }).then(
      (rows) => {
        if (!active) return
        show(rows)
        select((old) =>
          rows.entries.some((row) => row.token === old) ? old : (rows.entries[0]?.token ?? ""),
        )
        if (!rows.entries.length) wait(false)
      },
      (err) => {
        if (active) {
          wait(false)
          fail(err)
        }
      },
    )
    return () => {
      active = false
    }
  }, [version])

  useEffect(() => {
    if (!current) return
    let active = true
    wait(true)
    fail(undefined)
    preview(undefined)
    void (async () => {
      try {
        const reading = await request<DraftView | SceneDraftView>({ kind: "inspect", ...reference(current) })
        if ("script" in reading) {
          if (active) preview({ ...reading, row: current })
          return
        }
        const base = reading.valid
          ? await call<Project>("get", { id: current.id, revision: current.revision })
          : undefined
        if (active) preview({ ...reading, base, row: current })
      } catch (err) {
        if (active) fail(err)
      } finally {
        if (active) wait(false)
      }
    })()
    return () => {
      active = false
    }
  }, [current])

  async function run(fn: () => Promise<unknown>) {
    block(true)
    fail(undefined)
    try {
      await fn()
    } catch (e) {
      if ((e as { code?: string })?.code === "conflict") refresh((v) => v + 1)
      else fail(e)
    } finally {
      block(false)
    }
  }

  async function retire(row: DraftRow, saved: Project) {
    try {
      await request({ kind: "discard", ...reference(row) })
    } catch {
      // The database commit succeeded. Never ask the user to submit it twice.
      finish(saved)
      merge(false)
      return
    }
    open(saved)
  }

  if (resumed)
    return (
      <SceneWriter
        id={resumed.row.id}
        projectTitle={resumed.row.title}
        position={resumed.script.position}
        current={resumed.base}
        resumed={resumed}
        close={() => {
          resume(undefined)
          preview(undefined)
          refresh((v) => v + 1)
        }}
      />
    )

  if (completed)
    return (
      <Popup title={t("drTitle")} submit={() => open(completed)} button={t("open")}>
        <p>{t("drRetained")}</p>
      </Popup>
    )

  if (merging && view)
    return (
      <MergeEditor
        project={view.project}
        close={() => merge(false)}
        rememberText={() => {}}
        apply={async (project, latest, resolutions) => {
          const saved = await call<Project>("mergeApply", {
            project,
            latestRevision: latest.revision,
            resolutions,
          })
          await retire(view.row, saved)
        }}
      />
    )

  if (confirming && current)
    return (
      <Popup
        title={t("drDiscard")}
        close={() => confirm(false)}
        danger
        button={t("delete")}
        submit={async () => {
          await request({ kind: "discard", ...reference(current) })
          confirm(false)
          refresh((v) => v + 1)
        }}
      >
        <strong>{current.title}</strong>
        <p>{t("drDiscardHint")}</p>
      </Popup>
    )

  const stamp = (time: number) =>
    new Date(time).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog aria-label={t("drTitle")} className="merge-editor dr-editor">
          <div className="merge-bar row">
            <Icon label={t("close")} run={close} disabled={busy}>
              <ArrowLeft />
            </Icon>
            <FileClock className="merge-brand" size={17} />
            <strong>{t("drTitle")}</strong>
            <span className="spacer" />
            {loading && <Spinner size="sm" aria-label={t("loading")} />}
            <Button size="sm" variant="tertiary" isDisabled={busy} onPress={close}>
              {t("drLater")}
            </Button>
          </div>
          <div className="merge-body">
            <div className="merge-split">
              <div className="merge-queue">
                <div className="row">
                  <h2>
                    {t("drLocal")} <small>{list?.entries.length}</small>
                  </h2>
                </div>
                {!!list?.damaged && (
                  <p className="merge-alert" role="alert">
                    {t("drInvalid")} · {list.damaged}
                  </p>
                )}
                {!!list?.entries.length && (
                  <ListBox
                    className="dr-list"
                    aria-label={t("drLocal")}
                    selectionMode="single"
                    disallowEmptySelection
                    selectedKeys={[selected]}
                    onSelectionChange={(keys) => {
                      if (!busy && keys !== "all" && keys.size) select(String([...keys][0]))
                    }}
                  >
                    {list.entries.map((row) => (
                      <ListBox.Item id={row.token} key={row.token} textValue={row.title} isDisabled={busy}>
                        <div>
                          <strong>{row.title}</strong>
                          {row.sceneTitle !== undefined && <small>{row.sceneTitle || t("siScene")}</small>}
                          <small>
                            {stamp(row.time)} · #{row.revision}
                          </small>
                        </div>
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                )}
              </div>
              <div className="merge-scroll" key={selected}>
                <div className="merge-page">
                  {!!issue && (
                    <div role="alert" className="merge-alert row">
                      {failure(t, issue)}
                      <Button isDisabled={busy} variant="secondary" onPress={() => refresh((v) => v + 1)}>
                        {t("retry")}
                      </Button>
                    </div>
                  )}
                  {!current && !loading && !issue && <p>{t("drEmpty")}</p>}
                  {current && (
                    <>
                      <h1>{current.title}</h1>
                      <p className="merge-meta">
                        {stamp(current.time)} · {t("revision")} #{current.revision}
                      </p>
                    </>
                  )}
                  {scene && <SceneDraftPreview view={scene} />}
                  {view && (
                    <>
                      <p className="dr-hint">
                        {view.saved ? (
                          <>
                            <CheckCircle2 size={16} /> {t("drSaved")}
                          </>
                        ) : !view.valid ? (
                          t("drExport")
                        ) : stale ? (
                          t("drNewer") + " · #" + view.latest
                        ) : (
                          t("drHint")
                        )}
                      </p>
                      {view.base && (
                        <Comparison
                          before={view.base}
                          result={view.project}
                          label={t(stale ? "mergeBase" : "mergeSaved") + " · #" + view.base.revision}
                          resultLabel={t("unsaved")}
                        />
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
          <footer className="merge-bottom row">
            {current && (
              <Button
                size="sm"
                variant="danger-soft"
                isDisabled={busy || loading}
                onPress={() => confirm(true)}
              >
                <Trash2 />
                {t("drDiscard")}
              </Button>
            )}
            <span className="spacer" />
            {scene && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={busy}
                  onPress={() =>
                    void run(() =>
                      download(
                        scene.script.scene.title || scene.row.title,
                        "json",
                        JSON.stringify(scene.script, null, 2),
                      ),
                    )
                  }
                >
                  <Download /> JSON
                </Button>
                {!scene.saved && scene.base && scene.latest && (
                  <Button
                    size="sm"
                    isDisabled={busy}
                    onPress={() =>
                      void run(async () => {
                        const draft = await request<ResumedScene>({ kind: "resume", ...reference(scene.row) })
                        resume({ ...draft, row: scene.row })
                      })
                    }
                  >
                    {scene.latest.revision === scene.base.revision ? <FileClock /> : <GitMerge />}
                    {t(scene.latest.revision === scene.base.revision ? "drResumeScene" : "mergeOpen")}
                  </Button>
                )}
              </>
            )}
            {view && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={busy}
                  onPress={() =>
                    void run(() => download(view.row.title, "json", JSON.stringify(view.project)))
                  }
                >
                  <Download />
                  JSON
                </Button>
                {view.valid && (
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={busy}
                    onPress={() =>
                      void run(async () => {
                        const project = asCopy(view.project, view.project.title + " – " + t("copyTitle"))
                        await retire(view.row, await call<Project>("save", { project }))
                      })
                    }
                  >
                    <Copy />
                    {t("copy")}
                  </Button>
                )}
                {view.valid &&
                  !view.saved &&
                  (stale ? (
                    <Button size="sm" isDisabled={busy} onPress={() => merge(true)}>
                      <GitMerge />
                      {t("mergeOpen")}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      isDisabled={busy}
                      onPress={() =>
                        void run(async () => {
                          await retire(view.row, await call<Project>("save", { project: view.project }))
                        })
                      }
                    >
                      <Save />
                      {t("drRestore")}
                    </Button>
                  ))}
              </>
            )}
          </footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
