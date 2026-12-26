import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { Boxes, X } from "lucide-react"
import { call, type Failure } from "./api"
import { Delivery } from "./Delivery"
import { type BuildOptions } from "./deliveryModel"
import type { SceneContent } from "./draftJournal"
import { failure, useT } from "./i18n"
import type { Project } from "./model"
import type { ObjectiveFocus } from "./objectiveModel"
import type { ReturnedPlaytest } from "./PlaytestFeedback"
import type { UnsentEdits } from "./sceneDraft"
import { type CardPage, collectCards } from "./scriptCardsModel"
import type { TranslationSearch } from "./ScriptTranslations"
import type { SavedRevision } from "./ScriptRewrite"
import { Icon, useReturnFocus } from "./ui"
import type { ReviewTarget } from "./useReviews"
import "./script-cards.css"

const ScriptApproval = lazy(() => import("./ScriptApproval"))
const ScriptTranslations = lazy(() => import("./ScriptTranslations"))

export type Discussion = { target: ReviewTarget; body: string }
type Row = CardPage["rows"][number] & { locales: string[] }
type Catalog = Omit<CardPage, "rows"> & { locales?: string[]; rows: Row[] }
type Selected = {
  current: SceneContent
  position: number
  initial?: string
  focus?: string
  trigger: Element | null
}
type Props = {
  id: string
  title: string
  revision: number
  current: string
  exchange: import("./Xliff").ScriptExchange
  settings?: BuildOptions
  update: (next: BuildOptions) => void
  playtest?: ReturnedPlaytest
  keepPlaytest: (next?: ReturnedPlaytest) => void
  unsentEdits?: UnsentEdits
  saved: (previous: number, next: SavedRevision) => void
  close: (refresh: boolean) => void
  denied: () => void
  go: (scene: string, line?: string, choice?: boolean) => void
  objective: (focus: ObjectiveFocus) => void
  review: (content: SceneContent, position: number, note: Discussion) => void
  search: TranslationSearch
}

export default function ScriptDelivery(props: Props) {
  const {
    id,
    title,
    revision,
    current,
    settings,
    update,
    playtest,
    keepPlaytest,
    unsentEdits,
    denied,
    objective,
    search,
  } = props
  const t = useT()
  const [version, read] = useState(revision)
  const [refresh, retry] = useState(0)
  const [catalog, show] = useState<{ project: Project; locales: string[] }>()
  const [progress, report] = useState("")
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)
  const [translation, translate] = useState<Selected>()
  const [approval, approve] = useState<{ locale: string; trigger: Element }>()
  useReturnFocus(approval)
  useReturnFocus(translation)
  const changed = useRef(false)
  const stale = (error as Failure)?.code === "conflict"
  const project = catalog?.project
  function leave() {
    if (!busy && !translation && !approval) props.close(changed.current || stale)
  }
  function failed(e: unknown) {
    const code = (e as Failure)?.code
    if (code === "forbidden") denied()
    else if (code === "conflict") {
      approve(undefined)
      warn(e)
    }
  }
  useEffect(() => {
    const request = new AbortController()
    const { signal } = request
    const tags = new Map<string, string>()
    function collect(values?: string[]) {
      for (const tag of values ?? []) {
        const key = tag.toLowerCase()
        if (!tags.has(key)) tags.set(key, tag)
      }
    }
    collectCards(
      id,
      version,
      async (offset) => {
        const page = await call<Catalog>(
          "scriptCards",
          { id, revision: version, offset, delivery: true },
          signal,
        )
        collect(page.locales)
        for (const row of page.rows) collect(row.locales)
        return page
      },
      (n, total) => {
        if (!signal.aborted) report(n + " / " + total)
      },
    )
      .then(({ project }) => {
        if (!signal.aborted) show({ project, locales: [...tags.values()] })
      })
      .catch((e) => {
        if (!signal.aborted) {
          failed(e)
          warn(e)
        }
      })
    return () => request.abort()
  }, [id, version, refresh])
  async function select(
    sceneId: string,
    purpose: "translate" | "review",
    open: (content: SceneContent, position: number) => void,
  ) {
    if (!project || busy || stale) return
    const position = project.scenes.findIndex((s) => s.id === sceneId)
    wait(true)
    warn(undefined)
    try {
      // Project membership may have changed without a new script revision.
      const data = await call<SceneContent>("scriptScene", {
        id, revision: version, sceneId, position, editorOnly: purpose === "translate" || undefined,
      })
      if (data.revision !== version || data.scene.id !== sceneId) throw { code: "conflict" }
      open(data, position)
    } catch (e) {
      failed(e)
      warn(e)
    } finally {
      wait(false)
    }
  }
  function editTranslation(locale: string, focus: string, sceneId: string) {
    const trigger = document.activeElement
    void select(sceneId, "translate", (current, position) =>
      translate({ current, position, initial: locale || undefined, focus: focus || undefined, trigger }),
    )
  }
  function reload() {
    warn(undefined)
    report("")
    show(undefined)
    retry((n) => n + 1)
  }

  function saved(next: SavedRevision) {
    translate(undefined)
    approve(undefined)
    changed.current = true
    props.saved(version, next)
    read(next.revision)
    reload()
  }

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!translation || !!approval}
      onOpenChange={(v) => {
        if (!v) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-cards" aria-label={t("delivery")}>
          <div className="script-cards-body">
            <header className="row">
              <Boxes size={16} />
              <strong className="ellipsis">
                {t("delivery")} · {title}
              </strong>
              <span className="spacer" />
              {busy && <Spinner size="sm" aria-label={t("loading")} />}
              <Icon label={t("close")} disabled={busy} run={leave}>
                <X />
              </Icon>
            </header>
            {!!error && (
              <div role="alert" className="row wrap">
                {stale ? t("readerNewer") : failure(t, error)}
                <Button size="sm" variant="secondary" onPress={stale ? leave : reload}>
                  {t(stale ? "latest" : "retry")}
                </Button>
              </div>
            )}
            {project && catalog && !stale ? (
              <div className="script-cards-content" inert={busy}>
                <Delivery
                  {...{ project, settings, update, playtest, keepPlaytest, objective }}
                  paged={{ locales: catalog.locales, failed, busy: wait, approve: (locale, trigger) => approve({ locale, trigger }) }}
                  flush={async () => project}
                  state="saved"
                  go={(scene, line) =>
                    props.go(
                      scene,
                      line,
                      !!line &&
                        project.scenes.find((s) => s.id === scene)?.choices.some((c) => c.id === line),
                    )
                  }
                  translate={(locale, focus, scene) => editTranslation(locale, focus, scene || current)}
                  draft={(target, body) =>
                    void select(target.sceneId, "review", (content, position) =>
                      props.review(content, position, { target, body }),
                    )
                  }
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
            {approval && catalog && (
              <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                <ScriptApproval
                  id={id}
                  revision={version}
                  initial={approval.locale}
                  edit={editTranslation}
                  loading={busy}
                  editing={!!translation}
                  editError={error}
                  locales={catalog.locales}
                  saved={saved}
                  failed={(error) => {
                    approve(undefined)
                    failed(error)
                  }}
                  close={() => {
                    warn(undefined)
                    approve(undefined)
                  }}
                />
              </Suspense>
            )}
            {translation && (
              <Suspense fallback={<Spinner aria-label={t("loading")} />}>
                <ScriptTranslations
                  {...translation}
                  exchange={props.exchange}
                  {...{ id, unsentEdits, search }}
                  paged
                  close={() => translate(undefined)}
                  termSaved={(_, next) => saved(next)}
                  saved={(_, next) => saved(next)}
                />
              </Suspense>
            )}
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
