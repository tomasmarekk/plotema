import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Label, Spinner } from "@heroui/react"
import { BookOpen, History, Library, ListFilter, Plus, TriangleAlert, Undo2 } from "lucide-react"
import type { Failure } from "./api"
import { insertPreferredTerm } from "./Glossary"
import { failure, useT } from "./i18n"
import { checkIndex, formatIssue, type LanguageIssue, type Limits, type TranslationDraft } from "./localization"
import { TranslationInput } from "./TranslationLimits"
import { problem } from "./LocalizationDialogs"
import type { GlossaryTerm } from "./model"
import { runtimeTextIssue, type RuntimeRow } from "./runtimeText"
import { SavedVersions } from "./SavedVersions"
import { Icon, Popup, useReturnFocus } from "./ui"
import { useStoryPage } from "./useStoryPage"
import { Windowed } from "./Windowed"

type Props = {
  id: string
  position: number
  revision: number
  row: RuntimeRow
  draft?: TranslationDraft
  limits?: Limits
  initial: string
  text: string
  edit: (text: string) => void
  denied?: () => void
  findTerm?: (termId: string) => void
  apply: (text: string) => void
  close: () => void
}
type Review = {
  terms: GlossaryTerm[]
  issues: LanguageIssue[]
  truncated: boolean
}
type Matches = {
  sourceRevision: number
  matches: { sceneId: string; title: string; lineId: string; text: string; sameContext: boolean }[]
}

function Findings({ review, insert, findTerm }: {
  review: Review
  insert?: (target: string) => void
  findTerm?: Props["findTerm"]
}) {
  const t = useT()
  const index = checkIndex(undefined, review.terms)
  return (
    <>
      <Windowed items={review.issues} size={5} label={t("locIssues")}>
        {(issue, i) => (
          <div className="pg-memory-note" key={i} role={formatIssue(issue) ? "alert" : "status"}>
            <TriangleAlert size={15} />
            <span>{problem(issue, index, t)}</span>
          </div>
        )}
      </Windowed>
      {review.truncated && <p role="alert">{t("locWarning")}</p>}
      {review.terms.length > 0 && (
        <section>
          <h3 className="row">
            <BookOpen size={15} />
            {t("locTermsHere")}
          </h3>
          <Windowed items={review.terms} size={4} label={t("locTermsHere")}>
            {(term) => (
              <div className="pg-memory-term" key={term.id}>
                <div>
                  <strong dir="auto">{term.source}</strong> → <bdi>{term.target}</bdi>
                  {!!term.alternatives.length && <small dir="auto">{term.alternatives.join(" · ")}</small>}
                  {term.notes && <small dir="auto">{term.notes}</small>}
                </div>
                <Icon
                  label={t("locApplyTerm") + " · " + term.target}
                  disabled={!insert}
                  run={() => insert?.(term.target)}
                >
                  <Plus />
                </Icon>
                <Icon
                  label={t("locAffected") + " · " + term.source}
                  disabled={!findTerm}
                  run={() => findTerm?.(term.id)}
                >
                  <ListFilter />
                </Icon>
              </div>
            )}
          </Windowed>
        </section>
      )}
    </>
  )
}

// Keep the writer's pending edits in the parent intact until Apply. Neither
// selecting a different revision nor a delayed check may replace typed text.
export function ScriptTranslationMemory({
  id, position, revision, row, draft, limits, initial, text, edit, denied, findTerm, apply, close,
}: Props) {
  const t = useT()
  const [sample, check] = useState(initial)
  const [sourceRevision, choose] = useState(revision)
  const [picker, show] = useState<{ trigger: Element }>()
  useReturnFocus(picker)
  const field = useRef<HTMLTextAreaElement>(null)
  const invalid = runtimeTextIssue(row, text)
  const scope = useMemo(
    () => ({ id, position, revision, sceneId: row.scene.id, lineId: row.id, locale: row.locale }),
    [id, position, revision, row],
  )
  useEffect(() => {
    const timer = setTimeout(() => check(text), 220)
    return () => clearTimeout(timer)
  }, [text])
  const request = useMemo(
    () => (invalid || sample !== text ? undefined : { ...scope, text }),
    [scope, invalid, sample, text],
  )
  const source = useMemo(() => ({ ...scope, sourceRevision }), [scope, sourceRevision])
  const review = useStoryPage<Review>(request, "scriptTranslationCheck")
  const memory = useStoryPage<Matches>(source, "scriptTranslationMemory")
  const errors = [review.error, memory.error]
  const forbidden = errors.find((error) => (error as Failure)?.code === "forbidden")
  useEffect(() => {
    if (forbidden) denied?.()
  }, [forbidden, denied])
  const invalidated = forbidden || errors.find((error) => (error as Failure)?.code === "conflict")
  const issue = invalidated || review.error || memory.error
  const usable = review.data && !review.data.truncated && !review.data.issues.some(formatIssue)
  function replace(value: string) {
    edit(value)
    field.current?.focus()
  }
  return (
    <Popup
      wide
      title={t("locMemory")}
      close={close}
      button={t("locApply")}
      disabled={!usable || !!issue || text === initial || !/[^\p{White_Space}\p{Cc}]/u.test(text)}
      submit={() => apply(text)}
    >
      <div className="pg-memory">
        <small>
          {row.scene.title} · {row.id}
        </small>
        <p dir="auto" className="pg-memory-source">
          {row.source}
        </p>
        <div className="row">
          <Label htmlFor="pg-memory-text">
            {t("translation")} · {row.locale}
          </Label>
          <span className="spacer" />
          {!invalid && !review.data && !review.error && <Spinner size="sm" aria-label={t("loading")} />}
          <Icon label={t("undo")} disabled={!!invalidated || initial === text} run={() => replace(initial)}>
            <Undo2 />
          </Icon>
        </div>
        <TranslationInput
          limits={invalid ? undefined : limits}
          row={row}
          draft={text === initial ? draft : { text, status: "draft" }}
          id="pg-memory-text"
          aria-label={t("translation")}
          ref={field}
          rows={3}
          fullWidth
          readOnly={!!invalidated}
          value={text}
          placeholder={t("locDraft")}
          lang={row.locale}
          dir="auto"
          aria-invalid={!!invalid || review.data?.issues.some(formatIssue)}
          onChange={(e) => edit(e.currentTarget.value)}
        />
        {invalid && <p role="alert">{t(invalid)}</p>}
        {!invalidated && review.data && (
          <Findings
            review={review.data}
            findTerm={issue ? undefined : findTerm}
            insert={issue ? undefined : (target) => insertPreferredTerm(field.current, text, target, edit)}
          />
        )}
        {!!issue && (
          <div role="alert" className="row wrap">
            {(issue as Failure).code === "conflict" ? t("wrStale") : failure(t, issue)}
            {!invalidated && (
              <Button size="sm" variant="tertiary" onPress={review.error ? review.reload : memory.reload}>
                {t("retry")}
              </Button>
            )}
          </div>
        )}
        {!invalidated && (
          <section>
            <div className="row wrap">
              <h3 className="row">
                <Library size={15} />
                {t("revision")} {sourceRevision}
              </h3>
              <span className="spacer" />
              {sourceRevision !== revision && (
                <Button size="sm" variant="ghost" onPress={() => choose(revision)}>
                  {t("revHead")}
                </Button>
              )}
              {revision > 1 && (
                <Button size="sm" variant="tertiary" onPress={({ target }) => show({ trigger: target })}>
                  <History size={14} />
                  {t("refVersions")}
                </Button>
              )}
            </div>
            {!memory.data && !memory.error && <Spinner size="sm" aria-label={t("loading")} />}
            {memory.data?.matches.length === 0 && <small>{t("lcNoMatch")}</small>}
            {memory.data && (
              <Windowed key={sourceRevision} items={memory.data.matches} size={3} label={t("lcMore")}>
                {(match) => (
                  <article key={match.lineId}>
                    <div className="row wrap">
                      <small className={match.sameContext ? "pg-memory-same" : undefined}>
                        {t(match.sameContext ? "lcSame" : "lcOther")} · {t("revision")} {sourceRevision}
                      </small>
                      <span className="spacer" />
                      <Button
                        size="sm"
                        variant="tertiary"
                        isDisabled={!!issue || match.text === text}
                        onPress={() => replace(match.text)}
                      >
                        {t("locAsDraft")}
                      </Button>
                    </div>
                    <p dir="auto" lang={row.locale}>
                      {match.text}
                    </p>
                    <small dir="auto">
                      {match.title} · {match.lineId}
                    </small>
                  </article>
                )}
              </Windowed>
            )}
          </section>
        )}
      </div>
      {!invalidated && picker && (
        <SavedVersions
          id={id}
          before={revision}
          hint={t("locCompareHint")}
          close={() => show(undefined)}
          pick={(entry) => {
            choose(entry.revision)
            show(undefined)
          }}
        />
      )}
    </Popup>
  )
}
