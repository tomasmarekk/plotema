import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronLeft,
  CircleAlert,
  ClipboardPaste,
  FilePlus2,
  GitMerge,
  GitBranch,
  Layers3,
  ListChecks,
  ListPlus,
  Plus,
  Split,
  Undo2,
  Redo2,
  X,
} from "lucide-react"
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { move, number, sceneLabel, type Project, type Storyline } from "./model"
import { fold } from "./navigation"
import { sceneLimit } from "./outline"
import {
  availableBeats,
  joinPrevious,
  separate,
  parseBeatLines,
  sequenceData,
  validCard,
  type ApplySequence,
  type Cards,
  type Part,
  type Placement,
  type Sequence,
} from "./beatSequenceModel"
import { CardSelect } from "./CardForms"
import { Field, Icon, Picker, Popup } from "./ui"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"
import { impactList, groups, type Comparison } from "./testImpactModel"
import "./choicePaths.css"
import "./beatSequence.css"

const TestImpact = lazy(() => import("./TestImpact"))

type Props = {
  project: Project
  initial: string
  current: string
  flush: () => Promise<Project>
  apply: ApplySequence
  close: () => void
  open: (id: string) => void
}
type Preview = {
  original: Project
  sequence: Sequence
  comparison: Comparison & { stamp: string }
  choiceId: string
}

function PlacementBar({
  project,
  value,
  change,
}: {
  project: Project
  value: Placement
  change: (p: Placement) => void
}) {
  const t = useT()
  const scenes = useMemo(
    () =>
      project.scenes.map((s, i) => ({
        id: s.id,
        name: sceneLabel(s, i) + " · " + s.title,
      })),
    [project.scenes],
  )
  const anchor = project.scenes.find((s) => s.id === value.anchorId)!
  const choiceRows = useMemo(() => {
    const titles = new Map(scenes.map((s) => [s.id, s.name]))
    return anchor.choices.map((c, i) => ({
      id: c.id,
      name: number(i) + " · " + (c.label || t("continue")) + " → " + titles.get(c.target),
    }))
  }, [anchor, scenes, t])
  function route(id: string) {
    const c = anchor.choices.find((c) => c.id === id)
    if (c)
      change({
        ...value,
        before: false,
        route: { kind: "through", choiceId: c.id, targetId: c.target },
      })
  }
  const connection = anchor.choices.length ? "through" : "extend"
  return (
    <div className="bs-placement">
      <Picker
        label={t("ipPosition")}
        value={value.before ? "before" : "after"}
        options={{ before: t("spBefore"), after: t("spAfter") }}
        change={(v) =>
          change({
            ...value,
            before: v === "before",
            route: { kind: "script" },
          })
        }
      />
      <CardSelect
        label={t("scene")}
        rows={scenes}
        value={value.anchorId}
        choose={(anchorId) => change({ ...value, anchorId, route: { kind: "script" } })}
      />
      {value.before ? (
        <span className="bs-fixed">{t("bsScript")}</span>
      ) : (
        <Picker
          label={t("playback")}
          value={value.route.kind}
          options={{
            script: t("bsScript"),
            [connection]: t(connection === "through" ? "bsThrough" : "bsExtend"),
          }}
          change={(v) =>
            v === "through"
              ? route(anchor.choices[0].id)
              : change({
                  ...value,
                  route: v === "extend" ? { kind: "extend" } : { kind: "script" },
                })
          }
        />
      )}
      {value.route.kind === "through" && (
        <CardSelect label={t("objChoice")} rows={choiceRows} value={value.route.choiceId} choose={route} />
      )}
    </div>
  )
}

function StoryTag({ story }: { story: Storyline }) {
  return (
    <span className="bs-tag">
      <i style={{ backgroundColor: story.color }} />
      <bdi>{story.title}</bdi>
    </span>
  )
}

function Source({
  project,
  initial,
  cards,
  add,
  text,
  type,
}: Pick<Props, "project" | "initial"> & {
  cards: Cards
  add: (parts: Part[]) => void
  text: string
  type: (v: string) => void
}) {
  const t = useT()
  const available = useMemo(() => availableBeats(project), [project.storylines])
  const [story, choose] = useState(initial)
  const [pasteStory, destination] = useState(initial)
  const [query, search] = useState("")
  const [paste, pasting] = useState(!available.some((v) => v.part.storyId === initial))
  const [line, issue] = useState(0)
  const list = useMemo(
    () => project.storylines!.map((s) => ({ id: s.id, name: s.title })),
    [project.storylines],
  )
  const names = useMemo(() => new Map(project.storylines!.map((s) => [s.id, s])), [project.storylines])
  const remaining = useMemo(() => {
    const q = fold(query.trim())
    const used = new Set(
      cards
        .flat()
        .map((p) => p.existing)
        .filter(Boolean),
    )
    return available
      .filter(
        (v) =>
          !used.has(v.part.existing) && (!story || v.part.storyId === story) && (!q || v.search.includes(q)),
      )
      .map((v) => v.part)
  }, [available, story, cards, query])
  function stage() {
    const parsed = parseBeatLines(text, pasteStory)
    issue(parsed.error)
    if (parsed.parts.length) {
      add(parsed.parts)
      type("")
    }
  }
  return (
    <section className="bs-source" aria-label={t("arcBeats")}>
      <div className="bs-switch">
        <Button
          size="sm"
          variant={!paste ? "secondary" : "ghost"}
          aria-pressed={!paste}
          onPress={() => pasting(false)}
        >
          <Layers3 />
          {t("keUnplaced")}
        </Button>
        <Button
          size="sm"
          variant={paste ? "secondary" : "ghost"}
          aria-pressed={paste}
          onPress={() => {
            if (!text.trim() && story) destination(story)
            pasting(true)
          }}
        >
          <ClipboardPaste />
          {t("bsPaste")}
        </Button>
      </div>
      <CardSelect
        key={String(paste)}
        label={t("arcOne")}
        rows={list}
        value={paste ? pasteStory : story}
        empty={paste ? undefined : t("ctAllStories")}
        choose={
          paste
            ? destination
            : (v) => {
                choose(v)
                search("")
              }
        }
      />
      {paste ? (
        <>
          <Field
            label={t("cbBeats")}
            multi
            value={text}
            change={(v) => {
              issue(0)
              type(v)
            }}
          />
          <p>{t("bsFormat")}</p>
          {line > 0 && (
            <p role="alert">
              {t("bsInvalid")} {line}
            </p>
          )}
          <Button variant="secondary" size="sm" isDisabled={!text.trim()} onPress={stage}>
            <ListPlus />
            {t("add")}
          </Button>
        </>
      ) : (
        <>
          <WorldSearch label={t("bsFind")} value={query} update={search} />
          <Button variant="tertiary" size="sm" isDisabled={!remaining.length} onPress={() => add(remaining)}>
            <ListPlus />
            {t("bsAll")} · {remaining.length}
          </Button>
          <div className="bs-results">
            {!remaining.length && <p>{t("noResults")}</p>}
            <Windowed key={story + ":" + query} items={remaining} size={20} label={t("arcBeats")}>
              {(p) => (
                <Button
                  key={p.key}
                  variant="ghost"
                  className="bs-result"
                  onPress={() => add([p])}
                  aria-label={t("add") + " · " + p.title}
                >
                  <span>
                    {!story && <StoryTag story={names.get(p.storyId)!} />}
                    <strong dir="auto">{p.title}</strong>
                    {p.description && <small dir="auto">{p.description}</small>}
                  </span>
                  <Plus />
                </Button>
              )}
            </Windowed>
          </div>
        </>
      )}
    </section>
  )
}

function SceneFields({
  row,
  stories,
  edit,
  detach,
}: {
  row: Part[]
  stories: Map<string, Storyline>
  edit: (index: number, data: Partial<Part>) => void
  detach: (key: string) => void
}) {
  const t = useT()
  return (
    <section className="bs-fields" aria-label={t("scene")}>
      <Field
        label={t("siScene")}
        required
        value={row[0].sceneTitle}
        change={(sceneTitle) => edit(0, { sceneTitle })}
      />
      <Field label={t("heading")} value={row[0].heading} change={(heading) => edit(0, { heading })} />
      {row.length > 1 && <p>{t("bsCombined")}</p>}
      <Windowed key={row[0].key} items={row} size={6} label={t("arcBeats")}>
        {(p, i) => (
          <div key={p.key} className="bs-contribution">
            <div>
              <StoryTag story={stories.get(p.storyId)!} />
              {row.length > 1 && (
                <Icon label={t("bsSeparate") + " · " + p.title} run={() => detach(p.key)}>
                  <Split />
                </Icon>
              )}
            </div>
            <strong dir="auto">{p.title}</strong>
            <Field
              label={t("synopsis")}
              multi
              value={p.synopsis}
              change={(synopsis) => edit(i, { synopsis })}
            />
          </div>
        )}
      </Windowed>
    </section>
  )
}

function Review({ plan, inspect }: { plan: Preview; inspect: () => void }) {
  const t = useT()
  const {
    original,
    sequence,
    comparison: { draft, tests },
  } = plan
  const { counts } = useMemo(() => impactList(tests, "", "navAll"), [tests])
  const idx = original.scenes.findIndex((s) => s.id === sequence.anchorId)
  const anchor = original.scenes[idx]
  const at = idx + Number(!sequence.before)
  const scenes = draft.scenes.slice(at, at + sequence.scenes.length)
  const lines = new Map(original.storylines!.map((s) => [s.id, s]))
  const choice = anchor.choices.find((c) => c.id === plan.choiceId)
  const target = original.scenes.find((s) => s.id === choice?.target)
  const translations = Object.entries(choice?.translations ?? {})
    .filter(([, v]) => v.status === "final")
    .map(([k]) => k)
  return (
    <div className="bs-review">
      <section className="bs-pages">
        <h3>
          {t(sequence.before ? "spBefore" : "spAfter")} · {sceneLabel(anchor, idx)} · {anchor.title}
        </h3>
        <Windowed items={scenes} size={20} label={t("scenes")}>
          {(scene, i) => (
            <article key={scene.id}>
              <span>{sceneLabel(scene, at + i)}</span>
              <div>
                <strong dir="auto">{scene.title}</strong>
                <div className="bs-tags">
                  {scene.storylineIds?.map((id) => (
                    <StoryTag key={id} story={lines.get(id)!} />
                  ))}
                </div>
                {scene.heading && <h4 dir="auto">{scene.heading}</h4>}
                {scene.synopsis && <p dir="auto">{scene.synopsis}</p>}
              </div>
            </article>
          )}
        </Windowed>
      </section>
      <aside className="bs-summary">
        <h3>
          <GitBranch />
          {t("playback")}
        </h3>
        {sequence.route.kind === "script" ? (
          <strong>{t("bsScript")}</strong>
        ) : (
          <>
            <div className="bs-route">
              <strong>{anchor.title}</strong>
              <span>{choice ? choice.label || t("continue") : t("bsExtend")}</span>
              <strong>
                {t("scenes")} · {scenes.length}
              </strong>
              {target ? (
                <>
                  <span>{t("continue")}</span>
                  <strong>{target.title}</strong>
                </>
              ) : (
                <span>{t("ending")}</span>
              )}
            </div>
            {choice && <p>{t("ipRules")}</p>}
            {!!translations.length && (
              <p>
                {t("ipLocales")} · {translations.join(", ")}
              </p>
            )}
            <h3>
              <ListChecks />
              {t("qaCases")} · {tests.length}
            </h3>
            {!!tests.length && (
              <>
                {groups
                  .filter((g) => counts.get(g))
                  .map((g) => (
                    <div key={g} className="bs-verdict" data-warning={g === "ixNew"}>
                      {t(g)}
                      <strong>{counts.get(g)}</strong>
                    </div>
                  ))}
                {Boolean(counts.get("ixNew")) && <p>{t("ipTests")}</p>}
                <Button variant="secondary" size="sm" onPress={inspect}>
                  <ListChecks />
                  {t("ixTitle")}
                </Button>
              </>
            )}
          </>
        )}
        <p>{t("bsBlank")}</p>
      </aside>
    </div>
  )
}

export default function BeatSequence({ project, initial, current, flush, apply, close, open }: Props) {
  const t = useT()
  const [placement, place] = useState<Placement>(() => ({
    anchorId: project.scenes.find((s) => s.id === current)?.id ?? project.scenes[0].id,
    before: false,
    route: { kind: "script" },
  }))
  const [cards, store] = useState<Cards>([])
  type Step = { cards: Cards; at: number }
  const back = useRef<Step[]>([])
  const forward = useRef<Step[]>([])
  const field = useRef("")
  const stack = useRef<HTMLDivElement>(null)
  const [active, select] = useState(0)
  const [text, type] = useState("")
  const [plan, preview] = useState<Preview>()
  const [error, fail] = useState("")
  const [busy, wait] = useState(false)
  const [discard, ask] = useState(false)
  const [compare, inspect] = useState(false)
  const stories = useMemo(() => new Map(project.storylines!.map((s) => [s.id, s])), [project.storylines])
  const row = cards[active]
  const total = cards.reduce((n, r) => n + r.length, 0)
  const tooMany = project.scenes.length + cards.length > sceneLimit
  const bad = cards.findIndex((parts) => !validCard(parts))
  useLayoutEffect(() => {
    const list = stack.current
    const item = list?.querySelector<HTMLElement>('[data-active="true"]')
    if (!list || !item || plan) return
    const viewport = list.getBoundingClientRect()
    const card = item.getBoundingClientRect()
    if (card.bottom > viewport.bottom) list.scrollTop += card.bottom - viewport.bottom + 2
    else if (card.top < viewport.top) list.scrollTop += card.top - viewport.top - 2
  }, [active, row?.[0].key, plan])
  function recall(redo: boolean) {
    const source = redo ? forward : back
    const destination = redo ? back : forward
    const step = source.current.pop()
    if (!step) return
    destination.current.push({ cards, at: active })
    field.current = ""
    store(step.cards)
    select(step.at)
    fail("")
  }
  function change(next: Cards, at: number, editKey = "") {
    if (!editKey || field.current !== editKey) {
      back.current.push({ cards, at: active })
      if (back.current.length > 40) back.current.shift()
    }
    forward.current = []
    field.current = editKey
    store(next)
    select(Math.max(0, Math.min(next.length - 1, at)))
    fail("")
  }
  function add(parts: Part[]) {
    change([...cards, ...parts.map((p) => [p])], cards.length)
  }
  function edit(index: number, data: Partial<Part>) {
    const updated = row.slice()
    updated[index] = { ...row[index], ...data }
    const next = cards.slice()
    next[active] = updated
    change(next, active, updated[index].key + ":" + Object.keys(data)[0])
  }
  function dismiss() {
    if (busy || compare || discard) return
    if (plan) {
      preview(undefined)
      fail("")
      return
    }
    if (cards.length || text.trim() || back.current.length || forward.current.length) ask(true)
    else close()
  }
  async function review() {
    if (busy || !cards.length || tooMany || bad >= 0 || text.trim()) return
    wait(true)
    fail("")
    try {
      const original = await flush()
      const sequence = sequenceData(cards, placement)
      const comparison = await call<Preview["comparison"]>("beatSequencePreview", {
        id: original.id,
        revision: original.revision,
        sequence,
      })
      const choiceId = sequence.route.kind === "through" ? sequence.route.choiceId : ""
      preview({ original, sequence, comparison, choiceId })
    } catch (e) {
      fail(failure(t, e))
    } finally {
      wait(false)
    }
  }
  async function save() {
    if (!plan || busy) return
    wait(true)
    fail("")
    try {
      const result = await apply(plan.original.revision, {
        sequence: plan.sequence,
        stamp: plan.comparison.stamp,
      })
      const index = result.scenes.findIndex((s) => s.id === plan.sequence.anchorId)
      const first = result.scenes[index + Number(!plan.sequence.before)]
      close()
      open(first.id)
    } catch (e) {
      if ((e as { code?: string })?.code === "conflict") {
        preview(undefined)
        fail(t("bsStale"))
      } else fail(failure(t, e))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v) dismiss()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="cx-shell">
        <Modal.Dialog aria-label={t("bsTitle")} className="cx-dialog bs-dialog">
          <Modal.Header>
            <ListPlus />
            <Modal.Heading>{t(plan ? "bsReview" : "bsTitle")}</Modal.Heading>
            <span className="bs-project">{project.title}</span>
            <Icon label={t("close")} disabled={busy} run={dismiss}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body inert={busy || undefined}>
            <div className="bs-edit" hidden={!!plan}>
              <PlacementBar project={project} value={placement} change={place} />
              <div className="bs-desk">
                <Source {...{ project, initial, cards, add, text, type }} />
                <section className="bs-sequence" aria-label={t("sequence")}>
                  <div className="bs-seqhead">
                    <h3>{t("sequence")}</h3>
                    <span>{cards.length}</span>
                    <Icon label={t("undo")} disabled={!back.current.length} run={() => recall(false)}>
                      <Undo2 />
                    </Icon>
                    <Icon label={t("redo")} disabled={!forward.current.length} run={() => recall(true)}>
                      <Redo2 />
                    </Icon>
                    {row && (
                      <>
                        <Icon
                          label={t("up")}
                          disabled={!active}
                          run={() => change(move(cards, active, -1), active - 1)}
                        >
                          <ArrowUp />
                        </Icon>
                        <Icon
                          label={t("down")}
                          disabled={active === cards.length - 1}
                          run={() => change(move(cards, active, 1), active + 1)}
                        >
                          <ArrowDown />
                        </Icon>
                      </>
                    )}
                  </div>
                  {!row ? (
                    <div className="bs-idle">
                      <Layers3 />
                      <p>{t("bsIdle")}</p>
                    </div>
                  ) : (
                    <div className="bs-stack" ref={stack}>
                      <Windowed
                        items={cards}
                        size={16}
                        cursor={{
                          index: active,
                          select: (r) => select(cards.indexOf(r)),
                        }}
                        label={t("sequence")}
                      >
                        {(parts, i) => {
                          const item = parts[0]
                          const name = number(i) + " · " + (item.sceneTitle || item.title)
                          const colors = Array.from(new Set(parts.map((p) => p.storyId)))
                          return (
                            <div className="bs-card" data-active={i === active} key={item.key}>
                              <Button
                                className="bs-main"
                                variant="ghost"
                                aria-pressed={i === active}
                                aria-label={name}
                                onPress={() => select(i)}
                              >
                                <span>{number(i)}</span>
                                <span>
                                  <strong dir="auto">{item.sceneTitle || item.title}</strong>
                                  <span className="bs-tags">
                                    {colors.slice(0, 3).map((id) => (
                                      <StoryTag key={id} story={stories.get(id)!} />
                                    ))}
                                    {colors.length > 3 && <small>+{colors.length - 3}</small>}
                                  </span>
                                  {parts.length > 1 && (
                                    <small>
                                      {t("arcBeats")} · {parts.length}
                                    </small>
                                  )}
                                </span>
                                {!validCard(parts) && <CircleAlert className="bs-alert" />}
                              </Button>
                              <Icon
                                label={t("cmRemove") + " · " + name}
                                run={() => {
                                  change(
                                    cards.filter((_, index) => i !== index),
                                    i < active ? active - 1 : active,
                                  )
                                }}
                              >
                                <X />
                              </Icon>
                            </div>
                          )
                        }}
                      </Windowed>
                    </div>
                  )}
                  {row && (
                    <Button
                      size="sm"
                      className="bs-join"
                      variant="secondary"
                      isDisabled={!active}
                      onPress={() => change(joinPrevious(cards, active), active - 1)}
                    >
                      <GitMerge />
                      {t("bsJoin")}
                    </Button>
                  )}
                </section>
                {row ? (
                  <SceneFields
                    key={row[0].key}
                    {...{ row, stories, edit }}
                    detach={(key) => change(separate(cards, active, key), active + 1)}
                  />
                ) : (
                  <aside className="bs-fields">
                    <FilePlus2 />
                    <p>{t("bsBlank")}</p>
                  </aside>
                )}
              </div>
            </div>
            {plan && <Review plan={plan} inspect={() => inspect(true)} />}
          </Modal.Body>
          <Modal.Footer>
            {busy ? (
              <Spinner aria-label={t("loading")} size="sm" />
            ) : error || tooMany || bad >= 0 ? (
              <span role="alert">
                {error || (tooMany ? t("bsLimit") : t("invalid") + " · " + t("scene") + " " + number(bad))}
              </span>
            ) : (
              <span aria-live="polite">
                {t("arcBeats")} {total} · {t("scenes")} {cards.length}
                {text.trim() && (
                  <strong className="bs-pending">
                    {" "}
                    · {t("bsPaste")} → {t("add")}
                  </strong>
                )}
              </span>
            )}
            <Button size="sm" variant="ghost" isDisabled={busy} onPress={dismiss}>
              {plan && <ChevronLeft />}
              {t(plan ? "edit" : "cancel")}
            </Button>
            {plan ? (
              <Button size="sm" isDisabled={busy} onPress={save}>
                <Check />
                {t("bsSave")} · {cards.length}
              </Button>
            ) : (
              <Button
                size="sm"
                isDisabled={busy || !row || tooMany || bad >= 0 || !!text.trim()}
                onPress={review}
              >
                {t("bsReview")}
                <ArrowRight />
              </Button>
            )}
          </Modal.Footer>
          {plan && compare && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <TestImpact check={plan} close={() => inspect(false)} />
            </Suspense>
          )}
          {discard && (
            <Popup
              title={t("bsDiscard")}
              close={() => ask(false)}
              submit={close}
              button={t("bsDiscardAction")}
              danger
            >
              <p>
                {t("arcBeats")} {total} · {t("scenes")} {cards.length}
              </p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
