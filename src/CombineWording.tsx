import { Button, Spinner } from "@heroui/react"
import { Check, ChevronLeft, ChevronRight, Circle, CircleAlert } from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { Icon, Popup } from "./ui"
import {
  alternatives,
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

export function CombineWording({ projectId, input, replace, apply, close, incomingDraft }: Props) {
  const t = useT()
  const [comparison, load] = useState<WordingComparison>()
  const [error, fail] = useState<unknown>()
  const [current, select] = useState(0)
  const [decisions, set] = useState(new Map<number, WordingSide>())
  const preview = useRef<HTMLDivElement>(null)
  const { base, local, latest } = input
  useEffect(() => {
    let live = true
    call<WordingComparison>("mergeWording", { id: projectId, base, local, latest }).then(
      (result) => {
        if (!live) return
        select(combineWording(result, new Map()).open[0] ?? 0)
        load(result)
      },
      (err) => {
        if (live) fail(err)
      },
    )
    return () => {
      live = false
    }
  }, [projectId, base, local, latest])

  const review = useMemo(() => comparison && combineWording(comparison, decisions), [comparison, decisions])
  const active = review?.changes[current]
  const result = review?.result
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
      button={t(replace ? "mwReplace" : "mwUse")}
      disabled={result === undefined}
      close={close}
      submit={() => {
        if (result !== undefined) apply(result)
      }}
    >
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {!error && !comparison && <Spinner />}
      {review && active && (
        <div className="mw-editor">
          <div className="mw-toolbar">
            <strong>{t("mwPreview")}</strong>
            <span role="status" data-open={!!review.open.length}>
              {review.open.length ? <CircleAlert size={14} /> : <Check size={14} />}
              {review.open.length ? review.open.length + " · " + t("mergeLeft") : t("mwReady")}
            </span>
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
          <p>{t(comparison?.coarse ? "mwLong" : review.open.length ? "mwChoose" : "mwEdit")}</p>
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
                      ? incomingDraft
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
