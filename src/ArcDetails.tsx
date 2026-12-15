import { Button, Input } from "@heroui/react"
import {
  ChartSpline,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Pencil,
  Play,
  Plus,
  Search,
  TriangleAlert,
  X,
} from "lucide-react"
import { useMemo, useState, useLayoutEffect, useRef } from "react"
import { useT } from "./i18n"
import { fold } from "./navigation"
import { type ArcPoint, type CharacterArc, type Project, sceneLabel } from "./model"
import { type ArcSequence, type ArcVisit, level, sceneName } from "./characterArc"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import type { ArcDraft } from "./ArcEditor"

type Props = {
  project: Project
  arc: CharacterArc
  trace: ArcSequence
  current?: ArcVisit
  path: boolean
  choose: (i: number) => void
  edit: (draft: ArcDraft) => void
  point: (at: ArcVisit) => void
}
type Filter = "all" | "relTurns" | "caMismatch" | "caLoose"
export function ArcLedger({ project, arc, trace, current, path, choose, edit, point }: Props) {
  const t = useT()
  const [filter, show] = useState<Filter>("all")
  const [query, search] = useState("")
  const loose = filter === "caLoose"
  const { rows, changes, issues, outside } = trace
  const byId = useMemo(() => new Map(project.scenes.map((s, i) => [s.id, sceneName(s, i)])), [project.scenes])
  const captions: Record<Filter, number> = {
    all: rows.length,
    relTurns: changes.length,
    caMismatch: issues.length,
    caLoose: outside.length,
  }
  const q = fold(query.trim())
  const matches = (p: ArcPoint | undefined, scene: string) =>
    !q || fold([scene, p?.title, p?.motivation, p?.action, p?.outcome].join(" ")).includes(q)
  const list = useMemo(
    () =>
      rows.filter(
        (v) =>
          (filter !== "relTurns" || v.point) &&
          (filter !== "caMismatch" || v.mismatch) &&
          matches(v.point, sceneName(v.scene, v.index)),
      ),
    [rows, q, filter],
  )
  const offset = list.findIndex((v) => v === current)
  const drafts = outside.filter((p) => matches(p, byId.get(p.sceneId ?? "") ?? t("relUnplaced")))
  const viewport = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = viewport.current
    const selected = box?.querySelector<HTMLElement>(".ca-row[aria-current]")
    if (!box || !selected) return
    const reveal = () => {
      const view = box.getBoundingClientRect()
      const row = selected.getBoundingClientRect()
      if (row.top < view.top) box.scrollTop += row.top - view.top
      else if (row.bottom > view.bottom) box.scrollTop += row.bottom - view.bottom
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(box)
    return () => observer.disconnect()
  }, [offset, filter, q, current?.step])
  return (
    <section className="ca-ledger">
      <header className="row">
        <div className="row ca-tabs">
          {(["all", "relTurns", "caMismatch", "caLoose"] as const).map((f) => (
            <Button key={f} variant="ghost" size="sm" aria-pressed={filter === f} onPress={() => show(f)}>
              {t(f)}
              <small>{captions[f]}</small>
            </Button>
          ))}
        </div>
        <span className="spacer" />
        <div className="cast-search search row">
          <Search size={14} />
          <Input
            placeholder={t("filterScenes")}
            aria-label={t("filterScenes")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <Icon label={t("clear")} run={() => search("")}>
              <X />
            </Icon>
          )}
        </div>
      </header>
      <div ref={viewport} className="ca-list" key={filter + "/" + q}>
        {loose ? (
          <>
            <Button
              size="sm"
              variant="tertiary"
              className="ca-unplaced"
              onPress={() => edit({ kind: "point", arc, before: arc.initial })}
            >
              <Plus />
              {t("relAddTurn")} · {t("relUnplaced")}
            </Button>
            <Windowed label={t("caLoose")} size={35} items={drafts}>
              {(p) => (
                <Button
                  variant="ghost"
                  className="ca-row"
                  key={p.id}
                  onPress={() =>
                    edit({ kind: "point", arc, point: p, before: arc.initial, sceneId: p.sceneId })
                  }
                >
                  <Pencil size={14} />
                  <span className="ellipsis">{byId.get(p.sceneId ?? "") ?? t("relUnplaced")}</span>
                  <strong className="ellipsis">{p.title}</strong>
                  <span>{level(p.value)}</span>
                </Button>
              )}
            </Windowed>
          </>
        ) : (
          <>
            <Windowed
              label={t("scenes")}
              items={list}
              size={35}
              cursor={{ index: Math.max(0, offset), select: (v) => choose(v.step) }}
            >
              {(v) => {
                const name = sceneName(v.scene, v.index)
                return (
                  <Button
                    key={v.step}
                    variant="ghost"
                    className="ca-row"
                    aria-label={[path ? v.step + 1 : null, name, v.point?.title ?? t("caCarry")]
                      .filter(Boolean)
                      .join(" · ")}
                    aria-current={current === v || undefined}
                    onPress={() => choose(v.step)}
                    onDoubleClick={() => point(v)}
                  >
                    <small className="ellipsis">{path ? v.step + 1 : sceneLabel(v.scene, v.index)}</small>
                    <span className="ellipsis">{v.scene.title}</span>
                    <strong className="ellipsis">{v.point?.title ?? <small>{t("caCarry")}</small>}</strong>
                    <span className="row">
                      {v.mismatch && <TriangleAlert className="ca-warn" size={14} />}
                      <small>{level(v.before)}</small>
                      <ArrowRight size={12} />
                      <b>{level(v.after)}</b>
                    </span>
                  </Button>
                )
              }}
            </Windowed>
          </>
        )}
        {!(loose ? drafts : list).length && <p className="ca-muted">{t("cpNoVisits")}</p>}
      </div>
    </section>
  )
}

export function ArcDetail({
  project,
  arc,
  trace,
  current: v,
  path,
  choose,
  point,
  go,
  replay,
  compare,
  chart,
}: Props & {
  chart: () => void
  go: (id: string) => void
  replay?: () => void
  compare: () => void
}) {
  const t = useT()
  const story = project.storylines?.find((s) => s.id === arc.storylineId)
  if (!v)
    return (
      <aside className="ca-detail">
        <p>{t("cpNoVisits")}</p>
      </aside>
    )
  const p = v.point
  const beats = story?.beats.filter((b) => b.sceneId === v.scene.id)
  return (
    <aside className="ca-detail">
      <div className="row ca-scenes">
        <small>
          {path ? t("qaStep") + " " + (v.step + 1) + " · " : ""}
          {t("scene")} {sceneLabel(v.scene, v.index)}
          {v.scene.omitted && " · " + t("spOmitted")}
        </small>
        <span className="spacer" />
        <Icon className="ca-jump" label={t("caChart")} run={chart}>
          <ChartSpline />
        </Icon>
        <Icon label={t("previous")} run={() => choose(v.step - 1)} disabled={!v.step}>
          <ChevronLeft />
        </Icon>
        <Icon label={t("next")} run={() => choose(v.step + 1)} disabled={v.step + 1 === trace.rows.length}>
          <ChevronRight />
        </Icon>
      </div>
      <div className="ca-copy" key={arc.id + "/" + v.step}>
        <h3>{v.scene.title}</h3>
        {v.scene.synopsis && <p className="ca-muted">{v.scene.synopsis}</p>}
        <div className="row ca-actions">
          <Button size="sm" variant="secondary" onPress={() => go(v.scene.id)}>
            {t("objBack")}
            <ArrowUpRight />
          </Button>
          {replay && (
            <Icon label={t("ctLaunch")} run={replay}>
              <Play />
            </Icon>
          )}
        </div>
        <div className="ca-levels">
          <div>
            <small>{t("caArrival")}</small>
            <strong>{level(v.before)}</strong>
          </div>
          <ArrowRight size={16} />
          <div>
            <small>{t("caAfter")}</small>
            <strong>{level(v.after)}</strong>
          </div>
        </div>
        {p?.expected !== undefined && (
          <span className={"row ca-expect" + (v.mismatch ? " ca-warn" : "")}>
            {v.mismatch ? <TriangleAlert size={14} /> : <Check size={14} />}
            {t("caExpected")} {level(p.expected)}
            {v.mismatch && " · " + t("caMismatch")}
          </span>
        )}
        <div className="ca-last">
          {v.source ? (
            <>
              <small>{t("caVia")}</small>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  for (let i = v.step - 1; i >= 0; i--)
                    if (trace.rows[i].point === v.source) {
                      choose(i)
                      break
                    }
                }}
              >
                <span className="ellipsis">{v.source.title}</span>
                <ChevronLeft />
              </Button>
            </>
          ) : (
            <small>
              {t("relInitial")} · {level(arc.initial)}
            </small>
          )}
        </div>
        <Button fullWidth size="sm" variant="tertiary" className="ca-compare" onPress={compare}>
          <GitBranch />
          {t("relCompare")}
        </Button>
        <div className="row spread ca-turn">
          <h4>{t("relTurn")}</h4>
          {p && (
            <Icon label={t("relEditTurn")} run={() => point(v)}>
              <Pencil />
            </Icon>
          )}
        </div>
        {p ? (
          <>
            <strong>{p.title}</strong>
            {(
              [
                ["caWhy", p.motivation],
                ["caDoes", p.action],
                ["caResult", p.outcome],
              ] as const
            ).map(
              ([label, text]) =>
                text && (
                  <section key={label}>
                    <small>{t(label)}</small>
                    <p dir="auto">{text}</p>
                  </section>
                ),
            )}
          </>
        ) : (
          <>
            <p className="ca-muted">{t("caMissing")}</p>
            <Button size="sm" variant="secondary" onPress={() => point(v)}>
              <Plus />
              {t("relAddTurn")}
            </Button>
          </>
        )}
        {!!beats?.length && (
          <section>
            <small>
              {t("arcBeats")} · {story?.title}
            </small>
            <Windowed items={beats} size={8} label={t("arcBeats")}>
              {(b) => (
                <p key={b.id}>
                  <strong>{b.title}</strong> {b.description}
                </p>
              )}
            </Windowed>
          </section>
        )}
      </div>
    </aside>
  )
}
