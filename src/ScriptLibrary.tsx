import { useCallback, useEffect, useState } from "react"
import { Spinner } from "@heroui/react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Project } from "./model"
import type { CopyResult } from "./castCopyModel"
import type { Receipt } from "./worldCopyModel"
import { Popup } from "./ui"
import CastCopy from "./CastCopy"
import WorldLibrary from "./WorldLibrary"

type Props = {
  close: () => void
} & (
  | {
      kind: "cast"
      project: Pick<Project, "id" | "revision">
      done: (characterId: string, saved: Project) => void
    }
  | {
      kind: "world"
      project: Project
      username?: string
      done: (result: Receipt) => void
    }
)

// Each dialog is pinned to one saved destination. Only request the extra
// catalog data when the writer chooses to bring records into this project.
export default function ScriptLibrary(props: Props) {
  const t = useT()
  const { kind, project, close } = props
  const { id, revision } = project
  const [head, set] = useState<Project>()
  const [error, fail] = useState<unknown>()
  const flush = useCallback(async () => head!, [head])
  const title = t(kind === "cast" ? "ccOpen" : "wlibOpen")
  useEffect(() => {
    const task = new AbortController()
    async function read() {
      const request = { id, revision, kind }
      const result =
        props.kind === "cast"
          ? await call<Project>("scriptCopyTarget", request, task.signal)
          : {
              ...props.project,
              ...(await call<Pick<Project, "id" | "revision" | "locations">>(
                "scriptCopyTarget",
                request,
                task.signal,
              )),
            }
      if (!task.signal.aborted) {
        if (!result.paged || result.id !== id || result.revision !== revision) throw { code: "conflict" }
        set(result)
      }
    }
    void read().catch((e) => {
      if (!task.signal.aborted) fail(e)
    })
    return () => task.abort()
  }, [id, revision, kind, project])

  if (!head)
    return (
      <Popup title={title} close={close}>
        {error ? (
          <p role="alert">{(error as Failure).code === "conflict" ? t("pgChanged") : failure(t, error)}</p>
        ) : (
          <Spinner aria-label={t("loading")} />
        )}
      </Popup>
    )

  if (props.kind === "cast")
    return (
      <CastCopy
        project={head}
        flush={flush}
        close={close}
        done={props.done}
        apply={async (revision, plan) => {
          const receipt = await commitScriptRevision<CopyResult>("castCopyApply", {
            id,
            revision,
            paged: true,
            requestId: uid(),
            ...plan,
          })
          return receipt.project
        }}
      />
    )
  return (
    <WorldLibrary
      project={head}
      username={props.username}
      flush={flush}
      close={close}
      done={props.done}
      apply={async (revision, plan) => {
        const receipt = await commitScriptRevision<Receipt>("worldCopyApply", {
          id,
          revision,
          paged: true,
          requestId: uid(),
          ...plan,
        })
        return { ...receipt, project: { ...head, ...receipt.project } }
      }}
    />
  )
}
