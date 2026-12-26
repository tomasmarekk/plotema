import { useEffect, useLayoutEffect, useMemo, useRef } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowRight, Copy, Languages } from "lucide-react"
import type { SceneContent } from "./draftJournal"
import { failure, useT } from "./i18n"
import { wordChanges } from "./mergeModel"
import { sceneLabel } from "./model"
import { runtimeRows } from "./runtimeText"
import { Popup } from "./ui"
import { useStoryPage } from "./useStoryPage"

export type TranslationLocation = { sceneId: string; lineId: string; position: number }

function resolve(content: SceneContent, lineId: string, locale: string) {
  if (content.scene.omitted) return
  return runtimeRows({ scenes: [content.scene], characters: [] }, locale)
    .find((row) => row.id === lineId && row.status === "final")
}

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

export function ScriptTranslationComparison({
  id, locale, current, position, lineId, other, close, latest, denied, edit, follow,
}: {
  id: string
  locale: string
  current: SceneContent
  position: number
  lineId: string
  other: TranslationLocation
  close: () => void
  latest: () => void
  denied: () => void
  edit: (draft?: { lineId: string; text: string }) => void
  follow: (other: TranslationLocation) => void
}) {
  const t = useT()
  // Even within one scene, verify the revision before displaying the pair.
  const request = useMemo(() => ({
    id, revision: current.revision, position: other.position, sceneId: other.sceneId, editorOnly: true,
  }), [id, current.revision, other.position, other.sceneId])
  const { data, error, reload } = useStoryPage<SceneContent>(request, "scriptScene")
  const left = resolve(current, lineId, locale)
  const right = data && data.revision === current.revision && data.scene.id === other.sceneId
    ? resolve(data, other.lineId, locale)
    : undefined
  const code = (error as { code?: string } | undefined)?.code
  useEffect(() => {
    if (code === "forbidden") denied()
  }, [code, denied])
  const stale = code === "conflict" ||
    (data && (!left || !right || left.source !== right.source || left.text === right.text))
  return (
    <Popup wide title={t("locCompareTranslations")} close={close}>
      {stale || error ? (
        <>
          <p role="alert">{stale ? t("pgChanged") : failure(t, error)}</p>
          <Button variant="secondary" onPress={stale ? latest : reload}>
            {t(stale ? "latest" : "retry")}
          </Button>
        </>
      ) : left && right ? (
        <>
          <small>{locale} · {t("locInconsistent")}</small>
          <div className="pg-take-copy">
            <div dir="auto" tabIndex={0} aria-label={t("locOriginal")}>{left.source}</div>
          </div>
          <div className="pg-versions">
            {[left, right].map((row, i) => (
              <section key={row.id}>
                <strong>
                  {sceneLabel(row.scene, i ? other.position : position)} · <bdi>{row.scene.title}</bdi>
                  {" · "}{"label" in row.entry ? t("objChoice") + " " : "¶"}{row.index + 1}
                </strong>
                <Version text={row.text} against={i ? left.text : right.text} />
                {i ? (
                  <Button size="sm" variant="secondary" onPress={() => follow(other)}>
                    {t("locShowOther")} <ArrowRight size={15} />
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" onPress={() => edit()}>
                    <Languages size={15} /> {t("pgTranslate")}
                  </Button>
                )}
              </section>
            ))}
          </div>
          <div className="pg-use-translation">
            <small>{t("locTakeOther")}</small>
            <Button size="sm" onPress={() => edit({ lineId, text: right.text })}>
              <Copy size={15} /> {t("locAsDraft")}
            </Button>
          </div>
        </>
      ) : (
        <Spinner aria-label={t("loading")} />
      )}
    </Popup>
  )
}
