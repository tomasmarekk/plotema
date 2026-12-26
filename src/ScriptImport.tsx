import { useContext, useEffect, useRef, useState } from "react"
import { Button, Input, ProgressBar, Spinner } from "@heroui/react"
import { BookOpen } from "lucide-react"
import { scriptImport, scriptUploadLimit, type Failure, type ScriptImportPreview } from "./api"
import { failure, Language, useT, type Translate } from "./i18n"
import { mediaSize } from "./assetIndex"
import type { Summary } from "./model"
import { Popup } from "./ui"
import "./script-format.css"

type Step =
  | { kind: "choose"; error?: unknown }
  | { kind: "upload"; done: number }
  | { kind: "preview" | "apply" | "check" | "uncertain"; copy: ScriptImportPreview }

function problem(t: Translate, error: unknown) {
  switch ((error as Failure)?.code) {
    case "conflict": return t("pgUploadConflict")
    case "missing_asset": return t("pgUploadMissing")
    case "not_found": return t("pgUploadExpired")
    case "invalid": return t("pgUploadInvalid")
    default: return failure(t, error)
  }
}

export default function ScriptImport({
  close,
  created,
}: {
  close: () => void
  created: (entry: Summary) => void
}) {
  const t = useT()
  const locale = useContext(Language)
  const [file, choose] = useState<File>()
  const [step, show] = useState<Step>({ kind: "choose" })
  const current = useRef<ReturnType<typeof scriptImport> | undefined>(undefined)
  const primary = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const copy = "copy" in step ? step.copy : undefined
  const busy = step.kind === "apply" || step.kind === "check"
  const uncertain = step.kind === "uncertain"
  const invalid = file && (!/\.jsonl$/i.test(file.name) || !file.size || file.size > scriptUploadLimit)

  useEffect(() => () => {
    current.current?.cancel()
    current.current = undefined
  }, [])
  useEffect(() => {
    // Leaving the page need not unmount React. Discard the preview too, so
    // back/forward navigation cannot restore a cancelled confirmation.
    const leave = () => {
      if (!current.current?.cancel()) return
      current.current = undefined
      close()
    }
    window.addEventListener("pagehide", leave)
    return () => window.removeEventListener("pagehide", leave)
  }, [close])
  useEffect(() => {
    if (step.kind === "upload") cancel.current?.focus()
    if (step.kind === "preview" || step.kind === "uncertain") primary.current?.focus()
  }, [step.kind])

  async function preview() {
    if (!file || invalid || current.current) return
    const upload = scriptImport(file)
    current.current = upload
    show({ kind: "upload", done: 0 })
    try {
      const copy = await upload.preview((done) => show({ kind: "upload", done }))
      if (current.current === upload) show({ kind: "preview", copy })
    } catch (error) {
      if (current.current !== upload) return
      upload.cancel()
      current.current = undefined
      show({ kind: "choose", error })
    }
  }

  async function openCopy() {
    const upload = current.current
    if (!copy || !upload || busy) return
    if (!uncertain) {
      show({ kind: "apply", copy })
      try {
        await upload.apply(copy.id)
      } catch (error) {
        if (current.current !== upload) return
        upload.cancel()
        current.current = undefined
        choose(undefined)
        show({ kind: "choose", error })
        return
      }
    }
    if (current.current !== upload) return
    show({ kind: "check", copy })
    const entry = await upload.find(copy.id).catch(() => undefined)
    if (current.current !== upload) return
    if (entry) created(entry)
    else show({ kind: "uncertain", copy })
  }

  return (
    <Popup title={t("pgImport")} close={busy ? undefined : close}>
      <div className="sf-dialog sf-upload">
        {copy ? (
          <>
            <div className="sf-source" role="status">
              <BookOpen size={16} />
              <strong dir="auto">{copy.title}</strong>
              <div className="sf-size">
                <span>{t("scenes")} {copy.scenes.toLocaleString(locale)}</span>
                <span>{t("pgRange")} {copy.lines.toLocaleString(locale)}</span>
                <span>{t("choices")} {copy.choices.toLocaleString(locale)}</span>
                <span>{t("assets")} {copy.assets.toLocaleString(locale)}</span>
                {copy.media && (
                  <span>{t("pgMediaFiles")} {copy.media.files.toLocaleString(locale)} · {mediaSize(copy.media.bytes)}</span>
                )}
              </div>
            </div>
            {uncertain ? (
              <p role="alert">{t("pgUploadUnknown")}</p>
            ) : busy ? (
              <div role="status" className="row">
                <Spinner size="sm" />
                {t(step.kind === "apply" ? "saving" : "loading")}
              </div>
            ) : (
              <p>{t("pgUploadCopy")}</p>
            )}
          </>
        ) : (
          <>
            <p>{t("pgScope")}</p>
            <small>{t("pgUploadHint")} · .jsonl · 1 GiB + 64 KiB</small>
            <Input
              type="file"
              accept=".jsonl"
              aria-label={t("chooseFile")}
              disabled={step.kind === "upload"}
              onChange={(e) => {
                choose(e.target.files?.[0])
                show({ kind: "choose" })
              }}
            />
            {invalid && <p role="alert">{t("pgUploadLimit")}</p>}
            {step.kind === "choose" && !!step.error && <p role="alert">{problem(t, step.error)}</p>}
            {step.kind === "upload" && file && (
              <ProgressBar
                aria-label={t("pgUploading")}
                size="sm"
                maxValue={file.size}
                value={step.done}
                isIndeterminate={step.done === file.size}
              >
                <span role="status">
                  {step.done === file.size
                    ? t("pgUploadChecking")
                    : t("pgUploading") + " · " + Math.floor(100 * step.done / file.size) + "%"}
                </span>
                <ProgressBar.Track>
                  <ProgressBar.Fill />
                </ProgressBar.Track>
              </ProgressBar>
            )}
          </>
        )}
        {!busy && (
          <div className="row wrap">
            <span className="spacer" />
            {!uncertain && <Button ref={cancel} variant="tertiary" onPress={close}>{t("cancel")}</Button>}
            {step.kind !== "upload" && (
              <Button
                ref={primary}
                isDisabled={!file || invalid}
                onPress={() => void (copy ? openCopy() : preview())}
              >
                {t(uncertain ? "pgUploadAgain" : copy ? "pgCreateCopy" : "dvPreview")}
              </Button>
            )}
          </div>
        )}
      </div>
    </Popup>
  )
}
