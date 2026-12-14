import { IssueReport, type CheckActions } from "./IssueReport"
import type { Reproduction } from "./issueRoutes"
import { sceneStart, groupIndex, outlineTree } from "./outline"
import { useState, useEffect, useMemo } from "react"
import { Button, Spinner } from "@heroui/react"
import { BookOpen, ArrowRight, ArrowLeft, RotateCcw, Flag, TriangleAlert } from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key, type Translate } from "./i18n"
import { number, type Analysis, type Project, type Scene, type Summary, type Variable } from "./model"
import { RevisionImpact } from "./RevisionImpact"
import { Popup } from "./ui"
import { PlayState, type Frame } from "./PlayState"
import { types, valueLabel, variableIndex } from "./stateModel"
import { worldHistory } from "./worldHistory"
import "./play-state.css"

type Props = { project: Project; close: () => void }
export function Checks({ project, close, ...actions }: CheckActions & Props) {
  const t = useT()
  const [report, set] = useState<Analysis>(),
    [error, fail] = useState<unknown>()
  useEffect(() => {
    call<Analysis>("analyze", { project }).then(set).catch(fail)
  }, [project])
  return (
    <Popup title={t("checks")} close={close} wide>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {report ? <IssueReport project={project} report={report} {...actions} /> : !error && <Spinner />}
    </Popup>
  )
}

function changes(a: Project, b: Project, t: Translate) {
  const previous = new Map(a.scenes.map((s, i) => [s.id, { s, i }]))
  const rows: { key: Key; name: string }[] = []
  b.scenes.forEach((s, i) => {
    const from = previous.get(s.id)
    if (!from || i !== from.i || JSON.stringify(s) !== JSON.stringify(from.s))
      rows.push({ key: from ? "edited" : "added", name: s.title })
    previous.delete(s.id)
  })
  for (const { s } of previous.values()) rows.push({ key: "removed", name: s.title })
  const variables = variableIndex(a.variables)
  const domain = (v: Variable) =>
    v.kind === "number"
      ? v.min + "…" + v.max
      : v.kind === "enum"
        ? v.options?.join(" / ")
        : t("offValue") + " / " + t("onValue")
  for (const v of b.variables ?? []) {
    const old = variables.get(v.id)
    variables.delete(v.id)
    const changedDomain =
      old &&
      (old.kind !== v.kind ||
        old.min !== v.min ||
        old.max !== v.max ||
        JSON.stringify(old.options) !== JSON.stringify(v.options))
    if (
      old &&
      !changedDomain &&
      old.name === v.name &&
      old.description === v.description &&
      old.initial === v.initial
    )
      continue
    const name = old && old.name !== v.name ? old.name + " → " + v.name : v.name
    const fields = [t("ruleVariable") + " · " + name]
    if (!old || old.kind !== v.kind) fields.push(t(types[v.kind]))
    const value = valueLabel(v, v.initial, t)
    const before = old && valueLabel(old, old.initial, t)
    if (before !== value) fields.push(t("initialValue") + " " + (old ? before + " → " : "") + value)
    if (old && changedDomain) fields.push(t("varDomain") + " " + domain(old) + " → " + domain(v))
    if (old && v.description !== old.description) fields.push(t("description"))
    rows.push({ key: old ? "edited" : "added", name: fields.join(" · ") })
  }
  for (const v of variables.values()) rows.push({ key: "removed", name: t("ruleVariable") + " · " + v.name })
  rows.push(...worldHistory(a, b, t))
  for (const key of ["storylines", "locations", "assets", "relationships"] as const) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key]))
      rows.push({
        key: key === "relationships" ? "castRelationships" : key,
        name: String(b[key]?.length ?? 0),
      })
  }
  if (sceneStart(a) !== sceneStart(b))
    rows.push({ key: "start", name: b.scenes.find((s) => s.id === sceneStart(b))!.title })
  if (JSON.stringify(a.outline) !== JSON.stringify(b.outline)) {
    const before = new Map(groupIndex(outlineTree(a)).map((e) => [e.group.id, e]))
    for (const entry of groupIndex(outlineTree(b))) {
      const old = before.get(entry.group.id)
      if (
        !old ||
        old.start !== entry.start ||
        old.count !== entry.count ||
        old.parent !== entry.parent ||
        old.group.title !== entry.group.title ||
        old.group.kind !== entry.group.kind ||
        old.group.summary !== entry.group.summary
      )
        rows.push({ key: entry.group.kind, name: entry.path.join(" / ") })
      before.delete(entry.group.id)
    }
    for (const old of before.values()) rows.push({ key: "removed", name: old.path.join(" / ") })
  }
  if (a.title !== b.title) rows.push({ key: "projectName", name: b.title })
  if (JSON.stringify(a.characters) !== JSON.stringify(b.characters))
    rows.push({ key: "characters", name: b.characters.map((c) => c.name).join(", ") })
  return rows
}

export function History({ project, close, open }: Props & { open: (p: Project) => void }) {
  const t = useT()
  const [rows, set] = useState<Summary[]>(),
    [error, fail] = useState<unknown>(),
    [preview, show] = useState<Project>()
  const { id, revision } = project
  useEffect(() => {
    call<Summary[]>("history", { id }).then(set).catch(fail)
  }, [id])
  if (preview)
    return (
      <Popup
        title={t("revision") + " " + preview.revision}
        close={() => show(undefined)}
        button={t("restore")}
        submit={async () => {
          open(await call<Project>("restore", { id, revision, fromRevision: preview.revision }))
        }}
        wide
      >
        <p>{t("restoreHint")}</p>
        <b>
          {t("changes")} · {preview.revision} → {revision}
        </b>
        <div>
          {changes(preview, project, t).map((c, i) => (
            <p key={i}>
              <small>{t(c.key)}</small> {c.name}
            </p>
          ))}
        </div>
        <RevisionImpact before={preview} after={project} />
        {preview.scenes.map((s, i) => (
          <div key={s.id}>
            <strong>
              {number(i)} {s.title}
            </strong>
            <p>
              {s.blocks
                .map((b) => b.text)
                .join(" ")
                .slice(0, 200)}
            </p>
          </div>
        ))}
      </Popup>
    )
  return (
    <Popup title={t("history")} close={close} wide>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {!error && !rows && <Spinner />}
      {rows?.map((r) => (
        <Button
          variant="secondary"
          key={r.revision}
          isDisabled={r.revision === revision}
          className="spread"
          onPress={() => void call<Project>("get", { id, revision: r.revision }).then(show).catch(fail)}
        >
          <b>#{r.revision}</b>
          {new Date(r.updatedAt).toLocaleString()}
          <span>{t(r.revision === revision ? "currentVersion" : "compare")}</span>
        </Button>
      ))}
    </Popup>
  )
}

export function Reading({ scene, project }: { scene: Scene; project: Project }) {
  return (
    <article className="screenplay reading">
      <strong>{scene.heading}</strong>
      {scene.blocks.map((b) => (
        <div key={b.id} className={"paragraph " + b.kind}>
          {b.kind === "dialogue" && b.speaker && (
            <b>{project.characters.find((c) => c.id === b.speaker)?.name}</b>
          )}
          <p>{b.text}</p>
        </div>
      ))}
    </article>
  )
}

export function Playback({
  project,
  start,
  close,
  read,
  example,
  go,
}: Props & {
  start: string
  read: (trail: string[]) => void
  example?: Reproduction
  go: (scene: string) => void
}) {
  const t = useT()
  const [path, setPath] = useState<string[]>(example?.path ?? []),
    [frame, show] = useState<Frame>(),
    [error, fail] = useState<unknown>()
  const [origin, begin] = useState(start)
  const [debug, toggle] = useState(!!example),
    [initial, setInitial] = useState<string[]>([])
  const [initialValues, setValues] = useState<Record<string, number>>({})
  useEffect(() => {
    let cancelled = false
    show(undefined)
    fail(null)
    call<Frame>("play", {
      project,
      path,
      start: origin,
      initial,
      ...(Object.keys(initialValues).length ? { initialValues } : {}),
    })
      .then((f) => {
        if (!cancelled) show(f)
      })
      .catch((e) => {
        if (!cancelled) fail(e)
      })
    return () => {
      cancelled = true
    }
  }, [project, path, origin, initial, initialValues])
  const scene = project.scenes.find((s) => s.id === frame?.sceneId)
  const atIssue =
    example &&
    scene?.id === example.issue.sceneId &&
    initial.length === 0 &&
    Object.keys(initialValues).length === 0 &&
    path.length === example.path.length &&
    path.every((id, i) => id === example.path[i])
  const available = useMemo(() => new Set(frame?.available), [frame])
  return (
    <div className="player">
      <div className="row player-tools">
        <Button size="sm" variant="ghost" aria-label={t("returnScript")} onPress={close}>
          <ArrowLeft />
          <span>{t("returnScript")}</span>
        </Button>
        <span className="spacer" />
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("read")}
          isDisabled={!frame}
          onPress={() => frame && read(frame.trail)}
        >
          <BookOpen />
          <span>{t("read")}</span>
        </Button>
        <Button
          size="sm"
          variant={debug ? "primary" : "ghost"}
          aria-label={t("debug")}
          aria-pressed={debug}
          onPress={() => toggle(!debug)}
        >
          <Flag />
          <span>{t("debug")}</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t("back")}
          isDisabled={!path.length}
          onPress={() => setPath(path.slice(0, -1))}
        >
          <ArrowLeft />
          <span>{t("back")}</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={t("restart")}
          onPress={() => {
            begin(sceneStart(project))
            setPath([])
          }}
        >
          <RotateCcw />
          <span>{t("restart")}</span>
        </Button>
      </div>
      <div className="play-shell">
        <div className="page-scroll" key={origin + "-" + path.length}>
          <div className="manuscript">
            {!!error && <p role="alert">{failure(t, error)}</p>}
            {frame && scene ? (
              <>
                {example && (
                  <div className="row check-context">
                    {atIssue && <TriangleAlert size={16} />}
                    <span>
                      {atIssue
                        ? (t(example.issue.code as Key) ?? example.issue.message)
                        : t("checks") +
                          " · " +
                          project.scenes.find((s) => s.id === example.issue.sceneId)?.title}
                    </span>
                    {atIssue ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onPress={() => {
                          close()
                          go(scene.id)
                        }}
                      >
                        {t("issueScene")}
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onPress={() => {
                          begin(start)
                          setPath(example.path)
                          setInitial([])
                          setValues({})
                          toggle(true)
                        }}
                      >
                        <RotateCcw />
                        {t("returnToIssue")}
                      </Button>
                    )}
                  </div>
                )}
                <div className="row scene-no">
                  {t("scene")} {number(project.scenes.indexOf(scene))}
                  {frame.flags.length > 0 && (
                    <>
                      <Flag size={14} />
                      {frame.flags.join(", ")}
                    </>
                  )}
                </div>
                <h1>{scene.title}</h1>
                <Reading project={project} scene={scene} />
                {scene.choices
                  .filter((c) => available.has(c.id))
                  .map((c) => (
                    <Button
                      className="player-choice spread"
                      key={c.id}
                      variant="secondary"
                      onPress={() => setPath([...path, c.id])}
                    >
                      {c.label || t("continue")}
                      <ArrowRight />
                    </Button>
                  ))}
                {!frame.available.length && (
                  <p className="end">{t(scene.choices.length ? "noRoute" : "end")}</p>
                )}
              </>
            ) : (
              !error && <Spinner />
            )}
          </div>
        </div>
        {debug && (
          <PlayState
            project={project}
            frame={frame}
            scene={scene}
            initial={initial}
            initialValues={initialValues}
            path={path}
            highlight={atIssue ? example?.issue.choiceIds : undefined}
            rewind={(step) => setPath(path.slice(0, step))}
            flags={(next) => {
              setPath([])
              setInitial(next)
            }}
            apply={(next) => {
              setPath([])
              setValues(next)
            }}
          />
        )}
      </div>
    </div>
  )
}
