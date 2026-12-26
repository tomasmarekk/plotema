import { useState } from "react"
import type { Variable } from "./model"
import type { Plan } from "./pathPlan"
import type { TestRoute } from "./storyTests"
import PathPlanner from "./PathPlanner"
import { usePathCatalog } from "./usePathCatalog"
import { useReturnFocus } from "./ui"
import ScriptPlayback from "./ScriptPlayback"
import { ScriptCapture } from "./ScriptCapture"

const noVariables: Variable[] = []
type Props = {
  id: string
  revision: number
  close: (reload: boolean, scene?: string, block?: string) => void
  denied: () => void
}

export default function ScriptPathPlanner({ id, revision, close, denied }: Props) {
  const catalog = usePathCatalog(id, revision, "planning", denied, () => leave())
  const { project } = catalog
  const [action, open] = useState<{ kind: "play" | "save"; route: TestRoute; trigger: Element | null }>()
  useReturnFocus(action)
  const [plan, remember] = useState<Plan>()
  const [saved, confirm] = useState(false)
  function latest() {
    open(undefined)
    confirm(false)
    catalog.latest()
  }
  function leave(scene?: string, block?: string) {
    close(catalog.changed, scene, block)
  }
  if (!project) return catalog.status
  return (
    <>
      <PathPlanner
        project={project}
        paged={{
          plan,
          saved,
          busy: !!action,
          latest,
          change: (next) => {
            remember(next)
            confirm(false)
          },
        }}
        preview={({ route }) => open({ kind: "play", route, trigger: document.activeElement })}
        write={({ route }) => {
          confirm(false)
          open({ kind: "save", route, trigger: document.activeElement })
        }}
        close={() => leave()}
      />
      {action?.kind === "play" && (
        <ScriptPlayback
          id={id}
          projectTitle={project.title}
          revision={project.revision}
          start={project.startSceneId || project.scenes[0].id}
          initialRoute={action.route}
          close={() => open(undefined)}
          locate={(scene, changed, block) => (changed ? latest() : leave(scene, block))}
          denied={denied}
        />
      )}
      {action?.kind === "save" && (
        <ScriptCapture
          id={id}
          revision={project.revision}
          definitions={project.variables ?? noVariables}
          route={action.route}
          denied={denied}
          latest={latest}
          close={() => open(undefined)}
          saved={() => {
            open(undefined)
            confirm(true)
          }}
        />
      )}
    </>
  )
}
