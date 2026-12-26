import { useId, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, SearchField, Spinner, Tabs } from "@heroui/react"
import { ChevronDown, ChevronLeft, ChevronRight, Mic, UserRound } from "lucide-react"
import { call, revisionCommitter, type Failure } from "./api"
import { historyAt, recordEdit, type DialogueHistory } from "./dialogueHistory"
import type { SavedRevision } from "./ScriptRewrite"
import type { SceneContent } from "./draftJournal"
import type { UnsentEdits } from "./sceneDraft"
import { failure, useGridLabels, useT } from "./i18n"
import type { Voice } from "./model"
import { Chapter } from "./ReadingChapter"
import { blankDraft, type Draft, type RecordingSeed, type RecordingSource } from "./recordingModel"
import { Recordings, type RecordingPlace } from "./Recordings"
import { useRecordingQueue } from "./recordingQueue"
import { runtimeLocales, validRuntimeLocale } from "./runtimeText"
import { FindPerson, RecordingStatus, TargetLanguage } from "./ScriptLineFilters"
import { Icon, Picker, Popup, SelectionMark, renderTab, tabPanel } from "./ui"
import { Windowed } from "./Windowed"
import "./script-recording.css"

export type DialogueRecording = { source: RecordingSource; seed: RecordingSeed }

type Props = {
  dialogue?: DialogueRecording
  unsentEdits?: UnsentEdits
  position: React.RefObject<RecordingPlace | undefined>
  id: string
  revision: number
  current?: SceneContent
  speaker?: string
  voice?: Voice
  locale?: string
  history: React.RefObject<DialogueHistory | undefined>
  saved: (previous: number, receipt: SavedRevision) => void
  close: (changed: boolean) => void
}
type Filters = {
  person?: { id: string; name: string }
  scope: string
  voice: string
  query: string
  translated: boolean
  language: string
  limit: number
  offset: number
}
type Place = { sceneId: string; lineId: string; position: number }

export default function ScriptRecording({
  position, dialogue, id, revision: initialRevision, current, speaker, voice, locale, history, saved, close, unsentEdits,
}: Props) {
  const [saveRecording] = useState(revisionCommitter)
  const t = useT()
  const leave = useRef<(() => void) | null>(null)
  const [place, inspect] = useState<Place>()
  const [project, load] = useState<RecordingSource>(() =>
    dialogue?.source ?? { id, revision: initialRevision, characters: [], scenes: [] },
  )
  const { revision } = project
  const [dirty, mark] = useState(false)
  const tags = useMemo(() => (current ? runtimeLocales({ scenes: [current.scene] }) : []), [current])
  // Keep the role and batch when returning from a draft or issued session.
  const [filters, filter] = useState<Filters>(() => {
    const role = speaker || current?.scene.blocks.find((b) => b.kind === "dialogue" && b.speaker)?.speaker
    return {
      person: role ? { id: role, name: current?.speakers[role] || role } : undefined,
      scope: "all",
      voice: voice ?? "all",
      query: "",
      translated: !!locale,
      language: locale || tags[0] || "",
      limit: 100,
      offset: 0,
    }
  })
  useEffect(() => {
    // The tooltip on the source button may still own Escape after the
    // scene closes. Leave nested dialogs and open fields in control.
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        !(event.target instanceof Element) ||
        event.target.closest('[aria-expanded="true"]') ||
        !event.target.closest('[role="dialog"]')?.classList.contains("pg-studio")
      ) return
      event.preventDefault()
      event.stopPropagation()
      leave.current?.()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [])
  useEffect(() => {
    if (!dirty) return
    const guard = (event: Event) => {
      event.preventDefault()
      if (!place) leave.current?.()
    }
    window.addEventListener("plotema:before-close", guard)
    return () => window.removeEventListener("plotema:before-close", guard)
  }, [dirty, place])

  function publish(result: SavedRevision & RecordingSource) {
    saved(revision, { id, revision: result.revision, updatedAt: result.updatedAt })
    load(result)
  }

  async function commit(
    action: "recordingAudioLink" | "recordingApply",
    sessionId: string,
    version: number,
    expected: number,
    fields: { lineIds: string[] } | { readIds: string[]; fit: boolean },
  ) {
    if (expected !== revision) throw { code: "conflict" }
    const result = await saveRecording<SavedRevision & RecordingSource>(action, {
      id, sessionId, version, revision, ...fields,
    })
    const next = recordEdit(historyAt(history.current, id, revision), result, undefined, {
      sessionId, version,
      label: action === "recordingApply" ? "recApply" : "waLink",
      count: "lineIds" in fields ? fields.lineIds.length : fields.readIds.length,
    })
    if (!next) throw { code: "conflict" }
    if (revision !== result.revision) {
      history.current = next
      publish(result)
    }
    return result
  }

  async function prepare({ speaker, plan }: Pick<Draft, "speaker" | "plan">) {
    const lineIds = [...new Set(plan.reads.flatMap((r) => [r.lineId, r.cueId]).filter(Boolean))]
    load(
      await call<RecordingSource>("recordingSource", {
        id,
        revision,
        lineIds,
        locale: plan.locale,
        speaker: speaker || undefined,
      }),
    )
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={!!place}
      onOpenChange={(open) => {
        if (!open) leave.current?.()
      }}
    >
      <Modal.Container placement="center" size="full">
        <Modal.Dialog aria-label={t("recordings")} className="pg-studio">
          <Recordings
            unsentEdits={unsentEdits}
            position={position}
            seed={dialogue?.seed}
            project={project}
            visible
            onDirty={mark}
            flush={async () => ({ revision })}
            apply={(sessionId, version, expected, lineIds) =>
              commit("recordingApply", sessionId, version, expected, { lineIds })
            }
            applyAudio={(sessionId, version, expected, readIds, fit) =>
              commit("recordingAudioLink", sessionId, version, expected, { readIds, fit })
            }
            go={(sceneId, lineId) => {
              const position = project.positions?.[project.scenes.findIndex((s) => s.id === sceneId)]
              if (position !== undefined) inspect({ sceneId, lineId, position })
            }}
            paged={{
              leave,
              prepare,
              travel: { history, restored: publish },
              close: () => close(revision !== initialRevision),
              select: (start, busy, catalog, count) => (
                <Selection
                  id={id}
                  revision={revision}
                  current={current}
                  tags={tags}
                  catalog={catalog}
                  count={count}
                  busy={busy}
                  filters={filters}
                  change={(patch) => filter((prev) => ({ ...prev, offset: 0, ...patch }))}
                  start={start}
                />
              ),
            }}
          />
          {place && <Context id={id} revision={revision} place={place} close={() => inspect(undefined)} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Context({
  id,
  revision,
  place,
  close,
}: Pick<Props, "id" | "revision"> & { place: Place; close: () => void }) {
  const t = useT()
  const page = useRef<HTMLDivElement>(null)
  const [content, show] = useState<SceneContent>()
  const [error, fail] = useState<Failure>()
  const { sceneId, position, lineId } = place
  useEffect(() => {
    let active = true
    void call<SceneContent>("scriptScene", { id, revision, sceneId, position }).then(
      (value) => {
        if (active) show(value)
      },
      (e) => {
        if (active) fail(e)
      },
    )
    return () => {
      active = false
    }
  }, [id, revision, position, sceneId])
  useLayoutEffect(() => {
    page.current?.querySelector("[data-current-line]")?.scrollIntoView({ block: "center" })
  }, [content])
  return (
    <Popup title={t("gmHome")} wide close={close}>
      {error ? (
        <p role="alert">{failure(t, error)}</p>
      ) : content ? (
        <div ref={page} className="read-page pg-rec-context">
          <Chapter
            scene={content.scene}
            index={position}
            cast={new Map(Object.entries(content.speakers))}
            numbered={false}
            visits={false}
            focus={lineId}
          />
        </div>
      ) : (
        <Spinner aria-label={t("loading")} />
      )}
    </Popup>
  )
}

function Selection({
  id,
  revision,
  current,
  tags,
  busy,
  filters,
  catalog,
  count,
  change: update,
  start,
}: Pick<Props, "id" | "revision" | "current"> & {
  tags: string[]
  busy: boolean
  filters: Filters
  catalog: React.ReactNode
  count: number
  change: (patch: Partial<Filters>) => void
  start: (value: Draft) => void
}) {
  const t = useT()
  const grid = useGridLabels()
  const [picking, pick] = useState(false)
  const panelId = useId()
  const [view, browse] = useState(count ? "sessions" : "lines")
  const [excluded, omit] = useState(new Set<string>())
  function change(patch: Partial<Filters>) {
    browse("lines")
    omit(new Set())
    update(patch)
  }
  const { person, scope, query, voice, translated, language, offset, limit } = filters
  const locale = translated ? language.trim() : ""
  const ready = !!person && (!translated || validRuntimeLocale(locale))
  const sceneId = scope === "scene" ? current?.scene.id : undefined
  const { batch, error } = useRecordingQueue(id, revision, {
    speaker: ready ? person.id : undefined,
    sceneId, query, locale, offset, limit,
    voice: voice !== "all" ? voice : undefined,
  })

  const selected = batch?.lineIds.filter((id) => !excluded.has(id)) ?? []
  const end = offset + (batch?.lineIds.length ?? 0)
  const search = t(translated ? "pgSearchPair" : "findQuery")
  return (
    <>
      <aside className="rec-cast pg-rec-options" aria-label={t("recNew")}>
        <h2>{t("recNew")}</h2>
        <div className="pg-rec-speaker">
          <small>{t("speakerLabel")}</small>
          <Button
            variant="secondary"
            aria-label={person?.name ? t("speaker") + " · " + person.name : t("speaker")}
            onPress={() => pick(true)}
          >
            <UserRound size={16} />
            <span className="ellipsis">{person?.name || t("speaker")}</span>
            <ChevronDown size={16} />
          </Button>
        </div>
        <div className="pg-rec-pair">
          <Picker
            label={t("script")}
            value={scope}
            options={current ? { all: t("readAll"), scene: t("saScene") } : { all: t("readAll") }}
            change={(scope) => change({ scope })}
          />
          <Picker
            label={t("language")}
            value={translated ? "target" : "original"}
            options={{ original: t("locOriginal"), target: t("translation") }}
            change={(v) => change({ translated: v === "target", voice: "all" })}
          />
        </div>
        {translated && (
          <TargetLanguage value={language} tags={tags} change={(language) => change({ language })} />
        )}
        <Picker
          label={t("pgTake")}
          value={voice}
          options={{ all: t("all"), pending: t("pending"), recorded: t("recorded"), pickup: t("pickup") }}
          change={(voice) => change({ voice })}
        />
        <SearchField aria-label={search} value={query} onChange={(query) => change({ query })}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder={search} maxLength={160} />
            <SearchField.ClearButton aria-label={t("clear")} />
          </SearchField.Group>
        </SearchField>
        <Picker
          label={t("pgRecBatch")}
          value={String(limit)}
          options={Object.fromEntries([25, 50, 100, 250, 500, 1000, 2000].map((n) => [n, String(n)]))}
          change={(v) => change({ limit: Number(v) })}
        />
        <div className="pg-rec-summary">
          <div className="row spread">
            <strong aria-live="polite">
              {batch ? (
                batch.total ? (
                  <>
                    {offset + 1}–{end} / {batch.total}
                  </>
                ) : (
                  t("noResults")
                )
              ) : ready && !error ? (
                <Spinner size="sm" aria-label={t("loading")} />
              ) : (
                t("wgtLines")
              )}
            </strong>
            <div className="row">
              <Icon
                label={t("pgLocPrev")}
                disabled={busy || !batch || !offset}
                run={() => change({ offset: Math.max(0, offset - limit) })}
              >
                <ChevronLeft />
              </Icon>
              <Icon
                label={t("pgLocNext")}
                disabled={busy || !batch || end >= batch.total}
                run={() => change({ offset: end })}
              >
                <ChevronRight />
              </Icon>
            </div>
          </div>
          {batch && batch.first !== null && batch.last !== null && (
            <small>
              {batch.first === batch.last
                ? t("scene") + " " + (batch.first + 1)
                : t("scenes") + " " + (batch.first + 1) + "–" + (batch.last + 1)}
            </small>
          )}
          {!!batch?.unapproved && (
            <small>
              {t("pgRecSkipped")} · {batch.unapproved}
            </small>
          )}
          {translated && <small>{t("recSourceHint")}</small>}
          {!person && <small>{t("recRoleHint")}</small>}
          {error && <p role="alert">{failure(t, error)}</p>}
          <Button
            isDisabled={busy || !selected.length}
            onPress={() => {
              if (person && selected.length) start(blankDraft(person.id, locale, selected))
            }}
          >
            <Mic size={16} />
            {t("recOpen")} · {selected.length}
          </Button>
        </div>
        {picking && (
          <FindPerson
            source={{ id, revision }}
            title={t("speaker")}
            close={() => pick(false)}
            select={(person) => {
              change({ person })
              pick(false)
            }}
          />
        )}
      </aside>
      <div className="pg-rec-library">
        <Tabs selectedKey={view} onSelectionChange={(key) => browse(String(key))}>
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("recHeading")}>
              <Tabs.Tab id="lines" render={renderTab(panelId, "lines")}>
                {t("wgtLines")}
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="sessions" render={renderTab(panelId, "sessions")}>
                {t("recLibrary")} · {count}
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <div className="pg-rec-pane" {...tabPanel(panelId, view)}>
          {view === "sessions" ? (
            catalog
          ) : (
            <div className="pg-rec-lines">
              <header>
                <h2 className="ellipsis">{person?.name || t("speaker")}</h2>
                <small>{locale || t("locOriginal")}</small>
              </header>
              {batch?.lineIds.length ? (
                <>
                  <div className="pg-rec-line pg-rec-head">
                    <SelectionMark
                      label={grid("selectAll")}
                      checked={selected.length === batch.lineIds.length}
                      partial={selected.length > 0 && selected.length < batch.lineIds.length}
                      set={(on) => omit(new Set(on ? [] : batch.lineIds))}
                    />
                    <span>{t("scene")}</span>
                    <span>
                      {t("dialogue")} · {selected.length} / {batch.lineIds.length}
                    </span>
                    <span>{t("pgTake")}</span>
                  </div>
                  <Windowed items={batch.rows} size={25} label={t("wgtLines")}>
                    {(row, i) => {
                      const key = batch.lineIds[i]
                      return (
                        <div className="pg-rec-line" key={key} data-skipped={excluded.has(key) || undefined}>
                          <SelectionMark
                            label={t("dialogue") + " " + (offset + i + 1)}
                            checked={!excluded.has(key)}
                            set={(on) =>
                              omit((prev) => {
                                const next = new Set(prev)
                                if (on) next.delete(key)
                                else next.add(key)
                                return next
                              })
                            }
                          />
                          <small>{String(row.scene).padStart(2, "0")}</small>
                          <span>{row.text}</span>
                          <RecordingStatus voice={row.voice} />
                        </div>
                      )
                    }}
                  </Windowed>
                </>
              ) : ready && !batch && !error ? (
                <Spinner size="sm" aria-label={t("loading")} />
              ) : (
                <p>{!person ? t("recRoleHint") : !ready ? t("recSourceHint") : t("noResults")}</p>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  )
}
