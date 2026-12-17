import { useEffect, useMemo, useState } from "react"
import { Avatar, Button, Checkbox, Label, Modal, Spinner } from "@heroui/react"
import { ArrowUpRight, Check, Download, GitCompare, GitMerge, RefreshCw, Users } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { sceneLabel, type Project } from "./model"
import type { ActivityProps, SceneActivityState } from "./SceneActivity"
import { type Revision, fullName, operations } from "./historyModel"
import { useDates } from "./RevisionParts"
import { RevisionImpact } from "./RevisionImpact"
import { Comparison } from "./MergeSummary"
import { Windowed } from "./Windowed"
import "./merge.css"

type Props = ActivityProps & { session: SceneActivityState; latest: number }
type Batch = { head: number; entries: Revision[]; nextBefore?: number }
type Review = { before: Project; after: Project; page: Batch }

function Saves({ review }: { review: Review }) {
  const t = useT(),
    { full } = useDates()
  const [pages, show] = useState([review.page])
  const [busy, wait] = useState(false)
  const [error, fail] = useState<unknown>()
  const { entries, nextBefore } = pages.at(-1)!
  const rows = entries.filter((r) => r.revision > review.before.revision)
  const more = nextBefore !== undefined && nextBefore > review.before.revision + 1
  async function next() {
    wait(true)
    fail(undefined)
    try {
      const page = await call<Batch>("referenceVersions", { id: review.before.id, before: nextBefore })
      show([...pages, page])
    } catch (e) {
      fail(e)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="sa-saves">
      <h3>
        {t("saSaves")} · {review.after.revision - review.before.revision}
      </h3>
      <Windowed items={rows} size={5} label={t("saSaves")} key={pages.length}>
        {(row) => (
          <article key={row.revision}>
            <small>
              #{row.revision} · {full(row.updatedAt)}
            </small>
            <strong dir="auto">{fullName(row.author, t)}</strong>
            <span dir="auto">{row.checkpoint?.name || t(operations[row.operation])}</span>
          </article>
        )}
      </Windowed>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {(more || pages.length > 1) && (
        <div className="row">
          <Button
            size="sm"
            variant="secondary"
            isDisabled={busy || pages.length === 1}
            onPress={() => {
              show(pages.slice(0, -1))
              fail(undefined)
            }}
          >
            {t("saNewer")}
          </Button>
          <Button size="sm" variant="secondary" isDisabled={busy || !more} onPress={next}>
            {t("saOlder")}
          </Button>
        </div>
      )}
    </div>
  )
}

function Integrated({ received, markSeen, project, go, updating }: Props & { updating: boolean }) {
  const t = useT()
  const rows = useMemo(() => {
    const positions = new Map(project.scenes.map((s, i) => [s.id, i]))
    return Array.from(received, ([id, revision]) => ({ id, revision, position: positions.get(id) })).sort(
      (a, b) => b.revision - a.revision || (a.position ?? Infinity) - (b.position ?? Infinity),
    )
  }, [received, project.scenes])
  return (
    <section className="sa-integrated" aria-label={t("saIntegrated")}>
      <h3>
        <GitMerge /> {t("saIntegrated")} · {rows.length}
      </h3>
      <p>{t("saIntegratedHint")}</p>
      <Windowed items={rows} size={5} label={t("saIntegrated")}>
        {({ id, revision, position }) => {
          const name =
            position === undefined
              ? t("saMissing")
              : sceneLabel(project.scenes[position], position) + " · " + project.scenes[position].title
          return (
            <Button
              key={id}
              size="sm"
              variant="ghost"
              className="sa-integrated-scene"
              isDisabled={updating || position === undefined}
              onPress={() => go(id)}
            >
              <bdi>{name}</bdi>
              <small>#{revision}</small>
              <ArrowUpRight />
            </Button>
          )
        }}
      </Windowed>
      <Button size="sm" variant="secondary" isDisabled={updating} onPress={markSeen}>
        <Check /> {t("saMarkSeen")}
      </Button>
    </section>
  )
}

function People({ session, sceneId, project, go, updating }: Props & { updating: boolean }) {
  const t = useT()
  const { people, offline, ready, sharing, share } = session
  const titles = useMemo(
    () => new Map(project.scenes.map((s, i) => [s.id, sceneLabel(s, i) + " · " + s.title])),
    [project.scenes],
  )
  const nearby = useMemo(
    () => [...people].sort((a, b) => Number(b.sceneId === sceneId) - Number(a.sceneId === sceneId)),
    [people, sceneId],
  )
  return (
    <section className="sa-people" aria-label={t("saPeople")}>
      <Checkbox slot={null} isSelected={sharing} onChange={share} isDisabled={updating}>
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>{t("saShare")}</Label>
        </Checkbox.Content>
      </Checkbox>
      <p>{t("saPrivacy")}</p>
      <div className="sa-now">
        <small>{t("saScene")}</small>
        <bdi>{titles.get(sceneId)}</bdi>
      </div>
      <h3>
        {t("saPeople")} · {people.length}
      </h3>
      {offline ? (
        <p role="status">{t("saLost")}</p>
      ) : !ready ? (
        <Spinner size="sm" aria-label={t("loading")} />
      ) : !people.length ? (
        <p>{t("saEmpty")}</p>
      ) : (
        <Windowed items={nearby} size={8} label={t("saPeople")}>
          {(p) => {
            const name = titles.get(p.sceneId)
            const here = p.sceneId === sceneId
            return (
              <Button
                key={p.username}
                className="sa-person"
                size="sm"
                variant="ghost"
                data-here={here}
                isDisabled={updating || !name}
                onPress={() => go(p.sceneId)}
              >
                <Avatar size="sm" aria-hidden>
                  <Avatar.Fallback>{Array.from(p.displayName.trim())[0]}</Avatar.Fallback>
                </Avatar>
                <span>
                  <strong dir="auto">{p.displayName}</strong>
                  <small dir="ltr">@{p.username}</small>
                  <bdi>{here ? t("saHere") : name || t("saMissing")}</bdi>
                </span>
                {name && <ArrowUpRight />}
              </Button>
            )
          }}
        </Windowed>
      )}
    </section>
  )
}

export default function ActivityPanel(props: Props) {
  const { project, latest, sceneId, named, saved, load, close, merge, go, refresh, session } = props
  const t = useT()
  const [review, show] = useState<Review>()
  const [mode, select] = useState<"lines" | "scene" | "all">("lines")
  const [error, fail] = useState<unknown>()
  const [busy, wait] = useState(false)
  const [attempt, retry] = useState(0)
  const [moved, notify] = useState(false)
  const [pending, request] = useState(false)
  const changes = latest > project.revision
  const active = saved && review?.before === project ? review : undefined
  const stale = moved || (!!active && active.after.revision < latest)
  const { id } = project
  // Freeze the comparison while reading. A later poll can flag a new save
  // but must not silently substitute its content under the reader's cursor.
  useEffect(() => {
    if (!saved || !changes) return
    let current = true
    fail(undefined)
    notify(false)
    request(true)
    show(undefined)
    void (async () => {
      try {
        const page = await call<Batch>("referenceVersions", { id })
        if (!current) return
        if (page.head <= project.revision) throw { code: "staleEdit" }
        const after = await call<Project>("get", { id, revision: page.head })
        if (current) show({ before: project, after, page })
      } catch (e) {
        if (current) fail(e)
      } finally {
        if (current) request(false)
      }
    })()
    return () => {
      current = false
    }
  }, [project, id, saved, changes, attempt])
  function recheck() {
    retry((n) => n + 1)
    session.check()
    void refresh()
  }
  async function adopt(scene?: string, line?: string, choice?: boolean) {
    if (!active || busy || stale) return
    wait(true)
    fail(undefined)
    try {
      await load(active.after.revision)
      if (scene) go(scene, line, choice)
      else close()
    } catch (e) {
      if ((e as Failure)?.code === "conflict") {
        notify(true)
        session.check()
        void refresh()
      } else fail(e)
      wait(false)
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="sa-shell">
        <Modal.Dialog aria-label={t("saTitle")} className="sa-dialog" data-review={changes && saved}>
          <Modal.CloseTrigger aria-label={t("close")} isDisabled={busy} />
          <Modal.Header>
            <Users />
            <Modal.Heading>{t("saTitle")}</Modal.Heading>
            <Button
              size="sm"
              variant="ghost"
              aria-label={t("saRefresh")}
              isDisabled={busy || pending}
              onPress={recheck}
            >
              <RefreshCw />
              {t("saRefresh")}
            </Button>
          </Modal.Header>
          <Modal.Body>
            <div className="sa-content">
              <aside>
                {!!props.received.size && <Integrated {...props} updating={busy} />}
                {named && <People {...props} updating={busy} />}
                {active && <Saves key={active.after.revision} review={active} />}
              </aside>
              {changes && saved && (
                <section className="sa-compare" aria-label={t("saIncoming")}>
                  <h3>
                    <GitCompare /> {t("saIncoming")} · #{project.revision} → #
                    {active?.after.revision ?? latest}
                  </h3>
                  {stale && (
                    <p className="sa-warning" role="alert">
                      {t("saStale")}
                    </p>
                  )}
                  {pending && <Spinner size="sm" aria-label={t("loading")} />}
                  {!!error && <p role="alert">{failure(t, error)}</p>}
                  {active && (
                    <>
                      <div className="sa-filters">
                        {(["lines", "scene", "all"] as const).map((k) => (
                          <Button
                            key={k}
                            size="sm"
                            variant={mode === k ? "secondary" : "ghost"}
                            aria-pressed={mode === k}
                            onPress={() => select(k)}
                          >
                            {t(k === "lines" ? "lines" : k === "scene" ? "saScene" : "revAnyAction")}
                          </Button>
                        ))}
                      </div>
                      {mode === "all" ? (
                        <Comparison
                          before={project}
                          result={active.after}
                          label={"#" + project.revision}
                          resultLabel={"#" + active.after.revision}
                        />
                      ) : (
                        <RevisionImpact
                          key={mode}
                          before={project}
                          after={active.after}
                          sceneId={mode === "scene" ? sceneId : undefined}
                          action={(change) =>
                            change.after && (
                              <Button
                                size="sm"
                                variant="ghost"
                                isDisabled={stale || busy}
                                onPress={() =>
                                  adopt(change.after!.sceneId, change.id, change.after!.kind === "choices")
                                }
                              >
                                <ArrowUpRight />
                                {t("saLoadHere")}
                              </Button>
                            )
                          }
                        />
                      )}
                    </>
                  )}
                </section>
              )}
            </div>
          </Modal.Body>
          <Modal.Footer>
            {changes ? (
              saved ? (
                <>
                  <span>{t("saUndo")}</span>
                  {stale ? (
                    <Button size="sm" onPress={recheck} isDisabled={busy || pending}>
                      {t("saRecheck")}
                    </Button>
                  ) : (
                    <Button size="sm" onPress={() => adopt()} isDisabled={busy || !active}>
                      <Download />
                      {t("saLoad")} #{active?.after.revision ?? latest}
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <span role="status">{t("saDraft")}</span>
                  {merge && (
                    <Button size="sm" onPress={merge}>
                      {t("mergeOpen")}
                    </Button>
                  )}
                </>
              )
            ) : (
              <>
                <span>
                  {!saved ? (
                    t("unsaved")
                  ) : session.offline ? (
                    t("saLost")
                  ) : (
                    <>
                      <Check /> {t("revHead")} · #{project.revision}
                    </>
                  )}
                </span>
                <Button size="sm" variant="secondary" onPress={close}>
                  {t("close")}
                </Button>
              </>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
