import { Mic, RotateCcw } from "lucide-react"
import { useT } from "./i18n"
import type { translationVoice } from "./localization"
import "./translation-voice.css"

export function TranslationVoice({ id, state }: {
  id?: string
  state: ReturnType<typeof translationVoice>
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
        {" · "}{t(linked ? "locDubLinked" : "rtVoiceMissing")}
        {needsFinal && <> · {t("locDubNeedsFinal")}</>}
      </span>
    </span>
  )
}
