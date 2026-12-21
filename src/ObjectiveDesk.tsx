import { useVisibleRecord } from "./useNavigation"
import { useMemo, useState } from "react"
import { Button } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  Copy,
  FileDown,
  FileText,
  GitBranch,
  Languages,
  Layers3,
  LockKeyhole,
  MapPin,
  Pencil,
  Play,
  Plus,
  Target,
  TriangleAlert,
  UserRound,
  X,
  CircleCheck,
  CircleDashed,
  CircleX,
} from "lucide-react"
import { call, download } from "./api"
import { useT, type Key } from "./i18n"
import type { Project, Choice, Objective, ObjectiveStage } from "./model"
import type { TestPlay } from "./storyTests"
import { Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch, useWorldRecords } from "./WorldLinks"
import { ObjectiveEditor, type ObjectiveEdit } from "./ObjectiveEditor"
import { ObjectiveTranslations } from "./ObjectiveTranslations"
import {
  copyObjective,
  describes,
  moveStage,
  objectiveCsv,
  objectiveIndex,
  objectiveMatches,
  objectiveName,
  outcomeKeys,
  stageIssues,
  stagePosition,
  triggerInfo,
  type ObjectiveFocus,
  type ObjectiveIndex,
  type ObjectiveLink,
} from "./objectiveModel"
import "./objectives.css"

type Props = {
  focus: ObjectiveFocus
  select: (next: ObjectiveFocus) => void
  editChoice: (sceneId: string, choice: Choice) => void
  launch: (test: TestPlay) => void
  run: (task: () => Promise<void>) => void
  flush: () => Promise<Project>
}
const filters = ["all", "objPublic", "objPrivate", "objIssue"] as const
const stages = ["objAllStages", "objFirst", "objTerminal", "objOnlyChoice", "objIssue"] as const
const symbols = { active: CircleDashed, completed: CircleCheck, failed: CircleX }

function Outcome({ stage }: { stage: ObjectiveStage }) {
  const t = useT(),
    Symbol = symbols[stage.outcome]
  return (
    <span className="obj-outcome" data-state={stage.outcome}>
      <Symbol size={14} />
      {t(outcomeKeys[stage.outcome])}
    </span>
  )
}
function Warning({ label }: { label: Key }) {
  const t = useT()
  return (
    <div className="obj-warn">
      <TriangleAlert size={14} />
      {t(label)}
    </div>
  )
}
function planIssues(index: ObjectiveIndex, o: Objective) {
  const issues = stageIssues(index, o)
  const ends = o.stages.some((s) => s.outcome !== "active")
  return { issues, ends, total: issues.size + Number(!ends) }
}
export function ObjectiveDesk({ focus, select, editChoice, launch, flush, run }: Props) {
  const t = useT(),
    { project, change, open } = useWorldRecords()
  const [query, search] = useState(""),
    [filter, filterBy] = useState<Key>("all"),
    [subset, limit] = useState<Key>("objAllStages")
  const [panel, switchPanel] = useState<"list" | "plan" | "details">(focus.id || focus.link ? "plan" : "list")
  const [edit, modal] = useState<ObjectiveEdit>()
  const [suggestion, report] = useState<{ project: Project; id: string; reason: Key }>()
  const [seed, from] = useState(focus.link?.kind === "scene" ? focus.link.id : undefined)
  const index = useMemo(() => objectiveIndex(project), [project])
  const link = focus.link && objectiveName(index, focus.link) ? focus.link : undefined
  const all = useMemo(
    () => (project.objectives ?? []).map((o) => ({ o, ...planIssues(index, o) })),
    [project.objectives, index],
  )
  const size = all.reduce((n, x) => n + x.o.stages.length, 0)
  const rows = useMemo(
    () =>
      all.filter(
        ({ o, total }) =>
          (!link || describes(index, o, link)) &&
          (filter === "all" ||
            (filter === "objIssue" && total > 0) ||
            filter === (o.published ? "objPublic" : "objPrivate")) &&
          objectiveMatches(index, o, query),
      ),
    [index, all, link, filter, query],
  )
  const current = rows.find((x) => x.o.id === focus.id) ?? rows[0]
  const o = current?.o
  const ordered = useMemo(() => o?.stages.map((s, i) => ({ s, i })) ?? [], [o])
  const byId = useMemo(() => new Map(ordered.map((row) => [row.s.id, row])), [ordered])
  const visible = ordered.filter(
    ({ s }) =>
      subset === "objAllStages" ||
      (subset === "objOnlyChoice" && s.trigger?.kind === "choice") ||
      (subset === "objIssue" && current.issues.has(s.id)) ||
      (subset === "objFirst" && s.outcome === "active") ||
      (subset === "objTerminal" && s.outcome !== "active"),
  )
  const selected =
    visible.find((x) => x.s.id === focus.stageId) ??
    visible.find(
      (x) => link?.kind === "scene" && triggerInfo(index, x.s.trigger).node?.scene.id === link.id,
    ) ??
    visible[0]
  const stage = selected?.s
  useVisibleRecord("objectives", stage ? "stage" : "objective", stage?.id ?? o?.id)
  const { node, choice, destination } = triggerInfo(index, stage?.trigger)
  const dependents = stage ? ordered.filter((x) => x.s.requires.includes(stage.id)) : []
  const related: ObjectiveLink[] = []
  if (o?.characterId) related.push({ kind: "character", id: o.characterId })
  if (o?.locationId) related.push({ kind: "location", id: o.locationId })
  if (o?.storylineId) related.push({ kind: "storyline", id: o.storylineId })
  const clear = () => {
    search("")
    filterBy("all")
    limit("objAllStages")
  }
  function saved(next: Project, objective?: Objective, s?: ObjectiveStage) {
    change(next)
    modal(undefined)
    clear()
    select({
      id: objective?.id,
      stageId: s?.id ?? (objective?.stages.some((x) => x.id === stage?.id) ? stage?.id : undefined),
    })
    switchPanel(objective ? "plan" : "list")
  }
  function newObjective() {
    modal({
      kind: "objective",
      characterId: link?.kind === "character" ? link.id : undefined,
      storylineId: link?.kind === "storyline" ? link.id : undefined,
      locationId: link?.kind === "location" ? link.id : undefined,
    })
  }
  function add(parent: Objective) {
    modal({
      kind: "stage",
      objectiveId: parent.id,
      trigger: seed && index.scenes.has(seed) ? { kind: "scene", target: seed } : undefined,
    })
  }
  function activate(s: ObjectiveStage) {
    if (!o) return
    if (!visible.some((x) => x.s === s)) limit("objAllStages")
    select({ link, id: o.id, stageId: s.id })
    switchPanel("details")
  }
  function move(offset: -1 | 1) {
    if (!o || !selected) return
    const next = moveStage(o, selected.i, offset)
    if (next === o) return
    change({ ...project, objectives: project.objectives?.map((row) => (row === o ? next : row)) })
    activate(selected.s)
  }
  function duplicate(row: Objective) {
    const copy = copyObjective(row, t("copyTitle"))
    saved({ ...project, objectives: [...(project.objectives ?? []), copy] }, copy)
  }
  function suggest(parent: Objective, s: ObjectiveStage) {
    run(async () => {
      const head = await flush()
      const result = await call<{ path: string[] | null; complete: boolean }>("storyTestSuggest", {
        id: head.id,
        revision: head.revision,
        stageId: s.id,
      })
      if (!result.path) {
        report({ project: head, id: s.id, reason: result.complete ? "objMissing" : "objBlocked" })
        return
      }
      report(undefined)
      launch({
        stageId: s.id,
        name: parent.title + " · " + s.title,
        route: { start: "", initial: [], initialValues: {}, path: result.path },
      })
    })
  }
  function reference({ s, i }: (typeof ordered)[number]) {
    return (
      <Button key={s.id} size="sm" variant="ghost" className="obj-ref" onPress={() => activate(s)}>
        <small>{String(i + 1).padStart(2, "0")}</small>
        <span className="ellipsis">{s.title}</span>
        <ArrowUpRight />
      </Button>
    )
  }
  const list = (
    <aside className="obj-list" aria-label={t("objectives")}>
      <div className="row obj-tools">
        <h2>{t("objectives")}</h2>
        <small>{rows.length}</small>
        <span className="spacer" />
        <Icon
          label={t("objExport")}
          disabled={!all.length}
          run={() =>
            run(async () => {
              await download(project.title + " - " + t("objectives"), "csv", objectiveCsv(project, t))
            })
          }
        >
          <FileDown />
        </Icon>
        <Icon label={t("objNew")} disabled={all.length >= 1000} run={newObjective}>
          <Plus />
        </Icon>
      </div>
      <div className="obj-search">
        <WorldSearch
          label={t("objSearch")}
          value={query}
          update={(v) => {
            search(v)
            limit("objAllStages")
          }}
        />
        <div className="row">
          <Menu
            items={filters.map((id) => ({ id, label: t(id) }))}
            label={t("filter")}
            valueLabel={t(filter)}
            select={(id) => {
              filterBy(id as Key)
              limit("objAllStages")
            }}
          >
            {t(filter)}
            <ChevronDown />
          </Menu>
          {link && (
            <Button
              size="sm"
              variant="secondary"
              aria-label={t("objAllLinks")}
              onPress={() => {
                from(undefined)
                select({ id: o?.id, stageId: stage?.id })
              }}
            >
              <span className="ellipsis">{objectiveName(index, link)}</span>
              <X />
            </Button>
          )}
        </div>
      </div>
      <div className="obj-roster">
        <Windowed
          items={rows}
          key={[filter, query, link?.id, rows.length].join("/")}
          initialIndex={rows.indexOf(current)}
          size={40}
          label={t("objectives")}
        >
          {({ o: row, total }) => (
            <Button
              variant="ghost"
              key={row.id}
              className="obj-item"
              data-active={row === o}
              aria-label={t("objOpen") + " · " + row.title}
              aria-pressed={row === o}
              onPress={() => {
                select({ id: row.id, link })
                limit("objAllStages")
                switchPanel("plan")
              }}
            >
              <span dir="auto">{row.title}</span>
              <small>
                {row.published ? <BookOpen /> : <LockKeyhole />}
                {t(row.published ? "objPublic" : "objPrivate")}
                <span className="spacer" />
                {total > 0 && <TriangleAlert aria-label={t("objIssue")} />}
                {row.stages.length}
              </small>
            </Button>
          )}
        </Windowed>
        {!rows.length && <p>{t(all.length ? "objNoResults" : "objEmpty")}</p>}
      </div>
      <div className="obj-foot">
        <Button size="sm" variant="secondary" isDisabled={all.length >= 1000} onPress={newObjective}>
          <Plus />
          {t("objNew")}
        </Button>
      </div>
    </aside>
  )
  const roster = (
    <Icon label={t("objList")} className="obj-mobile" run={() => switchPanel("list")}>
      <ChevronLeft />
    </Icon>
  )
  return (
    <div className="obj-desk" data-panel={panel}>
      {list}
      {!o ? (
        <section className="obj-plan">
          <div className="row obj-tools">
            {roster}
            <h2>{t("objAuthor")}</h2>
          </div>
          <div className="obj-empty">
            <Target size={36} />
            <h2>{t(all.length ? "objNoResults" : "objEmpty")}</h2>
            <p>{t("objIntro")}</p>
            {all.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  clear()
                  select({})
                  from(undefined)
                }}
              >
                {t("objAllLinks")}
              </Button>
            )}
            <Button size="sm" isDisabled={all.length >= 1000} onPress={newObjective}>
              <Plus />
              {t("objNew")}
            </Button>
          </div>
        </section>
      ) : (
        <>
          <section className="obj-plan" aria-label={t("objAuthor")}>
            <div className="row obj-tools">
              {roster}
              <small className="obj-privacy">
                {o.published ? <BookOpen size={14} /> : <LockKeyhole size={14} />}
                {t(o.published ? "objPublic" : "objPrivate")}
              </small>
              <span className="spacer" />
              <Icon
                label={t("objCopy")}
                run={() => duplicate(o)}
                disabled={all.length >= 1000 || size + o.stages.length > 10000}
              >
                <Copy />
              </Icon>
              <Icon
                label={t("objLocalize")}
                run={() => select({ link, id: o.id, stageId: stage?.id, locale: "" })}
              >
                <Languages />
              </Icon>
              <Button
                size="sm"
                variant="tertiary"
                aria-label={t("objEdit")}
                onPress={() => modal({ kind: "objective", id: o.id })}
              >
                <Pencil />
                {t("edit")}
              </Button>
            </div>
            <div className="obj-sheet" key={o.id}>
              <header>
                <h2 dir="auto">{o.title}</h2>
                {o.notes && <p dir="auto">{o.notes}</p>}
                {!!related.length && (
                  <div className="row obj-connections">
                    {related.map((l) => (
                      <Button size="sm" variant="secondary" key={l.kind} onPress={() => open(l.kind, l.id)}>
                        {l.kind === "character" ? (
                          <UserRound />
                        ) : l.kind === "location" ? (
                          <MapPin />
                        ) : (
                          <Layers3 />
                        )}
                        <span className="ellipsis">{objectiveName(index, l)}</span>
                      </Button>
                    ))}
                  </div>
                )}
                {!!ordered.length && !current.ends && <Warning label="objEnd" />}
              </header>
              <div className="row obj-table-head">
                <h2>
                  {t("objStages")} <small>{visible.length}</small>
                </h2>
                <Menu
                  label={t("objAllStages")}
                  select={(id) => limit(id as Key)}
                  items={stages.map((id) => ({ id, label: t(id) }))}
                >
                  {t(subset)}
                  <ChevronDown />
                </Menu>
                <span className="spacer" />
                <Button size="sm" isDisabled={size >= 10000} onPress={() => add(o)}>
                  <Plus />
                  {t("objStageAdd")}
                </Button>
              </div>
              {visible.length > 0 ? (
                <div className="obj-stage-list" role="group" aria-label={t("objStages")}>
                  <div className="obj-grid obj-legend">
                    <span>#</span>
                    <span>{t("objStageTitle")}</span>
                    <span>{t("objTrigger")}</span>
                    <span>{t("objOutcome")}</span>
                  </div>
                  <Windowed
                    key={subset + "/" + ordered.length + "/" + Math.floor(visible.indexOf(selected) / 50)}
                    items={visible}
                    size={50}
                    initialIndex={visible.indexOf(selected)}
                    label={t("objStages")}
                  >
                    {({ s, i }) => {
                      const info = triggerInfo(index, s.trigger)
                      return (
                        <Button
                          variant="ghost"
                          className="obj-grid obj-stage"
                          key={s.id}
                          data-active={s === stage}
                          aria-pressed={s === stage}
                          aria-label={t("objStage") + " " + (i + 1) + " · " + s.title}
                          onPress={() => activate(s)}
                        >
                          <span className="obj-num">{String(i + 1).padStart(2, "0")}</span>
                          <span className="obj-stage-name">
                            <b>
                              {s.title}{" "}
                              {current.issues.has(s.id) && <TriangleAlert aria-label={t("objIssue")} />}
                            </b>
                            <small>
                              {s.requires.length > 0
                                ? t(s.mode === "all" ? "objAll" : "objAny") +
                                  " " +
                                  s.requires.map((id) => "#" + ((byId.get(id)?.i ?? 0) + 1)).join(", ")
                                : "—"}
                            </small>
                          </span>
                          <span className="obj-trigger">
                            {info.node ? (
                              <>
                                <span className="ellipsis">
                                  {info.choice ? <GitBranch /> : <FileText />}
                                  {info.choice?.label || info.node.scene.title}
                                </span>
                                <small className="ellipsis">
                                  {info.node.number} · {info.choice ? info.node.scene.title : t("objOnScene")}
                                </small>
                              </>
                            ) : (
                              t("objDraft")
                            )}
                          </span>
                          <Outcome stage={s} />
                        </Button>
                      )
                    }}
                  </Windowed>
                </div>
              ) : (
                <div className="obj-empty">
                  <GitBranch size={28} />
                  <h2>{t(ordered.length ? "objNoResults" : "objNone")}</h2>
                  <p>{t("objStepHint")}</p>
                </div>
              )}
            </div>
          </section>
          {stage ? (
            <aside className="obj-details" aria-label={t("objDetails")}>
              <div className="row obj-tools">
                <Icon className="obj-mobile" label={t("objAuthor")} run={() => switchPanel("plan")}>
                  <ChevronLeft />
                </Icon>
                <h2>
                  {t("objStage")} {String(selected.i + 1).padStart(2, "0")}
                </h2>
                <span className="spacer" />
                <Icon
                  label={t("objMoveUp")}
                  disabled={!stagePosition(o, selected.i, -1)}
                  run={() => move(-1)}
                >
                  <ArrowUp />
                </Icon>
                <Icon
                  label={t("objMoveDown")}
                  disabled={!stagePosition(o, selected.i, 1)}
                  run={() => move(1)}
                >
                  <ArrowDown />
                </Icon>
                <Button
                  size="sm"
                  variant="tertiary"
                  aria-label={t("objStageEdit")}
                  onPress={() => modal({ kind: "stage", objectiveId: o.id, id: stage.id })}
                >
                  <Pencil />
                  {t("edit")}
                </Button>
              </div>
              <div className="obj-scroll" key={stage.id}>
                <section>
                  <Outcome stage={stage} />
                  <h2 dir="auto">{stage.title}</h2>
                  {current.issues.get(stage.id)?.map((reason) => (
                    <Warning key={reason} label={reason} />
                  ))}
                </section>
                {node && (
                  <section>
                    <h3>{t(choice ? "objOnChoice" : "objOnScene")}</h3>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="obj-ref"
                      aria-label={t("objBack") + " · " + node.scene.title}
                      onPress={() => open("scene", node.scene.id)}
                    >
                      <FileText />
                      <span className="ellipsis">
                        {node.number} · {node.scene.title}
                      </span>
                      <ArrowUpRight />
                    </Button>
                    {choice && (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="obj-ref"
                          onPress={() => editChoice(node.scene.id, choice)}
                        >
                          <GitBranch />
                          <span className="ellipsis">{choice.label || t("continue")}</span>
                          <ArrowUpRight />
                        </Button>
                        {destination && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="obj-ref"
                            onPress={() => open("scene", destination.scene.id)}
                          >
                            →{" "}
                            <span className="ellipsis">
                              {destination.number} · {destination.scene.title}
                            </span>
                            <ArrowUpRight />
                          </Button>
                        )}
                      </>
                    )}
                  </section>
                )}
                {!!stage.requires.length && (
                  <section>
                    <h3>
                      {t("objPrereqs")} · {t(stage.mode === "all" ? "objAll" : "objAny")}
                    </h3>
                    {stage.requires.map((id) => byId.get(id)).map((x) => x && reference(x))}
                  </section>
                )}
                {!!dependents.length && (
                  <section>
                    <h3>
                      {t("objDependents")} · {dependents.length}
                    </h3>
                    <Windowed items={dependents} label={t("objDependents")} size={8}>
                      {reference}
                    </Windowed>
                  </section>
                )}
                <section>
                  <div className="row spread">
                    <h3>{t("objLog")}</h3>
                    <Icon
                      label={t("objTranslation")}
                      run={() => select({ link, id: o.id, stageId: stage.id, locale: "" })}
                    >
                      <Languages />
                    </Icon>
                  </div>
                  <p dir="auto">{stage.text || "—"}</p>
                  {!o.published && <small>{t("objPrivateHint")}</small>}
                </section>
                {stage.notes && (
                  <section>
                    <h3>{t("objNote")}</h3>
                    <p dir="auto">{stage.notes}</p>
                  </section>
                )}
              </div>
              <div className="obj-foot">
                {suggestion?.id === stage.id && suggestion.project === project && (
                  <Warning label={suggestion.reason} />
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={!stage.trigger}
                  onPress={() => suggest(o, stage)}
                >
                  <Play />
                  {t("objPath")}
                </Button>
                <small>{t("objRouteHint")}</small>
              </div>
            </aside>
          ) : null}
        </>
      )}
      {edit && <ObjectiveEditor project={project} edit={edit} close={() => modal(undefined)} save={saved} />}
      {focus.locale !== undefined && o && (
        <ObjectiveTranslations
          objective={o}
          stageId={focus.stageId}
          locale={focus.locale}
          close={() => select({ ...focus, locale: undefined })}
        />
      )}
    </div>
  )
}
