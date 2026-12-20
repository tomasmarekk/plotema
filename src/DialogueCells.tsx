import { Button, Input, Kbd } from "@heroui/react"
import { Check, Mic, MicOff, RotateCcw } from "lucide-react"
import { useEffect, useState } from "react"
import { useGridLabels, useT } from "./i18n"
import { accelerator } from "./shortcuts"
import { Popup } from "./ui"

export const VoiceIcon = { pending: MicOff, recorded: Mic, pickup: RotateCcw }

export function DialogueHints() {
  const l = useGridLabels()
  return (
    <span className="dialogue-hints">
      <Kbd variant="light">F2</Kbd> {l("editHint")} <Kbd variant="light">{accelerator("↵")}</Kbd> {l("open")}
    </span>
  )
}

export function DialogueId({ id, disabled }: { id: string; disabled?: boolean }) {
  const t = useT()
  const [notice, setNotice] = useState<"copied" | "manual">()
  const short = id.length > 10 ? id.slice(0, 3) + "…" + id.slice(-5) : id
  const label = [short, t("copyId"), short === id ? "" : id].filter(Boolean).join(" · ")
  useEffect(() => {
    if (notice !== "copied") return
    const timer = setTimeout(() => setNotice(undefined), 1600)
    return () => clearTimeout(timer)
  }, [notice])
  async function copy() {
    try {
      await navigator.clipboard.writeText(id)
      setNotice("copied")
    } catch {
      setNotice("manual")
    }
  }
  return (
    <>
      <Button
        className="dialogue-id"
        variant="ghost"
        size="sm"
        aria-label={label}
        isDisabled={disabled}
        onFocus={(event) => event.stopPropagation()}
        onPress={() => void copy()}
      >
        {notice === "copied" ? (
          <Check size={14} aria-hidden />
        ) : (
          <code dir="ltr" title={t("copyId") + " · " + id}>{short}</code>
        )}
      </Button>
      {notice === "copied" && <span className="sr-only" role="status">{t("refCopied")}</span>}
      {notice === "manual" && (
        <Popup title={t("copyId")} close={() => setNotice(undefined)}>
          <p>{t("refCopyFailed")}</p>
          <Input autoFocus readOnly dir="ltr" aria-label="ID" value={id} onFocus={(event) => event.target.select()} />
        </Popup>
      )}
    </>
  )
}
