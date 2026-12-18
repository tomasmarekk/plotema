import { Button, Spinner } from "@heroui/react"
import { Check, ChevronLeft, ChevronRight, Circle, CircleAlert } from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { Icon, Popup } from "./ui"
import {
  alternatives,
  carryChoices,
  combineWording,
  type Wording,
  type WordingComparison,
  type WordingSide,
} from "./combinedWording"
import "./combinedWording.css"

type Props = {
  projectId: string
  input: Wording
  incomingDraft?: boolean
  session?: {
    changed: boolean
    blocked: boolean
    refresh: () => void
    tooLong: (text: string) => boolean
  }
  replace: boolean
  apply: (text: string) => void
  close: () => void
}

// Mark invisible differences in the choices only. The preview and the
// submitted text must always use the original strings.
function visible(text: string) {
  return text.replace(/\r\n|\n|\r|\t|\u00a0|^ +| +$| {2,}/g, (s) => {
    if (s === "\t") return "⇥"
    if (s === "\u00a0") return "⍽"
    if (s.startsWith(" ")) return "·".repeat(s.length)
    return (s === "\r\n" ? "␍↵" : s === "\r" ? "␍" : "↵") + "\n"
  })
}

export function CombineWording({ projectId, input, replace, apply, close, incomingDraft, session }: Props) {
  const t = useT()
  const [loaded, load] = useState<{ input: Wording; comparison: WordingComparison }>()
  const [error, fail] = useState<unknown>()
  const [current, select] = useState(0)
  const [decisions, set] = useState(new Map<number, WordingSide>())
  const preview = useRef<HTMLDivElement>(null)
  const { base, local, latest } = input
  const inSession = !!session
  const sameInput =
    loaded?.input.base === base && loaded.input.local === local && loaded.input.latest === latest
  const comparison = sameInput ? loaded.comparison : undefined
  const prior = useRef<{ comparison: WordingComparison; decisions: Map<number, WordingSide> } | undefined>(
    undefined,
  )
  useLayoutEffect(() => {
    if (comparison) prior.current = { comparison, decisions }
  }, [comparison, decisions])
  useEffect(() => {
    let live = true
    fail(undefined)
    call<WordingComparison>("mergeWording", { id: projectId, base, local, latest }).then(
      (result) => {
        if (!live) return
        const old = prior.current
        const keep =
          inSession && old
            ? carryChoices(old.comparison, old.decisions, result)
            : new Map<number, WordingSide>()
        set(keep)
        select(combineWording(result, keep).open[0] ?? 0)
        load({ input: { base, local, latest }, comparison: result })
      },
      (err) => {
        if (live) fail(err)
      },
    )
    return () => {
      live = false
    }
  }, [projectId, base, local, latest, inSession])

  const review = useMemo(() => comparison && combineWording(comparison, decisions), [comparison, decisions])
  const active = review?.changes[current]
  const result = review?.result
  const tooLong = result !== undefined && session?.tooLong(result)
  const blocked = session?.changed || session?.blocked || tooLong
  useLayoutEffect(() => {
    const box = preview.current
    const mark = box?.querySelector('[aria-current="true"]')
    if (!box || !mark) return
    const area = box.getBoundingClientRect()
    const target = mark.getBoundingClientRect()
    if (target.top < area.top || target.bottom > area.bottom)
      box.scrollTop += target.top - area.top - Math.max(0, (area.height - target.height) / 2)
  }, [active])
  return (
    <Popup
      wide
      title={t("mwCombine")}
      button={t(session ? "wtShareResult" : replace ? "mwReplace" : "mwUse")}
      disabled={result === undefined || blocked}
      close={close}
      submit={() => {
        if (!blocked && result !== undefined) apply(result)
      }}
    >
      {session?.changed && (
        <div className="mw-toolbar mw-update">
          <p role="alert">{t("wtNewer")}</p>
          <Button size="sm" variant="secondary" isDisabled={session.blocked} onPress={session.refresh}>
            {t("wtRefresh")}
          </Button>
        </div>
      )}
      {session?.blocked && <p role="alert">{t("wtUnavailable")}</p>}
      {tooLong && <p role="alert">{t("wtLimit")}</p>}
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {!error && !comparison && <Spinner />}
      {review && active && (
        <div className="mw-editor">
          <div className="mw-toolbar">
            <strong>{t("mwPreview")}</strong>
            {!blocked && (
              <span role="status" data-open={!!review.open.length}>
                {review.open.length ? <CircleAlert size={14} /> : <Check size={14} />}
                {review.open.length ? review.open.length + " · " + t("mergeLeft") : t("mwReady")}
              </span>
            )}
          </div>
          <div className="mw-preview" dir="auto" ref={preview}>
            {review.parts.map((part, i) =>
              typeof part === "string" ? (
                part
              ) : (
                <Button
                  key={i}
                  variant="ghost"
                  aria-current={part.index === current}
                  excludeFromTabOrder={part.index !== current}
                  data-open={!part.side}
                  aria-label={
                    t("mwChange") +
                    " " +
                    (part.index + 1) +
                    " · " +
                    (part.text || t("mwEmpty")) +
                    (!part.side ? " · " + t("mergeLeft") : "")
                  }
                  onPress={() => select(part.index)}
                >
                  {part.text || (part.side ? "∅" : "…")}
                </Button>
              ),
            )}
          </div>
          {!blocked && (
            <p>
              {t(
                comparison?.coarse
                  ? "mwLong"
                  : review.open.length
                    ? "mwChoose"
                    : session
                      ? "wtResultHint"
                      : "mwEdit",
              )}
            </p>
          )}
          <div className="mw-toolbar mw-step">
            <div className="row">
              <Icon label={t("mwPrev")} disabled={!current} run={() => select(current - 1)}>
                <ChevronLeft size={15} />
              </Icon>
              <strong aria-live="polite">
                {t("mwChange")} {current + 1} / {review.changes.length}
              </strong>
              <Icon
                label={t("mwNext")}
                disabled={current === review.changes.length - 1}
                run={() => select(current + 1)}
              >
                <ChevronRight size={15} />
              </Icon>
            </div>
            {review.open.some((i) => i !== current) && (
              <Button
                variant="ghost"
                size="sm"
                onPress={() => select(review.open.find((i) => i > current) ?? review.open[0])}
              >
                {t("mergeNextOpen")} <ChevronRight size={14} />
              </Button>
            )}
          </div>
          <div className="mw-choices">
            {alternatives(active.change).map((side) => {
              const selected = active.side === side
              const text = active.change[side]
              const label = t(
                side === "base"
                  ? "mergeBase"
                  : active.change.local === active.change.latest
                    ? "mwBoth"
                    : side === "latest"
                      ? session
                        ? "wtDraft"
                        : incomingDraft
                          ? "incoming"
                          : "mergeSaved"
                      : incomingDraft
                        ? "currentVersion"
                        : "mergeMine",
              )
              return (
                <Button
                  key={current + side}
                  variant="ghost"
                  aria-pressed={selected}
                  aria-label={label + " · " + (visible(text) || t("mwEmpty"))}
                  onPress={() => set((before) => new Map(before).set(current, side))}
                >
                  <span>
                    {selected ? <Check size={15} /> : <Circle size={13} />}
                    {label}
                  </span>
                  <span dir="auto">{text ? visible(text) : <em>{t("mwEmpty")}</em>}</span>
                </Button>
              )
            })}
          </div>
        </div>
      )}
    </Popup>
  )
}
