import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Modal } from "@heroui/react"
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  ChevronRight,
  CircleAlert,
  Clock3,
  Copy,
  Download,
  ListFilter,
  ListChecks,
  ListRestart,
  MessageSquareText,
  Pencil,
  Play,
  Plus,
  Radio,
  Redo2,
  Search,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import { move, uid, type Project, type ResponseEvent, type ResponseVariant } from "./model"
import { Icon, Popup } from "./ui"
import { Windowed } from "./Windowed"
import { variableIndex, effectLabel, testLabel } from "./stateModel"
import {
  eventProblems,
  lineProblem,
  policies,
  responseIndex,
  withEvent,
  type Index,
  type LinkedLine,
} from "./responseDeskModel"
import { EventForm, ResponseForm } from "./ResponseForms"
import { ResponseRehearsal } from "./ResponseRehearsal"
import { ResponseTrace } from "./ResponseTrace"
import { ResponseChecks } from "./ResponseChecks"
import { ResponseCapture } from "./ResponseCapture"
import type { Recording } from "./responseTraceModel"
import { ResponseDelivery } from "./ResponseDelivery"
import "./response-desk.css"

type Props = {
  source?: { index: Index; remember: (rows: LinkedLine[]) => void; failed: (error: unknown) => void }
  controls?: ReactNode
  busy?: boolean
  save?: () => void
  project: Project
  change: (p: Project) => void
  close: () => void
  flush: () => Promise<Project>
  initial: { eventId?: string; variantId?: string; lineIds?: string[] }
  undo: (redo: boolean) => void
  canUndo: boolean
  canRedo: boolean
  open: (sceneId: string, blockId: string) => void
}
type Form = "new" | "settings" | "delete" | "add" | "edit" | "remove" | "export" | "trace" | "checks" | "capture"

function revealEntry(row: HTMLElement | null) {
  const area = row?.parentElement
  if (!row || !area) return
  const bounds = row.getBoundingClientRect()
  const rect = area.getBoundingClientRect()
  if (bounds.top < rect.top) area.scrollTop += bounds.top - rect.top
  else if (bounds.bottom > rect.bottom) area.scrollTop += bounds.bottom - rect.bottom
}
function Preview({ variant, index }: { variant: ResponseVariant; index: Index }) {
  const t = useT()
  const item = index.byId.get(variant.lineIds[0])
  const issue = variant.lineIds.some((id) => lineProblem(index, id))
  return (
    <>
      <span className="rs-priority" title={t("rsPriority")}>
        {variant.priority}
      </span>
      <span className="rs-preview">
        <span className="rs-preview-head">
          <strong dir="auto">
            {item?.color && <i className="rs-speaker" style={{ backgroundColor: item.color }} />}
            {item?.name || t(item?.issue ?? "rsGone")}
          </strong>
          {issue && <CircleAlert className="rs-danger" aria-label={t("rsBroken")} />}
          {variant.logic && <ListFilter aria-label={t("revRules")} />}
          {variant.once && <small>×1</small>}
          {variant.cooldownMs > 0 && (
            <small>
              <Clock3 />
              {variant.cooldownMs / 1000}s
            </small>
          )}
          {variant.lineIds.length > 1 && (
            <small>
              <MessageSquareText />
              {variant.lineIds.length}
            </small>
          )}
        </span>
        <span className="rs-quote" dir="auto">
          {item?.block.text || t(item?.issue ?? "rsGone")}
        </span>
      </span>
      <ChevronRight className="rs-point" />
    </>
  )
}
function Inspector({
  project,
  index,
  variant,
  open,
}: {
  project: Project
  index: Index
  variant: ResponseVariant
  open: Props["open"]
}) {
  const t = useT()
  const { logic } = variant
  const byId = variableIndex(project.variables)
  return (
    <>
      <div className="rs-meta">
        <span>
          {t("rsPriority")} <b>{variant.priority}</b>
        </span>
        {variant.once && <span>{t("rsOnce")}</span>}
        {variant.cooldownMs > 0 && (
          <span>
            {t("rsCooldown")} <b>{variant.cooldownMs / 1000}</b>
          </span>
        )}
      </div>
      {logic && logic.tests.length > 0 && (
        <section className="rs-details">
          <h4>
            {t("rsBeforeResponse")} · {t(logic.mode === "all" ? "allTests" : "anyTests")}
          </h4>
          {logic.tests.map((test, i) => (
            <div key={i}>{testLabel(byId.get(test.variable)!, test, t)}</div>
          ))}
        </section>
      )}
      <section className="rs-details">
        <h4>
          {t("rsSource")} · {variant.lineIds.length}
        </h4>
        {variant.lineIds.map((id, i) => {
          const item = index.byId.get(id)
          const issue = lineProblem(index, id)
          return (
            <div key={id} className="rs-line">
              <div className="rs-bar">
                <strong dir="auto">
                  {item?.color && <i className="rs-speaker" style={{ backgroundColor: item.color }} />}
                  {item?.name || i + 1}
                </strong>
                {item && (
                  <Icon label={t("rsLaunch") + " · " + (i + 1)} run={() => open(item.scene.id, id)}>
                    <ArrowUpRight />
                  </Icon>
                )}
              </div>
              {issue && <span className="rs-danger">{t(issue)}</span>}
              {item && (
                <>
                  <p dir="auto">{item.block.text}</p>
                  <small dir="auto">{item.scene.title}</small>
                </>
              )}
            </div>
          )
        })}
      </section>
      {logic && logic.effects.length > 0 && (
        <section className="rs-details">
          <h4>{t("rsAfterResponse")}</h4>
          {logic.effects.map((effect, i) => (
            <div key={i}>{effectLabel(byId.get(effect.variable)!, effect, t)}</div>
          ))}
        </section>
      )}
    </>
  )
}
export default function ResponseDesk({
  source, controls, busy, save,
  project,
  change,
  close,
  flush,
  initial,
  undo,
  canUndo,
  canRedo,
  open,
}: Props) {
  const t = useT()
  const [active, select] = useState(initial.eventId)
  const [focus, choose] = useState(initial.variantId)
  const [query, search] = useState("")
  const [form, setForm] = useState<Form>()
  const [testing, rehearse] = useState(false)
  const [recording, remember] = useState<Recording>()
  const [extension, extend] = useState<Recording>()
  const [seed, pending] = useState(initial.lineIds ?? [])
  useLayoutEffect(() => {
    if (!save || form) return
    const handle = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.isComposing || e.defaultPrevented) return
      if (!(e.target instanceof HTMLElement) || !e.target.closest('[role="dialog"]')?.matches(".rs-workspace")) return
      if (e.key.toLowerCase() === "s") {
        e.preventDefault()
        if (!busy) save()
      } else if (e.key.toLowerCase() === "z" && !testing && !e.target.closest("input,textarea")) {
        e.preventDefault()
        undo(e.shiftKey)
      }
    }
    window.addEventListener("keydown", handle)
    return () => window.removeEventListener("keydown", handle)
  }, [busy, save, form, testing, undo])
  const index = useMemo(() => source?.index ?? responseIndex(project), [source?.index, project])
  const events = project.responses ?? []
  const event = events.find((e) => e.id === active) ?? events[0]
  const current = event?.variants.find((v) => v.id === focus) ?? event?.variants[0]
  const at = event?.variants.indexOf(current) ?? -1
  const term = query.trim().toLowerCase()
  const hits = term
    ? events.filter((e) => e.key.toLowerCase().includes(term) || e.description.toLowerCase().includes(term))
    : events
  const problems = useMemo(
    () => new Map((project.responses ?? []).map((e) => [e.id, eventProblems(index, e)])),
    [project.responses, index],
  )
  const canAdd = events.reduce((n, e) => n + e.variants.length, 0) < 10000 && event?.variants.length < 500
  const eventList = useRef<HTMLDivElement>(null)
  const variantList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    revealEntry(eventList.current?.querySelector('[aria-pressed="true"]') ?? null)
  }, [event, query])
  useLayoutEffect(() => {
    revealEntry(variantList.current?.querySelector('[aria-pressed="true"]') ?? null)
  }, [current, testing, at])
  const cancel = () => setForm(undefined)
  function inspect(eventId: string, id?: string) {
    select(eventId)
    choose(id)
    rehearse(false)
    cancel()
  }
  function apply(e: ResponseEvent, id?: string) {
    change(withEvent(project, e))
    inspect(e.id, id)
  }
  function shift(delta: number) {
    apply({ ...event, variants: move(event.variants, at, delta) }, current.id)
  }
  function duplicate() {
    const id = uid()
    const variants = event.variants.slice()
    variants.splice(at + 1, 0, { ...current, id })
    apply({ ...event, variants }, id)
  }
  function remove() {
    if (form === "delete") {
      const rest = events.filter((e) => e.id !== event.id)
      change({ ...project, responses: rest.length ? rest : undefined })
      select(rest[Math.min(events.indexOf(event), rest.length - 1)]?.id)
      choose(undefined)
      cancel()
    } else {
      const variants = event.variants.filter((v) => v.id !== current.id)
      apply({ ...event, variants }, variants[Math.min(at, variants.length - 1)]?.id)
    }
  }
  const add = (
    <Button size="sm" isDisabled={!canAdd} onPress={() => setForm("add")}>
      <Plus />
      {t("rsAddResponse")}
    </Button>
  )
  return (
    <>
      <Modal.Backdrop
        isOpen
        isDismissable={!form && !busy}
        onOpenChange={(v) => {
          if (!v && !form) close()
        }}
      >
        <Modal.Container size="lg" placement="center" scroll="inside" className="rs-shell">
          <Modal.Dialog aria-label={t("rsTitle")} className="rs-dialog rs-workspace">
            <Modal.Header>
              <Radio />
              <Modal.Heading>{t("rsTitle")}</Modal.Heading>
              <small className="rs-project ellipsis">
                {project.title} · {t("revision")} #{project.revision}
              </small>
              <span className="spacer" />
              <Icon label={t("undo")} disabled={busy || testing || !canUndo} run={() => undo(false)}>
                <Undo2 />
              </Icon>
              <Icon label={t("redo")} disabled={busy || testing || !canRedo} run={() => undo(true)}>
                <Redo2 />
              </Icon>
              <Button
                variant="tertiary"
                size="sm"
                isDisabled={!event && !recording}
                onPress={() => setForm("trace")}
              >
                <ListRestart />
                {t("rbTitle")}
              </Button>
              <Button variant="tertiary" size="sm" onPress={() => setForm("checks")}>
                <ListChecks />
                {t("rcTitle")}
              </Button>
              <Button variant="tertiary" size="sm" onPress={() => setForm("capture")}>
                <Activity />
                {t("glTitle")}
              </Button>
              <Button variant="secondary" size="sm" isDisabled={!event} onPress={() => setForm("export")}>
                <Download />
                {t("rsRelease")}
              </Button>
              {controls}
              <Icon label={t("close")} disabled={busy} run={close}>
                <X />
              </Icon>
            </Modal.Header>
            <Modal.Body>
              <aside className="rs-events" inert={busy}>
                <div className="rs-bar">
                  <h3>
                    {t("rsEvents")} <small>{events.length}</small>
                  </h3>
                  <span className="spacer" />
                  <Button
                    size="sm"
                    variant="tertiary"
                    isDisabled={events.length >= 1000}
                    onPress={() => setForm("new")}
                  >
                    <Plus />
                    {t("rsNewEvent")}
                  </Button>
                </div>
                <div className="rs-find">
                  <Search />
                  <Input
                    value={query}
                    aria-label={t("rsSearchResponse")}
                    placeholder={t("rsSearchResponse")}
                    onChange={(e) => search(e.target.value)}
                  />
                </div>
                <div ref={eventList} className="rs-event-list">
                  <Windowed
                    items={hits}
                    key={query}
                    label={t("rsEvents")}
                    size={36}
                    cursor={{ index: hits.indexOf(event), select: (e) => inspect(e.id) }}
                  >
                    {(e) => (
                      <Button
                        key={e.id}
                        variant="ghost"
                        aria-pressed={e === event}
                        onPress={() => {
                          if (e !== event) inspect(e.id)
                        }}
                      >
                        <AudioLines />
                        <span className="ellipsis" title={e.key}>
                          {e.key}
                        </span>
                        {problems.get(e.id) ? (
                          <CircleAlert className="rs-danger" aria-label={t("rsBroken")} />
                        ) : null}
                        <small>{e.variants.length}</small>
                      </Button>
                    )}
                  </Windowed>
                  {!hits.length && term && <small>{t("noResults")}</small>}
                </div>
              </aside>
              <div className="rs-content" inert={busy}>
                {seed.length > 0 && (
                  <div className="rs-source rs-bar">
                    <MessageSquareText />
                    <b>
                      {t("rsSource")} · {seed.length}
                    </b>
                    <span className="ellipsis">{index.byId.get(seed[0])?.block.text}</span>
                    <span className="spacer" />
                    {event && add}
                    <Icon label={t("clear")} run={() => pending([])}>
                      <X />
                    </Icon>
                  </div>
                )}
                {!event ? (
                  <section className="rs-placeholder">
                    <Radio />
                    <h3>{t("rsTitle")}</h3>
                    <p>{t("rsEmptyResponse")}</p>
                    <Button onPress={() => setForm("new")}>
                      <Plus />
                      {t("rsNewEvent")}
                    </Button>
                  </section>
                ) : (
                  <>
                    <div className="rs-heading">
                      <div className="rs-bar">
                        <h2 className="ellipsis" title={event.key}>
                          {event.key}
                        </h2>
                        {!testing && (
                          <>
                            <Icon label={t("rsEditEvent")} run={() => setForm("settings")}>
                              <SlidersHorizontal />
                            </Icon>
                            <Icon label={t("rsDeleteEvent")} run={() => setForm("delete")}>
                              <Trash2 />
                            </Icon>
                          </>
                        )}
                        <span className="spacer" />
                        <Button
                          size="sm"
                          variant={testing ? "secondary" : "tertiary"}
                          onPress={() => rehearse(!testing)}
                        >
                          {testing ? <MessageSquareText /> : <Play />}
                          {t(testing ? "rsVariants" : "rsTest")}
                        </Button>
                      </div>
                      {event.description && (
                        <p dir="auto" title={event.description}>
                          {event.description}
                        </p>
                      )}
                      <div className="rs-meta">
                        <span>
                          {t("rsPolicy")} <b>{t(policies[event.policy])}</b>
                        </span>
                        {event.cooldownMs > 0 && (
                          <span>
                            <Clock3 />
                            {event.cooldownMs / 1000}s
                          </span>
                        )}
                        {!!problems.get(event.id) && (
                          <span className="rs-danger">
                            {t("rsBroken")} · {problems.get(event.id)}
                          </span>
                        )}
                      </div>
                    </div>
                    {testing ? (
                      <ResponseRehearsal
                        key={event.id}
                        extend={(seed, steps) => {
                          extend({
                            trace: { seed, steps: steps.map((step) => ({ ...step, key: event.key })) },
                            current: steps.length - 1,
                          })
                          setForm("trace")
                        }}
                        project={project}
                        event={event}
                        index={index}
                        flush={flush}
                        inspect={(id) => inspect(event.id, id)}
                      />
                    ) : (
                      <div className={"rs-body" + (current ? "" : " rs-empty")}>
                        <section className="rs-responses">
                          <div className="rs-bar">
                            <h3>
                              {t("rsVariants")} <small>{event.variants.length}</small>
                            </h3>
                            <span className="spacer" />
                            {!seed.length && add}
                          </div>
                          <div ref={variantList} className="rs-list">
                            <Windowed
                              items={event.variants}
                              key={event.id}
                              label={t("rsVariants")}
                              size={32}
                              cursor={{ index: at, select: (v) => choose(v.id) }}
                            >
                              {(v) => (
                                <Button
                                  key={v.id}
                                  variant="ghost"
                                  aria-pressed={v === current}
                                  onPress={() => choose(v.id)}
                                >
                                  <Preview index={index} variant={v} />
                                </Button>
                              )}
                            </Windowed>
                            {!current && (
                              <div className="rs-placeholder">
                                <MessageSquareText />
                                <p>{t("rsNoLines")}</p>
                                <small>{t("rsVariantsHint")}</small>
                              </div>
                            )}
                          </div>
                        </section>
                        {current && (
                          <section className="rs-inspector">
                            <div className="rs-bar">
                              <Button size="sm" variant="secondary" onPress={() => setForm("edit")}>
                                <Pencil />
                                {t("rsEdit")}
                              </Button>
                              <span className="spacer" />
                              <Icon label={t("up")} disabled={at === 0} run={() => shift(-1)}>
                                <ArrowUp />
                              </Icon>
                              <Icon
                                label={t("down")}
                                disabled={at === event.variants.length - 1}
                                run={() => shift(1)}
                              >
                                <ArrowDown />
                              </Icon>
                              <Icon label={t("duplicate")} disabled={!canAdd} run={duplicate}>
                                <Copy />
                              </Icon>
                              <Icon label={t("rsRemove")} run={() => setForm("remove")}>
                                <Trash2 />
                              </Icon>
                            </div>
                            <div key={current.id} className="rs-focus">
                              <Inspector index={index} project={project} variant={current} open={open} />
                            </div>
                          </section>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {form === "capture" && (
        <ResponseCapture
          project={project}
          index={index}
          flush={flush}
          close={cancel}
          open={(lineId) => {
            const line = index.byId.get(lineId)
            if (line) open(line.scene.id, lineId)
          }}
          inspect={(next) => {
            extend(next)
            setForm("trace")
          }}
        />
      )}
      {form === "checks" && (
        <ResponseChecks
          id={project.id}
          flush={flush}
          close={cancel}
          open={(lineId) => {
            const line = index.byId.get(lineId)
            if (line) open(line.scene.id, lineId)
          }}
          inspect={(next) => {
            extend(next)
            setForm("trace")
          }}
        />
      )}
      {form === "trace" && (
        <ResponseTrace
          project={project}
          index={index}
          eventId={event?.id}
          flush={flush}
          initial={extension ?? recording}
          previous={extension ? recording : undefined}
          close={(next, eventId, variantId) => {
            remember(next)
            extend(undefined)
            if (eventId) {
              search("")
              inspect(eventId, variantId)
            } else cancel()
          }}
        />
      )}
      {(form === "new" || form === "settings") && (
        <EventForm
          events={events}
          original={form === "settings" ? event : undefined}
          close={cancel}
          commit={(next) => {
            search("")
            apply(next, form === "new" ? undefined : current?.id)
            if (seed.length && form === "new") setForm("add")
          }}
        />
      )}
      {event && (form === "add" || form === "edit") && (
        <ResponseForm
          rememberRows={source?.remember}
          failed={source?.failed}
          project={project}
          event={event}
          index={index}
          seed={seed}
          original={form === "edit" ? current : undefined}
          close={cancel}
          save={(p, id) => {
            change(p)
            inspect(event.id, id)
            if (form === "add") pending([])
          }}
        />
      )}
      {(form === "delete" || form === "remove") && (
        <Popup
          title={t(form === "delete" ? "rsDeleteEvent" : "rsRemove")}
          danger
          close={cancel}
          button={t("delete")}
          submit={remove}
        >
          <strong>{event.key}</strong>
          {form === "remove" && <p>{index.byId.get(current.lineIds[0])?.block.text}</p>}
          <small>{t("rsDeleteHelp")}</small>
        </Popup>
      )}
      {event && form === "export" && (
        <ResponseDelivery
          project={project}
          event={event}
          index={index}
          flush={flush}
          close={cancel}
          inspect={(eventId, lineId) => {
            search("")
            inspect(
              eventId,
              events.find((e) => e.id === eventId)?.variants.find((v) => v.lineIds.includes(lineId))?.id,
            )
          }}
        />
      )}
    </>
  )
}
