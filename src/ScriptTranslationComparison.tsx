import { useEffect, useMemo } from "react"
import { Button, Spinner } from "@heroui/react"
import { Languages } from "lucide-react"
import type { SceneContent } from "./draftJournal"
import { failure, useT } from "./i18n"
import { TranslationComparison } from "./TranslationComparison"
import { sceneLabel } from "./model"
import { runtimeRows, type RuntimeRow } from "./runtimeText"
import { Popup } from "./ui"
import { useStoryPage } from "./useStoryPage"

export type TranslationLocation = { sceneId: string; lineId: string; position: number }

function resolve(content: SceneContent, lineId: string, locale: string) {
  if (content.scene.omitted) return
  return runtimeRows({ scenes: [content.scene], characters: [] }, locale)
    .find((row) => row.id === lineId && row.status === "final")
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
  function label(row: RuntimeRow, index: number) {
    return (
      <>
        {sceneLabel(row.scene, index)} · <bdi>{row.scene.title}</bdi>
        {" · "}{"label" in row.entry ? t("objChoice") + " " : "¶"}{row.index + 1}
      </>
    )
  }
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
        <TranslationComparison
          locale={locale}
          source={left.source}
          current={{ label: label(left, position), text: left.text }}
          other={{ label: label(right, other.position), text: right.text }}
          follow={() => follow(other)}
          apply={() => edit({ lineId, text: right.text })}
          edit={
            <Button size="sm" variant="secondary" onPress={() => edit()}>
              <Languages size={15} /> {t("pgTranslate")}
            </Button>
          }
        />
      ) : (
        <Spinner aria-label={t("loading")} />
      )}
    </Popup>
  )
}
