import { useEffect, useMemo, useRef, useState } from "react"
import {
  Button,
  Disclosure,
  Form,
  Input,
  Label,
  Modal,
  Radio,
  RadioGroup,
  SearchField,
  Spinner,
  TextArea,
  TextField,
} from "@heroui/react"
import {
  ArrowDown,
  ArrowUpRight,
  ChartSpline,
  CircleCheck,
  ListChecks,
  RotateCw,
  Users,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { sceneLabel, number, type Project } from "./model"
import type { Frame } from "./PlayState"
import { valueLabel, variableIndex } from "./stateModel"
import {
  addTurns,
  maxTurnChecks,
  turnKey,
  type SelectedTurn,
  outcomes,
  routeArrivals,
  routePoints,
  type TurnArc,
  type RoutePoint,
  type StoryTest,
  type TestRoute,
  type VisitTarget,
} from "./storyTests"
import { level } from "./characterArc"
import { fold } from "./navigation"
import { Windowed } from "./Windowed"
import { CheckpointList } from "./CheckpointList"
import "./captureTest.css"

export type Capture = {
  project: Project
  route: TestRoute
  frame: Frame
  turn?: VisitTarget
  name?: string
}
type Props = {
  capture: Capture
  current: Project
  flush: () => Promise<Project>
  savedTest?: (id: string) => void
  view: (id: string) => void
  close: () => void
}

// Save acknowledgements may advance the revision while the editor is open.
// Any change to the actual playable script requires a fresh capture.
function matches(a: Project, b: Project) {
  return (
    a.id === b.id &&
    a.scenes === b.scenes &&
    a.variables === b.variables &&
    a.startSceneId === b.startSceneId &&
    a.characterArcs === b.characterArcs &&
    a.objectives === b.objectives
  )
}

export type CapturePath = {
  route: TestRoute
  trail: string[]
  status: StoryTest["status"]
  variables: ReturnType<typeof variableIndex>
  people: Map<string, string>
  scenes: Map<string, string>
  sceneNumbers?: Map<string, string>
  prompts: Map<string, string>
  characterArcs?: TurnArc[]
  turn?: VisitTarget
  name?: string
}

function Summary({ route, trail, variables, scenes, sceneNumbers, prompts, status }: CapturePath) {
  const t = useT()
  const first = trail[0]
  const last = trail.at(-1)!
  const values = Object.entries(route.initialValues)
  const label = (id: string, i: number) => sceneNumbers?.get(id) ?? t("qaStep") + " " + number(i)
  return (
    <section className="capture-summary">
      <div className="capture-start">
        <small>{t(route.start ? "qaManual" : "qaAuto")}</small>
        <strong title={scenes.get(first)} className="ellipsis">
          {label(first, 0)} · {scenes.get(first)}
        </strong>
      </div>
      <ArrowDown size={14} />
      <div className="capture-finish">
        <small>
          {t("qaFinish")} · {t(outcomes[status])}
        </small>
        <strong title={scenes.get(last)} className="ellipsis">
          {label(last, trail.length - 1)} · {scenes.get(last)}
        </strong>
      </div>
      <Disclosure className="capture-record">
        <Disclosure.Heading>
          <Disclosure.Trigger type="button" aria-label={t("qaTrace")}>
            <Disclosure.Indicator />
            <span>
              {t("qaSteps")} · {route.path.length}
            </span>
            <span>
              {t("initial")} · {route.initial.length}
            </span>
            <span>
              {t("qaOverrides")} · {values.length}
            </span>
          </Disclosure.Trigger>
        </Disclosure.Heading>
        <Disclosure.Content>
          <Disclosure.Body>
            {!!route.initial.length && (
              <div>
                <b>{t("initial")}</b>
                <Windowed items={route.initial} label={t("initial")} size={8}>
                  {(id) => <code key={id}>{id}</code>}
                </Windowed>
              </div>
            )}
            {!!values.length && (
              <div>
                <b>{t("qaOverrides")}</b>
                <Windowed items={values} label={t("qaOverrides")} size={6}>
                  {([id, value]) => {
                    const v = variables.get(id)
                    return (
                      <div key={id}>
                        {v?.name ?? id} · {v ? valueLabel(v, value, t) : value}
                      </div>
                    )
                  }}
                </Windowed>
              </div>
            )}
            <div>
              <b>{t("qaTrace")}</b>
              <Windowed items={trail} size={7} label={t("qaTrace")}>
                {(id, i) => {
                  return (
                    <div key={i} className="capture-step">
                      <small>{label(id, i)}</small>
                      <span>
                        {scenes.get(id)}
                        {i > 0 && <small>{prompts.get(route.path[i - 1]) || t("continue")}</small>}
                      </span>
                    </div>
                  )
                }}
              </Windowed>
            </div>
          </Disclosure.Body>
        </Disclosure.Content>
      </Disclosure>
    </section>
  )
}

function TurnPicker({
  capture,
  items,
  selected,
  select,
  close,
}: {
  capture: CapturePath
  items: RoutePoint[]
  selected: SelectedTurn[]
  select: (items: RoutePoint[], step?: number) => void
  close: () => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [repeated, choose] = useState<RoutePoint>()
  const { people, scenes, trail } = capture
  const term = fold(query.trim())
  const label = ({ arc, point }: RoutePoint) =>
    [people.get(arc.characterId), arc.title, point.title, scenes.get(point.sceneId!)].join(" · ")
  const filtered = term ? items.filter((item) => fold(label(item)).includes(term)) : items
  const taken = new Set(selected.map(({ item, step }) => turnKey(item, step)))
  const chosen = new Map<RoutePoint, number>()
  for (const { item } of selected) chosen.set(item, (chosen.get(item) ?? 0) + 1)
  const options = repeated ? [repeated] : filtered
  const count = options.reduce((n, item) => n + item.visits.length - (chosen.get(item) ?? 0), 0)
  const over = selected.length + count > maxTurnChecks
  const levels = useMemo(() => (repeated ? routeArrivals(repeated.arc, trail) : []), [repeated, trail])
  return (
    <section className="capture-turn turn-pick">
      <div className="row spread">
        <strong>{t(repeated ? "qtPickVisit" : "qtCheck")}</strong>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onPress={() => (repeated ? choose(undefined) : close())}
        >
          {t(repeated ? "back" : "cancel")}
        </Button>
      </div>
      {count > 1 && (
        <Button
          type="button"
          variant="tertiary"
          size="sm"
          className="turn-batch"
          isDisabled={over}
          onPress={() => select(options)}
        >
          <ListChecks size={15} />
          {t(repeated ? "qtVisits" : term ? "qtMatching" : "qtAll")} · {count}
        </Button>
      )}
      {over && <small role="status">{t("qtLimit")}</small>}
      {repeated ? (
        <>
          <small>{label(repeated)}</small>
          <Windowed items={repeated.visits} size={5} label={t("qtPickVisit")} last>
            {(step) => (
              <Button
                type="button"
                key={step}
                size="sm"
                variant="secondary"
                isDisabled={taken.has(turnKey(repeated, step))}
                onPress={() => select([repeated], step)}
              >
                {t("cpStep")} {step + 1} · {level(levels[step])} → {level(repeated.point.value)}
              </Button>
            )}
          </Windowed>
        </>
      ) : (
        <>
          <SearchField aria-label={t("arFindPoint")} value={query} onChange={search}>
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input
                placeholder={t("arFindPoint")}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault()
                }}
              />
              <SearchField.ClearButton aria-label={t("clear")} />
            </SearchField.Group>
          </SearchField>
          <Windowed key={term} items={filtered} size={5} label={t("relTurns")}>
            {(item) => (
              <Button
                type="button"
                key={JSON.stringify([item.arc.id, item.point.id])}
                aria-label={label(item)}
                size="sm"
                variant="secondary"
                isDisabled={chosen.get(item) === item.visits.length}
                onPress={() => (item.visits.length > 1 ? choose(item) : select([item]))}
              >
                <span className="turn-choice" title={label(item)}>
                  <strong className="ellipsis">{item.point.title}</strong>
                  <small className="ellipsis">
                    {people.get(item.arc.characterId)} · {item.arc.title}
                  </small>
                  <small className="ellipsis">{scenes.get(item.point.sceneId!)}</small>
                </span>
                <small>
                  {item.visits.length > 1
                    ? "×" + item.visits.length
                    : t("cpStep") + " " + (item.visits[0] + 1)}
                </small>
              </Button>
            )}
          </Windowed>
          {!filtered.length && <small>{t("noResults")}</small>}
        </>
      )}
    </section>
  )
}

export function CaptureTest({ capture, current, flush, savedTest, view, close }: Props) {
  const { project, route, frame } = capture
  const path = useMemo<CapturePath>(
    () => ({
      route,
      trail: frame.trail,
      status: frame.available.length ? "playing" : frame.blocked.length ? "blocked" : "ending",
      variables: variableIndex(project.variables),
      people: new Map(project.characters.map((person) => [person.id, person.name])),
      scenes: new Map(project.scenes.map((scene) => [scene.id, scene.title])),
      sceneNumbers: new Map(project.scenes.map((scene, i) => [scene.id, sceneLabel(scene, i)])),
      prompts: new Map(
        project.scenes.flatMap((scene) => scene.choices.map((choice) => [choice.id, choice.label] as const)),
      ),
      characterArcs: project.characterArcs,
      name: capture.name,
      turn: capture.turn,
    }),
    [project, route, frame, capture.name, capture.turn],
  )
  const [baseline, setBaseline] = useState<Project>()
  const [problem, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    flush()
      .then((p) => {
        if (live) setBaseline(p)
      })
      .catch((error) => {
        if (live) fail(error)
      })
    return () => {
      live = false
    }
  }, [flush, attempt])

  const changed =
    !matches(project, current) ||
    (!!baseline && (!matches(project, baseline) || current.revision > baseline.revision))
  return (
    <CaptureDialog
      capture={path}
      baseline={baseline}
      changed={changed}
      prepareError={problem}
      retry={() => {
        fail(undefined)
        retry((a) => a + 1)
      }}
      savedTest={savedTest}
      view={view}
      close={close}
    />
  )
}

type DialogProps = {
  capture: CapturePath
  close: () => void
} & (
  | {
      baseline?: Pick<Project, "id" | "revision">
      changed: boolean
      prepareError?: unknown
      retry: () => void
      savedTest?: (id: string) => void
      view: (id: string) => void
      denied?: never
    }
  | {
      baseline: Pick<Project, "id" | "revision">
      changed?: never
      prepareError?: never
      retry?: never
      savedTest: (id: string) => void
      view?: never
      denied: () => void
    }
)

export function CaptureDialog({
  capture,
  baseline,
  changed,
  prepareError,
  retry,
  savedTest,
  view,
  denied,
  close,
}: DialogProps) {
  const t = useT()
  const { route, trail, people, scenes } = capture
  const [name, rename] = useState(capture.name ?? ""),
    [notes, note] = useState("")
  const [picking, showPicker] = useState(false)
  const points = useMemo(() => routePoints(capture, trail), [capture, trail])
  const [selected, select] = useState<SelectedTurn[]>(() => {
    const target = capture.turn
    if (!target) return []
    const item = points.find(({ arc, point }) => arc.id === target.arcId && point.id === target.pointId)
    return item ? (addTurns([], [item], trail, target.step) ?? []) : []
  })
  const [cursor, focus] = useState(0)
  const planned = selected.filter((v) => v.useExpected).length
  const total = useMemo(() => points.reduce((n, item) => n + item.visits.length, 0), [points])
  const [missing] = useState(!!capture.turn && !selected.length)
  const [saveError, fail] = useState<unknown>()
  const problem = saveError ?? prepareError
  const [busy, setBusy] = useState(false)
  const [saved, finish] = useState<StoryTest>()
  const saving = useRef(false)
  const tooLarge = useMemo(() => {
    const encoder = new TextEncoder()
    return (
      route.path.length > 10_000 ||
      route.initial.length > 512 ||
      route.initial.some((flag) => encoder.encode(flag.trim()).length > 256)
    )
  }, [route])
  const title = name.trim()
  const count = [...title].length
  const length = [...notes].length
  const badName = !count || count > 120 || /\p{Cc}/u.test(name)
  const badNotes = length > 2000 || /\p{Cc}/u.test(notes.replace(/[\n\r\t]/g, ""))
  const conflict = (problem as Failure)?.code === "conflict" || changed
  const disabled = !baseline || conflict || tooLarge || badName || badNotes || busy || picking || missing
  async function submit() {
    if (disabled || saving.current || !baseline || saved) return
    saving.current = true
    setBusy(true)
    fail(undefined)
    try {
      const turns = selected.map(({ item, step, useExpected }) => ({
        arcId: item.arc.id,
        pointId: item.point.id,
        step,
        useExpected,
      }))
      const test = await call<StoryTest>("storyTestSave", {
        id: baseline.id,
        revision: baseline.revision,
        name: title,
        notes,
        route,
        ...(turns.length === 1 ? { turn: turns[0] } : turns.length ? { turns } : {}),
      })
      if (view) finish(test)
      savedTest?.(test.testId)
    } catch (error) {
      if (denied && (error as Failure)?.code === "forbidden") denied()
      else fail(error)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  const turn = picking ? (
    <TurnPicker
      capture={capture}
      items={points}
      selected={selected}
      close={() => showPicker(false)}
      select={(rows, step) => {
        const next = addTurns(selected, rows, trail, step)
        if (!next) return
        const previous = new Set(selected)
        const added = next.filter((v) => !previous.has(v))
        const first = added.find((v) => v.useExpected) ?? added[0]
        focus(Math.max(0, next.indexOf(first)))
        select(next)
        showPicker(false)
      }}
    />
  ) : (
    <>
      {!!selected.length && (
        <section className="capture-turn">
          <div className="row">
            <ChartSpline size={16} />
            <strong>
              {t("relTurns")} · {selected.length}
            </strong>
            {!saved && selected.length > 1 && (
              <Button
                size="sm"
                variant="ghost"
                type="button"
                isDisabled={busy}
                onPress={() => {
                  select([])
                  focus(0)
                }}
              >
                {t("qtClear")}
              </Button>
            )}
          </div>
          {planned > 0 && (
            <small className="turn-warn" role="status">
              {planned > 1 && planned + " · "}
              {t("qtWillFail")}
            </small>
          )}
          <CheckpointList
            items={selected}
            initialIndex={cursor}
            label={({ item: { point, arc }, step }) =>
              [
                people.get(arc.characterId),
                arc.title,
                point.title,
                scenes.get(point.sceneId!),
                t("cpStep") + " " + (step + 1),
              ].join(" · ")
            }
            different={({ item, arrival }) =>
              item.point.expected !== undefined && item.point.expected !== arrival
            }
          >
            {(row) => {
              const { item, step, arrival, useExpected } = row
              const { expected, value, title, sceneId } = item.point
              const key = turnKey(item, step)
              const label = [people.get(item.arc.characterId), item.arc.title].join(" · ")
              return (
                <div key={key} className="turn-entry">
                  <div className="row">
                    <strong>{label}</strong>
                    {!saved && (
                      <Button
                        isIconOnly
                        aria-label={t("qtRemove") + " · " + title + " · " + (step + 1)}
                        type="button"
                        variant="ghost"
                        size="sm"
                        isDisabled={busy}
                        onPress={() => {
                          select(selected.filter((v) => v !== row))
                          focus(Math.max(0, Math.min(selected.indexOf(row), selected.length - 2)))
                        }}
                      >
                        <X size={15} />
                      </Button>
                    )}
                  </div>
                  <small>
                    {t("cpStep")} {step + 1} · {scenes.get(sceneId!)} · {title}
                  </small>
                  {expected !== undefined && expected !== arrival && !saved ? (
                    <RadioGroup
                      aria-label={t("caArrival") + " · " + title + " · " + (step + 1)}
                      name={"visit-" + key}
                      value={useExpected ? "intent" : "seen"}
                      isDisabled={busy}
                      onChange={(v) =>
                        select(selected.map((s) => (s === row ? { ...s, useExpected: v === "intent" } : s)))
                      }
                    >
                      {(["intent", "seen"] as const).map((id) => (
                        <Radio key={id} value={id}>
                          <Radio.Content>
                            <Radio.Control>
                              <Radio.Indicator />
                            </Radio.Control>
                            <Label>
                              {t(id === "intent" ? "qtIntent" : "qtObserved")} ·{" "}
                              <span className="turn-pair">
                                {level(id === "intent" ? expected : arrival)} → {level(value)}
                              </span>
                            </Label>
                          </Radio.Content>
                        </Radio>
                      ))}
                    </RadioGroup>
                  ) : (
                    <strong>
                      {t("caArrival")} {level(useExpected ? expected! : arrival)} → {t("caAfter")}{" "}
                      {level(value)}
                    </strong>
                  )}
                </div>
              )
            }}
          </CheckpointList>
        </section>
      )}
      {!saved && selected.length < total && (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          isDisabled={busy || selected.length === maxTurnChecks}
          onPress={() => showPicker(true)}
        >
          <ChartSpline size={15} />
          {t("qtCheck")}
        </Button>
      )}
      {selected.length === maxTurnChecks && selected.length < total && <small>{t("qtLimit")}</small>}
      {missing && <p role="alert">{t("qtTurnMissing")}</p>}
    </>
  )
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy && ((!name && !notes && !selected.length && !picking) || !!saved)}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="capture-test" aria-busy={busy}>
          <Modal.Header>
            {saved ? <CircleCheck /> : <ListChecks />}
            <Modal.Heading>{t(saved ? "qaSaved" : "qaCapture")}</Modal.Heading>
            <small>{baseline ? t("revision") + " " + baseline.revision : !problem ? t("saving") : ""}</small>
          </Modal.Header>
          {saved && view ? (
            <>
              <Modal.Body>
                <strong dir="auto">{saved.name}</strong>
                {turn}
                <Summary {...capture} />
              </Modal.Body>
              <Modal.Footer>
                <Button size="sm" variant="tertiary" onPress={close}>
                  {t("continue")}
                </Button>
                <Button size="sm" onPress={() => view(saved.testId)}>
                  {t("qaView")}
                  <ArrowUpRight />
                </Button>
              </Modal.Footer>
            </>
          ) : (
            <Form
              className="dialog-form"
              onSubmit={(event) => {
                event.preventDefault()
                void submit()
              }}
            >
              <Modal.Body>
                <p>{t("qaCaptureHint")}</p>
                <TextField
                  fullWidth
                  autoFocus
                  value={name}
                  onChange={rename}
                  isInvalid={!!name && badName}
                  isDisabled={busy}
                >
                  <Label>
                    {t("qaName")}
                    <small aria-hidden="true">{count} / 120</small>
                  </Label>
                  <Input aria-label={t("qaName")} aria-required="true" autoComplete="off" />
                </TextField>
                {!!name && badName && <p role="alert">{t("qaNameHint")}</p>}
                <TextField fullWidth value={notes} onChange={note} isInvalid={badNotes} isDisabled={busy}>
                  <Label>
                    {t("qaNotes")}
                    <small aria-hidden="true">{length} / 2000</small>
                  </Label>
                  <TextArea rows={3} dir="auto" aria-label={t("qaNotes")} />
                </TextField>
                {badNotes && <p role="alert">{t("qaNotesHint")}</p>}
                {turn}
                <Summary {...capture} />
                <small className="capture-share">
                  <Users size={14} />
                  {t("qaShared")}
                </small>
                {conflict ? (
                  <p role="alert">{t("qaConflict")}</p>
                ) : tooLarge ? (
                  <p role="alert">{t("qaLimit")}</p>
                ) : (
                  !!problem && <p role="alert">{failure(t, problem)}</p>
                )}
              </Modal.Body>
              <Modal.Footer>
                <Button size="sm" variant="tertiary" isDisabled={busy} onPress={close}>
                  {t("cancel")}
                </Button>
                {retry && !baseline && !!problem && !conflict ? (
                  <Button size="sm" onPress={retry}>
                    <RotateCw />
                    {t("retry")}
                  </Button>
                ) : (
                  <Button size="sm" type="submit" isDisabled={disabled}>
                    {busy && <Spinner size="sm" />}
                    {t("qaSave")}
                  </Button>
                )}
              </Modal.Footer>
            </Form>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
