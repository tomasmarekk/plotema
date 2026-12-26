import { Mic, RotateCcw } from "lucide-react"
import { useT } from "./i18n"
import type { Voice } from "./model"
import "./translation-voice.css"

export function TranslationVoice({ id, state }: {
  id?: string
  state?: { voice: Voice; preview: boolean; linked?: boolean; needsFinal?: boolean }
}) {
  const t = useT()
  if (!state) return null
  const { voice, preview, linked, needsFinal } = state
  const Icon = voice === "pickup" ? RotateCcw : Mic
  return (
    <span
      id={id} className="translation-voice" data-voice={voice} data-preview={preview}
      aria-live="polite" aria-atomic="true"
    >
      <Icon aria-hidden="true" size={14} />
      <span>
        {t("locDub")} · <strong>{t(preview ? "locDubPreview" : voice)}</strong>
        {linked !== undefined && <> · {t(linked ? "locDubLinked" : "rtVoiceMissing")}</>}
        {needsFinal && <> · {t("locDubNeedsFinal")}</>}
      </span>
    </span>
  )
}
