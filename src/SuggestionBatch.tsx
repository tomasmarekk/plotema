import { useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  FileDiff,
  Minus,
  Plus,
  X,
} from "lucide-react"
import { failure, useT } from "./i18n"
import { Field, Icon, Popup, SelectionMark } from "./ui"
import { commitScriptRevision, type TeamUser } from "./api"
import type { Project, Summary } from "./model"
import type { AccessCheck } from "./projectAccess"
import type { ReplyDrafts, overviewFor } from "./reviewPlace"
import type { SavedRevision } from "./ScriptRewrite"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { marks, Passage, SuggestionDiff } from "./Suggestion"
import { RestoreImpact } from "./RestoreImpact"
import { spliceMarks } from "./emphasis"
import {
  batchLimit,
  combineSuggestions,
  pendingPassages,
  defaultReviewFilter,
  matchingNotes,
  quote,
  reviewKey,
  validReviewText,
  type ReviewItem,
  type Thread,
} from "./reviewModel"
import { useReviews, type BatchPreview, type Reviews } from "./useReviews"
import "./suggestionBatch.css"

type Group = ReturnType<typeof pendingPassages>[number]
type Props = { reviews: Reviews }
type Change = { group: Group; threads: Thread[]; combined: ReturnType<typeof combineSuggestions> }

function Comparison({ change, reviews: r }: { change: Change } & Props) {
  const t = useT()
  const { group, threads, combined } = change
  if (!combined)
    return (
      <p className="sgb-warning" role="alert">
        <CircleAlert />
        {t("sgBatchOverlap")}
      </p>
    )
  const first = threads[0]
  const emphasis = marks(r.project, group.rows[0].current)
  if (threads.length === 1)
    return <SuggestionDiff anchor={first.anchor} text={first.suggestion!.text} emphasis={emphasis} />
  const before = combined.ranges.map(({ anchor }) => ({ start: anchor.start!, end: anchor.end! }))
  const after = combined.ranges.map(({ id }) => combined.offsets.get(id)!)
  let next = emphasis
  for (let i = before.length - 1; i >= 0; i--) {
    next = spliceMarks(next, before[i].start, before[i].end, after[i].end - after[i].start)
  }
  return (
    <div className="sg-diff" role="group" aria-label={t("sgChanges")}>
      <section>
        <strong>
          <Minus size={13} />
          {t("sgBefore")}
        </strong>
        <Passage text={first.anchor.text} emphasis={emphasis} ranges={before} after={false} />
      </section>
      <section>
        <strong>
          <Plus size={13} />
          {t("sgAfter")}
        </strong>
        <Passage text={combined.text} emphasis={next} ranges={after} after />
      </section>
    </div>
  )
}

function Label({ group }: { group: Group }) {
  const t = useT()
  const { current, thread } = group.rows[0]
  const a = current ?? thread.anchor
  return (
    <>
      <bdi>{a.sceneTitle}</bdi> <span> / </span>{" "}
      <bdi>{a.speaker || (a.kind === "choice" ? t("objChoice") : t(a.blockKind ?? "emptyBlock"))}</bdi>
    </>
  )
}

function reason(item: ReviewItem, r: Reviews) {
  if (!item.current) return "removed"
  if (item.changed) return "edited"
  if (r.replies[item.thread.id]?.trim()) return "sgBatchDraft"
}

function Proposal({
  item,
  selected,
  toggle,
  alternative,
  reviews: r,
}: { item: ReviewItem; selected: boolean; toggle?: (value: boolean) => void; alternative: boolean } & Props) {
  const t = useT()
  const { thread, moved } = item
  const { id, anchor, suggestion, events } = thread
  const author = events[0]
  const blocked = reason(item, r)
  const replies = events.filter((event) => event.action === "reply")
  return (
    <section className="sgb-proposal" data-selected={selected}>
      <div className="row sgb-author">
        {toggle && !blocked && (
          <SelectionMark
            label={t("sgProposal") + " #" + id + " · " + author.author}
            checked={selected}
            set={toggle}
          />
        )}
        <strong>
          <bdi>{author.author}</bdi>
        </strong>
        {author.authorId && <small>@{author.authorId}</small>}
        <small>#{id}</small>
        <span className="spacer" />
        {moved && <small>{t("noteMoved")}</small>}
        {blocked ? (
          <small className="sgb-warning">{t(blocked)}</small>
        ) : (
          alternative && <small className="sgb-warning">{t("sgBatchAlternative")}</small>
        )}
      </div>
      <div className="sgb-phrase">
        <del dir="auto">{quote(anchor) || t(anchor.kind === "choice" ? "continue" : "emptyBlock")}</del>
        <ArrowRight size={14} />
        <ins dir="auto">{suggestion!.text || t("sgDelete")}</ins>
      </div>
      {author.body && <p dir="auto">{author.body}</p>}
      {!!replies.length && (
        <div className="sgb-replies">
          <Windowed items={replies} size={8} label={t("notePanel")}>
            {(reply, i) => (
              <p key={i} dir="auto">
                <strong>{reply.author}</strong> {reply.body}
              </p>
            )}
          </Windowed>
        </div>
      )}
    </section>
  )
}

function Desk({ reviews: r, close }: Props & { close: () => void }) {
  const t = useT()
  // Hold the original filter results while new discussions arrive. A refreshed
  // thread must never join a decision its editor has not seen.
  const [groups] = useState(() => pendingPassages(r.project, r.results))
  const [selection, pick] = useState(() => new Set<number>())
  const [focus, show] = useState(groups[0]?.key)
  const [query, find] = useState("")
  const [only, filter] = useState(false)
  const [preview, setPreview] = useState<BatchPreview>()
  const [error, warn] = useState<unknown>()
  const [waiting, wait] = useState(false)
  const control = useRef<HTMLButtonElement>(null)
  const busy = r.busy || waiting
  const changes = useMemo(
    () =>
      groups.flatMap((group) => {
        const threads = group.rows.filter((row) => selection.has(row.thread.id)).map((row) => row.thread)
        return threads.length ? [{ group, threads, combined: combineSuggestions(threads) }] : []
      }),
    [groups, selection],
  )
  const byKey = new Map(changes.map((change) => [change.group.key, change]))
  const chosen = changes.flatMap((change) => change.threads)
  const versions = new Map(r.items.map(({ thread }) => [thread.id, thread.version]))
  const stale =
    r.latest > r.project.revision ||
    (preview && preview.revision !== r.project.revision) ||
    chosen.some((thread) => versions.get(thread.id) !== thread.version)
  const conflict = changes.find((change) => !change.combined)
  const visible = groups.flatMap((group) => {
    if (only && !byKey.has(group.key)) return []
    const rows = query.trim()
      ? matchingNotes(group.rows, { ...defaultReviewFilter, query }, "", "")
      : group.rows
    return rows.length ? [{ ...group, rows }] : []
  })
  const hidden = query.trim()
    ? chosen.length -
      visible.reduce((sum, g) => sum + g.rows.filter((row) => selection.has(row.thread.id)).length, 0)
    : 0
  const index = Math.max(
    0,
    visible.findIndex((group) => group.key === focus),
  )
  const current = visible[index]
  const active = current && byKey.get(current.key)
  const unopposed = visible.flatMap((g) =>
    g.rows.filter(
      (item) => !g.alternatives.has(item.thread.id) && !reason(item, r) && !selection.has(item.thread.id),
    ),
  )
  const toggle = (id: number, value: boolean) => {
    warn(null)
    const next = new Set(selection)
    if (value) next.add(id)
    else next.delete(id)
    pick(next)
  }
  function reset() {
    warn(null)
    pick(new Set())
    filter(false)
    control.current?.focus({ preventScroll: true })
  }
  const tooMany = selection.size > batchLimit
  const blocked =
    busy ||
    !chosen.length ||
    stale ||
    !!conflict ||
    tooMany ||
    !!(preview && !validReviewText(r.author, true))
  async function proceed() {
    if (blocked) return
    const items = chosen.map(({ id, version }) => ({ threadId: id, version }))
    wait(true)
    warn(null)
    try {
      if (preview) {
        await r.acceptBatch(items, preview.revision)
        close()
      } else {
        const result = await r.previewBatch(items)
        if (
          result.lines.length !== changes.length ||
          result.lines.some(
            (line) => byKey.get(reviewKey(line.kind, line.targetId))?.combined?.text !== line.text,
          )
        )
          throw { code: "sgUnavailable" }
        setPreview(result)
      }
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  const back = () => {
    if (busy) return
    if (preview) {
      setPreview(undefined)
      warn(null)
    } else close()
  }
  return (
    <Modal.Backdrop
      className="proof-layer"
      isOpen
      isDismissable={!busy}
      onOpenChange={(open) => {
        if (!open) back()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="sgb-desk" aria-label={t("sgBatchTitle")}>
          <header className="row sgb-bar">
            <Icon label={t(preview ? "back" : "close")} run={back}>
              {preview ? <ArrowLeft /> : <X />}
            </Icon>
            <strong className="ellipsis">{t(preview ? "sgBatchPreview" : "sgBatchTitle")}</strong>
            <small className="sgb-project ellipsis">
              {r.project.title} · {t("revision")} {preview?.revision ?? r.project.revision}
            </small>
            <span className="spacer" />
            {!preview && (
              <Button size="sm" variant="ghost" isDisabled={busy || !chosen.length} onPress={reset}>
                {t("findExclude")}
              </Button>
            )}
            <Button
              size="sm"
              aria-label={t(preview ? "sgBatchAccept" : "sgBatchPreview")}
              isDisabled={blocked}
              onPress={() => void proceed()}
            >
              {busy ? <Spinner size="sm" /> : preview ? <Check /> : <FileDiff />}
              {t(preview ? "sgBatchAccept" : "sgBatchPreview")} <b>{chosen.length}</b>
            </Button>
          </header>
          {stale || error || tooMany || conflict ? (
            <div className="row sgb-notice" role="alert">
              <CircleAlert size={16} />
              <span>
                {stale
                  ? t("sgUnavailable")
                  : tooMany
                    ? t("sgBatchLimit")
                    : conflict
                      ? t("sgBatchOverlap")
                      : failure(t, error)}
              </span>
              {conflict && !stale && (
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    find("")
                    show(conflict.group.key)
                  }}
                >
                  {t("sgReview")}
                </Button>
              )}
            </div>
          ) : null}
          {preview ? (
            <div className="sgb-scroll">
              <div className="sgb-proof">
                <div className="sgb-proof-head">
                  <div>
                    <h2>
                      {t("sgBatchPassages")} · {preview.lines.length}
                    </h2>
                    <p>{t(r.project.paged ? "sgPagedHint" : "sgBatchHint")}</p>
                  </div>
                  {r.user ? (
                    <strong>
                      <bdi>{r.user.displayName}</bdi> <small>@{r.user.username}</small>
                    </strong>
                  ) : (
                    <Field required label={t("noteYourName")} value={r.author} change={r.rename} />
                  )}
                </div>
                <Windowed items={preview.lines} size={10} label={t("sgBatchPreview")}>
                  {(line) => {
                    const key = reviewKey(line.kind, line.targetId)
                    const change = byKey.get(key)!
                    return (
                      <article className="sgb-report" key={key}>
                        <div className="row">
                          <h3>
                            <Label group={change.group} />
                          </h3>
                          <span className="spacer" />
                          <Button
                            size="sm"
                            variant="ghost"
                            onPress={() => {
                              filter(false)
                              find("")
                              show(key)
                              back()
                            }}
                          >
                            {t("sgReview")}
                            <ChevronRight />
                          </Button>
                        </div>
                        <small>
                          {change.threads
                            .map((thread) => thread.events[0].author + " #" + thread.id)
                            .join("  ·  ")}
                        </small>
                        <Comparison change={change} reviews={r} />
                        <RestoreImpact
                          project={r.project}
                          lineId={line.targetId}
                          kind={line.kind}
                          replacement={line.text}
                          locale=""
                        />
                      </article>
                    )
                  }}
                </Windowed>
              </div>
            </div>
          ) : (
            <div className="sgb-layout">
              <aside>
                <div className="sgb-tools">
                  <div className="row">
                    <strong>
                      {t("sgBatchPassages")} · {visible.length}
                    </strong>
                    <span className="spacer" />
                    <Button
                      size="sm"
                      variant={only ? "secondary" : "ghost"}
                      ref={control}
                      aria-pressed={only}
                      onPress={() => {
                        filter(!only)
                        find("")
                      }}
                    >
                      {t("bdCount")} · {changes.length}
                    </Button>
                  </div>
                  <WorldSearch label={t("noteSearch")} value={query} update={find} />
                  {!!hidden && (
                    <small role="status">
                      {t("erHidden")} · {hidden}
                    </small>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={busy || !unopposed.length || selection.size >= batchLimit}
                    onPress={() => {
                      warn(null)
                      const next = new Set(selection)
                      for (const row of unopposed) {
                        if (next.size >= batchLimit) break
                        next.add(row.thread.id)
                      }
                      pick(next)
                    }}
                  >
                    <CheckCheck />
                    {t("sgBatchSafe")} ·{" "}
                    {Math.min(unopposed.length, Math.max(0, batchLimit - selection.size))}
                  </Button>
                </div>
                <nav aria-label={t("sgBatchPassages")}>
                  <Windowed
                    items={visible}
                    size={25}
                    cursor={{ index, select: (group) => show(group.key) }}
                    label={t("sgBatchPassages")}
                  >
                    {(group) => {
                      const count = group.rows.filter((row) => selection.has(row.thread.id)).length
                      const row = group.rows[0]
                      return (
                        <Button
                          key={group.key}
                          variant="ghost"
                          className="sgb-nav"
                          aria-current={group === current}
                          onPress={() => show(group.key)}
                        >
                          <span className="row">
                            <strong className="ellipsis">
                              <Label group={group} />
                            </strong>
                            <span className="spacer" />
                            {group.alternatives.size > 0 && (
                              <CircleAlert
                                className="sgb-warning"
                                size={14}
                                aria-label={t("sgBatchAlternative")}
                              />
                            )}
                            <small data-picked={!!count}>
                              {count} / {group.rows.length}
                            </small>
                          </span>
                          <span className="ellipsis">
                            {row.current?.text || row.thread.anchor.text || t("emptyBlock")}
                          </span>
                        </Button>
                      )
                    }}
                  </Windowed>
                </nav>
              </aside>
              {current ? (
                <div className="sgb-scroll" key={current.key}>
                  <article className="sgb-detail">
                    <div className="row sgb-index">
                      <small>
                        {t("sgBatchPassages")} · {index + 1} / {visible.length}
                      </small>
                      <span className="spacer" />
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("rsPrevious")}
                        isDisabled={index === 0}
                        isIconOnly
                        onPress={() => show(visible[index - 1].key)}
                      >
                        <ArrowLeft />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("rsNext")}
                        isDisabled={index + 1 === visible.length}
                        isIconOnly
                        onPress={() => show(visible[index + 1].key)}
                      >
                        <ArrowRight />
                      </Button>
                    </div>
                    <h2>
                      <Label group={current} />
                    </h2>
                    {active ? (
                      <Comparison change={active} reviews={r} />
                    ) : (
                      <p className="sgb-source" dir="auto">
                        {current.rows[0].current?.text ?? current.rows[0].thread.anchor.text}
                      </p>
                    )}
                    <div className="row sgb-caption">
                      <strong>
                        {t("sgSuggestions")} · {current.rows.length}
                      </strong>
                      <span className="spacer" />
                      <small>
                        {t("bdCount")} · {active?.threads.length ?? 0}
                      </small>
                    </div>
                    <Windowed key={query} items={current.rows} size={15} label={t("sgSuggestions")}>
                      {(row) => (
                        <Proposal
                          key={row.thread.id}
                          reviews={r}
                          item={row}
                          alternative={current.alternatives.has(row.thread.id)}
                          selected={selection.has(row.thread.id)}
                          toggle={busy ? undefined : (value) => toggle(row.thread.id, value)}
                        />
                      )}
                    </Windowed>
                  </article>
                </div>
              ) : (
                <p className="sgb-empty">{t("noResults")}</p>
              )}
            </div>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

export function SuggestionBatch({ reviews: r }: Props) {
  const t = useT()
  const [open, set] = useState(false)
  const pending = r.results.filter((row) => row.thread.suggestion?.status === "pending").length
  return (
    <>
      {pending > 0 && (
        <Button
          size="sm"
          variant="secondary"
          className="sgb-launch"
          isDisabled={r.busy || r.latest > r.project.revision}
          aria-label={t("sgBatchTitle")}
          onPress={() => set(true)}
        >
          <FileDiff />
          {t("sgBatchTitle")} · {pending}
        </Button>
      )}
      {open && <Desk reviews={r} close={() => set(false)} />}
    </>
  )
}

export function ProjectSuggestions({
  entry, filter, user, replyDrafts, onAccess, close,
}: {
  entry: Summary
  filter: ReturnType<typeof overviewFor>
  user?: TeamUser
  replyDrafts?: ReplyDrafts
  onAccess?: AccessCheck
  close: (receipt: SavedRevision | undefined, latest: number) => void
}) {
  const t = useT()
  const [source] = useState<Project>(() => ({
    id: entry.id, title: entry.title, updatedAt: entry.updatedAt, revision: entry.revision,
    paged: true, scenes: [], characters: [],
  }))
  const receipt = useRef<SavedRevision | undefined>(undefined)
  const reviews = useReviews({
    project: source, proposals: filter, sceneId: "", visible: true, user, onAccess, replyDrafts,
    navigate: () => {},
    acceptSuggestion: async (revision, data) => {
      const { paged } = await commitScriptRevision<{ paged?: SavedRevision }>(
        "reviewUpdate", { ...data, revision },
      )
      if (paged?.id !== source.id || paged.revision !== revision + 1) throw { code: "conflict" }
      receipt.current = paged
    },
  })
  const leave = () => close(receipt.current, reviews.latest)
  if (!reviews.loaded)
    return (
      <Popup title={t("sgBatchTitle")} close={leave}>
        {reviews.error ? (
          <>
            <p role="alert">{failure(t, reviews.error)}</p>
            <Button size="sm" variant="secondary" onPress={() => void reviews.refresh()}>
              {t("retry")}
            </Button>
          </>
        ) : <Spinner aria-label={t("loading")} />}
      </Popup>
    )
  return <Desk reviews={reviews} close={leave} />
}
