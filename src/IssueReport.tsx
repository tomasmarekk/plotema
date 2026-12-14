import { useMemo, useState } from "react"
import { Button, Input } from "@heroui/react"
import {
  ArrowUpRight,
  CheckCheck,
  ChevronDown,
  ListFilter,
  Pencil,
  Play,
  Search,
  TriangleAlert,
  X,
} from "lucide-react"
import { useT, type Key } from "./i18n"
import { sceneLabel, type Analysis, type Choice, type Project } from "./model"
import { reproduce, routeLengths, type Reproduction } from "./issueRoutes"
import { Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import "./checks.css"

export type CheckActions = {
  go: (id: string) => void
  replay: (example: Reproduction) => void
  edit: (scene: string, choice: Choice) => void
}

export function IssueReport({
  project,
  report,
  go,
  replay,
  edit,
}: CheckActions & { project: Project; report: Analysis }) {
  const t = useT()
  const [query, search] = useState("")
  const [filter, pick] = useState("all")
  const depths = useMemo(() => routeLengths(report.routes), [report])
  const scenes = useMemo(
    () => new Map(project.scenes.map((scene, index) => [scene.id, { scene, index }])),
    [project],
  )
  const byId = useMemo(() => {
    const choices = new Map<string, Choice>()
    for (const s of project.scenes) for (const c of s.choices) choices.set(c.id, c)
    return choices
  }, [project])
  const categories = useMemo(() => {
    const counts = new Map<string, number>([["all", report.issues.length]])
    for (const issue of report.issues) counts.set(issue.code, (counts.get(issue.code) ?? 0) + 1)
    return counts
  }, [report])
  const category = categories.has(filter) ? filter : "all"
  const label = (key: string) => (t(key as Key) ?? key) + " · " + categories.get(key)
  const term = query.trim().toLocaleLowerCase()
  const includes = (value: string | undefined) => value?.toLocaleLowerCase().includes(term)
  const findings = report.issues.filter(
    (o) =>
      (category === "all" || category === o.code) &&
      (!term ||
        includes(scenes.get(o.sceneId)?.scene.title) ||
        includes(o.sceneId) ||
        includes(t(o.code as Key) ?? o.message) ||
        o.choiceIds?.some((id) => includes(byId.get(id)?.label) || includes(id))),
  )
  return (
    <section className="check-report">
      <div className="row check-totals">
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
      {!report.issues.length && report.complete && (
        <div className="row check-ok">
          <CheckCheck />
          {t("clean")}
        </div>
      )}
      {!!report.issues.length && (
        <>
          <div className="row check-filter">
            <Menu
              style="check-category"
              label={t("issueType")}
              items={Array.from(categories.keys(), (id) => ({ id, label: label(id) }))}
              select={pick}
            >
              <ListFilter />
              <span className="ellipsis">{label(category)}</span>
              <ChevronDown />
            </Menu>
            <div className="row search">
              <Search size={14} />
              <Input
                placeholder={t("findIssue")}
                aria-label={t("findIssue")}
                value={query}
                onChange={(event) => search(event.target.value)}
              />
              {!!query && (
                <Icon label={t("clear")} run={() => search("")}>
                  <X />
                </Icon>
              )}
            </div>
          </div>
          {!findings.length && <small>{t("noResults")}</small>}
          <Windowed key={category + ":" + term} items={findings} size={24} label={t("issues")}>
            {(issue) => {
              const source = scenes.get(issue.sceneId)
              if (!source) return null
              const { scene, index } = source
              const length = issue.witness !== undefined ? depths[issue.witness] : undefined
              const description = t(issue.code as Key) ?? issue.message
              const ids = issue.choiceIds?.filter((id) => byId.has(id)) ?? []
              return (
                <div key={issue.code + "/" + issue.sceneId} className="check-item" data-code={issue.code}>
                  <div className="row">
                    <Button
                      className="check-source"
                      size="sm"
                      variant="ghost"
                      aria-label={t("issueScene") + " · " + scene.title + " · " + description}
                      onPress={() => go(scene.id)}
                    >
                      <TriangleAlert size={15} />
                      <span>
                        <span className="row">
                          <small>{sceneLabel(scene, index)}</small>
                          <span className="ellipsis" title={scene.title}>
                            {scene.title}
                          </span>
                          <ArrowUpRight />
                        </span>
                        <small>{description}</small>
                      </span>
                    </Button>
                    {length !== undefined && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="check-replay"
                        aria-label={t("reproduce") + " · " + scene.title + " · " + description}
                        onPress={() => {
                          const example = reproduce(report, issue)
                          if (example) replay(example)
                        }}
                      >
                        <Play />
                        <span title={t("choices") + " · " + length}>{t("reproduce")}</span>
                      </Button>
                    )}
                  </div>
                  {!!ids.length && (
                    <div className="check-choices">
                      <Windowed items={ids} label={t("choices")} size={5}>
                        {(id) => {
                          const choice = byId.get(id)!
                          const name = choice.label || t("continue")
                          return (
                            <Button
                              size="sm"
                              variant="tertiary"
                              key={id}
                              onPress={() => edit(scene.id, choice)}
                              aria-label={t("editChoice") + " · " + name}
                            >
                              <Pencil />
                              <span className="ellipsis" title={name}>
                                {name}
                              </span>
                            </Button>
                          )
                        }}
                      </Windowed>
                    </div>
                  )}
                </div>
              )
            }}
          </Windowed>
        </>
      )}
    </section>
  )
}
