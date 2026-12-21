import { useEffect, useLayoutEffect, type RefObject, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { FileDiff, FolderClock, RotateCw } from "lucide-react"
import { call, desktop, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { operations, type Revision } from "./historyModel"
import { useDates } from "./RevisionParts"
import { Lookup } from "./KnowledgeEditor"
import { ImportProject } from "./Library"
import { sceneLabel, type Project } from "./model"
import { draftSource, type Manuscript } from "./draftSource"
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
import { DraftLibrary, SaveReview } from "./DraftLibrary"
import { recover, reference, type Summary, type Recovery, type Content } from "./draftReview"
import { DraftDesk } from "./DraftDesk"
import { additions, additionsRequest, emptyQueue, filteredQueue } from "./draftAdditions"
import { AdditionReview } from "./DraftPlacement"
import "./draft-compare.css"

type Props = {
  project: Manuscript
  guard: RefObject<((finish: () => void) => boolean) | null>
  close: () => void
  apply: (revision: number, data: Request) => Promise<unknown>
  reload: () => Promise<number>
}
type Session = {
  base: Manuscript
  incoming: Project
  links: Links
  plan: Plan
  head: number
  restored?: { summary: Summary; state: Recovery }
}
const empty: Links = { scenes: [], lines: [] }

async function compare(
  project: Manuscript,
  base: Manuscript,
  incoming: Project,
  links: Links,
  revision = project.revision,
) {
  const plan = await call<Plan & { removed?: number[] }>("draftPreview", {
    id: project.id,
    revision,
    fromRevision: base.revision,
    draft: incoming,
    ...links,
  })
  if (plan.removed) {
    for (const index of plan.removed)
      plan.rows.push({ base: index, incoming: null, method: null, state: "removed" })
    delete plan.removed
  }
  return { base, incoming, links, plan, head: revision }
}

export default function DraftCompare({ project, apply, close, reload, guard }: Props) {
  const t = useT()
  const { full } = useDates()
  const [library, browse] = useState(false)
  const [history, load] = useState<Revision[]>()
  const [attempt, retry] = useState(0)
  const [revision, choose] = useState(project.revision === 1 ? "1" : "")
  const [base, setBase] = useState<Manuscript>()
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
  async function resume(summary: Summary, content: Content) {
    const request = content.comparison
    const links = { scenes: request.scenes, lines: request.lines }
    const sources = new Map<number, Manuscript>()
    if ("projected" in project) sources.set(project.revision, project)
    const read = async (revision: number) => {
      const source = sources.get(revision) ?? await draftSource(project.id, revision)
      sources.set(revision, source)
      return source
    }
    const original = request.fromRevision === project.revision ? project : await read(request.fromRevision)
    async function restore(current: Manuscript) {
      const next = await compare(current, original, request.draft, links)
      // Compare two like-for-like projections, including hidden production
      // changes, even when the editor has switched storage formats.
      const changed = current.revision !== request.revision
      const previous = changed ? await read(request.revision) : current
      const live = changed ? await read(current.revision) : current
      const books = { base: book(original), incoming: book(request.draft), current: book(live) }
      const state = recover(content, previous, books, next.plan)
      open({ ...next, restored: { summary, state } })
      browse(false)
    }
    try {
      await restore(project)
    } catch (e) {
      if ((e as Failure)?.code !== "conflict") throw e
      await restore(await read(await reload()))
    }
  }
  if (library)
    return (
      <DraftLibrary id={project.id} revision={project.revision} resume={resume} close={() => browse(false)} />
    )
  if (session)
    return (
      <Review
        project={project}
        apply={apply}
        guard={guard}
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
            : await draftSource(project.id, Number(revision)),
        )
      }
    >
      <div className="row">
        <FileDiff size={16} />
        <b className="ellipsis">{project.title}</b>
        <small>#{project.revision}</small>
      </div>
      <Button type="button" variant="secondary" onPress={() => browse(true)}>
        <FolderClock size={15} />
        {t("dsLibrary")}
      </Button>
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
  guard,
  apply,
  reload,
  update,
  back,
  close,
}: Props & { session: Session; update: (s: Session) => void; back: () => void }) {
  const t = useT()
  const { base, incoming, plan, links, head } = session
  const books = useMemo(() => {
    const current = book(project)
    return { base: base === project ? current : book(base), incoming: book(incoming), current }
  }, [base, incoming, project])
  const options = useMemo(() => additions(books, plan), [books, plan])
  const initial = session.restored
  const [queue, updateQueue] = useState(() => initial?.state.queue ?? emptyQueue())
  const [picks, set] = useState(() => initial?.state.picks ?? new Map<number, Pick>())
  const [earlier, remember] = useState(() => initial?.state.earlier ?? new Map<number, string>())
  const [impact, show] = useState<Impact>()
  const [discard, leave] = useState<() => void>()
  const [saving, save] = useState(false)
  const [jump, advance] = useState(0)
  const [restored, acknowledge] = useState(initial)
  const [stored, record] = useState(() =>
    initial
      ? { summary: initial.summary, links, queue, picks, earlier, head: initial.summary.revision }
      : undefined,
  )
  const dirty = stored
    ? stored.picks !== picks ||
      stored.earlier !== earlier ||
      stored.queue !== queue ||
      stored.links !== links ||
      stored.head !== head
    : !!(queue.items.size || picks.size || earlier.size || links.scenes.length || links.lines.length)
  const cursor = useRef<number | undefined>(initial?.state.cursor)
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
  const conflict = (error as Failure)?.code === "draftReviewConflict"
  const review = stored ? reference(stored.summary) : undefined
  function exit(next: () => void) {
    if (locked.current) return true
    if (!dirty) return false
    leave(() => next)
    return true
  }
  useLayoutEffect(() => {
    guard.current = exit
    const protect = (e: BeforeUnloadEvent) => {
      if (dirty || locked.current || saving) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener("beforeunload", protect)
    return () => {
      guard.current = null
      window.removeEventListener("beforeunload", protect)
    }
  })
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
      show(await call<Impact>("draftPreview", { id: project.id, revision: head, ...data(), review }))
    })
  }
  async function commit() {
    await run(async () => {
      await apply(head, { ...data(), review, stamp: impact?.additions?.stamp })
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
        back={() => {
          if (!exit(back)) back()
        }}
        close={() => {
          if (!exit(close)) close()
        }}
        cursor={cursor}
        saved={stored?.summary.name}
        dirty={dirty}
        save={() => save(true)}
        check={check}
        disabled={busy || stale}
        modal={!!impact || !!discard || refresh || saving}
        busy={busy}
        notice={(reveal) =>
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
          ) : restored && (restored.summary.revision !== head || !!restored.state.dropped) ? (
            <div className="cd-error ds-transfer" role="status">
              <span>
                #{restored.summary.revision} → #{head} · {t("takeSelected")} {picks.size + queue.items.size} ·{" "}
                {t("dsSkipped")} {restored.state.dropped}
              </span>
              {restored.state.dropped > 0 && <small>{t("dsRevisit")}</small>}
              {!!restored.state.revisit.length && (
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    reveal(restored.state.revisit[jump])
                    advance((jump + 1) % restored.state.revisit.length)
                  }}
                >
                  {t("navGo")} · {jump + 1}/{restored.state.revisit.length}
                </Button>
              )}
              <Button size="sm" variant="ghost" onPress={() => acknowledge(undefined)}>
                {t("atHide")}
              </Button>
            </div>
          ) : null
        }
      />
      {saving && (
        <SaveReview
          title={incoming.title}
          current={stored?.summary}
          conflict={conflict}
          content={{
            comparison: { id: project.id, revision: head, ...data() },
            earlier: [...earlier],
            cursor: cursor.current,
          }}
          done={(summary) => {
            record({ summary, links, queue, picks, earlier, head })
            if (conflict) warn(undefined)
            acknowledge(undefined)
            save(false)
            if (discard) discard()
          }}
          busy={(pending) => {
            locked.current = pending
          }}
          close={() => save(false)}
        />
      )}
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
      {discard && !saving && (
        <Popup
          title={t("cdDiscard")}
          button={t("continue")}
          close={() => leave(undefined)}
          danger
          submit={discard}
          leading={
            <Button type="button" variant="secondary" onPress={() => save(true)}>
              {t("save")}
            </Button>
          }
        >
          {stored ? t("dsUnsaved") : t("cdDiscardInfo")}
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
              acknowledge(undefined)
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
