import { useMemo, useState } from "react"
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
import type { TestRoute } from "./storyTests"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import { FactEditor } from "./FactEditor"
import { KnowledgeEditor, Lookup } from "./KnowledgeEditor"
import { EventLabel } from "./KnowledgeProof"
import { factMatches, knowledgeIndex } from "./knowledgeTrace"
import { factLimit, knowledgeEventCount, knowledgeEventLimit, setFact } from "./knowledgeModel"
import { useSnapshot } from "./useKnowledge"
import "./knowledge.css"

type Props = {
  project: Project
  scene: Scene
  initialBlock?: string
  route?: TestRoute
  close: () => void
  change?: (project: Project) => void
  open?: (id: string, block: string) => void
}
export default function KnowledgeLedger({ project, scene, initialBlock, route, close, change, open }: Props) {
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
  const skip = !route && scene.omitted
  const report = useSnapshot(project, !skip && index.facts.length ? block?.id : undefined, route)
  const snapshots = useMemo(() => new Map(report.data?.rows.map((row) => [row.factId, row])), [report.data])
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
        .map((row) => ({ ...row, linked: row.entries.filter((item) => item.event.blockId === block?.id) }))
        .filter((row) => factMatches(row, query, "") && (!only || row.linked.length))
        .sort((a, b) => Number(!!b.linked.length) - Number(!!a.linked.length)),
    [index, block, only, query],
  )
  const names = (ids?: string[]) =>
    !ids ? "—" : ids.map((id) => index.people.get(id)?.name).join(", ") || t("knNoOne")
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
        save={(next, event) => {
          change(setFact(project, next))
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
            <span>{t(route ? "knOnPath" : "ctOutline")}</span>
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </div>
          <div className="kn-ledger-top">
            <h3>
              {sceneLabel(scene, project.scenes.indexOf(scene))} · {scene.title}
            </h3>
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
            {skip && <div className="kn-alert">{t("knOmit")}</div>}
            {report.error && <p role="alert">{report.error}</p>}
            {report.waiting && <Spinner size="sm" aria-label={t("knCheck")} />}
          </div>
          <div className="kn-ledger-list" key={JSON.stringify([block?.id, query, only])}>
            {!facts.length && <p>{t(index.facts.length ? "knOther" : "knGuide")}</p>}
            <Windowed items={facts} label={t("knFacts")} size={20}>
              {({ fact, linked }) => {
                const row = snapshots.get(fact.id)
                const results = new Map(row?.events.map((event) => [event.eventId, event.passed]))
                return (
                  <article className="kn-record" key={fact.id}>
                    <div className="kn-row">
                      <h3 dir="auto">{fact.title}</h3>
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
                    <div className="kn-pair">
                      <div>
                        <h4>{t("knBefore")}</h4>
                        {names(row?.before)}
                      </div>
                      <div>
                        <h4>{t("knAfter")}</h4>
                        {names(row?.after)}
                      </div>
                    </div>
                    <Windowed items={linked} label={t("knEvents")} size={10}>
                      {({ event }) => (
                        <div key={event.id} className="kn-row kn-happened">
                          <EventLabel index={index} event={event} />
                          {results.has(event.id) &&
                            (results.get(event.id) ? (
                              <CheckCircle2 className="kn-ok" aria-label={t("knMet")} />
                            ) : (
                              <TriangleAlert className="kn-alert" aria-label={t("knIssue")} />
                            ))}
                        </div>
                      )}
                    </Windowed>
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
