import { Input, Label, TextField } from "@heroui/react"
import { ArrowRight } from "lucide-react"
import { useState } from "react"
import { useT } from "./i18n"
import { Popup } from "./ui"

type Preview = { text: string; variant: string; hidden?: boolean }

export function ReadTarget({
  current,
  count,
  moving = false,
  preview,
  close,
  apply,
}: {
  current: number
  count: number
  moving?: boolean
  preview: (index: number) => Preview
  close: () => void
  apply: (index: number) => void
}) {
  const t = useT()
  const [value, set] = useState(current < 0 ? "" : String(current + 1))
  const digits = value.trim()
  const index = /^[0-9０-９]+$/.test(digits) ? Number(digits.normalize("NFKC")) - 1 : -1
  const target = index >= 0 && index < count ? preview(index) : undefined
  const title = t(moving ? "recMove" : "recGo")
  function sample(row: Preview, from: number, to: number) {
    return (
      <div className="rec-target-sample">
        <strong className="row">
          {t("recRead")} {from + 1}
          {to !== from && (
            <>
              <ArrowRight size={14} /> {to + 1}
            </>
          )}
          {row.variant && <span className="ellipsis">· {row.variant}</span>}
        </strong>
        <p dir="auto">{row.text}</p>
      </div>
    )
  }
  return (
    <Popup
      title={title}
      button={target?.hidden ? t("recReveal") : title}
      close={close}
      disabled={!target || (moving && current === index)}
      submit={() => {
        if (target) apply(index)
      }}
    >
      <TextField fullWidth autoFocus value={value} onChange={set} isInvalid={!target}>
        <Label>{t("recPosition")} · 1–{count}</Label>
        <Input inputMode="numeric" autoComplete="off" onFocus={(event) => event.target.select()} />
      </TextField>
      <div className="rec-target" aria-live="polite">
        {moving && sample(preview(current), current, target ? index : current)}
        {target &&
          (!moving || current !== index) &&
          sample(target, index, moving ? index + Math.sign(current - index) : index)}
        {target?.hidden && <small>{t("recHidden")}</small>}
      </div>
    </Popup>
  )
}
