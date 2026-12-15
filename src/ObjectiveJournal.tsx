import { WorldSearch } from "./WorldLinks"
import { useState, useMemo, useRef, useLayoutEffect } from "react"
import { Button } from "@heroui/react"
import { Target, BookOpen, History, LockKeyhole, RotateCcw } from "lucide-react"
import type { JournalEntry, Project } from "./model"
import { useT } from "./i18n"
import { Windowed } from "./Windowed"
import { outcomeKeys } from "./objectiveModel"
import { Icon } from "./ui"
import "./journal.css"

const pageSize = 6
export function ObjectiveJournal({
  entries,
  project,
  rewind,
  stageId,
}: {
  entries?: JournalEntry[]
  project?: Project
  rewind?: (step: number) => void
  stageId?: string
}) {
  const t = useT()
  const [expanded, show] = useState<boolean>()
  const [search, find] = useState("")
  const anchor = useRef<HTMLDivElement>(null)
  const stages = useMemo(() => {
    if (!rewind || !project?.objectives) return
    return new Map(project.objectives.flatMap((o) => o.stages.map((s) => [s.id, s.title] as const)))
  }, [project?.objectives, rewind !== undefined])
  useLayoutEffect(() => {
    if (!search) anchor.current?.scrollIntoView({ block: "nearest" })
  }, [entries, stageId, search, expanded])
  if (!entries?.length) return null
  const authors = new Map(project?.objectives?.map((o) => [o.id, o]))
  const events = project && !rewind ? entries.filter((e) => authors.get(e.objectiveId)?.published) : entries
  if (!events.length) return null
  const latest = new Map<string, JournalEntry>()
  for (const e of events) latest.set(e.objectiveId, e)
  const target = stageId ? events.find((e) => e.stageId === stageId) : undefined
  const history = expanded ?? (!!target && latest.get(target.objectiveId) !== target)
  const source = history ? events : events.filter((e) => latest.get(e.objectiveId) === e)
  const term = search.trim().toLocaleLowerCase()
  const rows = term
    ? source.filter((e) =>
        [e.title, e.text, t(outcomeKeys[e.outcome]), stages?.get(e.stageId), e.objectiveId, e.stageId].some(
          (text) => text?.toLocaleLowerCase().includes(term),
        ),
      )
    : source
  // Pages count back from the latest update. Jump straight to a tested stage,
  // even when other objectives also update at the same step.
  const at = target && !term ? rows.indexOf(target) : -1
  const offset =
    at < 0 ? 0 : (Math.floor((rows.length - 1) / pageSize) - Math.floor(at / pageSize)) * pageSize
  return (
    <section className="obj-journal" aria-label={t("objJournal")}>
      <div className="row spread">
        <h3>
          <BookOpen size={15} />
          {t("objJournal")} · {latest.size}
        </h3>
        {events.length !== latest.size && (
          <Button
            size="sm"
            variant={history ? "secondary" : "ghost"}
            aria-label={t("objHistory")}
            aria-pressed={history}
            onPress={() => show(!history)}
          >
            <History size={14} />
            {t("objHistory")}
          </Button>
        )}
      </div>
      {(events.length > pageSize || search) && (
        <WorldSearch label={t("search") + " · " + t("objJournal")} value={search} update={find} />
      )}
      {rows.length === 0 && <small>{t("noResults")}</small>}
      <Windowed
        label={t("objJournal")}
        items={rows}
        last
        size={pageSize}
        key={JSON.stringify([history, term, at])}
        initialIndex={offset}
      >
        {(e) => {
          const objective = authors.get(e.objectiveId)
          return (
            <div
              key={e.stageId}
              className="obj-update"
              data-state={e.outcome}
              ref={target === e ? anchor : undefined}
              aria-current={target === e ? "step" : undefined}
            >
              <div className="row">
                {target === e && <Target aria-label={t("objStepReached")} size={14} />}
                {objective && !objective.published && <LockKeyhole aria-label={t("objPrivate")} size={13} />}
                <small>{t(outcomeKeys[e.outcome])}</small>
                {rewind && (
                  <>
                    <span className="spacer" />
                    <small>#{e.step + 1}</small>
                    <Icon label={t("objStepReached") + " · " + (e.step + 1)} run={() => rewind(e.step)}>
                      <RotateCcw />
                    </Icon>
                  </>
                )}
              </div>
              <bdi>{e.title}</bdi>
              <div dir="auto">{e.text || stages?.get(e.stageId)}</div>
            </div>
          )
        }}
      </Windowed>
    </section>
  )
}
