import { useEffect, useEffectEvent, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { call, type Failure } from "./api"
import { CaptureDialog, type CapturePath } from "./CaptureTest"
import { failure, useT } from "./i18n"
import type { Variable } from "./model"
import { variableIndex } from "./stateModel"
import type { TestRoute, TurnArc } from "./storyTests"
import { Popup } from "./ui"

type Preview = {
  trail: string[]
  status: CapturePath["status"]
  titles: Record<string, string>
  prompts: Record<string, string>
  cast: Record<string, string>
  characterArcs: TurnArc[]
}

type Props = {
  id: string
  revision: number
  definitions: Variable[]
  route: TestRoute
  close: () => void
  latest: () => void
  denied: () => void
  saved: (testId: string) => void
}

export function ScriptCapture({ id, revision, definitions, route, close, latest, denied, saved }: Props) {
  const t = useT()
  const reject = useEffectEvent(denied)
  const [path, present] = useState<CapturePath>()
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    async function preview() {
      try {
        const data = await call<Preview>("storyTestCapturePreview", { id, revision, route })
        if (active)
          present({
            route,
            trail: data.trail,
            status: data.status,
            scenes: new Map(Object.entries(data.titles)),
            prompts: new Map(Object.entries(data.prompts)),
            people: new Map(Object.entries(data.cast)),
            variables: variableIndex(definitions),
            characterArcs: data.characterArcs,
          })
      } catch (error) {
        if (!active) return
        if ((error as Failure)?.code === "forbidden") reject()
        else fail(error)
      }
    }
    void preview()
    return () => {
      active = false
    }
  }, [id, revision, route, definitions, attempt])
  if (path)
    return (
      <CaptureDialog
        capture={path}
        baseline={{ id, revision }}
        close={close}
        denied={denied}
        savedTest={saved}
      />
    )
  const stale = (issue as Failure)?.code === "conflict"
  return (
    <Popup title={t("qaCapture")} close={close}>
      {issue ? (
        <>
          <p role="alert">{stale ? t("qaConflict") : failure(t, issue)}</p>
          <Button
            size="sm"
            variant="secondary"
            onPress={
              stale
                ? latest
                : () => {
                    fail(undefined)
                    retry((n) => n + 1)
                  }
            }
          >
            {t(stale ? "latest" : "retry")}
          </Button>
        </>
      ) : (
        <Spinner aria-label={t("loading")} />
      )}
    </Popup>
  )
}
