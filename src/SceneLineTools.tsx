import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { Spinner } from "@heroui/react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { Popup } from "./ui"
import type { LineSource } from "./historyModel"
import type { UnsentEdits } from "./sceneDraft"
import type { LineRequest, PositionedScene } from "./scenePair"
import type { SavedParagraph } from "./ScriptRewrite"

const History = lazy(() => import("./History").then((m) => ({ default: m.History })))
const Alternates = lazy(() => import("./Alternates").then((m) => ({ default: m.Alternates })))

type Props = {
  id: string
  revision: number
  request: LineRequest
  unsentEdits?: UnsentEdits
  shared: boolean
  refresh: () => void
  close: () => void
  saved: (origin: PositionedScene, receipt: PositionedScene & SavedParagraph) => void
  jump: (scene: PositionedScene["scene"], lineId: string) => void
}

export default function SceneLineTools({ id, revision, request, unsentEdits, shared, refresh, close, saved, jump }: Props) {
  const t = useT()
  const { kind, lineId, sceneId, position } = request
  const guard = useRef<((finish: () => void) => boolean) | null>(null)
  const [base, show] = useState<PositionedScene>()
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    let live = true
    // A reference may contain only a partial cast or have been opened before
    // a paired save. Resolve its stable id at the exact revision under review.
    call<PositionedScene>("scriptScene", { id, revision, sceneId, position }).then((source) => {
      if (!live) return
      const { scene } = source
      if (scene.id !== sceneId || source.revision !== revision || scene.omitted ||
        !(scene.blocks.some((b) => b.id === lineId) || scene.choices.some((c) => c.id === lineId))) {
        fail({ code: "conflict" })
        return
      }
      show({ ...source, position })
    }).catch((e) => {
      if (live) fail(e)
    })
    return () => { live = false }
  }, [id, revision, sceneId, position, lineId])
  useEffect(() => {
    function closing(e: Event) {
      if (guard.current?.(close)) e.preventDefault()
    }
    window.addEventListener("plotema:before-close", closing)
    return () => window.removeEventListener("plotema:before-close", closing)
  }, [close])
  const loading = (
    <Popup close={close} title={t(kind === "alternates" ? "altTitle" : "revLine")}>
      {error ? <p role="alert">{failure(t, error)}</p> : <Spinner aria-label={t("loading")} />}
    </Popup>
  )
  if (!base) return loading
  const scope = { position, sceneId }
  const project: LineSource = {
    id, revision, paged: true,
    title: t("scene") + " " + (position + 1) + " · " + base.scene.title,
    scenes: [base.scene],
    characters: Object.entries(base.speakers).map(([id, name]) => ({ id, name })),
  }
  return (
    <Suspense fallback={loading}>
      {kind === "history" ? (
        <History
          project={project}
          initial={{ lineId }}
          close={close}
          restoreText={async (revision, lineId, fromRevision, locale) => {
            const receipt = await call<SavedParagraph>("restoreScriptText", {
              id, revision, fromRevision, ...scope, lineId, locale,
            })
            saved(base, { ...receipt, position, speakers: base.speakers })
          }}
        />
      ) : (
        <Alternates
          project={project}
          scope={scope}
          lineId={lineId}
          unsentEdits={unsentEdits}
          guard={guard}
          close={close}
          refresh={refresh}
          shared={shared}
          jump={(_, line) => jump(base.scene, line)}
          apply={async (revision, picks) => {
            const receipt = await call<PositionedScene & SavedParagraph>("alternateApply", { id, revision, picks, scope })
            saved(base, receipt)
          }}
        />
      )}
    </Suspense>
  )
}
