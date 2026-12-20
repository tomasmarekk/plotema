import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import type { Project, Scene } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedRevision } from "./ScriptRewrite"
import type { SceneContent } from "./draftJournal"
import type { ReferenceTab } from "./referenceModel"
import type { Stat } from "./cardModel"
import { GroupDialog, type OutlineDialog } from "./GroupDialogs"
import { Outline } from "./OutlinePanel"
import { groupIndex, outlineTree, type GroupEntry } from "./outline"
import { Chapter } from "./ReadingChapter"
import { Icon, Popup } from "./ui"

const ScriptPlayback = lazy(() => import("./ScriptPlayback"))
const ScriptCast = lazy(() => import("./ScriptCast"))

type Props = {
  cellDraft: (draft?: import("./SceneTable").CellDraft) => void
  project: Project
  scene: Scene
  choose: (id: string) => void
  change: (next: Project, key?: string) => void
  measured: Map<string, Stat>
  assign: (ids: string[]) => void
  flush: () => Promise<Project>
  run: (done: (saved: Project) => void) => void
  alongside?: (tab: ReferenceTab, revision: number) => void
  map: (group: string, start: string, revision: number) => void
  saved: (receipt: SavedRevision) => void
  denied: () => void
  close: (reload: boolean, scene?: string) => void
  unsentEdits?: UnsentEdits
}

export default function ScriptStructure(props: Props) {
  const { project, scene, choose, change, run, close, denied, alongside } = props
  const t = useT()
  const [dialog, edit] = useState<OutlineDialog>()
  const [groupId, select] = useState("")
  const [reading, read] = useState<GroupEntry>()
  const [playing, play] = useState<string>()
  const [profile, inspect] = useState<string>()
  const groups = useMemo(() => groupIndex(outlineTree(project)), [project.outline, project.scenes])
  function focus(id: string) {
    select("")
    choose(id)
  }
  function go(id: string) {
    run(() => close(true, id))
  }
  return (
    <>
      <Outline
        wide
        project={project}
        scene={scene}
        change={change}
        measured={props.measured}
        cellDraft={props.cellDraft}
        flush={props.flush}
        choose={focus}
        edit={edit}
        groupId={groupId}
        selectGroup={select}
        assign={props.assign}
        go={go}
        inspect={(id) => run(() => inspect(id))}
        play={(id) => run(() => play(id))}
        canReference={!!alongside}
        alongside={(tab) => run((saved) => alongside?.(tab, saved.revision))}
        read={(id) => run(() => read(groups.find((e) => e.group.id === id)))}
        map={(id) => {
          const entry = groups.find((e) => e.group.id === id)
          if (entry)
            run((saved) =>
              props.map(id, entry.count ? saved.scenes[entry.start].id : scene.id, saved.revision),
            )
        }}
      />
      {dialog && (
        <GroupDialog
          project={project}
          dialog={dialog}
          close={() => edit(undefined)}
          save={(next, item) => {
            change(next)
            edit(undefined)
            if (item?.type === "scene") focus(item.id)
            else select(item?.id ?? "")
          }}
        />
      )}
      {reading && (
        <GroupReader project={project} group={reading} go={go} close={() => read(undefined)} denied={denied} />
      )}
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        {playing && (
          <ScriptPlayback
            id={project.id}
            projectTitle={project.title}
            revision={project.revision}
            start={playing}
            close={() => play(undefined)}
            denied={denied}
            locate={(id) => close(true, id)}
          />
        )}
        {profile && (
          <ScriptCast
            id={project.id}
            revision={project.revision}
            initial={profile}
            unsentEdits={props.unsentEdits}
            saved={props.saved}
            close={(reload, target) => {
              if (reload || target) close(true, target?.scene.id)
              else inspect(undefined)
            }}
          />
        )}
      </Suspense>
    </>
  )
}

// Read complete scenes one at a time. Never render the board's excerpts as pages.
function GroupReader({
  project,
  group,
  go,
  close,
  denied,
}: {
  project: Project
  group: GroupEntry
  go: (id: string) => void
  close: () => void
  denied: () => void
}) {
  const t = useT()
  const [index, select] = useState(0)
  const [content, show] = useState<SceneContent>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const { id, revision } = project
  const position = group.start + index
  const sceneId = project.scenes[position].id
  useEffect(() => {
    const task = new AbortController()
    fail(undefined)
    call<SceneContent>("scriptScene", { id, revision, position, sceneId }, task.signal)
      .then((result) => {
        if (task.signal.aborted) return
        if (result.revision !== revision || result.scene.id !== sceneId) throw { code: "conflict" }
        show(result)
      })
      .catch((e) => {
        if (task.signal.aborted) return
        if ((e as Failure)?.code === "forbidden") denied()
        else fail(e)
      })
    return () => task.abort()
  }, [id, revision, position, sceneId, attempt])
  return (
    <Popup title={group.path.join(" / ")} close={close} wide>
      <div className="row">
        <Icon label={t("previous")} disabled={!index} run={() => select(index - 1)}>
          <ChevronLeft />
        </Icon>
        <span aria-live="polite">{index + 1} / {group.count}</span>
        <Icon label={t("next")} disabled={index + 1 >= group.count} run={() => select(index + 1)}>
          <ChevronRight />
        </Icon>
        <span className="spacer" />
        <Button size="sm" variant="secondary" onPress={() => go(sceneId)}>
          <ArrowUpRight />
          {t("cbOpen")}
        </Button>
      </div>
      {error ? (
        <div role="alert">
          {failure(t, error)}
          <Button size="sm" variant="ghost" onPress={() => retry(attempt + 1)}>{t("retry")}</Button>
        </div>
      ) : content?.scene.id === sceneId ? (
        <div key={sceneId} className="read-page structure-reader">
          <Chapter
            scene={content.scene}
            index={position}
            cast={new Map(Object.entries(content.speakers))}
            numbered={false}
            visits={false}
          />
        </div>
      ) : (
        <Spinner aria-label={t("loading")} />
      )}
    </Popup>
  )
}
