import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Checkbox, Label, SearchField, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  Circle,
  ListOrdered,
  MessageCircleMore,
  Plus,
  RotateCcw,
  Route,
  TriangleAlert,
} from "lucide-react"
import { useT } from "./i18n"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import { FactEditor } from "./FactEditor"
import { KnowledgeEditor } from "./KnowledgeEditor"
import { Lookup } from "./RelationshipEditor"
import type { CastPath } from "./castContext"
import {
  comparisonRows,
  counterpart,
  sameKnowledge,
  type Moment,
  type Perspective,
  type disclosure,
} from "./castKnowledgeModel"
import {
  number,
  type Block,
  type Character,
  type Fact,
  type KnowledgeEvent,
  type Project,
  type Scene,
} from "./model"
import {
  knowledgeLabels,
  factLimit,
  knowledgeEventCount,
  knowledgeEventLimit,
  setFact,
} from "./knowledgeModel"
import { eventDescription, knowledgeIndex, type Anchor } from "./knowledgeTrace"
import { routeToLine } from "./lineReadingModel"
import { useResult } from "./useKnowledge"
import "./castKnowledge.css"

interface Props {
  project: Project
  scene: Scene
  block?: Block
  person: Character
  ordered: Character[]
  path?: CastPath
  pinCast: (id: string) => void
  pinnedCast: string
  go: (sceneId: string, blockId?: string) => void
  change: (project: Project) => void
}
type Form = "new" | { fact: Fact; event?: KnowledgeEvent; suggestion?: ReturnType<typeof disclosure> }
type TextRange = Pick<HTMLTextAreaElement, "selectionStart" | "selectionEnd" | "selectionDirection">

function selection(id: string): TextRange | undefined {
  const node = document.getElementById("b-" + id)
  if (!(node instanceof HTMLTextAreaElement)) return
  const { selectionStart, selectionEnd, selectionDirection } = node
  return { selectionStart, selectionEnd, selectionDirection }
}

function focusLine(id: string, range?: TextRange) {
  requestAnimationFrame(() => {
    const node = document.getElementById("b-" + id)
    if (!(node instanceof HTMLTextAreaElement) || !node.closest(".manuscript")) return
    node.scrollIntoView({ block: "center", inline: "nearest" })
    node.focus({ preventScroll: true })
    node.setSelectionRange(range?.selectionStart ?? 0, range?.selectionEnd ?? 0, range?.selectionDirection)
  })
}

type ReturnPoint = {
  selection?: TextRange
  sceneId: string
  blockId: string
  path?: CastPath["path"]
  visit?: number
  pinned: string
  chosen?: string
  moment: Moment
  only: boolean
}

function usePerspectives({ project, person, block, path, scene }: Props, chosen?: string) {
  const latest = useRef(project)
  const draft = sameKnowledge(latest.current, project) ? latest.current : project
  useLayoutEffect(() => {
    latest.current = draft
  }, [draft])
  const index = useMemo(() => knowledgeIndex(draft), [draft])
  const other = counterpart(index.people, person.id, block, chosen)
  const blockId = block?.id
  const first = person.id
  const route = useMemo(
    () => path && routeToLine(path.path, scene.id, path.at, path.through),
    [path?.path, scene.id, path?.at, path?.through],
  )
  const disabled = path ? !route || !!path.error : !!scene.omitted
  const request = useMemo(
    () =>
      disabled || !draft.facts?.length || !blockId
        ? undefined
        : {
            project: draft,
            blockId,
            mode: route ? "paths" : "outline",
            ...route,
            start: route?.start || undefined,
            perspectiveIds: other ? [first, other] : [first],
          },
    [disabled, draft, blockId, route, first, other],
  )
  const result = useResult<{ rows: Perspective[] }>("knowledgeAt", request)
  return { index, other, disabled, ...result }
}

export default function CastKnowledge(props: Props) {
  const { project, scene, block, person, ordered, path, pinCast, pinnedCast, go, change } = props
  const t = useT()
  const [chosen, choose] = useState<string>()
  const [moment, when] = useState<Moment>("before")
  const [only, filter] = useState(false)
  const [query, search] = useState("")
  const [form, edit] = useState<Form>()
  const [back, remember] = useState<ReturnPoint>()
  const { index, other, disabled, data, waiting, error } = usePerspectives(props, chosen)
  const manual = !!chosen && chosen === other
  const gaps = !!other && only
  const rows = useMemo(
    () => (data ? comparisonRows(index, data.rows, moment, query, gaps) : []),
    [index, data, moment, query, gaps],
  )
  const options = useMemo(
    () =>
      ordered
        .filter((c) => c.id !== person.id)
        .map((c) => ({
          id: c.id,
          name: c.name,
          color: c.color,
          detail: c.profile?.aliases || c.profile?.role || c.id,
        })),
    [ordered, person.id],
  )
  const limit = useMemo(() => knowledgeEventCount(project) >= knowledgeEventLimit, [project.facts])
  const current = block ? scene.blocks.indexOf(block) : -1
  const original =
    back &&
    path?.path === back.path &&
    (back.visit === undefined || (path && back.visit <= path.through)) &&
    project.scenes.find((s) => s.id === back.sceneId)?.blocks.findIndex((b) => b.id === back.blockId)

  function jump(anchor: Anchor, step: number) {
    if (!block || (path && (step > path.through || path.path.scenes[step] !== anchor.scene.id))) return
    if (block.id !== anchor.block.id || (path && path.at !== step)) {
      remember({
        sceneId: scene.id,
        blockId: block.id,
        path: path?.path,
        visit: path?.at,
        selection: selection(block.id),
        pinned: pinnedCast,
        chosen,
        moment,
        only,
      })
    }
    pinCast(person.id)
    choose(other)
    when("after")
    filter(false)
    if (path) path.visit(step, anchor.block.id)
    else go(anchor.scene.id, anchor.block.id)
    focusLine(anchor.block.id)
  }
  function restore(point: ReturnPoint) {
    pinCast(point.pinned)
    choose(point.chosen)
    when(point.moment)
    filter(point.only)
    remember(undefined)
    if (path && point.visit !== undefined) path.visit(point.visit, point.blockId)
    else go(point.sceneId, point.blockId)
    focusLine(point.blockId, point.selection)
  }
  function save(fact: Fact) {
    change(setFact(project, fact))
    filter(false)
    when("after")
    edit(undefined)
  }
  const close = () => edit(undefined)
  const where = path ? t("cpStep") + " " + (path.at + 1) : t("ctOutline")
  const name = (id: string) => index.people.get(id)?.name ?? id
  return (
    <div className="ck" aria-label={t("knView")} role="region">
      {back && typeof original === "number" && original >= 0 && (
        <Button className="ck-return" size="sm" variant="ghost" onPress={() => restore(back)}>
          <ArrowLeft />
          {t("ckReturn")} {number(original)}
        </Button>
      )}
      <div className="ck-line">
        {path ? <Route /> : <ListOrdered />}
        <span>{where}</span>
        {block && (
          <strong>
            {t("line")} {number(current)}
          </strong>
        )}
      </div>
      {disabled || !block ? (
        <p className="ci-warning" role="status">
          {t(
            !block
              ? "knPick"
              : !path
                ? "knOmit"
                : path.error
                  ? "qaUnavailable"
                  : path.report
                    ? "rpBeyond"
                    : "loading",
          )}
        </p>
      ) : (
        <>
          {!!index.facts.length && (
            <>
              {!!options.length && (
                <div className="ck-compare">
                  <Lookup
                    key={person.id + ":" + other}
                    label={t("ckCompare")}
                    items={options}
                    selected={other ?? ""}
                    change={choose}
                  />
                  {manual && (
                    <Icon label={t("ckAuto")} run={() => choose(undefined)}>
                      <RotateCcw />
                    </Icon>
                  )}
                </div>
              )}
              <div className="ck-moment" role="group" aria-label={t("knLine")}>
                {(["before", "after"] as const).map((m) => (
                  <Button
                    key={m}
                    variant="ghost"
                    size="sm"
                    aria-pressed={moment === m}
                    aria-label={t(m === "before" ? "knBefore" : "knAfter")}
                    onPress={() => when(m)}
                  >
                    {t(m === "before" ? "findBefore" : "findAfter")}
                  </Button>
                ))}
              </div>
              <SearchField aria-label={t("knFind")} value={query} onChange={search}>
                <SearchField.Group>
                  <SearchField.SearchIcon />
                  <SearchField.Input placeholder={t("knFind")} />
                  <SearchField.ClearButton aria-label={t("clear")} />
                </SearchField.Group>
              </SearchField>
              {other && (
                <Checkbox aria-label={t("ckGaps")} isSelected={only} onChange={filter}>
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Label>{t("ckGaps")}</Label>
                  </Checkbox.Content>
                </Checkbox>
              )}
            </>
          )}
          <div className="ck-count">
            <strong>
              {t("knFacts")} {data && "· " + rows.length}
            </strong>
            <Button
              size="sm"
              variant="ghost"
              isDisabled={index.facts.length >= factLimit}
              onPress={() => edit("new")}
            >
              <Plus />
              {t("knNew")}
            </Button>
          </div>
          {waiting ? (
            <Spinner aria-label={t("knCheck")} />
          ) : error ? (
            <p role="alert">{error}</p>
          ) : !rows.length ? (
            <p role="status">
              {t(!index.facts.length ? "knGuide" : gaps && !query.trim() ? "ckAlike" : "knOther")}
            </p>
          ) : null}
          <Windowed
            key={JSON.stringify([block.id, path?.at, person.id, other, query, gaps, moment])}
            items={rows}
            size={8}
            label={t("knFacts")}
          >
            {({ fact, people, disclose, events }) => (
              <article key={fact.id} aria-label={fact.title}>
                <div className="ck-title">
                  <strong dir="auto" title={fact.notes}>
                    {fact.title}
                  </strong>
                  <Icon label={t("knAddAt") + " · " + fact.title} disabled={limit} run={() => edit({ fact })}>
                    <Plus />
                  </Icon>
                </div>
                {people.map(({ person: c, known, origin, entry }) => {
                  const at = entry?.anchor
                  const label = t(known ? "knKnown" : "knMissing")
                  const place =
                    at &&
                    origin &&
                    [path ? t("cpStep") + " " + (origin.step + 1) : at.label, t("line") + " " + at.line].join(
                      " · ",
                    )
                  return (
                    <div key={c.id} className="ck-person" data-known={known}>
                      <div>
                        <span className="ellipsis" dir="auto" title={c.name + " · " + c.id}>
                          {c.name}
                        </span>
                        <strong>
                          {known ? <Check /> : <Circle />}
                          {label}
                        </strong>
                      </div>
                      {at && origin && entry ? (
                        <Button
                          size="sm"
                          className="ck-source"
                          variant="ghost"
                          aria-label={[
                            t("knScene"),
                            c.name,
                            t(knowledgeLabels[entry.event.kind]),
                            place,
                          ].join(" · ")}
                          onPress={() => jump(at, origin.step)}
                        >
                          <span>{t(known ? "knLearned" : "knLost")}</span>
                          <span>{place}</span>
                          <ArrowUpRight />
                        </Button>
                      ) : known ? (
                        <small>{t("knAtStart")}</small>
                      ) : null}
                    </div>
                  )
                })}
                {events.length > 0 && (
                  <div className="ck-events">
                    <Windowed items={events} size={5} label={t("knOrder")}>
                      {({ event, passed }, i) => {
                        const caption = [
                          name(event.characterId),
                          t(knowledgeLabels[event.kind]),
                          event.recipientId && name(event.recipientId),
                        ]
                          .filter(Boolean)
                          .join(" · ")
                        return (
                          <div key={event.id}>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={t("keEditEvent") + " · " + caption}
                              onPress={() => edit({ fact, event })}
                              data-passed={passed}
                            >
                              {passed ? (
                                <Check aria-label={t("knMet")} />
                              ) : (
                                <TriangleAlert aria-label={t("knIssue")} />
                              )}
                              <span>
                                {i + 1}. {caption}
                              </span>
                            </Button>
                            {!passed && <p>{t(eventDescription(event))}</p>}
                          </div>
                        )
                      }}
                    </Windowed>
                  </div>
                )}
                {disclose && (
                  <Button
                    className="ck-tell"
                    aria-label={[t("ckTell"), name(disclose.characterId), name(disclose.recipientId)].join(
                      " · ",
                    )}
                    isDisabled={limit}
                    variant="ghost"
                    size="sm"
                    onPress={() => edit({ fact, suggestion: disclose })}
                  >
                    <MessageCircleMore />
                    {t("ckTell")}
                  </Button>
                )}
              </article>
            )}
          </Windowed>
        </>
      )}
      {form === "new" ? (
        <FactEditor
          project={project}
          save={(next) => {
            change(setFact(project, next))
            search("")
            filter(false)
            edit(limit ? undefined : { fact: next })
          }}
          remove={close}
          close={close}
        />
      ) : (
        form && (
          <KnowledgeEditor
            project={project}
            fact={form.fact}
            value={form.event}
            blockId={block?.id}
            person={person.id}
            suggestion={form.suggestion ?? { kind: "learn", characterId: person.id, recipientId: other }}
            save={save}
            close={close}
            remove={() =>
              save({ ...form.fact, events: form.fact.events.filter((e) => e.id !== form.event?.id) })
            }
          />
        )
      )}
    </div>
  )
}
