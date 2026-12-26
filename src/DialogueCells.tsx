import { Button, Input, Kbd } from "@heroui/react"
import { Check, Mic, MicOff, RotateCcw } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { useGridLabels, useT } from "./i18n"
import { accelerator } from "./shortcuts"
import { Popup, StatusIcon } from "./ui"

export const VoiceIcon = { pending: MicOff, recorded: Mic, pickup: RotateCcw }

export function TranslationRemoval({ changed, selected, scenes, approved, omitted }: {
  changed: number
  selected: number
  scenes: number
  approved: number
  omitted: number
}) {
  const t = useT()
  return (
    <div role="status" className="fields">
      <p>{t("pdRemoveHint")}</p>
      <strong>{t("lines")} · {changed} / {selected}</strong>
      <span>{t("final")} · {approved}</span>
      <span>{t("scenes")} · {scenes}</span>
      {!!omitted && <p>{t("spOmitted")} · {omitted} · {t("pdBlocked")}</p>}
    </div>
  )
}

const statuses = ["draft", "review", "final"] as const
const voices = ["pending", "recorded", "pickup"] as const

export function useDialogueItems() {
  const t = useT()
  const statusItems = statuses.map((id) => ({
    id,
    label: t(id),
    icon: (
      <span aria-hidden>
        <StatusIcon status={id} />
      </span>
    ),
  }))
  const voiceItems = voices.map((id) => {
    const Glyph = VoiceIcon[id]
    return { id, label: t(id), icon: <Glyph size={14} /> }
  })
  return { statusItems, voiceItems }
}

export function DialogueHints({ editable = true }: { editable?: boolean }) {
  const l = useGridLabels()
  return (
    <span className="dialogue-hints">
      {editable && (
        <>
          <Kbd variant="light">F2</Kbd> {l("editHint")}{" "}
        </>
      )}
      <Kbd variant="light">{accelerator("↵")}</Kbd> {l("open")}
    </span>
  )
}

function ManualCopy({ id, close }: { id: string; close: () => void }) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    // A fading toolbar tooltip still consumes Escape in document capture.
    // Only intercept it inside this dialog, leaving the grid and other overlays alone.
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Element)) return
      const dialog = input.current?.closest('[role="dialog"]')
      if (!dialog || event.target.closest('[role="dialog"]') !== dialog) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [close])
  return (
    <Popup title={t("copyId")} close={close}>
      <p>{t("refCopyFailed")}</p>
      <Input ref={input} autoFocus readOnly dir="ltr" aria-label="ID" value={id} onFocus={(event) => event.target.select()} />
    </Popup>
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
      {notice === "manual" && <ManualCopy id={id} close={() => setNotice(undefined)} />}
    </>
  )
}
