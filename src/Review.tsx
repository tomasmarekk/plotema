import { sceneStart, groupIndex, outlineTree } from "./outline"
import { useState, useEffect } from "react"
import { Button, Spinner } from "@heroui/react"
import { BookOpen, ArrowRight, ArrowLeft, RotateCcw, CheckCheck, Flag, TriangleAlert } from "lucide-react"
import { flagMap } from "./workflow"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { number, type Analysis, type Project, type Scene, type Summary } from "./model"
import { RevisionImpact } from "./RevisionImpact"
import { Popup } from "./ui"

type Props = { project: Project; close: () => void }
export function Checks({ project, go, close }: { go: (id: string) => void } & Props) {
  const t = useT()
  const [report, set] = useState<Analysis>(),
    [error, fail] = useState<unknown>()
  useEffect(() => {
    call<Analysis>("analyze", { project }).then(set).catch(fail)
  }, [project])
  return (
    <Popup title={t("checks")} close={close} wide>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {report ? (
        <>
          <div className="row spread">
            <span>
              {t("reachable")}{" "}
              <b>
                {report.reachable}/{project.scenes.length}
              </b>
            </span>
            <span>
              {t("endings")} <b>{report.endings}</b>
            </span>
            <span>
              <b>{report.words}</b> {t("words")}
            </span>
          </div>
          {report.issues.length === 0 && report.complete && (
            <div className="row">
              <CheckCheck />
              {t("clean")}
            </div>
          )}
          {report.issues.map((o, i) => (
            <Button key={i} variant="secondary" className="issue" onPress={() => go(o.sceneId)}>
              <TriangleAlert size={16} />
              <span>
                {project.scenes.find((s) => s.id === o.sceneId)?.title}
                <small>{t(o.code as Key) ?? o.message}</small>
              </span>
              <ArrowRight />
            </Button>
          ))}
        </>
      ) : (
        !error && <Spinner />
      )}
    </Popup>
  )
}

function changes(a: Project, b: Project) {
  const previous = new Map(a.scenes.map((s, i) => [s.id, { s, i }]))
  const rows: { key: Key; name: string }[] = []
  b.scenes.forEach((s, i) => {
    const from = previous.get(s.id)
    if (!from || i !== from.i || JSON.stringify(s) !== JSON.stringify(from.s))
      rows.push({ key: from ? "edited" : "added", name: s.title })
    previous.delete(s.id)
  })
  for (const { s } of previous.values()) rows.push({ key: "removed", name: s.title })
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
          {changes(preview, project).map((c, i) => (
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

type Frame = {
  trail: string[]
  blocked: { id: string; condition: string }[]
  sceneId: string
  flags: string[]
  available: string[]
}
export function Playback({
  project,
  start,
  close,
  read,
}: Props & { start: string; read: (trail: string[]) => void }) {
  const t = useT()
  const [path, setPath] = useState<string[]>([]),
    [frame, show] = useState<Frame>(),
    [error, fail] = useState<unknown>()
  const [origin, begin] = useState(start)
  const [debug, toggle] = useState(false),
    [initial, setInitial] = useState<string[]>([])
  const flags = Array.from(flagMap(project).keys())
  useEffect(() => {
    let cancelled = false
    show(undefined)
    fail(null)
    call<Frame>("play", { project, path, start: origin, initial })
      .then((f) => {
        if (!cancelled) show(f)
      })
      .catch((e) => {
        if (!cancelled) fail(e)
      })
    return () => {
      cancelled = true
    }
  }, [project, path, origin, initial])
  const scene = project.scenes.find((s) => s.id === frame?.sceneId)
  return (
    <div className="player">
      <div className="row player-tools">
        <Button size="sm" variant="ghost" onPress={close}>
          <ArrowLeft />
          {t("returnScript")}
        </Button>
        <span className="spacer" />
        <Button size="sm" variant="ghost" isDisabled={!frame} onPress={() => frame && read(frame.trail)}>
          <BookOpen />
          {t("read")}
        </Button>
        <Button size="sm" variant={debug ? "primary" : "ghost"} onPress={() => toggle(!debug)}>
          <Flag />
          {t("debug")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          isDisabled={!path.length}
          onPress={() => setPath(path.slice(0, -1))}
        >
          <ArrowLeft />
          {t("back")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            begin(sceneStart(project))
            setPath([])
          }}
        >
          <RotateCcw />
          {t("restart")}
        </Button>
      </div>
      <div className="play-shell">
        <div className="page-scroll" key={origin + "-" + path.length}>
          <div className="manuscript">
            {!!error && <p role="alert">{failure(t, error)}</p>}
            {frame && scene ? (
              <>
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
                  .filter((c) => frame.available.includes(c.id))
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
          <aside className="debug-pane">
            <h2>{t("initial")}</h2>
            <div className="row wrap">
              {flags.map((flag) => (
                <Button
                  size="sm"
                  key={flag}
                  variant={initial.includes(flag) ? "primary" : "secondary"}
                  aria-pressed={initial.includes(flag)}
                  onPress={() => {
                    setPath([])
                    setInitial(
                      initial.includes(flag) ? initial.filter((v) => v !== flag) : [...initial, flag],
                    )
                  }}
                >
                  {flag}
                </Button>
              ))}
              {!flags.length && <small>{t("none")}</small>}
            </div>
            {frame && scene && (
              <>
                <h2>{t("flags")}</h2>
                <code>{frame.flags.join(", ") || "—"}</code>
                <h2>{t("blockedChoices")}</h2>
                {!frame.blocked.length && <small>{t("none")}</small>}
                {frame.blocked.map((b) => (
                  <div key={b.id}>
                    <p>{scene.choices.find((c) => c.id === b.id)?.label || t("continue")}</p>
                    <small>
                      {t("condition")} <code>{b.condition}</code>
                    </small>
                  </div>
                ))}
                <h2>{t("trace")}</h2>
                {frame.trail.map((id, i) => (
                  <Button variant="ghost" key={i} size="sm" onPress={() => setPath(path.slice(0, i))}>
                    <span className="ordinal">{number(i)}</span>
                    {project.scenes.find((s) => s.id === id)?.title}
                  </Button>
                ))}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
