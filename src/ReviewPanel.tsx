import { useId, useState, useRef, useContext, useLayoutEffect } from "react"
import { Button, Input, Spinner, TextArea } from "@heroui/react"
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  Ellipsis,
  Flag,
  History,
  Link2,
  PenLine,
  MessageSquare,
  MessageSquarePlus,
  MessagesSquare,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Undo2,
  UserRound,
  X,
} from "lucide-react"
import { keys } from "./shortcuts"
import { useT, Language, failure } from "./i18n"
import { Field, Icon, Menu, Popup, SelectionMark, tabPanel } from "./ui"
import { Windowed } from "./Windowed"
import { Bar } from "./Panels"
import {
  sceneAnchor,
  quote,
  validReviewText,
  suggestionProblem,
  reviewScopes,
  snapshot,
  samePassage,
  reviewKey,
  type Anchor,
  type ReviewEvent,
  type ReviewItem,
  type ReviewTarget,
  type ReviewFilter,
  type Thread,
} from "./reviewModel"
import type { Reviews } from "./useReviews"
import "./review-panel.css"
import { SuggestionBatch } from "./SuggestionBatch"
import { LatestScript, SuggestionActions, SuggestionContext, SuggestionDraft } from "./Suggestion"

type Props = { reviews: Reviews }
const okName = (s: string) => !s.trim() || validReviewText(s, true)

function When({ date }: { date: number }) {
  const locale = useContext(Language)
  const d = new Date(date)
  return (
    <time dateTime={d.toISOString()} title={d.toLocaleString(locale)}>
      {d.toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
    </time>
  )
}
function Byline({ event }: { event: ReviewEvent }) {
  return (
    <div className="row note-by">
      <strong className="ellipsis">{event.author}</strong>
      {event.authorId && <small className="ellipsis">@{event.authorId}</small>}
      <span className="spacer" />
      <When date={event.createdAt} />
    </div>
  )
}
function Identity({ reviews: r }: Props) {
  const t = useT()
  return r.user ? (
    <div className="row note-actor">
      <UserRound size={15} />
      <strong>{r.user.displayName}</strong> @{r.user.username}
    </div>
  ) : (
    <Field required label={t("noteYourName")} value={r.author} change={r.rename} />
  )
}

function Compose({ reviews: r }: Props) {
  const t = useT()
  const draft = r.draft!
  const { anchor, priority, body, assignee, suggestion } = draft
  const proposing = suggestion !== undefined
  const [updating, wait] = useState(false)
  const newer = r.latest > r.project.revision
  const actual = snapshot(r.project, anchor)
  const outdated = !actual || !samePassage(anchor, actual, proposing)
  const replacement = actual
    ? snapshot(r.project, { kind: anchor.kind, sceneId: anchor.sceneId, targetId: anchor.targetId })
    : snapshot(r.project, sceneAnchor(r.sceneId))
  return (
    <Popup
      key={anchor.revision + ":" + r.project.revision}
      title={t(proposing ? "sgSuggest" : "noteAdd")}
      close={() => r.compose(undefined)}
      button={t(proposing ? "sgSend" : "noteAdd")}
      disabled={
        newer ||
        outdated ||
        updating ||
        (proposing && !!suggestionProblem(anchor, suggestion)) ||
        ((!proposing || !!body.trim()) && !validReviewText(body)) ||
        !validReviewText(r.author, true) ||
        !okName(assignee) ||
        r.busy
      }
      submit={r.create}
    >
      {!proposing && (
        <div className="note-excerpt">
          <strong>{anchor.sceneTitle}</strong>
          {anchor.kind !== "scene" && (
            <p>
              {anchor.speaker && <b>{anchor.speaker} · </b>}
              {quote(anchor) || t(anchor.kind === "choice" ? "continue" : "emptyBlock")}
            </p>
          )}
        </div>
      )}
      {!r.project.paged && <SuggestionDraft reviews={r} current={outdated || newer ? undefined : actual} />}
      {newer && !r.reload && <LatestScript reviews={r} />}
      {newer && r.reload && (
        <div className="note-update">
          <p>{t("noteNewer")}</p>
          <Button
            type="button"
            size="sm"
            isDisabled={updating}
            variant="secondary"
            onPress={async () => {
              wait(true)
              try {
                await r.reload?.()
              } finally {
                wait(false)
              }
            }}
          >
            <RefreshCw />
            {t("readerRefresh")}
          </Button>
        </div>
      )}
      {!newer && outdated && proposing && <p role="alert">{t("sgChanged")}</p>}
      {!newer && outdated && !proposing && replacement && (
        <div className="note-update">
          <p>{t(actual ? "noteChanged" : "noteRemoved")}</p>
          <div className="note-excerpt">
            <b>
              {t("notePresent")} · {replacement.sceneTitle}
            </b>
            <p>
              {replacement.speaker && replacement.speaker + " · "}
              {replacement.text}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onPress={() => r.compose({ ...draft, anchor: replacement })}
          >
            <Link2 />
            {actual ? t("noteLink") : t("noteScene")}
          </Button>
        </div>
      )}
      <Identity reviews={r} />
      <Field
        label={t(proposing ? "sgOptional" : "noteBody")}
        required={!proposing}
        multi
        focus={!proposing}
        value={body}
        change={(body) => r.compose({ ...draft, body })}
      />
      <Field
        label={t("assignee")}
        value={assignee}
        change={(assignee) => r.compose({ ...draft, assignee })}
      />
      <div className="row">
        <SelectionMark
          label={t("notePriority")}
          checked={priority === "high"}
          set={(high) => r.compose({ ...draft, priority: high ? "high" : "normal" })}
        />
        <span>{t("notePriority")}</span>
      </div>
      <small>{t(proposing ? "sgHint" : "noteLocal")}</small>
    </Popup>
  )
}
function Status({ item }: { item: ReviewItem }) {
  const t = useT()
  const edit = item.thread.suggestion
  return (
    <>
      {item.thread.priority === "high" && (
        <span className="note-high">
          <Flag size={12} />
          {t("notePriority")}
        </span>
      )}
      {edit && (
        <span className={"sg-status sg-" + edit.status}>
          {edit.status === "pending" ? (
            <PenLine size={12} />
          ) : edit.status === "accepted" ? (
            <CheckCheck size={14} />
          ) : (
            <X size={14} />
          )}
          {edit.status === "pending"
            ? t("sgProposal")
            : edit.status === "accepted"
              ? t("sgAccepted") + " · " + t("revision") + " " + edit.revision
              : t("sgDeclined")}
        </span>
      )}
      {!edit && item.thread.resolved && (
        <span className="note-done">
          <CheckCheck size={14} />
          {t("noteResolved")}
        </span>
      )}
      {!item.current && <span className="note-warn">{t("noteRemoved")}</span>}
      {item.changed && (
        <span className="note-warn">
          {t(edit && item.current?.text === item.thread.anchor.text ? "edited" : "noteChanged")}
        </span>
      )}
      {item.moved && <span>{t("noteMoved")}</span>}
    </>
  )
}

function Inbox({ reviews: r }: Props) {
  const t = useT()
  const panelId = useId()
  const { filter, search } = r
  return (
    <>
      <Bar
        panelId={panelId}
        label={t("status")}
        value={filter.status}
        set={(id) => search({ ...filter, status: id as ReviewFilter["status"] })}
        tabs={[
          ["noteOpen", null],
          ["noteResolved", null],
          ["all", null],
        ]}
      />
      <div className="note-query row">
        <div className="row search">
          <Search size={14} />
          <Input
            value={filter.query}
            aria-label={t("noteSearch")}
            placeholder={t("noteSearch")}
            onChange={(e) => search({ ...filter, query: e.target.value })}
          />
          {filter.query && (
            <Icon label={t("clear")} run={() => search({ ...filter, query: "" })}>
              <X />
            </Icon>
          )}
        </div>
        <Menu
          label={t("filter")}
          style={"tool" + (filter.scope === "all" ? "" : " chosen")}
          select={(scope) => search({ ...filter, scope: scope as ReviewFilter["scope"] })}
          items={reviewScopes.map((id) => ({
            id,
            label: t(id),
            icon: filter.scope === id ? <Check /> : undefined,
          }))}
        >
          <SlidersHorizontal />
        </Menu>
      </div>
      <div className="note-summary row">
        {filter.scope === "all" ? t("mapAll") : t(filter.scope)} · {r.results.length}
        {filter.scope !== "all" && (
          <Icon label={t("clear") + " · " + t("filter")} run={() => search({ ...filter, scope: "all" })}>
            <X />
          </Icon>
        )}
      </div>
      {!r.readOnly && !r.project.paged && <SuggestionBatch reviews={r} />}
      <div className="note-inbox" key={JSON.stringify(filter)} {...tabPanel(panelId, filter.status)}>
        {!r.results.length && (
          <div className="note-empty">
            <MessagesSquare size={25} />
            <strong>{t("noteEmpty")}</strong>
            {!r.readOnly && <span>{t("noteShortcut").replace("{shortcut}", keys.noteAdd)}</span>}
            <Button size="sm" variant="secondary" onPress={() => r.start(sceneAnchor(r.sceneId))}>
              <MessageSquarePlus />
              {t("noteAdd")}
            </Button>
          </div>
        )}
        <Windowed items={r.results} size={32} label={t("notePanel")}>
          {(item) => {
            const { thread, current } = item
            const first = thread.events[0],
              last = thread.events.at(-1)!
            const anchor = thread.anchor
            return (
              <Button
                key={thread.id}
                className="note-card"
                variant="ghost"
                fullWidth
                onPress={() => r.view(thread.id)}
              >
                <div className="row note-by">
                  {first.wordAuthor !== undefined ? (
                    <strong className="ellipsis">
                      Word · <bdi>{first.wordAuthor || t("wnAnonymous")}</bdi>
                    </strong>
                  ) : (
                    <>
                      <strong className="ellipsis">{first.author}</strong>
                      {first.authorId && <small className="ellipsis">@{first.authorId}</small>}
                    </>
                  )}
                  <span className="spacer" />
                  <When date={last.createdAt} />
                </div>
                <div className="note-loc ellipsis">
                  {current?.sceneTitle ?? anchor.sceneTitle}{" "}
                  {anchor.kind !== "scene" &&
                    " · " + (quote(anchor) || t(anchor.kind === "choice" ? "continue" : "emptyBlock"))}
                </div>
                <div className="note-preview">
                  {thread.suggestion ? (
                    <>
                      <span className="sg-wording">{thread.suggestion.text || t("sgDelete")}</span>
                      {first.body && " · " + first.body}
                    </>
                  ) : (
                    first.body
                  )}
                </div>
                <div className="row note-tags">
                  <span>#{thread.id}</span>
                  <Status item={item} />
                  {thread.assignee && (
                    <span className="note-owner">
                      <UserRound size={12} />
                      {thread.assignee}
                    </span>
                  )}
                  <span className="spacer" />
                  <span>
                    <MessageSquare size={12} />
                    {thread.events.filter((e) => e.action === "reply" || e.action === "create").length}
                  </span>
                </div>
              </Button>
            )
          }}
        </Windowed>
      </div>
    </>
  )
}
function EventRow({ event: e }: { event: ReviewEvent }) {
  const t = useT()
  if (e.action === "create" || e.action === "reply")
    return (
      <div className="note-message">
        <Byline event={e} />
        {e.wordAuthor !== undefined && (
          <div className="note-loc">
            {t("wnBy")} · <bdi>{e.wordAuthor || t("wnAnonymous")}</bdi>
          </div>
        )}
        {e.body && <p>{e.body}</p>}
      </div>
    )
  const label =
    e.action === "accept"
      ? t("sgAccepted")
      : e.action === "decline"
        ? t("sgDeclined")
        : e.action === "resolve"
          ? t("noteResolved")
          : e.action === "reopen"
            ? t("noteReopened")
            : e.action === "assign"
              ? e.body
                ? t("assignee") + " · " + e.body
                : t("noteUnassigned")
              : e.action === "prioritize"
                ? t(e.body === "high" ? "notePriority" : "noteNormal")
                : t("noteRelinked")
  return (
    <div className="note-event">
      <div className="row">
        <History size={13} />
        <span>
          <b>{e.author}</b>
          {e.authorId && " @" + e.authorId} · {label}
        </span>
      </div>
      {e.previousAnchor && (
        <blockquote>
          {e.previousAnchor.sceneTitle} · {t("revision")} {e.previousAnchor.revision}
          <p>{quote(e.previousAnchor)}</p>
        </blockquote>
      )}
      <When date={e.createdAt} />
    </div>
  )
}

function EditTarget({
  reviews: r,
  thread,
  assign,
  close,
}: Props & { thread: Thread; assign: boolean; close: () => void }) {
  const t = useT()
  const [assignee, write] = useState(thread.assignee)
  const [q, filter] = useState("")
  const [scene, choose] = useState(r.sceneId)
  const [chosen, set] = useState<Anchor>()
  const current = r.project.scenes.find((s) => s.id === scene)
  const targets: { target: ReviewTarget; title: string }[] = []
  if (current) {
    targets.push({ target: sceneAnchor(scene), title: t("scene") + " · " + current.title })
    current.blocks.forEach((b, i) =>
      targets.push({
        target: { kind: "block", targetId: b.id, sceneId: scene },
        title: t("line") + " " + (i + 1) + " · " + (b.text || t(b.kind)),
      }),
    )
    for (const c of current.choices)
      targets.push({
        target: { kind: "choice", targetId: c.id, sceneId: scene },
        title: t("choices") + " · " + (c.label || t("continue")),
      })
  }
  const scenes = r.project.scenes.filter(
    (s) =>
      !q.trim() ||
      [s.title, s.heading, s.id].some((title) =>
        title.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase()),
      ),
  )
  const label = t(assign ? "noteAssign" : "noteLink")
  return (
    <Popup
      close={close}
      title={label + " · #" + thread.id}
      button={label}
      disabled={
        !validReviewText(r.author, true) ||
        (assign ? !okName(assignee) || assignee.trim() === thread.assignee : !chosen)
      }
      submit={async () => {
        if (assign) await r.update(thread, { action: "assign", assignee: assignee.trim() }, true)
        else if (chosen) {
          await r.update(thread, { action: "reattach", anchor: await r.savedAnchor(chosen) }, true)
          r.navigate(chosen)
        }
        close()
      }}
    >
      <Identity reviews={r} />
      {assign ? (
        <Field focus label={t("assignee")} value={assignee} change={write} />
      ) : (
        <>
          <Field label={t("filterScenes")} value={q} change={filter} />
          <div className="note-dest">
            <Windowed key={q} items={scenes} size={20} label={t("scenes")}>
              {(s) => (
                <Button
                  size="sm"
                  key={s.id}
                  fullWidth
                  variant={s.id === scene ? "secondary" : "ghost"}
                  onPress={() => {
                    choose(s.id)
                    set(undefined)
                  }}
                >
                  {s.id === scene && <Check />}
                  <span className="ellipsis">{s.title}</span>
                </Button>
              )}
            </Windowed>
            {!scenes.length && <p>{t("noResults")}</p>}
          </div>
          {current && (
            <strong>
              {t("noteSource")} · {current.title}
            </strong>
          )}
          <div className="note-dest">
            <Windowed key={scene} items={targets} size={30} label={t("noteSource")}>
              {({ target, title }) => {
                const active = target.kind === chosen?.kind && target.targetId === chosen.targetId
                return (
                  <Button
                    key={reviewKey(target.kind, target.targetId)}
                    size="sm"
                    fullWidth
                    variant={active ? "secondary" : "ghost"}
                    onPress={() => set(snapshot(r.project, target))}
                  >
                    {active && <Check />}
                    <span className="ellipsis">{title}</span>
                  </Button>
                )
              }}
            </Windowed>
          </div>
          {chosen && (
            <div className="note-excerpt">
              <p>{quote(chosen)}</p>
            </div>
          )}
        </>
      )}
    </Popup>
  )
}

function Conversation({ reviews: r, item }: Props & { item: ReviewItem }) {
  const { thread, current, jump } = item
  const t = useT()
  const { anchor, events, id, assignee, resolved, priority, suggestion } = thread
  const canEdit = !r.readOnly && !(suggestion && resolved)
  const previousCount = useRef(events.length)
  const body = r.replies[id] ?? ""
  const feed = useRef<HTMLDivElement>(null)
  const [editing, edit] = useState<{ thread: Thread; assign: boolean }>()
  const [expanded, expand] = useState(false)
  const blocked = r.busy || !validReviewText(r.author, true)
  useLayoutEffect(() => {
    const el = feed.current
    if (el && events.length > 1 && (!suggestion || previousCount.current !== events.length))
      el.scrollTop = el.scrollHeight
    previousCount.current = events.length
  }, [id, events.length, suggestion])
  const showLocation = !!jump && !!current
  const changePriority = () =>
    r.update(thread, { action: "prioritize", priority: priority === "high" ? "normal" : "high" })
  return (
    <>
      <div className="note-scroll" ref={feed}>
        <div className="note-context">
          <div className="row">
            <strong className="ellipsis">{current?.sceneTitle ?? anchor.sceneTitle}</strong>
            <span className="spacer" />
            {showLocation && (
              <Icon label={t("noteGo")} run={() => r.navigate(jump, true)}>
                <ArrowUpRight />
              </Icon>
            )}
          </div>
          <div className="row note-tags">
            <span>
              {t("revision")} {anchor.revision}
            </span>
            <Status item={item} />
          </div>
          {suggestion ? (
            <SuggestionContext item={item} reviews={r} />
          ) : (
            (anchor.kind !== "scene" || item.changed || item.moved) && (
              <div className="note-excerpt" data-full={expanded}>
                {(item.changed || item.moved) && (
                  <b>
                    {t("noteOriginal")} · {anchor.sceneTitle}
                  </b>
                )}
                <p>
                  {anchor.speaker && <b>{anchor.speaker} · </b>}
                  {quote(anchor) || t(anchor.kind === "choice" ? "continue" : "emptyBlock")}
                </p>
                {item.changed && current && (
                  <>
                    <b>{t("notePresent")}</b>
                    <p>
                      {current.speaker && <b>{current.speaker} · </b>}
                      {current.text || t(current.kind === "choice" ? "continue" : "emptyBlock")}
                    </p>
                  </>
                )}
                {(quote(anchor).length > 110 || (item.changed && (current?.text.length ?? 0) > 110)) && (
                  <Icon label={t(expanded ? "collapseAll" : "expandAll")} run={() => expand(!expanded)}>
                    {expanded ? <ChevronUp /> : <ChevronDown />}
                  </Icon>
                )}
              </div>
            )
          )}
        </div>
        <div className="note-feed">
          <Windowed label={t("notePanel")} items={events} size={35} last>
            {(e, i) => <EventRow event={e} key={i} />}
          </Windowed>
        </div>
      </div>
      <div className="note-compose">
        {!r.user && canEdit && (
          <div className="note-identity">
            <Field label={t("noteYourName")} value={r.author} change={r.rename} />
          </div>
        )}
        {suggestion && <SuggestionActions reviews={r} item={item} />}
        {(canEdit || assignee) && (
          <div className="row note-controls">
            {!canEdit ? (
              <small>
                {t("assignee")} · {assignee}
              </small>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("noteAssign")}
                  onPress={() => edit({ thread, assign: true })}
                >
                  <UserRound />
                  <span className="ellipsis">{assignee || t("noteAssign")}</span>
                </Button>
                <span className="spacer" />
                <Menu
                  label={t("more")}
                  style="tool"
                  items={[
                    {
                      id: "priority",
                      label: t(priority === "high" ? "noteNormal" : "notePriority"),
                      icon: <Flag />,
                      disabled: blocked,
                    },
                    ...(suggestion ? [] : [{ id: "attach", label: t("noteLink"), icon: <Link2 /> }]),
                  ]}
                  select={(action) =>
                    action === "priority" ? void changePriority() : edit({ thread, assign: false })
                  }
                >
                  <Ellipsis />
                </Menu>
                {!suggestion && (
                  <Button
                    isDisabled={blocked}
                    size="sm"
                    variant="secondary"
                    onPress={() => void r.update(thread, { action: resolved ? "reopen" : "resolve" })}
                  >
                    {resolved ? <Undo2 /> : <Check />}
                    {t(resolved ? "noteReopen" : "noteResolve")}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
        {(!resolved || !!body) && (
          <>
            <TextArea
              rows={2}
              fullWidth
              value={body}
              placeholder={t("noteReplyHint")}
              aria-label={t("noteReply")}
              onChange={(e) => r.replyText(id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.stopPropagation()
                  if (!resolved && !blocked && validReviewText(body)) void r.reply(thread)
                }
              }}
            />
            <div className="row">
              {r.user && <small className="ellipsis">@{r.user.username}</small>}
              <span className="spacer" />
              <Button
                size="sm"
                isDisabled={resolved || blocked || !validReviewText(body)}
                onPress={() => void r.reply(thread)}
              >
                <CornerDownRight />
                {t("noteReply")}
              </Button>
            </div>
          </>
        )}
      </div>
      {editing && (
        <EditTarget
          reviews={r}
          thread={editing.thread}
          assign={editing.assign}
          close={() => edit(undefined)}
        />
      )}
    </>
  )
}
export function ReviewPanel({ reviews: r, close }: Props & { close?: () => void }) {
  const t = useT()
  const pos = r.results.findIndex((row) => row.thread.id === r.selected)
  const issue = r.failure || r.error
  return (
    <aside className="review-panel" aria-label={t("notePanel")}>
      <div className="row note-head">
        {r.current ? (
          <>
            <Icon label={t("back")} run={() => r.view()}>
              <ArrowLeft />
            </Icon>
            <strong className="ellipsis">
              {t(r.current.thread.suggestion ? "sgProposal" : "noteBody")} #{r.current.thread.id}
            </strong>
            <span className="spacer" />
            <Icon disabled={pos <= 0} label={t("notePrior")} run={() => r.view(r.results[pos - 1].thread.id)}>
              <ChevronUp />
            </Icon>
            <Icon
              disabled={pos === -1 || pos >= r.results.length - 1}
              label={t("noteNext")}
              run={() => r.view(r.results[pos + 1].thread.id)}
            >
              <ChevronDown />
            </Icon>
          </>
        ) : (
          <>
            <strong className="ellipsis">{t("notePanel")}</strong>
            <span>{r.total}</span>
            <span className="spacer" />
          </>
        )}
        <Icon label={t("noteRefresh")} run={() => void r.refresh()}>
          <RefreshCw />
        </Icon>
        <Icon label={t("noteScene")} run={() => r.start(sceneAnchor(r.sceneId))}>
          <MessageSquarePlus />
        </Icon>
        {close && (
          <Icon label={t("close")} run={close}>
            <X />
          </Icon>
        )}
      </div>
      {!!issue && (
        <div className="row note-error" role="alert">
          <AlertCircle size={16} />
          <span>{failure(t, issue)}</span>
          <Icon
            label={t("retry")}
            run={() => {
              r.report(null)
              void r.refresh()
            }}
          >
            <RefreshCw />
          </Icon>
        </div>
      )}
      {!r.readOnly && !r.reload && r.latest > r.project.revision && !r.draft && <LatestScript reviews={r} />}
      {!r.loaded ? (
        !r.error && <Spinner aria-label={t("loading")} />
      ) : r.current ? (
        <Conversation key={r.current.thread.id} reviews={r} item={r.current} />
      ) : (
        <Inbox reviews={r} />
      )}
      {r.draft && <Compose reviews={r} />}
    </aside>
  )
}
