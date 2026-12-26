import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { Redo2, Undo2, X } from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Project, type Choice } from "./model"
import type { SceneContent } from "./draftJournal"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedRevision } from "./ScriptRewrite"
import { collectCards, type CardPage } from "./scriptCardsModel"
import { conversationPatch } from "./conversations"
import ConversationDesk from "./ConversationDesk"
import { Icon, Popup } from "./ui"
import "./script-cards.css"

const ScriptChoice = lazy(() => import("./ScriptChoice"))
const ScriptPlayback = lazy(() => import("./ScriptPlayback"))
type Props = {
  id: string
  title: string
  revision: number
  current: string
  unsentEdits?: UnsentEdits
  saved: (receipt: SavedRevision) => void
  denied: () => void
  close: (reload: boolean, scene?: string, block?: string) => void
  map: (start: string, revision: number) => void
}
type Selection = { content: SceneContent; position: number; choice?: Choice }
type History = { undo: number[]; redo: number[] }

export default function ScriptConversations({
  id,
  title,
  revision,
  current,
  unsentEdits,
  saved,
  denied,
  close,
  map,
}: Props) {
  const t = useT()
  const [project, setProject] = useState<Project>()
  const [focus, choose] = useState(current)
  const [version, read] = useState(revision)
  const [attempt, retry] = useState(0)
  const [progress, report] = useState("")
  const [error, warn] = useState<unknown>()
  const [recovery, preserve] = useState("")
  const [copy, showCopy] = useState(false)
  const [history, remember] = useState<History>({ undo: [], redo: [] })
  const [selection, edit] = useState<Selection>()
  const [path, play] = useState<string[]>()
  const [working, wait] = useState(false)
  const lock = useRef(false)
  const scene = project?.scenes.find((s) => s.id === focus) ?? project?.scenes[0]
  const stale = (error as Failure)?.code === "conflict"
  const changed = version !== revision || (project && project.revision !== revision) || stale
  const leave = (target?: string, block?: string) => {
    if (!lock.current) close(!!changed, target, block)
  }
  function failed(e: unknown) {
    if ((e as Failure)?.code === "forbidden") denied()
    else warn(e)
  }
  useEffect(() => {
    const task = new AbortController()
    const { signal } = task
    collectCards(
      id,
      version,
      (offset) =>
        call<CardPage>("scriptCards", { id, revision: version, offset, conversation: true }, signal),
      (n, total) => {
        if (!signal.aborted) report(n + " / " + total)
      },
    )
      .then(({ project: next }) => {
        if (!signal.aborted) setProject(next)
      })
      .catch((e) => {
        if (!signal.aborted) failed(e)
      })
    return () => task.abort()
  }, [id, version, attempt])
  function reload(next: number) {
    setProject(undefined)
    warn(undefined)
    report("")
    read(next)
    retry((n) => n + 1)
  }
  function begin() {
    lock.current = true
    wait(true)
    warn(undefined)
  }
  function done() {
    lock.current = false
    wait(false)
  }
  function acknowledge(receipt: SavedRevision) {
    if (!project || receipt.revision === project.revision) return
    // A concurrent scene edit can reconcile a choice. Never allow Undo
    // to restore an older head across somebody else's revision.
    remember({
      undo: receipt.revision === project.revision + 1 ? [...history.undo.slice(-39), project.revision] : [],
      redo: [],
    })
    preserve("")
    saved(receipt)
  }
  async function commit(next: Project) {
    if (!project || stale || lock.current) throw { code: "conflict" }
    const payload = { id, revision: project.revision, requestId: uid(), ...conversationPatch(project, next) }
    begin()
    try {
      const receipt = await commitScriptRevision<SavedRevision>("saveScriptCards", payload)
      acknowledge(receipt)
      return { ...next, revision: receipt.revision, updatedAt: receipt.updatedAt }
    } catch (e) {
      preserve(JSON.stringify(payload, null, 2))
      failed(e)
      throw e
    } finally {
      done()
    }
  }
  async function travel(redo: boolean) {
    const fromRevision = (redo ? history.redo : history.undo).at(-1)
    if (!fromRevision || !project || stale || lock.current) return
    begin()
    try {
      const receipt = await commitScriptRevision<SavedRevision>("restoreScriptRevision", {
        id,
        revision: project.revision,
        requestId: uid(),
        fromRevision,
      })
      if (receipt.revision !== project.revision + 1) {
        remember({ undo: [], redo: [] })
      } else {
        remember(
          redo
            ? { undo: [...history.undo, project.revision], redo: history.redo.slice(0, -1) }
            : { undo: history.undo.slice(0, -1), redo: [...history.redo, project.revision] },
        )
      }
      preserve("")
      saved(receipt)
      reload(receipt.revision)
    } catch (e) {
      failed(e)
    } finally {
      done()
    }
  }
  async function openChoice(sceneId: string, value?: Choice) {
    if (!project || stale || lock.current) return
    const position = project.scenes.findIndex((s) => s.id === sceneId)
    begin()
    try {
      // Read the complete saved choice including translations and metadata.
      const content = await call<SceneContent>("scriptScene", {
        id,
        revision: project.revision,
        sceneId,
        position,
      })
      const choice = value && content.scene.choices.find((c) => c.id === value.id)
      if (content.scene.omitted || (value && !choice)) throw { code: "conflict" }
      edit({ position, content, choice })
    } catch (e) {
      failed(e)
    } finally {
      done()
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={working || !!selection || !!path || copy}
      onOpenChange={(v) => {
        if (!v) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-cards" aria-label={t("conversations")}>
          <div
            className="script-cards-body"
            onKeyDown={(e) => {
              if (
                !(e.ctrlKey || e.metaKey) ||
                e.nativeEvent.isComposing ||
                e.defaultPrevented ||
                (e.target as HTMLElement).closest('[role="dialog"]') !== e.currentTarget.parentElement
              )
                return
              if (e.key.toLowerCase() === "z" && !(e.target as HTMLElement).closest("input,textarea")) {
                e.preventDefault()
                void travel(e.shiftKey)
              }
            }}
          >
            <header className="row">
              <strong className="ellipsis">{title}</strong>
              <span className="spacer" />
              {working && <Spinner size="sm" aria-label={t("saving")} />}
              <small role="status">
                {t("revision")} {project?.revision ?? version}
              </small>
              <Icon
                label={t("undo")}
                disabled={working || stale || !project || !history.undo.length}
                run={() => void travel(false)}
              >
                <Undo2 />
              </Icon>
              <Icon
                label={t("redo")}
                disabled={working || stale || !project || !history.redo.length}
                run={() => void travel(true)}
              >
                <Redo2 />
              </Icon>
              <Icon label={t("close")} disabled={working} run={() => leave()}>
                <X />
              </Icon>
            </header>
            {!!error && (
              <div role="alert" className="row wrap">
                {stale ? t("gpStale") : failure(t, error)}
                {!!recovery && (
                  <Button size="sm" variant="secondary" onPress={() => showCopy(true)}>
                    {t("pgCopyChanges")}
                  </Button>
                )}
                {stale ? (
                  <Button size="sm" variant="secondary" onPress={() => leave()}>
                    {t("latest")}
                  </Button>
                ) : (
                  !project && (
                    <Button size="sm" variant="secondary" onPress={() => reload(version)}>
                      {t("retry")}
                    </Button>
                  )
                )}
              </div>
            )}
            {project && scene ? (
              <div className="script-cards-content" inert={working}>
                <ConversationDesk
                  project={project}
                  scene={scene}
                  choose={choose}
                  go={leave}
                  edit={openChoice}
                  map={() => map(scene.id, project.revision)}
                  change={setProject}
                  commit={commit}
                  failed={failed}
                  launch={play}
                />
              </div>
            ) : (
              !error && (
                <div className="script-cards-load">
                  <Spinner aria-label={t("loading")} />
                  {progress}
                </div>
              )
            )}
            {copy && (
              <Popup title={t("pgCopyChanges")} wide close={() => showCopy(false)}>
                <TextArea
                  rows={12}
                  readOnly
                  aria-label={t("changes")}
                  value={recovery}
                  onFocus={(e) => e.target.select()}
                />
              </Popup>
            )}
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              {selection && (
                <ScriptChoice
                  id={id}
                  position={selection.position}
                  current={selection.content}
                  choice={selection.choice}
                  unsentEdits={unsentEdits}
                  close={(refresh) => {
                    edit(undefined)
                    if (refresh) close(true)
                  }}
                  saved={(receipt) => {
                    edit(undefined)
                    acknowledge(receipt)
                    reload(receipt.revision)
                  }}
                />
              )}
              {path && scene && project && (
                <ScriptPlayback
                  id={id}
                  projectTitle={title}
                  revision={project.revision}
                  start={scene.id}
                  initialRoute={{ start: scene.id, path, initial: [], initialValues: {} }}
                  close={() => play(undefined)}
                  denied={denied}
                  locate={(target, _, block) => leave(target, block)}
                />
              )}
            </Suspense>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
