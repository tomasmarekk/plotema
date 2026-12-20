import { useMemo, useRef, useState } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import {
  BookOpen,
  Brain,
  CheckCircle2,
  GitBranch,
  Pencil,
  Plus,
  RotateCw,
  TriangleAlert,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import { useVisibleRecord } from "./useNavigation"
import { FactEditor } from "./FactEditor"
import { KnowledgeEditor, Lookup } from "./KnowledgeEditor"
import { EventLabel, Holders, KnowledgeProof } from "./KnowledgeProof"
import { checksByFact, concerns, factMatches, knowledgeIndex } from "./knowledgeTrace"
import { factLimit, knowledgeEventCount, knowledgeEventLimit, removeFact, setFact } from "./knowledgeModel"
import type { Reading } from "./continuityModel"
import { useChecks } from "./useKnowledge"
import { withParagraph, type Paragraph } from "./scriptContinuityModel"
import type { Project, Fact, KnowledgeEvent } from "./model"
import "./knowledge.css"

type Props = {
  project: Project
  initial?: { person?: string; fact?: string; blockId?: string }
  go: (id: string, block?: string) => void
  change: (next: Project) => void
  character: (id: string) => void
  replay: (path: string[], name: string, blockId?: string) => void
}
type Form = { kind: "fact"; fact?: Fact } | { kind: "event"; fact: Fact; value?: KnowledgeEvent }

export default function KnowledgeDesk({ project, initial, change, character, replay, go }: Props) {
  const t = useT()
  const index = useMemo(() => knowledgeIndex(project), [project])
  const [mode, read] = useState<Reading>(() =>
    project.scenes.some((s) => s.choices.length) ? "paths" : "outline",
  )
  const [form, edit] = useState<Form>()
  const [query, search] = useState("")
  const [person, filter] = useState(initial?.person ?? "")
  const [only, attention] = useState(false)
  const [picked, pick] = useState(initial?.fact)
  const [selected, select] = useState<KnowledgeEvent | undefined>(() =>
    initial?.blockId
      ? index.facts
          .find((r) => r.fact.id === initial.fact)
          ?.fact.events.find((e) => e.blockId === initial.blockId)
      : undefined,
  )
  const content = useRef<HTMLDivElement>(null)
  const proof = useRef<HTMLDivElement>(null)
  const { all, one, retry, refresh } = useChecks(project, mode)
  const checks = useMemo(() => checksByFact(all.data, one.data), [all.data, one.data])
  const issues = useMemo(() => {
    const counts = new Map<string, number>()
    for (const [id, entries] of checks)
      for (const check of entries.values()) if (concerns(check)) counts.set(id, (counts.get(id) ?? 0) + 1)
    return counts
  }, [checks])
  const matches = useMemo(
    () => index.facts.filter((row) => factMatches(row, query, person)),
    [index, query, person],
  )
  const flagged = matches.filter((row) => issues.has(row.fact.id))
  const rows = only ? flagged : matches
  const active = rows.find((row) => row.fact.id === picked) ?? rows[0]
  const fact = active?.fact
  const entries = active?.entries ?? []
  const results = fact && checks.get(fact.id)
  const entry =
    entries.find((x) => x.event.id === selected?.id) ??
    entries.find((x) => concerns(results?.get(x.event.id))) ??
    entries[0]
  const cast = useMemo(
    () => project.characters.map((c) => ({ id: c.id, label: c.name, detail: c.profile?.role || c.id })),
    [project.characters],
  )
  const eventCount = useMemo(() => knowledgeEventCount(project), [project])
  const error = one.error ?? all.error
  useVisibleRecord("knowledge", "fact", fact?.id)
  function show(id: string, event?: KnowledgeEvent) {
    pick(id)
    select(event)
    if (content.current) content.current.scrollTop = 0
    if (proof.current) proof.current.scrollTop = 0
  }
  function clear() {
    search("")
    filter("")
    attention(false)
  }
  function saved(next: Fact, event?: KnowledgeEvent, paragraph?: Paragraph) {
    change(setFact(withParagraph(project, paragraph), next))
    edit(undefined)
    if (
      only ||
      query ||
      (person &&
        !next.initial.includes(person) &&
        !next.events.some((e) => e.characterId === person || e.recipientId === person))
    )
      clear()
    show(next.id, event)
  }
  const close = () => edit(undefined)
  return (
    <section className="kn" aria-label={t("knowledge")}>
      <header className="kn-bar kn-row">
        <Brain />
        <h2>{t("knowledge")}</h2>
        <div className="kn-switch">
          {(["outline", "paths"] as const).map((id) => (
            <Button variant="ghost" key={id} size="sm" aria-pressed={mode === id} onPress={() => read(id)}>
              {id === "paths" ? <GitBranch /> : <BookOpen />}
              {t(id === "paths" ? "ctPaths" : "ctOutline")}
            </Button>
          ))}
        </div>
        <p>{t(mode === "paths" ? "knPlayable" : "knAsWritten")}</p>
        <span className="spacer" />
        {all.waiting || one.waiting ? (
          <Spinner size="sm" aria-label={t("knCheck")} />
        ) : (
          <Icon label={t("knCheckAll")} run={refresh}>
            <RotateCw />
          </Icon>
        )}
        <Button size="sm" isDisabled={index.facts.length >= factLimit} onPress={() => edit({ kind: "fact" })}>
          <Plus />
          {t("keNewFact")}
        </Button>
      </header>
      {error && (
        <div className="kn-error" role="alert">
          {error}
        </div>
      )}
      {!index.facts.length ? (
        <div className="kn-empty">
          <Brain />
          <h2>{t("knNone")}</h2>
          <p>{t("knGuide")}</p>
        </div>
      ) : (
        <div className="kn-body">
          <aside className="kn-sidebar" aria-label={t("knFacts")}>
            <div className="kn-find">
              <Input
                fullWidth
                value={query}
                aria-label={t("knFind")}
                placeholder={t("knFind")}
                onChange={(e) => search(e.target.value)}
              />
              <div className="kn-row kn-filter">
                <Lookup
                  label={t("character")}
                  rows={cast}
                  selected={person}
                  choose={filter}
                  placeholder={t("knAll")}
                />
                {person && (
                  <Icon label={t("knAll")} run={() => filter("")}>
                    <X />
                  </Icon>
                )}
              </div>
              <div className="kn-switch">
                <Button size="sm" variant="ghost" aria-pressed={!only} onPress={() => attention(false)}>
                  {t("knFacts")} {matches.length}
                </Button>
                <Button size="sm" variant="ghost" aria-pressed={only} onPress={() => attention(true)}>
                  {t("knIssue")} {flagged.length}
                </Button>
              </div>
            </div>
            <div className="kn-list" key={JSON.stringify([query, person, only, rows.length])}>
              <Windowed items={rows} label={t("knFacts")} size={36} initialIndex={rows.indexOf(active)}>
                {({ fact: f }) => (
                  <Button
                    key={f.id}
                    variant="ghost"
                    size="sm"
                    className="kn-item"
                    aria-pressed={f === fact}
                    onPress={() => show(f.id)}
                  >
                    <span>
                      <strong dir="auto">{f.title}</strong>
                      <small>
                        {t("knEvents")} · {f.events.length}
                      </small>
                    </span>
                    {issues.has(f.id) ? (
                      <span className="kn-alert" aria-label={t("knIssue")}>
                        <TriangleAlert />
                        {issues.get(f.id)}
                      </span>
                    ) : (
                      !!f.events.length &&
                      checks.has(f.id) && <CheckCircle2 className="kn-ok" aria-label={t("ctPass")} />
                    )}
                  </Button>
                )}
              </Windowed>
            </div>
          </aside>
          {!active || !fact ? (
            <div className="kn-empty">
              {t("knOther")}
              <Button size="sm" variant="secondary" onPress={clear}>
                {t("ctClear")}
              </Button>
            </div>
          ) : (
            <div className="kn-reading" data-events={!!entry}>
              <div className="kn-detail" ref={content}>
                <div className="kn-row">
                  <h2 dir="auto">{fact.title}</h2>
                  <Icon label={t("keEditFact")} run={() => edit({ kind: "fact", fact })}>
                    <Pencil />
                  </Icon>
                </div>
                {fact.notes && (
                  <p className="kn-notes" dir="auto">
                    {fact.notes}
                  </p>
                )}
                <h3>{t("knAtStart")}</h3>
                <Holders key={"initial:" + fact.id} ids={fact.initial} index={index} character={character} />
                <div className="kn-row kn-event-head">
                  <h3>
                    {t("knTimeline")} · {entries.length}
                  </h3>
                  <span className="spacer" />
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!cast.length || eventCount >= knowledgeEventLimit}
                    onPress={() => edit({ kind: "event", fact })}
                  >
                    <Plus />
                    {t("keNewEvent")}
                  </Button>
                </div>
                {!cast.length ? (
                  <small>{t("knNeedCast")}</small>
                ) : !entry ? (
                  <small>{t("knNoEvents")}</small>
                ) : null}
                <div className="kn-timeline" key={fact.id}>
                  <Windowed
                    items={entries}
                    key={JSON.stringify([entries.length, Math.floor(entries.indexOf(entry) / 32)])}
                    label={t("knTimeline")}
                    size={32}
                    initialIndex={entries.indexOf(entry)}
                  >
                    {(row) => {
                      const { anchor, event, position } = row
                      const check = results?.get(event.id)
                      const multiple = event.blockId && (active.counts.get(event.blockId) ?? 0) > 1
                      return (
                        <Button
                          key={event.id}
                          className="kn-card"
                          data-issue={concerns(check)}
                          variant="ghost"
                          aria-pressed={row === entry}
                          onPress={() => {
                            select(event)
                            const box = proof.current
                            if (box) {
                              box.scrollTop = 0
                              if (box.getBoundingClientRect().top >= window.innerHeight - 120)
                                box.scrollIntoView({ block: "start" })
                            }
                          }}
                        >
                          <span className="kn-row kn-source">
                            <small>
                              {anchor
                                ? anchor.label + " · " + anchor.scene.title + "  /  " + anchor.line
                                : t("keUnplaced")}
                            </small>
                            {multiple && <small title={t("knOrder")}>#{position}</small>}
                            <span className="spacer" />
                            {check &&
                              (concerns(check) ? (
                                <TriangleAlert className="kn-alert" aria-label={t("knIssue")} />
                              ) : (
                                <CheckCircle2 className="kn-ok" aria-label={t("ctPass")} />
                              ))}
                          </span>
                          <EventLabel index={index} event={event} />
                          {anchor && (
                            <span className="kn-quote" dir="auto">
                              {anchor.block.text.trim().slice(0, 512) || t("emptyBlock")}
                            </span>
                          )}
                        </Button>
                      )
                    }}
                  </Windowed>
                </div>
              </div>
              {entry && (
                <div ref={proof} className="kn-side">
                  <KnowledgeProof
                    key={JSON.stringify([fact.id, entry.event.id, mode])}
                    project={project}
                    fact={fact}
                    index={index}
                    entry={entry}
                    check={results?.get(entry.event.id)}
                    mode={mode}
                    character={character}
                    replay={replay}
                    go={go}
                    retry={() => retry(fact.id)}
                    edit={() => edit({ kind: "event", fact, value: entry.event })}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {form?.kind === "fact" && (
        <FactEditor
          project={project}
          fact={form.fact}
          save={(next) => saved(next)}
          close={close}
          remove={() => {
            if (form.fact) change(removeFact(project, form.fact.id))
            close()
          }}
        />
      )}
      {form?.kind === "event" && (
        <KnowledgeEditor
          project={project}
          fact={form.fact}
          value={form.value}
          blockId={form.value?.blockId ?? (project.paged ? initial?.blockId : undefined)}
          person={person || undefined}
          save={saved}
          close={close}
          remove={() =>
            saved({ ...form.fact, events: form.fact.events.filter((e) => e.id !== form.value?.id) })
          }
        />
      )}
    </section>
  )
}
