import { Button, Checkbox, Label, Spinner } from "@heroui/react"
import { ArrowRight, GitMerge, Languages, ListChecks, Waypoints } from "lucide-react"
import { useContext, useEffect, useMemo, useState } from "react"
import { call } from "./api"
import { CardSelect } from "./CardForms"
import { failure, Messages, useT } from "./i18n"
import { sceneLabel, type Choice, type Project, type Scene } from "./model"
import { fold } from "./navigation"
import { validTitle, sceneLimit } from "./outline"
import { insertionImpact, insertionPaths, type ApplyInsert, type InsertPreview } from "./sceneInsert"
import { reservedNumbers, numberIssue, suggestNumber } from "./sceneSplit"
import { Field, Picker, Popup } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./scene-insert.css"

type Props = {
  project: Project
  scene: Scene
  choice: Choice
  flush: () => Promise<Project>
  apply: ApplyInsert
  close: () => void
  open: (s: Scene) => void
}

function OtherPaths({
  paths,
  selected,
  change,
}: {
  paths: ReturnType<typeof insertionPaths>
  selected: Set<string>
  change: (ids: Set<string>) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [pickedOnly, restrict] = useState(false)
  const { others, primary } = paths
  const rows = useMemo(() => {
    const q = fold(query)
    return others.filter((r) => (!pickedOnly || selected.has(r.id)) && (!q || r.search.includes(q)))
  }, [others, query, pickedOnly, selected])
  if (!primary || !others.length) return <p>{t("ipOnly")}</p>
  const all = rows.length > 0 && rows.every((r) => selected.has(r.id))
  function toggle(ids: string[], on: boolean) {
    const s = new Set(selected)
    for (const id of ids)
      if (on) s.add(id)
      else s.delete(id)
    change(s)
  }
  return (
    <section className="ip-incoming">
      <h3>
        <GitMerge />
        {t("ipIncoming")}
      </h3>
      {others.length > 4 && (
        <div
          className="ip-filter"
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault()
          }}
        >
          <WorldSearch label={t("ipSearch")} value={query} update={search} />
          <Button
            size="sm"
            type="button"
            variant="tertiary"
            isDisabled={!rows.length}
            onPress={() =>
              toggle(
                rows.map((r) => r.id),
                !all,
              )
            }
          >
            {t(all ? "ipClear" : "ipSelect")}
          </Button>
        </div>
      )}
      {others.length > 4 && (
        <div className="ip-toggle">
          <Checkbox slot={null} isSelected={pickedOnly} onChange={restrict}>
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              <Label>
                {t("ipSelected")} · {selected.size - 1}
              </Label>
            </Checkbox.Content>
          </Checkbox>
        </div>
      )}
      {!rows.length ? (
        <p>{t("noResults")}</p>
      ) : (
        <div className="ip-list">
          <Windowed key={String(pickedOnly) + query} items={rows} size={5} label={t("cbJoin")}>
            {(r) => (
              <Checkbox
                key={r.id}
                slot={null}
                className="ip-option"
                aria-label={r.origin + " · " + r.option + " · " + r.label}
                isSelected={selected.has(r.id)}
                onChange={(v) => toggle([r.id], v)}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label>
                    <small dir="auto">{r.origin}</small>
                    <strong dir="auto">
                      {r.option}. {r.label}
                    </strong>
                    {r.rules && <small>{r.rules}</small>}
                    {!!r.locales.length && (
                      <small>
                        <Languages />
                        {r.locales.join(", ")}
                      </small>
                    )}
                  </Label>
                </Checkbox.Content>
              </Checkbox>
            )}
          </Windowed>
        </div>
      )}
      <div className="ip-summary">
        <span>
          {t("takeSelected")} · {selected.size} / {others.length + 1}
        </span>
        {selected.size > 1 && (
          <Button
            size="sm"
            type="button"
            variant="ghost"
            onPress={() => {
              change(new Set([primary.id]))
              restrict(false)
            }}
          >
            {t("ipReset")}
          </Button>
        )}
      </div>
    </section>
  )
}

export default function InsertScene({ project, scene, choice, flush, apply, close, open }: Props) {
  const t = useT()
  const [preview, show] = useState<{ base: Project; plan: InsertPreview }>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [title, name] = useState("")
  const [heading, head] = useState("")
  const [speaker, cast] = useState("")
  const [text, write] = useState("")
  const [beat, link] = useState("")
  const [before, place] = useState(false)
  const [number, assign] = useState<string>()
  const [selected, select] = useState(() => new Set([choice.id]))
  const limit = project.scenes.length >= sceneLimit
  useEffect(() => {
    if (limit) return
    let cancelled = false
    async function read() {
      const base = await flush()
      if (cancelled) return
      const plan = await call<InsertPreview>("sceneInsertPreview", {
        id: base.id,
        revision: base.revision,
        choiceId: choice.id,
        targetId: choice.target,
      })
      if (!cancelled) show({ base, plan })
    }
    read().catch((e) => {
      if (!cancelled) fail(e)
    })
    return () => {
      cancelled = true
    }
  }, [choice.id, choice.target, flush, attempt, limit])
  const { ui } = useContext(Messages)
  const paths = useMemo(() => insertionPaths(project, choice, (key) => ui[key]), [project, choice, ui])
  const { tests, translations } = useMemo(
    () => insertionImpact(paths, selected, preview?.plan),
    [paths, selected, preview],
  )
  const targetIndex = project.scenes.findIndex((s) => s.id === choice.target)
  const target = project.scenes[targetIndex]
  const reserved = useMemo(() => reservedNumbers(project), [project])
  const production = useMemo(
    () => number ?? suggestNumber(project, before && target ? target : scene, before),
    [number, project, before, target, scene],
  )
  const issue = production && numberIssue(scene, production, reserved)
  const characters = useMemo(
    () => project.characters.map((c) => ({ id: c.id, name: c.name })),
    [project.characters],
  )
  const beats = useMemo(
    () =>
      project.storylines?.flatMap((s) =>
        s.beats.flatMap((b) =>
          b.sceneId ? [] : [{ id: b.id, title: b.title, name: s.title + " · " + b.title }],
        ),
      ) ?? [],
    [project.storylines],
  )
  const source = paths.primary
  const stale = !source || !target || !!(preview && project !== preview.base)
  const tooLong = useMemo(() => new TextEncoder().encode(text).length > 65536, [text])
  const valid = validTitle(title) && !issue && !!preview && !stale && !limit && !tooLong
  const destination = target ? sceneLabel(target, targetIndex) + " · " + target.title : ""
  return (
    <Popup
      wide
      title={t("ipTitle")}
      close={close}
      button={t("ipAction")}
      disabled={!valid}
      submit={async () => {
        if (!preview || !valid) return
        const saved = await apply(project.revision, {
          choiceId: choice.id,
          targetId: choice.target,
          insert: {
            stamp: preview.plan.stamp,
            choices: [...selected],
            title,
            heading,
            text,
            speaker: speaker || undefined,
            productionNumber: production || undefined,
            beatId: beat || undefined,
            beforeTarget: before,
          },
        }).catch((e) => {
          if (e?.code !== "conflict") throw e
          show(undefined)
          fail({ code: "qsStale" })
          return undefined
        })
        if (!saved) return
        const added = saved.scenes
          .find((s) => s.id === scene.id)
          ?.choices.find((c) => c.id === choice.id)?.target
        const created = saved.scenes.find((s) => s.id === added)
        if (created) open(created)
        else close()
      }}
    >
      <div className="ip-desk">
        {source && target && (
          <div className="ip-route">
            <div>
              <small dir="auto">
                {source.origin}
                {selected.size > 1 && <b className="ip-extra">+{selected.size - 1}</b>}
              </small>
              <strong dir="auto">
                {source.option}. {source.label}
              </strong>
              {source.rules && <small>{source.rules}</small>}
            </div>
            <ArrowRight />
            <div className="ip-new">
              <small>
                <Waypoints />
                {t("newScene")}
                {production && " · #" + production}
              </small>
              <strong dir="auto">{title.trim() || "…"}</strong>
            </div>
            <ArrowRight />
            <div>
              <small>{t("continue")}</small>
              <strong dir="auto">{destination}</strong>
            </div>
          </div>
        )}
        {limit || stale ? (
          <p role="alert">{t(limit ? "sceneLimitReached" : "staleEdit")}</p>
        ) : (
          <div className="ip-columns">
            <section className="ip-form">
              {!!beats.length && (
                <CardSelect
                  label={t("ipBeat")}
                  value={beat}
                  rows={beats}
                  empty={t("ipNone")}
                  choose={(id) => {
                    if (!title.trim() || title === beats.find((b) => b.id === beat)?.title)
                      name(beats.find((b) => b.id === id)?.title ?? "")
                    link(id)
                  }}
                />
              )}
              <div className="ip-title">
                <Field focus required label={t("title")} value={title} change={name} />
                <Field label={t("spNumber")} value={production} change={assign} hint={t("spUnassigned")} />
              </div>
              {!!issue && <p role="alert">{t(issue)}</p>}
              <Field label={t("heading")} value={heading} change={head} />
              <Picker
                label={t("ipPosition")}
                value={before ? "before" : "after"}
                change={(key) => place(key === "before")}
                options={{
                  after: t("spAfter") + " · " + source.origin,
                  before: t("spBefore") + " · " + destination,
                }}
              />
              {!!characters.length && (
                <CardSelect
                  label={t("speakerLabel")}
                  value={speaker}
                  rows={characters}
                  empty={t("action")}
                  choose={cast}
                />
              )}
              <Field
                label={t("ipOpening")}
                value={text}
                change={write}
                multi
                hint={t(speaker ? "dialogue" : "action")}
              />
              {tooLong && <p role="alert">{t("takeTooLong")}</p>}
            </section>
            <div className="ip-check">
              <OtherPaths paths={paths} selected={selected} change={select} />
              <section className="ip-impact">
                <h3>
                  <ListChecks />
                  {t("ipImpact")}
                </h3>
                <p>{t("ipRules")}</p>
                {!!translations && (
                  <div className="ip-review">
                    <Languages />
                    {t("ipLocales")} · {translations}
                  </div>
                )}
                {!!error ? (
                  <div>
                    <p role="alert">{failure(t, error)}</p>
                    <Button
                      size="sm"
                      type="button"
                      variant="tertiary"
                      onPress={() => {
                        fail(undefined)
                        retry((n) => n + 1)
                      }}
                    >
                      {t("rtRecheck")}
                    </Button>
                  </div>
                ) : !preview ? (
                  <Spinner size="sm" aria-label={t("loading")} />
                ) : (
                  <>
                    <strong>
                      {t("storyTests")} · {tests.length}
                    </strong>
                    {!!tests.length && (
                      <>
                        <Windowed items={tests} size={4} label={t("storyTests")}>
                          {(row) => (
                            <div key={row.id} className="ip-test">
                              <span dir="auto">{row.name}</span>
                              <small>
                                {t("cpVisited")} · {row.visits}
                              </small>
                            </div>
                          )}
                        </Windowed>
                        <p>{t("ipTests")}</p>
                      </>
                    )}
                  </>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </Popup>
  )
}
