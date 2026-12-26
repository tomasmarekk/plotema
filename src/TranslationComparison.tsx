import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react"
import { Button } from "@heroui/react"
import { ArrowRight, Copy } from "lucide-react"
import { useT } from "./i18n"
import { wordChanges } from "./mergeModel"
import "./translation-comparison.css"

function Version({ text, against }: { text: string; against: string }) {
  const box = useRef<HTMLDivElement>(null)
  const parts = useMemo(() => wordChanges(against, text), [against, text])
  useLayoutEffect(() => {
    const pane = box.current
    const mark = pane?.querySelector("mark")
    if (!pane || !mark) return
    // Keep the dialog in place while revealing a change below a long shared prefix.
    const area = pane.getBoundingClientRect()
    const change = mark.getBoundingClientRect()
    if (change.bottom > area.bottom) pane.scrollTop += change.top - area.top - pane.clientHeight / 3
  }, [parts])
  return (
    <div dir="auto" tabIndex={0} ref={box}>
      {parts.map((part, i) => part.changed ? <mark key={i}>{part.text}</mark> : part.text)}
    </div>
  )
}

type Wording = { label: ReactNode; text: string }

export function TranslationComparison({
  locale, source, current, other, follow, apply, edit,
}: {
  locale: string
  source: string
  current: Wording
  other: Wording
  follow: () => void
  apply: () => void
  edit?: ReactNode
}) {
  const t = useT()
  return (
    <>
      <small>{locale} · {t("locInconsistent")}</small>
      <div className="translation-source" dir="auto" tabIndex={0} aria-label={t("locOriginal")}>{source}</div>
      <div className="translation-versions">
        <section>
          <strong>{current.label}</strong>
          <Version text={current.text} against={other.text} />
          {edit}
        </section>
        <section>
          <strong>{other.label}</strong>
          <Version text={other.text} against={current.text} />
          <Button size="sm" variant="secondary" onPress={follow}>
            {t("locShowOther")} <ArrowRight size={15} />
          </Button>
        </section>
      </div>
      <div className="translation-reuse">
        <small>{t("locTakeOther")}</small>
        <Button size="sm" onPress={apply}>
          <Copy size={15} /> {t("locAsDraft")}
        </Button>
      </div>
    </>
  )
}
