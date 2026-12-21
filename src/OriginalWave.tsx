import { useRef, useState } from "react"
import { Button } from "@heroui/react"
import { call, download } from "./api"
import { failure, useT } from "./i18n"
import type { Asset } from "./model"

export function OriginalWave({ clip }: { clip: Asset }) {
  const t = useT(),
    button = useRef<HTMLButtonElement>(null)
  const [busy, working] = useState(false),
    [error, warn] = useState<unknown>()
  async function save() {
    if (busy) return
    // WebKit can leave the document body focused after clicking a download.
    // Keep a live target inside this dialog so Escape still reaches the modal.
    button.current?.focus({ preventScroll: true })
    working(true)
    warn(undefined)
    try {
      const media = await call<{ mime: string; base64: string }>("getAsset", { hash: clip.hash })
      if (media.mime !== "audio/wav") throw { code: "mediaMissing" }
      await download(clip.name.replace(/\.wav$/i, ""), "wav", media.base64)
    } catch (e) {
      warn(e)
    } finally {
      working(false)
      if (document.activeElement === document.body) button.current?.focus({ preventScroll: true })
    }
  }
  return (
    <>
      <small>{t("waSource")}</small>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      <Button ref={button} isPending={busy} onPress={save}>
        {t("waOriginal")}
      </Button>
    </>
  )
}
