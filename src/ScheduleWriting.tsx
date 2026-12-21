import { useEffect, useRef, useState, type ReactNode } from "react"
import { Button, Spinner } from "@heroui/react"
import { BookOpen, Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { call, type Failure } from "./api"
import { useT, failure } from "./i18n"
import { Icon, Popup } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { writingScene, type WritingSet, type WritingStep, type WritingVisit } from "./scheduleWritingModel"
import type { SceneContent } from "./draftJournal"
import type { ScriptPlace } from "./scriptPlace"

type Session = {
  id: string
  revision: number
  set: WritingSet
  render: (visit: WritingVisit) => ReactNode
  finish: (revision: number, stale: boolean) => void
  denied?: () => void
}

// Retain only the ordered IDs, labels and caret locations across scenes.
// The full scene writer owns the active draft, receipt recovery and undo.
export function ScheduleWriting({ id, revision, set, render, finish, denied }: Session) {
  const t = useT()
  const [cursor, open] = useState({ index: set.path ? set.rows.length - 1 : 0, version: revision })
  const { index, version } = cursor
  const [rows, update] = useState(set.rows)
  const row = rows[index]
  const positions = useRef(new Map<string, ScriptPlace>())
  const [loaded, receive] = useState<{ content: SceneContent; place?: ScriptPlace }>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const task = new AbortController()
    const { signal } = task
    const target = { id, revision: version, sceneId: row.id }
    async function read() {
      const [content, brief] = await Promise.all([
        call<SceneContent>("scriptScene", { ...target, position: row.index }, signal),
        set.path ? { unchanged: true } : call<{ unchanged?: boolean }>("sceneBrief", { ...target, knownVersion: row.version }, signal),
      ])
      if (!brief.unchanged) throw { code: "saChanged" }
      const place = writingScene(row, version, content, positions.current.get(row.id))
      if (!signal.aborted) receive({ content, place })
    }
    void read().catch((e) => {
      if (signal.aborted) return
      if ((e as Failure)?.code === "forbidden") denied?.()
      fail(e)
    })
    return () => task.abort()
  }, [id, row, version, attempt, set.path])

  function leave(
    nextRevision: number,
    position?: ScriptPlace,
    next?: number,
    visible?: { id: string; title: string },
  ) {
    if (next === undefined) return finish(nextRevision, false)
    if (visible && visible.title !== row.title && visible.id === row.id)
      update(rows.map((item) => (item.id === row.id ? { ...item, title: visible.title } : item)))
    if (position?.sceneId === row.id) positions.current.set(row.id, position)
    receive(undefined)
    open({ version: nextRevision, index: next })
  }
  if (loaded) return render({ ...loaded, step: { label: set.label, rows, index, path: set.path }, leave })
  const changed = (error as { code?: string })?.code === "saChanged"
  const stale = changed || (error as Failure)?.code === "conflict"
  return (
    <Popup title={t(set.path ? "rpEdit" : "axWork")} close={() => finish(version, stale)}>
      <strong dir="auto">{row.title}</strong>
      {!error ? (
        <Spinner aria-label={t("loading")} />
      ) : (
        <>
          <p role="alert">{changed ? t("saChanged") : stale ? t("axStale") : failure(t, error)}</p>
          {!stale && (
            <Button
              size="sm"
              onPress={() => {
                fail(undefined)
                retry(attempt + 1)
              }}
            >
              {t("retry")}
            </Button>
          )}
        </>
      )}
      <Button variant="secondary" size="sm" onPress={() => finish(version, stale)}>
        {t("back")} · {t("axTitle")}
      </Button>
    </Popup>
  )
}

export function ScheduleBar({
  step,
  move,
  disabled,
}: {
  step: WritingStep
  move: (index: number) => void
  disabled: boolean
}) {
  const { rows, index, label } = step
  const t = useT()
  const [query, search] = useState<string>()
  const term = query?.trim().toLowerCase()
  const matches = term ? rows.filter((s) => (s.index + 1 + " " + s.title).toLowerCase().includes(term)) : rows
  return (
    <div className="row sw-schedule" role="group" aria-label={t(step.path ? "rpEdit" : "axWork")}>
      <Button
        variant="ghost"
        size="sm"
        isDisabled={disabled}
        onPress={() => search("")}
        aria-label={t("cbSelection")}
      >
        <BookOpen size={15} />
        <span className="ellipsis" title={label}>
          {label}
        </span>
        <ChevronDown size={14} />
      </Button>
      <span className="spacer" />
      <span className="flow-index">
        {index + 1} / {rows.length}
      </span>
      <Icon label={t("previous")} disabled={disabled || !index} run={() => move(index - 1)}>
        <ChevronLeft />
      </Icon>
      <Icon label={t("next")} disabled={disabled || index + 1 === rows.length} run={() => move(index + 1)}>
        <ChevronRight />
      </Icon>
      {query !== undefined && (
        <Popup title={t("cbSelection") + " · " + rows.length} close={() => search(undefined)}>
          <WorldSearch label={t("filterScenes")} value={query} update={search} />
          {!matches.length && <small>{t("noResults")}</small>}
          <div className="sw-set-list">
            <Windowed
              key={term}
              items={matches}
              size={16}
              label={t("scenes")}
              initialIndex={term ? 0 : index}
            >
              {(row, visit) => (
                <Button
                  key={visit + "/" + row.id}
                  size="sm"
                  variant={row === rows[index] ? "secondary" : "ghost"}
                  aria-current={row === rows[index] ? "step" : undefined}
                  onPress={() => {
                    search(undefined)
                    if (row !== rows[index]) move(rows.indexOf(row))
                  }}
                >
                  <small>{row.index + 1}</small>
                  <span className="ellipsis" dir="auto">
                    {row.title}
                  </span>
                  {row === rows[index] && <Check size={14} />}
                </Button>
              )}
            </Windowed>
          </div>
        </Popup>
      )}
    </div>
  )
}
