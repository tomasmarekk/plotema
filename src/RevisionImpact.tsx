import { useContext, useMemo, useState, type ReactNode } from "react"
import { Button, Chip, Pagination } from "@heroui/react"
import { History, Languages, Mic, Minus, Plus } from "lucide-react"
import { Language, useT } from "./i18n"
import { Emphasized } from "./Emphasized"
import { clip, sameEmphasis } from "./emphasis"
import { wordChanges } from "./mergeModel"
import { revisionImpact, type LineChange, type RevisionLine, type TranslationChange } from "./impact"
import type { Project, RuleEffect, RuleTest } from "./model"
import "./impact.css"

const pageSize = 8

// Show stable references only when the readable expression conceals a change.
function references(steps: (RuleTest | RuleEffect)[], peers: (RuleTest | RuleEffect)[]) {
  const details = steps.flatMap((step, index) => {
    const other = peers[index]
    if (step.variable !== other?.variable) return ["#" + step.variable]
    if (step.value !== other.value) return ["#" + step.variable + " [" + step.value + "]"]
    return []
  })
  return details.length ? <code dir="ltr"> · {details.join(", ")}</code> : null
}

export function ChangedWords({
  text,
  peer,
  emphasis,
}: {
  text: string
  peer?: string
  emphasis?: RevisionLine["emphasis"]
}) {
  const parts = useMemo(() => wordChanges(peer ?? text, text), [peer, text])
  let cursor = 0
  return parts.map((p, i) => {
    const start = cursor
    cursor += p.text.length
    const text = emphasis?.length ? (
      <Emphasized key={i} text={p.text} emphasis={clip(emphasis, start, cursor)} />
    ) : (
      p.text
    )
    return p.changed ? <mark key={i}>{text}</mark> : text
  })
}

function VersionLine({
  line,
  peer,
  revision,
  previous = false,
  context = false,
}: {
  line: RevisionLine
  peer?: RevisionLine
  revision: number
  previous?: boolean
  context?: boolean
}) {
  const t = useT()
  const Sign = previous ? Minus : Plus
  const sameName = peer && peer.speaker === line.speaker && peer.speakerId !== line.speakerId
  const sameTitle = peer && peer.destination === line.destination && peer.destinationId !== line.destinationId
  const logic = line.choice?.logic
  const other = peer?.choice?.logic
  return (
    <div className="impact-line" data-previous={previous}>
      {context ? <span /> : <Sign aria-hidden size={14} />}
      <div>
        <small>
          #{revision} · {line.sceneNumber}. <bdi>{line.scene}</bdi> · {t(line.kind)} {line.position}
          {peer && !sameEmphasis(line.emphasis, peer.emphasis) && " · " + t("emphasis")}
        </small>
        {line.kind === "dialogue" && (
          <div>
            <strong>{line.speaker || t("missingSpeaker")}</strong>
            {sameName && <code> {line.speakerId}</code>}
            {line.direction && <em> ({line.direction})</em>}
            {line.listener !== peer?.listener && (
              <small>
                {" · "}
                {t("listener")} <bdi>{line.listenerName || line.listener || t("none")}</bdi>
                {line.listener && line.listenerName === peer?.listenerName && <code> {line.listener}</code>}
              </small>
            )}
          </div>
        )}
        <div className="impact-text" dir="auto">
          {line.text ? (
            <ChangedWords text={line.text} peer={peer?.text} emphasis={line.emphasis} />
          ) : (
            <em>{line.kind === "choices" ? t("auto") + " · " + t("continue") : t("emptyBlock")}</em>
          )}
        </div>
        {line.timing && (
          <small>
            {t("timing")} · {t("tmSpan")} {line.timing.durationMs ?? t("tmEstimate")} · {t("tmGap")}{" "}
            {line.timing.gapMs ?? 0}
            {line.timing.audioId && (
              <>
                {" "}
                · <bdi>{line.audio ?? line.timing.audioId}</bdi> · {t("tmOffset")} {line.timing.offsetMs ?? 0}
              </>
            )}
          </small>
        )}
        {line.kind === "choices" && (
          <small>
            → <bdi>{line.destination || line.destinationId}</bdi>
            {sameTitle && <code> {line.destinationId}</code>}
            {line.condition && (
              <>
                {" "}
                · {t("condition")} <code>{line.condition}</code>
                {logic && other && line.condition === peer?.condition && references(logic.tests, other.tests)}
              </>
            )}
            {logic && other && logic.mode !== other.mode && (
              <> · {t(logic.mode === "all" ? "allTests" : "anyTests")}</>
            )}
            {line.effect && (
              <>
                {" "}
                · {t("effect")} <code>{line.effect}</code>
                {logic && other && line.effect === peer?.effect && references(logic.effects, other.effects)}
              </>
            )}
          </small>
        )}
      </div>
    </div>
  )
}

function LocaleDiff({ locale, before, after }: TranslationChange) {
  const t = useT()
  const sameText = before && after && before.text === after.text
  return (
    <div className="impact-locale">
      <div className="impact-row">
        <Languages size={14} aria-label={t("translation")} />
        <bdi dir="ltr">{locale}</bdi>
        <small>
          {!before && t("added") + " · "}
          {!after && t("removed") + " · "}
          {before && t(before.status)}
          {before && after && before.status !== after.status && " → "}
          {after && before?.status !== after.status && t(after.status)}
        </small>
      </div>
      {sameText ? (
        <div className="impact-text" dir="auto">
          {after.text || t("csvEmpty")}
        </div>
      ) : (
        <>
          {before && (
            <div className="impact-line" data-previous="true">
              <Minus aria-hidden size={14} />
              <div className="impact-text" dir="auto">
                {before.text ? <ChangedWords text={before.text} peer={after?.text} /> : t("csvEmpty")}
              </div>
            </div>
          )}
          {after && (
            <div className="impact-line">
              <Plus aria-hidden size={14} />
              <div className="impact-text" dir="auto">
                {after.text ? <ChangedWords text={after.text} peer={before?.text} /> : t("csvEmpty")}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function RevisionImpact({
  before,
  after,
  inspect,
  sceneId,
  action,
}: {
  before: Project
  after: Project
  inspect?: (id: string) => void
  sceneId?: string
  action?: (change: LineChange) => ReactNode
}) {
  const t = useT()
  const language = useContext(Language)
  const changes = useMemo(() => {
    const changes = revisionImpact(before, after, t)
    return sceneId
      ? changes.filter((c) => c.before?.sceneId === sceneId || c.after?.sceneId === sceneId)
      : changes
  }, [before, after, language, sceneId])
  const voices = useMemo(() => changes.filter((c) => c.voice), [changes])
  const translations = useMemo(() => changes.filter((c) => c.translations.length), [changes])
  const [filter, setFilter] = useState<"all" | "voice" | "translation">("all")
  const [page, go] = useState(0)
  const rows = filter === "voice" ? voices : filter === "translation" ? translations : changes
  const start = page * pageSize
  const end = Math.min(start + pageSize, rows.length)
  if (!changes.length) return <p className="rev-meta">{t("revNoChanges")}</p>

  return (
    <section className="impact" aria-label={t("changes")}>
      <div className="impact-row">
        <strong>
          {t("changes")} · {inspect ? "#" + before.revision + " → #" + after.revision : changes.length}
        </strong>
        <Button
          type="button"
          size="sm"
          variant={filter === "all" ? "secondary" : "ghost"}
          aria-pressed={filter === "all"}
          onPress={() => {
            setFilter("all")
            go(0)
          }}
        >
          {t("all")} {changes.length}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={filter === "voice" ? "secondary" : "ghost"}
          isDisabled={!voices.length}
          aria-pressed={filter === "voice"}
          onPress={() => {
            setFilter("voice")
            go(0)
          }}
        >
          <Mic size={14} aria-hidden /> VO · {t("dialogue")} {voices.length}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={filter === "translation" ? "secondary" : "ghost"}
          isDisabled={!translations.length}
          aria-pressed={filter === "translation"}
          onPress={() => {
            setFilter("translation")
            go(0)
          }}
        >
          <Languages size={14} aria-hidden /> {t("translation")} {translations.length}
        </Button>
      </div>
      {rows.length > pageSize && (
        <Pagination size="sm" aria-label={t("changes")}>
          <Pagination.Summary aria-live="polite">
            {start + 1}–{end} / {rows.length}
          </Pagination.Summary>
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous
                type="button"
                aria-label={t("back")}
                isDisabled={!page}
                onPress={() => go(page - 1)}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                type="button"
                aria-label={t("continue")}
                isDisabled={end === rows.length}
                onPress={() => go(page + 1)}
              >
                <Pagination.NextIcon />
              </Pagination.Next>
            </Pagination.Item>
          </Pagination.Content>
        </Pagination>
      )}
      {rows.slice(start, end).map((c) => (
        <article key={c.id}>
          <div className="impact-row">
            <Chip
              size="sm"
              variant="soft"
              color={c.status === "added" ? "success" : c.status === "removed" ? "danger" : "default"}
            >
              {t(c.status)}
            </Chip>
            {c.voice && (
              <Chip size="sm" variant="soft" color="warning">
                <Mic size={12} aria-hidden /> VO
              </Chip>
            )}
            {inspect && <code dir="ltr">{c.id}</code>}
            {inspect && (
              <Button size="sm" variant="ghost" onPress={() => inspect(c.id)}>
                <History />
                {t("revLine")}
              </Button>
            )}
            {action?.(c)}
          </div>
          {c.before && c.sourceChanged && (
            <VersionLine previous line={c.before} peer={c.after} revision={before.revision} />
          )}
          {c.after && (
            <VersionLine
              context={!c.sourceChanged}
              line={c.after}
              peer={c.before}
              revision={after.revision}
            />
          )}
          {c.translations.map((change) => (
            <LocaleDiff key={change.locale} {...change} />
          ))}
        </article>
      ))}
    </section>
  )
}
