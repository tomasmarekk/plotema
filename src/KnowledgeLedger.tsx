import { useMemo, useState } from "react"
import { withParagraph } from "./scriptContinuityModel"
import { Button, Input, Modal, Spinner } from "@heroui/react"
import {
  ArrowUpRight,
  Brain,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Plus,
  TriangleAlert,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import { sceneLabel, type Project, type Scene, type Fact } from "./model"
import { differs } from "./lineReadingModel"
import { LineSource, useLineReading, type ReadingProps } from "./LineReading"
import type { Snapshot } from "./knowledgeTrace"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import { FactEditor } from "./FactEditor"
import { KnowledgeEditor, Lookup } from "./KnowledgeEditor"
import { EventLabel } from "./KnowledgeProof"
import { eventDescription, factMatches, knowledgeIndex } from "./knowledgeTrace"
import { factLimit, knowledgeEventCount, knowledgeEventLimit, setFact } from "./knowledgeModel"
import { useSnapshot } from "./useKnowledge"
import "./knowledge.css"

type Props = ReadingProps & {
  project: Project
  scene: Scene
  initialBlock?: string
  change?: (project: Project) => void
  open?: (id: string, block: string) => void
}
export default function KnowledgeLedger(props: Props) {
  const { project, scene, initialBlock, close, change, open } = props
  const t = useT()
  const [picked, pick] = useState(initialBlock)
  const [query, search] = useState("")
  const [only, filter] = useState(false)
  const [form, edit] = useState<"new" | Fact>()
  const at = Math.max(
    0,
    scene.blocks.findIndex((b) => b.id === picked),
  )
  const block = scene.blocks[at]
  const index = useMemo(() => knowledgeIndex(project), [project])
  const reading = useLineReading(scene, block?.id, props)
  const [person, view] = useState("")
  const [state, show] = useState<"all" | "known" | "unknown">("all")
  const choices = useMemo(() => {
    const people = project.characters.map((c) => ({
      id: c.id,
      label: c.name,
      detail: [
        c.id === block?.speaker ? t("speakerLabel") : "",
        c.id === block?.meta?.listener ? t("listener") : "",
        c.profile?.aliases,
      ]
        .filter(Boolean)
        .join(" · "),
    }))
    const rank = (id: string) => (id === block?.speaker ? 0 : id === block?.meta?.listener ? 1 : 2)
    people.sort((a, b) => rank(a.id) - rank(b.id))
    return [{ id: "*", label: t("knAll") }, ...people]
  }, [project.characters, block, t])
  const requestId = !reading.skip && !reading.blocked && index.facts.length ? block?.id : undefined
  const report = useSnapshot(project, requestId, reading.route, undefined, undefined, person || undefined)
  const second = useSnapshot(
    project,
    reading.compare ? requestId : undefined,
    undefined,
    undefined,
    undefined,
    person || undefined,
  )
  const snapshots = useMemo(() => new Map(report.data?.rows.map((r) => [r.factId, r])), [report.data])
  const outline = useMemo(() => new Map(second.data?.rows.map((r) => [r.factId, r])), [second.data])
  const waiting = report.waiting || second.waiting
  const error = report.error || second.error
  const lines = useMemo(
    () =>
      scene.blocks.map((b, i) => ({
        id: b.id,
        label: i + 1 + " · " + (index.people.get(b.speaker ?? "")?.name ?? t(b.kind)),
        detail: b.text.slice(0, 400),
      })),
    [scene, index, t],
  )
  const facts = useMemo(
    () =>
      index.facts
        .map((item) => {
          const row = snapshots.get(item.fact.id),
            other = outline.get(item.fact.id)
          const linked = item.entries.filter((x) => x.event.blockId === block?.id)
          return { ...item, row, other, linked, different: differs(row, other) }
        })
        .filter(
          (item) =>
            factMatches(item, query, "") &&
            (!only || item.linked.length) &&
            (!reading.differences || item.different) &&
            (!person || state === "all" || (item.row && (state === "known") === !!item.row.before.length)),
        )
        .sort(
          (a, b) =>
            Number(!!b.linked.length) - Number(!!a.linked.length) ||
            Number(b.different) - Number(a.different),
        ),
    [index, block, only, query, person, state, snapshots, outline, reading.differences],
  )
  const names = (ids?: string[]) =>
    !ids
      ? "—"
      : person
        ? t(ids.length ? "knKnown" : "knMissing")
        : ids.map((id) => index.people.get(id)?.name).join(", ") || t("knNoOne")
  const limit = knowledgeEventCount(project) >= knowledgeEventLimit
  const enabled = project.characters.length > 0 && !limit
  const hide = () => edit(undefined)
  if (form === "new" && change)
    return (
      <FactEditor
        project={project}
        save={(next) => {
          change(setFact(project, next))
          search("")
          filter(false)
          edit(enabled ? next : undefined)
        }}
        remove={hide}
        close={hide}
      />
    )
  if (form && form !== "new" && change)
    return (
      <KnowledgeEditor
        project={project}
        fact={form}
        blockId={block?.id}
        save={(next, event, paragraph) => {
          change(setFact(withParagraph(project, paragraph), next))
          pick(event.blockId ?? block.id)
          hide()
        }}
        remove={hide}
        close={hide}
      />
    )
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="ke-shell">
        <Modal.Dialog className="ke-editor kn-ledger" aria-label={t("knLine")}>
          <div className="ke-head">
            <Brain />
            <Modal.Heading>{t("knLine")}</Modal.Heading>
            <span className="ellipsis">
              {!reading.selector && reading.title + " · "}
              {sceneLabel(scene, project.scenes.indexOf(scene))} · {scene.title}
            </span>
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </div>
          <div className="kn-ledger-top">
            {reading.selector}
            <div className="kn-row kn-filter">
              <Lookup label={t("knFindLine")} selected={block?.id ?? ""} choose={pick} rows={lines} />
              <Icon label={t("back")} disabled={at === 0} run={() => pick(scene.blocks[at - 1].id)}>
                <ChevronLeft />
              </Icon>
              <Icon
                label={t("continue")}
                disabled={at + 1 >= lines.length}
                run={() => pick(scene.blocks[at + 1].id)}
              >
                <ChevronRight />
              </Icon>
            </div>
            <p dir="auto">{block?.text || t("emptyBlock")}</p>
            {project.characters.length > 0 && (
              <div className="lr-person">
                <Lookup
                  label={t("lrPerson")}
                  selected={person || "*"}
                  choose={(id) => {
                    view(id === "*" ? "" : id)
                    show("all")
                  }}
                  rows={choices}
                />
                {person ? (
                  <div className="lr-choices" role="group" aria-label={t("knBefore")}>
                    {(["all", "known", "unknown"] as const).map((key) => (
                      <Button
                        size="sm"
                        key={key}
                        variant="ghost"
                        aria-pressed={key === state}
                        aria-label={t(
                          key === "all" ? "knAllFacts" : key === "known" ? "lrKnown" : "lrUnknown",
                        )}
                        onPress={() => show(key)}
                      >
                        {t(key === "all" ? "all" : key === "known" ? "knKnown" : "knMissing")}
                      </Button>
                    ))}
                  </div>
                ) : (
                  <div className="lr-people">
                    {[...new Set([block?.speaker, block?.meta?.listener])].map((id) => {
                      const c = id && index.people.get(id)
                      return c ? (
                        <Button size="sm" variant="tertiary" key={c.id} onPress={() => view(c.id)}>
                          <span className="ellipsis">
                            {t(c.id === block?.speaker ? "speakerLabel" : "listener")} · {c.name}
                          </span>
                        </Button>
                      ) : null
                    })}
                  </div>
                )}
              </div>
            )}
            <div className="kn-row kn-ledger-search">
              <Input
                aria-label={t("knFind")}
                placeholder={t("knFind")}
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              <Button
                size="sm"
                variant={only ? "tertiary" : "ghost"}
                aria-pressed={only}
                onPress={() => filter(!only)}
              >
                {t("knLinked")}
              </Button>
              {change && (
                <Button size="sm" isDisabled={index.facts.length >= factLimit} onPress={() => edit("new")}>
                  <Plus />
                  {t("keNewFact")}
                </Button>
              )}
            </div>
            {reading.skip && <div className="kn-alert">{t("knOmit")}</div>}
            {error && <p role="alert">{error}</p>}
            {waiting && <Spinner size="sm" aria-label={t("knCheck")} />}
          </div>
          <div
            className="kn-ledger-list"
            key={JSON.stringify([
              block?.id,
              query,
              only,
              person,
              state,
              reading.mode,
              reading.at,
              reading.differences,
            ])}
          >
            {!facts.length && !error && !waiting && !reading.blocked && (
              <p>{t(index.facts.length ? "knOther" : "knGuide")}</p>
            )}
            <Windowed items={facts} label={t("knFacts")} size={20}>
              {({ fact, linked, row, other, different, entries }) => {
                function column(snapshot: Snapshot | undefined, linear: boolean) {
                  const results = new Map(snapshot?.events.map((event) => [event.eventId, event.passed]))
                  const source =
                    snapshot?.origin && entries.find((x) => x.event.id === snapshot.origin?.eventId)?.anchor
                  const viaPath = !linear && !!reading.route
                  return (
                    <div className="lr-column" data-reading={viaPath ? "path" : "outline"}>
                      {reading.compare && (
                        <strong className="lr-reading">{t(linear ? "ctOutline" : "knOnPath")}</strong>
                      )}
                      {snapshot && (
                        <>
                          <div className="kn-pair">
                            <div>
                              <h4>{t("knBefore")}</h4>
                              {names(snapshot.before)}
                            </div>
                            <div>
                              <h4>{t("knAfter")}</h4>
                              {names(snapshot.after)}
                            </div>
                          </div>
                          {person && (
                            <LineSource
                              anchor={source}
                              step={viaPath ? snapshot.origin?.step : undefined}
                              initial={t("relInitial") + " · " + names(snapshot.before)}
                              reading={reading}
                            />
                          )}
                        </>
                      )}
                      <Windowed items={linked} label={t("knEvents")} size={10}>
                        {({ event }) => (
                          <div key={event.id} className="kn-row kn-happened">
                            <EventLabel index={index} event={event} />
                            {results.has(event.id) &&
                              (results.get(event.id) ? (
                                <CheckCircle2 className="kn-ok" aria-label={t("knMet")} />
                              ) : (
                                <>
                                  <TriangleAlert className="kn-alert" aria-label={t("knIssue")} />
                                  <span className="lr-problem">{t(eventDescription(event))}</span>
                                </>
                              ))}
                          </div>
                        )}
                      </Windowed>
                    </div>
                  )
                }
                return (
                  <article className="kn-record" key={fact.id}>
                    <div className="kn-row">
                      <h3 dir="auto">{fact.title}</h3>
                      {different && <span className="lr-different">{t("lrDiff")}</span>}
                      <span className="spacer" />
                      {change && (
                        <Icon
                          label={t("knAddAt") + " · " + fact.title}
                          disabled={!enabled || !block}
                          run={() => edit(fact)}
                        >
                          <Plus />
                        </Icon>
                      )}
                      {open && (
                        <Icon
                          label={t("knOverview") + " · " + fact.title}
                          run={() => open(fact.id, block.id)}
                        >
                          <ArrowUpRight />
                        </Icon>
                      )}
                    </div>
                    <div className="lr-columns" data-compare={reading.compare}>
                      {column(row, false)}
                      {reading.compare && column(other, true)}
                    </div>
                  </article>
                )
              }}
            </Windowed>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
