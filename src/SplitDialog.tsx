import { Button } from "@heroui/react"
import { ArrowDown, ArrowRight, Clock3, Film, GitFork, ListChecks, Waypoints } from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { number, sceneLabel, splitScene, type Project, type Scene } from "./model"
import { validTitle } from "./outline"
import { numberIssue, reservedNumbers, suggestNumber, type SplitPreview } from "./sceneSplit"
import { formatClock } from "./timing"
import { Field, Popup } from "./ui"
import { Toggle } from "./CutFields"
import { Windowed } from "./Windowed"
import "./scene-split.css"

type Props = {
  project: Project
  scene: Scene
  after: string
  close: () => void
  flush: () => Promise<Project>
  applySplit: (base: Project, draft: Project) => Promise<Project>
}

function toggle(ids: Set<string>, id: string) {
  const next = new Set(ids)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

export function SceneSplit({ project, scene, after, close, flush, applySplit }: Props) {
  const t = useT()
  const [title, name] = useState("")
  const [production, assign] = useState(() => suggestNumber(project, scene))
  const [copyCast, cast] = useState(true)
  const [copyAssets, assets] = useState(true)
  const [beats, moveBeats] = useState(new Set<string>())
  const [freeShots, moveShots] = useState(new Set<string>())
  const [preview, show] = useState<{ base: Project; plan: SplitPreview }>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let cancelled = false
    async function read() {
      const base = await flush()
      if (cancelled) return
      const plan = await call<SplitPreview>("sceneSplitPreview", {
        id: base.id,
        revision: base.revision,
        sceneId: scene.id,
        after,
      })
      if (!cancelled) show({ base, plan })
    }
    read().catch((e) => {
      if (!cancelled) fail(e)
    })
    return () => {
      cancelled = true
    }
  }, [after, scene.id, flush, attempt])
  const index = project.scenes.indexOf(scene)
  const cut = useMemo(() => scene.blocks.findIndex((b) => b.id === after) + 1, [scene, after])
  const reserved = useMemo(() => reservedNumbers(project), [project])
  const issue = numberIssue(scene, production, reserved)
  const plan = preview?.plan
  const stale = preview && preview.base !== project
  const parts = useMemo(() => {
    const byId = new Map(project.scenes.map((s) => [s.id, s.title]))
    const outgoing = scene.choices.map((c) => ({
      id: c.id,
      label: c.label || t("continue"),
      target: byId.get(c.target),
    }))
    const marks = (project.storylines ?? []).flatMap((story) =>
      story.beats
        .filter((b) => b.sceneId === scene.id && !b.anchor)
        .map((b) => ({ id: b.id, title: b.title, story: story.title })),
    )
    const plans = new Map(plan?.shots.map((s) => [s.id, s]))
    const shots = (scene.shots ?? []).flatMap((shot, i) => {
      const item = plans.get(shot.id)
      return item
        ? [{ ...item, title: shot.title || t("seShot") + " " + number(i), total: shot.panels.length }]
        : []
    })
    const free = shots.filter((s) => s.free)
    const mixed = shots.filter((s) => !s.free && s.panels.length < s.total)
    const count = shots.reduce((n, s) => n + s.panels.length, 0)
    return { outgoing, marks, free, mixed, count }
  }, [scene, project, plan, t])
  const { outgoing, marks, free, mixed, count } = parts
  const impact = plan?.impact
  const stats: [Key, number][] = impact
    ? [
        ["dialogue", impact.dialogue],
        ["pgTranslations", impact.translations],
        ["recorded", impact.recorded],
        ["pgAudio", impact.audio],
        ["pgPanels", count],
        ["pgAnchors", impact.breakdown],
        ["pgFacts", impact.knowledge],
        ["baAnchored", impact.beats ?? 0],
        ["wctEvents", impact.worldEvents ?? 0],
      ]
    : []
  const visible = stats.filter(([, value]) => value > 0)
  const delta = plan ? plan.first.durationMs + plan.second.durationMs - plan.before.durationMs : 0
  const extras = !!(
    marks.length ||
    free.length ||
    mixed.length ||
    scene.castIds?.length ||
    scene.assetIds?.length ||
    plan?.tests.length
  )
  // Show the words adjacent to the cut, even in a long action paragraph.
  useLayoutEffect(() => {
    if (end.current) end.current.scrollTop = end.current.scrollHeight
  }, [after, extras])
  function part(second: boolean) {
    const line = scene.blocks[second ? cut : cut - 1]
    if (!line) return null
    const clock = second ? plan?.second : plan?.first
    const speaker = project.characters.find((c) => c.id === line.speaker)?.name
    const label = second ? (production ? "#" + production : number(index + 1)) : sceneLabel(scene, index)
    return (
      <article className={second ? "split-second" : ""}>
        <div className="split-line">
          <b>{label}</b>
          <strong>{second ? title.trim() || t("newScene") : scene.title}</strong>
          {clock && (
            <span title={clock.estimated ? t("tmEstimate") : t("timing")}>
              <Clock3 />
              {clock.estimated ? "≈ " : ""}
              {formatClock(clock.durationMs)}
            </span>
          )}
        </div>
        <small>
          {t("pgRange")} {second ? number(cut) : "01"}–{number(second ? scene.blocks.length - 1 : cut - 1)}
        </small>
        <div className="split-text" ref={second ? undefined : end}>
          {speaker && <b>{speaker} · </b>}
          {line.text.trim() || "—"}
        </div>
      </article>
    )
  }

  return (
    <Popup
      wide
      title={t("splitScene")}
      button={t("create")}
      close={close}
      disabled={!validTitle(title) || !!issue || !plan || !!stale}
      submit={async () => {
        if (!plan || stale) return
        const next = splitScene(project, scene.id, after, title, {
          number: production,
          shots: plan.shots,
          freeShots,
          beats,
          copyCast,
          copyAssets,
        })
        await applySplit(project, next)
        close()
      }}
    >
      <div className={"split-review" + (extras ? " split-extended" : "")}>
        <div className="split-inputs">
          <Field required focus label={t("title")} value={title} change={name} />
          <Field
            required={scene.omitted}
            label={t("spNumber")}
            value={production}
            change={assign}
            hint={t("spUnassigned")}
          />
        </div>
        {issue && <p role="alert">{t(issue)}</p>}
        {scene.omitted && <p className="split-notice">{t("splitOmitted")}</p>}
        {!!error && (
          <div>
            <p role="alert">{failure(t, error)}</p>
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => {
                fail(undefined)
                retry((n) => n + 1)
              }}
            >
              {t("retry")}
            </Button>
          </div>
        )}
        {stale && <p role="alert">{t("staleEdit")}</p>}
        {!plan && !error && <p role="status">{t("loading")}</p>}
        <div className="split-columns">
          <div>
            <div className="split-boundary">
              {part(false)}
              <div className="split-cut">
                <ArrowDown />
              </div>
              {part(true)}
            </div>
            <p>{t(scene.notes || scene.synopsis ? "splitJoin" : "splitHint")}</p>
            {!!delta && (
              <p className="split-notice">
                {t("splitTiming")} · {delta > 0 ? "+" : "−"}
                {formatClock(Math.abs(delta))}
              </p>
            )}
            {!!visible.length && (
              <section>
                <h4>{t("splitTail")}</h4>
                <dl>
                  {visible.map(([label, value]) => (
                    <div key={label}>
                      <dt>{t(label)}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
            <section>
              <h4>
                <GitFork />
                {outgoing.length ? t("choices") + " · " + outgoing.length : t("end")}
              </h4>
              <Windowed items={outgoing} label={t("choices")} size={5}>
                {(c) => (
                  <div className="split-route" key={c.id}>
                    <span>{c.label}</span>
                    <ArrowRight />
                    <strong>{c.target}</strong>
                  </div>
                )}
              </Windowed>
            </section>
          </div>
          {extras && (
            <div>
              {!!(marks.length || free.length) && (
                <section>
                  <h4>
                    <Waypoints />
                    {t("splitMove")}
                  </h4>
                  {!!marks.length && (
                    <small>
                      {t("cbBeats")} · {beats.size}/{marks.length}
                    </small>
                  )}
                  <Windowed items={marks} label={t("cbBeats")} size={6}>
                    {(m) => (
                      <Toggle
                        key={m.id}
                        checked={beats.has(m.id)}
                        label={m.story + " · " + m.title}
                        set={() => moveBeats(toggle(beats, m.id))}
                      />
                    )}
                  </Windowed>
                  {!!free.length && (
                    <small>
                      {t("splitFree")} · {freeShots.size}/{free.length}
                    </small>
                  )}
                  <Windowed items={free} label={t("splitFree")} size={5}>
                    {(s) => (
                      <Toggle
                        key={s.id}
                        checked={freeShots.has(s.id)}
                        label={s.title}
                        set={() => moveShots(toggle(freeShots, s.id))}
                      />
                    )}
                  </Windowed>
                </section>
              )}
              {!!(scene.castIds?.length || scene.assetIds?.length) && (
                <section>
                  <h4>{t("splitCarry")}</h4>
                  {!!scene.castIds?.length && (
                    <Toggle
                      label={t("sceneCast") + " · " + scene.castIds.length}
                      checked={copyCast}
                      set={cast}
                    />
                  )}
                  {!!scene.assetIds?.length && (
                    <Toggle
                      label={t("assets") + " · " + scene.assetIds.length}
                      checked={copyAssets}
                      set={assets}
                    />
                  )}
                </section>
              )}
              {!!mixed.length && (
                <section>
                  <h4>
                    <Film />
                    {t("splitShared")}
                  </h4>
                  <p>{t("splitSetup")}</p>
                  <Windowed items={mixed} label={t("splitShared")} size={5}>
                    {(s) => (
                      <div className="split-shot" key={s.id}>
                        {s.title}
                        <span>
                          {s.panels.length}/{s.total} · {t("sbPanels")}
                        </span>
                      </div>
                    )}
                  </Windowed>
                </section>
              )}
              {!!plan?.tests.length && (
                <section className="split-tests">
                  <h4>
                    <ListChecks />
                    {t("storyTests")} · {plan.tests.length}
                  </h4>
                  <p>{t("splitTests")}</p>
                  <Windowed items={plan.tests} label={t("storyTests")} size={5}>
                    {(name, i) => <strong key={i}>{name}</strong>}
                  </Windowed>
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </Popup>
  )
}
