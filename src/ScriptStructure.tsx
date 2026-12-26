import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react"
import { call, download, type Failure } from "./api"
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
import { rangeLabel, ReadingExport } from "./ReadingExport"
import { Chapter } from "./ReadingChapter"
import { Icon, Popup } from "./ui"

const ScriptPlayback = lazy(() => import("./ScriptPlayback"))
const ScriptScreenplay = lazy(() => import("./ScriptScreenplay"))
const ScriptSubtitles = lazy(() => import("./ScriptSubtitles"))
const ScriptCast = lazy(() => import("./ScriptCast"))

type Props = {
  source: Project
  invalid: (e: unknown) => void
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
  close: (reload: boolean, scene?: string, block?: string) => void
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
        filterSource={props.source}
        onFilterError={props.invalid}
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
        <GroupReader
          project={project}
          group={reading}
          go={go}
          close={() => read(undefined)}
          denied={denied}
          saved={props.saved}
        />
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
            locate={(id, _, block) => close(true, id, block)}
          />
        )}
        {profile && (
          <ScriptCast
            denied={denied}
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
  saved,
  go,
  close,
  denied,
}: {
  project: Project
  group: GroupEntry
  saved: Props["saved"]
  go: (id: string) => void
  close: () => void
  denied: () => void
}) {
  const t = useT()
  const [index, select] = useState(0)
  const [format, preview] = useState<"pdf" | "subtitles">()
  const [busy, working] = useState(false)
  const [exportError, warn] = useState<unknown>()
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
  const { start, count } = group
  const end = start + count
  const label = group.path.join(" / ")
  async function save(kind: "fountain" | "fdx") {
    if (busy) return
    working(true)
    warn(undefined)
    try {
      const content = await call<string>("scriptReadingCopy", { id, revision, start, end, format: kind })
      await download(project.title.slice(0, 94) + " – " + rangeLabel(start, count), kind, content)
    } catch (reason) {
      if ((reason as Failure)?.code === "forbidden") denied()
      else warn(reason)
    } finally {
      working(false)
    }
  }
  if (format)
    return (
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        {format === "pdf" ? (
          <ScriptScreenplay
            id={id}
            revision={revision}
            mode="proof"
            current={sceneId}
            group={{ start, end, label }}
            denied={denied}
            saved={saved}
            jump={go}
            close={(stale) => (stale ? close() : preview(undefined))}
          />
        ) : (
          <ScriptSubtitles
            id={id}
            title={project.title}
            revision={revision}
            group={{
              from: project.scenes[start].id,
              to: project.scenes[end - 1].id,
              label: rangeLabel(start, count) + " · " + label,
            }}
            denied={denied}
            close={() => preview(undefined)}
          />
        )}
      </Suspense>
    )
  return (
    <Popup title={group.path.join(" / ")} close={busy ? undefined : close} wide>
      <div className="row wrap">
        <Icon label={t("previous")} disabled={!index} run={() => select(index - 1)}>
          <ChevronLeft />
        </Icon>
        <span aria-live="polite">{index + 1} / {group.count}</span>
        <Icon label={t("next")} disabled={index + 1 >= group.count} run={() => select(index + 1)}>
          <ChevronRight />
        </Icon>
        <span className="spacer" />
        <ReadingExport
          busy={busy}
          select={(kind) => (kind === "pdf" || kind === "subtitles" ? preview(kind) : void save(kind))}
        />
        <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => go(sceneId)}>
          <ArrowUpRight />
          {t("cbOpen")}
        </Button>
      </div>
      {!!exportError && <p role="alert">{failure(t, exportError)}</p>}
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
