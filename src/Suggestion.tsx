import { Fragment, useLayoutEffect, useRef, useState } from "react"
import { Button, Label, TextArea, TextField } from "@heroui/react"
import { ArrowRight, Check, ChevronRight, Minus, PenLine, Plus, RefreshCw, Trash2, X } from "lucide-react"
import { useT } from "./i18n"
import { Field, Popup } from "./ui"
import { clip, editSpan, spliceMarks } from "./emphasis"
import { Emphasized } from "./Emphasized"
import type { Emphasis, Project } from "./model"
import { RestoreImpact } from "./RestoreImpact"
import {
  type Anchor,
  type ReviewItem,
  proposedText,
  quote,
  revisedAnchor,
  suggestionProblem,
  validReviewText,
} from "./reviewModel"
import type { Reviews } from "./useReviews"
import "./suggestions.css"

export function marks(project: Project, current?: Anchor) {
  if (current?.kind === "block") {
    return project.scenes.find((s) => s.id === current.sceneId)?.blocks.find((b) => b.id === current.targetId)
      ?.emphasis
  }
}

// Only scroll the comparison, never the surrounding conversation or dialog.
export function Passage({
  text,
  emphasis,
  ranges,
  after,
}: {
  text: string
  emphasis?: Emphasis[]
  ranges: { start: number; end: number }[]
  after: boolean
}) {
  const start = ranges[0].start
  const change = useRef<HTMLModElement>(null)
  useLayoutEffect(() => {
    const node = change.current
    const box = node?.parentElement
    if (!node || !box || box.scrollHeight <= box.clientHeight) return
    box.scrollTop = node.offsetTop - box.clientHeight / 3
  }, [text, start])
  const Change = after ? "ins" : "del"
  const span = (a: number, b: number) => (
    <Emphasized text={text.slice(a, b)} emphasis={clip(emphasis, a, b)} />
  )
  return (
    <p dir="auto">
      {ranges.map(({ start, end }, i) => (
        <Fragment key={i}>
          {span(i ? ranges[i - 1].end : 0, start)}
          <Change ref={i === 0 ? change : undefined} data-caret={start === end}>
            {span(start, end)}
          </Change>
        </Fragment>
      ))}
      {span(ranges[ranges.length - 1].end, text.length)}
    </p>
  )
}
export function SuggestionDiff({
  anchor,
  text,
  emphasis,
}: {
  anchor: Anchor
  text: string
  emphasis?: Emphasis[]
}) {
  const t = useT()
  const after = proposedText(anchor, text)
  const { start, end, length } = editSpan(
    anchor.text,
    after,
    undefined,
    anchor.start != null && anchor.end != null ? [anchor.start, anchor.end] : undefined,
  )
  const next = spliceMarks(emphasis, start, end, length)
  return (
    <div className="sg-diff" role="group" aria-label={t("sgChanges")}>
      <section>
        <strong>
          <Minus size={13} />
          {t("sgBefore")}
        </strong>
        <Passage text={anchor.text} emphasis={emphasis} ranges={[{ start, end }]} after={false} />
      </section>
      <section>
        <strong>
          <Plus size={13} />
          {t("sgAfter")}
        </strong>
        <Passage text={after} emphasis={next} ranges={[{ start, end: start + length }]} after />
      </section>
    </div>
  )
}

export function SuggestionDraft({ reviews: r, current }: { reviews: Reviews; current?: Anchor }) {
  const t = useT()
  const draft = r.draft!
  const { anchor, suggestion } = draft
  if (anchor.kind === "scene") return null
  const change = (value?: string) => r.compose({ ...draft, suggestion: value })
  if (suggestion === undefined)
    return (
      <Button
        className="sg-toggle"
        type="button"
        size="sm"
        variant="secondary"
        isDisabled={!current}
        onPress={() => change(quote(anchor))}
      >
        <PenLine />
        {t("sgSuggest")}
      </Button>
    )
  const problem = suggestionProblem(anchor, suggestion)
  const original = quote(anchor)
  const canDelete = anchor.start != null && !!proposedText(anchor, "").trim()
  return (
    <div className="sg-draft">
      <div className="row">
        <strong className="ellipsis">
          {[anchor.sceneTitle, anchor.speaker].filter(Boolean).join(" · ")}
        </strong>
        <span className="spacer" />
        <Button type="button" variant="ghost" size="sm" onPress={() => change()}>
          <X />
          {t("sgDiscard")}
        </Button>
      </div>
      {original === suggestion ? (
        <div className="note-excerpt">
          <b>{t("sgBefore")}</b>
          <p>{original || t(anchor.kind === "choice" ? "continue" : "emptyBlock")}</p>
        </div>
      ) : (
        <SuggestionDiff anchor={anchor} text={suggestion} emphasis={marks(r.project, current)} />
      )}
      <TextField
        fullWidth
        autoFocus
        value={suggestion}
        onChange={change}
        isInvalid={problem != null && suggestion !== original}
      >
        <Label>{t("sgReplacement")}</Label>
        <TextArea rows={2} />
      </TextField>
      {problem && suggestion !== original && <span role="alert">{t(problem)}</span>}
      {canDelete && (
        <Button
          className="sg-toggle"
          type="button"
          size="sm"
          variant={suggestion ? "ghost" : "secondary"}
          onPress={() => change(suggestion ? "" : original)}
        >
          {suggestion ? <Trash2 /> : <Check />}
          {t("sgDelete")}
        </Button>
      )}
    </div>
  )
}

function sourceDetail(project: Project, anchor: Anchor) {
  if (anchor.kind === "choice")
    return project.scenes.find((s) => s.id === anchor.destination)?.title ?? anchor.destination
  return anchor.speaker
}

export function SuggestionContext({ reviews: r, item }: { reviews: Reviews; item: ReviewItem }) {
  const {
    thread: { anchor, suggestion },
    current,
    changed,
  } = item
  const t = useT()
  if (!suggestion) return null
  const pending = suggestion.status === "pending"
  const newAnchor = changed && pending && r.latest <= r.project.revision ? revisedAnchor(item) : undefined
  const same = current?.text === proposedText(anchor, suggestion.text)
  const showCurrent = changed || (suggestion.status === "accepted" && !same)
  const original = sourceDetail(r.project, anchor)
  const present = current && sourceDetail(r.project, current)
  return (
    <div className="sg-context">
      {original && (
        <strong>
          {anchor.kind === "choice" && t("target") + " · "}
          {original}
          {!changed && present && original !== present && " → " + present}
        </strong>
      )}
      <SuggestionDiff
        anchor={anchor}
        text={suggestion.text}
        emphasis={pending && !changed ? marks(r.project, current) : undefined}
      />
      {showCurrent && current && (
        <>
          {pending && <small className="note-warn">{t(same ? "sgSame" : "sgChanged")}</small>}
          <div className="note-excerpt" data-full="true">
            <b>
              {t("notePresent")}
              {current.blockKind && " · " + t(current.blockKind)}
              {present && " · " + present}
            </b>
            <p dir="auto">{current.text || t(current.kind === "choice" ? "continue" : "emptyBlock")}</p>
          </div>
          {!same && newAnchor && (
            <Button
              size="sm"
              variant="secondary"
              onPress={() =>
                r.compose({
                  anchor: newAnchor,
                  assignee: "",
                  priority: "normal",
                  body: "",
                  suggestion: quote(newAnchor),
                })
              }
            >
              <PenLine />
              {t("sgNew")}
            </Button>
          )}
        </>
      )}
    </div>
  )
}

type Decision = { action: "accept" | "decline"; revision: number; item: ReviewItem }

export function SuggestionActions({ reviews: r, item }: { reviews: Reviews; item: ReviewItem }) {
  const t = useT()
  const [dialog, open] = useState<Decision>()
  const { thread, current, changed } = item
  const pending = thread.suggestion?.status === "pending"
  const next = r.results.find((s) => s.thread.id !== thread.id && s.thread.suggestion?.status === "pending")
  const blocked = r.busy || !validReviewText(r.author, true)
  const stale = !current || changed || r.latest > r.project.revision
  const accept = dialog?.action === "accept"
  const unavailable =
    !!dialog &&
    (dialog.item.thread.version !== thread.version ||
      !pending ||
      (accept && (stale || dialog.revision !== r.project.revision)))
  return (
    <>
      {pending && !r.readOnly && (
        <div className="sg-actions">
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={r.busy}
            onPress={() => open({ item, action: "decline", revision: r.project.revision })}
          >
            {t("sgDecline")}
          </Button>
          <Button
            size="sm"
            isDisabled={r.busy || stale}
            onPress={() => open({ item, action: "accept", revision: r.project.revision })}
          >
            {t("sgReview")}
            <ArrowRight />
          </Button>
        </div>
      )}
      {!pending && next && (
        <Button size="sm" variant="secondary" onPress={() => r.view(next.thread.id)}>
          {t("sgNext")}
          <ChevronRight />
        </Button>
      )}
      {dialog && !r.readOnly && (
        <Popup
          title={t(accept ? "sgReview" : "sgDeclineTitle") + " · #" + thread.id}
          button={t(accept ? "sgAccept" : "sgDecline")}
          disabled={unavailable || blocked}
          close={() => open(undefined)}
          submit={async () => {
            await r.decide(dialog.item.thread, dialog.action, dialog.revision)
            open(undefined)
          }}
        >
          <div className="sg-source">
            <strong>
              {[
                current?.sceneTitle ?? thread.anchor.sceneTitle,
                sourceDetail(r.project, current ?? thread.anchor),
              ]
                .filter(Boolean)
                .join(" · ")}
            </strong>
            <small>
              {thread.events[0].author} · {t("revision")} {thread.anchor.revision}
            </small>
          </div>
          <SuggestionDiff
            anchor={thread.anchor}
            text={thread.suggestion!.text}
            emphasis={stale ? undefined : marks(r.project, current)}
          />
          {thread.events[0].body && (
            <p className="sg-reason" dir="auto">
              {thread.events[0].body}
            </p>
          )}
          {!r.user && !unavailable && (
            <Field required label={t("noteYourName")} value={r.author} change={r.rename} />
          )}
          {unavailable ? (
            <p role="alert">{t("sgUnavailable")}</p>
          ) : (
            <>
              {accept && current && current.kind !== "scene" && (
                <RestoreImpact
                  project={r.project}
                  lineId={current.targetId}
                  kind={current.kind}
                  locale=""
                  replacement={proposedText(thread.anchor, thread.suggestion!.text)}
                />
              )}
              <small>{t(accept ? (r.project.paged ? "sgPagedHint" : "sgDecisionHint") : "sgDeclineHint")}</small>
            </>
          )}
        </Popup>
      )}
    </>
  )
}

export function LatestScript({ reviews: r }: { reviews: Reviews }) {
  const t = useT()
  const [prompt, show] = useState(false)
  return (
    <div className="note-error sg-latest">
      <p>{t("noteNewer")}</p>
      <Button size="sm" variant="secondary" isDisabled={r.busy} onPress={() => show(true)}>
        <RefreshCw />
        {t("sgReload")}
      </Button>
      {prompt && (
        <Popup
          title={t("sgReload")}
          button={t("sgReload")}
          close={() => show(false)}
          submit={async () => {
            await r.loadScript()
            show(false)
          }}
        >
          <strong>
            {t("revision")} {r.project.revision} → {r.latest}
          </strong>
          <p>{t("sgReloadHint")}</p>
        </Popup>
      )}
    </div>
  )
}
