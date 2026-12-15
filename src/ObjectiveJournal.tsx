import { useState } from "react"
import { Button } from "@heroui/react"
import { BookOpen, History, LockKeyhole, RotateCcw } from "lucide-react"
import type { JournalEntry, Project } from "./model"
import { useT } from "./i18n"
import { Windowed } from "./Windowed"
import { outcomeKeys } from "./objectiveModel"
import { Icon } from "./ui"
import "./journal.css"

export function ObjectiveJournal({
  entries,
  project,
  rewind,
}: {
  entries?: JournalEntry[]
  project?: Project
  rewind?: (step: number) => void
}) {
  const t = useT()
  const [history, show] = useState(false)
  if (!entries?.length) return null
  const authors = new Map(project?.objectives?.map((o) => [o.id, o]))
  const events = project && !rewind ? entries.filter((e) => authors.get(e.objectiveId)?.published) : entries
  if (!events.length) return null
  const latest = new Map<string, JournalEntry>()
  for (const e of events) latest.set(e.objectiveId, e)
  const rows = history ? events : events.filter((e) => latest.get(e.objectiveId) === e)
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
      <Windowed label={t("objJournal")} items={rows} last size={6} key={String(history)}>
        {(e) => {
          const objective = authors.get(e.objectiveId)
          return (
            <div key={e.stageId} className="obj-update" data-state={e.outcome}>
              <div className="row">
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
              <div dir="auto">{e.text || objective?.stages.find((s) => s.id === e.stageId)?.title}</div>
            </div>
          )
        }}
      </Windowed>
    </section>
  )
}
