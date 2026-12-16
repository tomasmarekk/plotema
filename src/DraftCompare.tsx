import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { FileDiff, RotateCw } from "lucide-react"
import { call, desktop, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { operations, type Revision } from "./historyModel"
import { useDates } from "./RevisionParts"
import { Lookup } from "./KnowledgeEditor"
import { ImportProject } from "./Library"
import { sceneLabel, type Project } from "./model"
import { Windowed } from "./Windowed"
import { wordChanges } from "./mergeModel"
import { Popup } from "./ui"
import {
  book,
  keepDecisions,
  type Plan,
  type Links,
  type Request,
  type Pick,
  type Impact,
} from "./draftModel"
import { DraftDesk } from "./DraftDesk"
import { additions, additionsRequest, emptyQueue, filteredQueue } from "./draftAdditions"
import { AdditionReview } from "./DraftPlacement"
import "./draft-compare.css"

type Props = {
  project: Project
  close: () => void
  apply: (revision: number, data: Request) => Promise<Project>
  reload: () => Promise<number>
}
type Session = { base: Project; incoming: Project; links: Links; plan: Plan; head: number }
const empty: Links = { scenes: [], lines: [] }

async function compare(
  project: Project,
  base: Project,
  incoming: Project,
  links: Links,
  revision = project.revision,
) {
  const plan = await call<Plan>("draftPreview", {
    id: project.id,
    revision,
    fromRevision: base.revision,
    draft: incoming,
    ...links,
  })
  return { base, incoming, links, plan, head: revision }
}

export default function DraftCompare({ project, apply, close, reload }: Props) {
  const t = useT()
  const { full } = useDates()
  const [history, load] = useState<Revision[]>()
  const [attempt, retry] = useState(0)
  const [revision, choose] = useState(project.revision === 1 ? "1" : "")
  const [base, setBase] = useState<Project>()
  const [pending, retryDraft] = useState<Project>()
  const [session, open] = useState<Session>()
  const [error, warn] = useState<unknown>()
  useEffect(() => {
    let active = true
    call<Revision[]>("history", { id: project.id }).then(
      (list) => {
        if (active) load(list.filter((r) => r.revision <= project.revision))
      },
      (e) => {
        if (active) warn(e)
      },
    )
    return () => {
      active = false
    }
  }, [project.id, project.revision, attempt])
  if (session)
    return (
      <Review
        project={project}
        apply={apply}
        session={session}
        update={open}
        reload={reload}
        close={close}
        back={() => {
          open(undefined)
          setBase(undefined)
          warn(undefined)
        }}
      />
    )
  if (base && pending)
    return (
      <Popup
        title={t("mergeUpdate")}
        button={t("continue")}
        close={() => retryDraft(undefined)}
        submit={async () => {
          const head = await reload()
          open(await compare(project, base, pending, empty, head))
          retryDraft(undefined)
        }}
      >
        {failure(t, { code: "conflict" })}
      </Popup>
    )
  if (base)
    return (
      <ImportProject
        comparing
        close={() => setBase(undefined)}
        save={async (incoming) => {
          try {
            open(await compare(project, base, incoming, empty))
          } catch (err) {
            if ((err as Failure)?.code !== "conflict") throw err
            retryDraft(incoming)
          }
        }}
      />
    )
  return (
    <Popup
      title={t("cdTitle")}
      close={close}
      button={t("continue")}
      disabled={!revision || !history}
      submit={async () =>
        setBase(
          Number(revision) === project.revision
            ? project
            : await call<Project>("get", { id: project.id, revision: Number(revision) }),
        )
      }
    >
      <div className="row">
        <FileDiff size={16} />
        <b className="ellipsis">{project.title}</b>
        <small>#{project.revision}</small>
      </div>
      <p>{t("cdIntro")}</p>
      {history ? (
        <Lookup
          label={t("cdBase")}
          rows={history.map((r) => ({
            id: String(r.revision),
            label: "#" + r.revision + " · " + (r.checkpoint?.name ?? full(r.updatedAt)),
            detail:
              (r.revision === project.revision ? t("currentVersion") + " · " : "") +
              t(operations[r.operation]),
          }))}
          selected={revision}
          choose={choose}
        />
      ) : error ? (
        <>
          <p role="alert">{failure(t, error)}</p>
          <Button
            type="button"
            variant="secondary"
            onPress={() => {
              warn(undefined)
              retry(attempt + 1)
            }}
          >
            {t("retry")}
          </Button>
        </>
      ) : (
        <Spinner aria-label={t("loading")} />
      )}
      <small>{t("cdHint")}</small>
      {!desktop && <small>{t("cdServer")}</small>}
    </Popup>
  )
}

function Review({
  project,
  session,
  apply,
  reload,
  update,
  back,
  close,
}: Props & { session: Session; update: (s: Session) => void; back: () => void }) {
  const t = useT()
  const { base, incoming, plan, links, head } = session
  const books = useMemo(
    () => ({ base: book(base), incoming: book(incoming), current: book(project) }),
    [base, incoming, project],
  )
  const options = useMemo(() => additions(books, plan), [books, plan])
  const [queue, updateQueue] = useState(emptyQueue)
  const [picks, set] = useState(new Map<number, Pick>())
  const [earlier, remember] = useState(new Map<number, string>())
  const [impact, show] = useState<Impact>()
  const [discard, leave] = useState<"back" | "close">()
  const [refresh, ask] = useState(false)
  const [busy, wait] = useState(false)
  const [error, warn] = useState<unknown>()
  const locked = useRef(false)
  const stale = head !== project.revision || (error as Failure)?.code === "conflict"
  const data = (): Request => ({
    ...links,
    fromRevision: base.revision,
    draft: incoming,
    picks: [...picks.values()],
    ...additionsRequest(queue),
  })
  const exit = (to: "back" | "close") => {
    if (locked.current) return
    if (queue.items.size || picks.size || earlier.size || links.scenes.length || links.lines.length) leave(to)
    else if (to === "back") back()
    else close()
  }
  async function run(action: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    wait(true)
    warn(undefined)
    try {
      await action()
    } catch (e) {
      warn(e)
      show(undefined)
    } finally {
      locked.current = false
      wait(false)
    }
  }
  async function reassign(next: Links) {
    try {
      const changed = await compare(project, base, incoming, next, head)
      const valid = additions(books, changed.plan)
      updateQueue(filteredQueue(queue, incoming, (id) => valid.byId.has(id)))
      update(changed)
      set(keepDecisions(changed.plan, picks))
      warn(undefined)
    } catch (err) {
      if ((err as Failure)?.code !== "conflict") throw err
      warn(err)
    }
  }
  async function check() {
    await run(async () => {
      show(await call<Impact>("draftPreview", { id: project.id, revision: head, ...data() }))
    })
  }
  async function commit() {
    await run(async () => {
      await apply(head, { ...data(), stamp: impact?.additions?.stamp })
      close()
    })
  }
  return (
    <>
      <DraftDesk
        books={books}
        title={project.title}
        plan={plan}
        links={links}
        picks={picks}
        options={options}
        queue={queue}
        updateQueue={updateQueue}
        set={set}
        earlier={earlier}
        remember={(i, text) => remember((prev) => new Map(prev).set(i, text))}
        assign={reassign}
        back={() => exit("back")}
        close={() => exit("close")}
        check={check}
        disabled={busy || stale}
        modal={!!impact || !!discard || refresh}
        busy={busy}
        notice={
          error || stale ? (
            <div className="cd-error" role="alert">
              {failure(t, error ?? { code: "conflict" })}
              {stale && (
                <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => ask(true)}>
                  <RotateCw size={13} />
                  {t("mergeUpdate")}
                </Button>
              )}
            </div>
          ) : null
        }
      />
      {impact && (
        <Popup
          title={t("mergeCompare")}
          wide
          close={() => show(undefined)}
          submit={commit}
          button={t("recApplyButton")}
          disabled={busy || stale}
        >
          <p>{t("cdHint")}</p>
          <div className="cd-totals">
            {(
              [
                [t("takeSelected"), picks.size + queue.items.size],
                [t("cdAffected"), impact.affected],
                [t("cmCountReviews"), impact.reviews],
                [t("cmCountPickups"), impact.pickups],
                [t("cmCountTranslations"), impact.translations],
              ] as const
            ).map(([label, n]) => (
              <div key={label}>
                <span>{label}</span>
                <b>{n}</b>
              </div>
            ))}
          </div>
          {impact.additions && <AdditionReview report={impact.additions} queue={queue} books={books} />}
          <Windowed items={[...picks.values()].sort((a, b) => a.base - b.base)} size={8} label={t("lines")}>
            {(pick) => {
              const line = books.current.byId.get(books.base.lines[pick.base].id)
              if (!line) return null
              const scene = project.scenes[line.scene]
              const next = pick.text ?? books.incoming.lines[pick.incoming].text
              return (
                <div className="cd-final" key={pick.base}>
                  <small className="ellipsis">
                    {sceneLabel(scene, line.scene)} · {scene.heading || scene.title} ·{" "}
                    {line.kind === "choice" ? t("choices") + " → " + line.cue : line.cue || t(line.kind)}
                  </small>
                  <del dir="auto" className="cd-wrap">
                    {line.text}
                  </del>
                  <ins dir="auto" className="cd-wrap">
                    {wordChanges(line.text, next).map((chunk, i) =>
                      chunk.changed ? <mark key={i}>{chunk.text}</mark> : chunk.text,
                    )}
                  </ins>
                </div>
              )
            }}
          </Windowed>
          <small>{t("cdCommit")}</small>
        </Popup>
      )}
      {discard && (
        <Popup
          title={t("cdDiscard")}
          button={t("continue")}
          close={() => leave(undefined)}
          danger
          submit={discard === "back" ? back : close}
        >
          {t("cdDiscardInfo")}
        </Popup>
      )}
      {refresh && (
        <Popup
          title={t("mergeUpdate")}
          close={() => ask(false)}
          button={t("continue")}
          submit={async () => {
            const revision = await reload()
            const next = await compare(project, base, incoming, links, revision)
            update(next)
            if (revision !== head) {
              set(new Map())
              updateQueue(emptyQueue())
            }
            warn(undefined)
            ask(false)
          }}
        >
          {t("cdRefresh")}
          {!!queue.items.size && <small>{t("daChange")}</small>}
        </Popup>
      )}
    </>
  )
}
