import { useMemo, useState } from "react"
import { Button } from "@heroui/react"
import { ArrowDown, GitBranch, Plus, Trash2 } from "lucide-react"
import { useT, type Translate } from "./i18n"
import { Field, Picker, Popup } from "./ui"
import { Lookup } from "./KnowledgeEditor"
import { Windowed } from "./Windowed"
import { sceneLabel, type Project, type Block } from "./model"
import type { Manuscript, ManuscriptScene } from "./draftSource"
import { numberIssue, reservedNumbers } from "./sceneSplit"
import type { Books, Plan } from "./draftModel"
import {
  castIds,
  castIndex,
  checkCast,
  filteredQueue,
  placement,
  range,
  suggestCast,
  additionsRequest,
  type Binding,
  type Insertion,
  type Queue,
  type Additions,
  type Passage,
  type Report,
} from "./draftAdditions"
import "./draft-placement.css"

type Props = {
  books: Books
  plan: Plan
  options: Additions
  queue: Queue
  update: (q: Queue) => void
  active: string
  close: () => void
}
const sceneName = (s: ManuscriptScene, i: number) => sceneLabel(s, i) + " · " + (s.heading || s.title)
const excerpt = (b: Block, i: number) => String(i + 1) + " · " + b.text.slice(0, 128)
const roles = (p: Manuscript) => new Map(p.characters.map((c) => [c.id, c]))
function routes(p: Manuscript, t: Translate) {
  const targets = new Map(p.scenes.map((s, i) => [s.id, sceneName(s, i)]))
  return p.scenes.flatMap((s, i) =>
    s.omitted
      ? []
      : s.choices.map((c) => ({
          id: "path:" + c.id,
          label: sceneName(s, i) + " · " + (c.label || t("continue")),
          detail: "→ " + targets.get(c.target),
        })),
  )
}

export function PlacePassage(props: Props) {
  const [active, select] = useState(props.active)
  const t = useT()
  const choices = props.options.groups.map((g) => {
    const s = props.books.incoming.p.scenes[g.source]
    const position = g.whole ? t("newScene") : g.start + 1 + "–" + g.end
    return {
      id: g.id,
      label: (props.queue.items.has(g.id) ? "✓ " : "") + sceneName(s, g.source) + " · " + position,
      detail: s.blocks[g.start]?.text.slice(0, 140),
    }
  })
  return (
    <Editor
      key={active}
      {...props}
      group={props.options.byId.get(active)!}
      header={
        <Lookup
          label={t("daTitle") + " · " + choices.length}
          rows={choices}
          selected={active}
          choose={select}
        />
      }
    />
  )
}

function Editor({
  books,
  plan,
  group,
  queue,
  update,
  close,
  header,
}: Props & { group: Passage; header: React.ReactNode }) {
  const t = useT()
  const p = books.current.p,
    incoming = books.incoming.p
  const input = incoming.scenes[group.source]
  const current = queue.items.get(group.id)
  const suggested = useMemo(() => placement(books, plan, group), [books, plan, group])
  const [mode, choose] = useState<Insertion["mode"]>(current?.mode ?? (group.whole ? "scene" : "blocks"))
  const [parent, locate] = useState(
    current?.mode === "scene" ? current.destination : suggested.scene.destination,
  )
  const [before, position] = useState(current?.mode === "scene" ? current.before : suggested.scene.before)
  const [number, write] = useState(
    current?.mode === "scene" ? (current.number ?? "") : (input.productionNumber ?? ""),
  )
  const [path, connect] = useState(current?.mode === "scene" ? current.path : undefined)
  const [destination, place] = useState(
    current?.mode === "blocks" ? current.destination : suggested.blocks.destination,
  )
  const [at, move] = useState(current?.mode === "blocks" ? current.at : suggested.blocks.at)
  const [start, from] = useState(current?.mode === "blocks" ? current.start : group.start)
  const [end, through] = useState(current?.mode === "blocks" ? current.end : group.end)
  const [corrections, edit] = useState(new Map<string, Binding>())
  const scene = mode === "scene"
  const item: Insertion = scene
    ? {
        mode: "scene",
        source: group.source,
        destination: parent,
        before,
        number: number.trim() || undefined,
        path,
      }
    : { mode: "blocks", source: group.source, start, end, at, destination }
  const target = p.scenes.find((s) => s.id === item.destination)
  const options = useMemo(
    () =>
      p.scenes.flatMap((s, i) =>
        !scene && s.omitted ? [] : [{ id: s.id, label: sceneName(s, i), detail: s.title + " · " + s.id }],
      ),
    [p, scene],
  )
  const gaps = useMemo(
    () =>
      target
        ? [
            ...target.blocks.map((b, i) => ({ id: String(i), label: excerpt(b, i) })),
            { id: String(target.blocks.length), label: t("psEnd") },
          ]
        : [],
    [target, t],
  )
  const source = useMemo(
    () =>
      input.blocks
        .slice(group.start, group.end)
        .map((b, i) => ({ id: String(group.start + i), label: excerpt(b, group.start + i) })),
    [input, group],
  )
  const choices = useMemo(
    () => (scene ? [{ id: "separate", label: t("daSeparate") }, ...routes(p, t)] : []),
    [p, t, scene],
  )
  const reserved = useMemo(() => {
    const numbers = reservedNumbers(p)
    for (const [id, entry] of queue.items)
      if (id !== group.id && entry.mode === "scene" && entry.number) numbers.add(entry.number.toLowerCase())
    return numbers
  }, [p, group, queue])
  const issue = scene ? numberIssue(input, number.trim(), reserved) : undefined
  const index = useMemo(() => castIndex(p), [p])
  const available = useMemo(() => roles(incoming), [incoming])
  const people = useMemo(
    () =>
      p.characters.map((c) => ({
        id: "id:" + c.id,
        label: c.name,
        detail: [c.profile?.aliases, c.id].filter(Boolean).join(" · "),
      })),
    [p],
  )
  const other = useMemo(
    () => filteredQueue(queue, incoming, (id) => id !== group.id),
    [queue, group, incoming],
  )
  const bindings = new Map(other.cast)
  const speakers = castIds(item, incoming)
  for (const id of speakers) {
    const pick = corrections.get(id) ?? queue.cast.get(id) ?? suggestCast(available.get(id)!, index)
    if (pick) bindings.set(id, pick)
  }
  const localSpeakers = new Set(speakers)
  const invalid = checkCast(
    [...other.cast.keys()].filter((id) => !localSpeakers.has(id)).concat(speakers),
    bindings,
    index,
  )
  const bad = invalid.size > 0
  const assign = (binding: Binding) => edit((prev) => new Map(prev).set(binding.source, binding))
  return (
    <Popup
      wide
      title={t(current ? "daView" : "daPlace")}
      close={close}
      button={t(current ? "save" : "daQueue")}
      disabled={!!issue || !target || bad || (!scene && start >= end)}
      leading={
        current && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onPress={() => {
              update(other)
              close()
            }}
          >
            <Trash2 size={13} />
            {t("accessRemove")}
          </Button>
        )
      }
      submit={() => {
        update({ items: new Map(queue.items).set(group.id, item), cast: bindings })
        close()
      }}
    >
      <div className="da-layout">
        <section className="da-controls">
          {header}
          {group.whole && group.end > 0 && (
            <Picker
              label={t("insert")}
              options={{ scene: t("newScene"), blocks: t("psParagraphs") }}
              value={mode}
              change={(v) => choose(v as Insertion["mode"])}
            />
          )}
          <div className="da-pair">
            {scene ? (
              <>
                <Picker
                  label={t("ipPosition")}
                  options={{ before: t("spBefore"), after: t("spAfter") }}
                  value={before ? "before" : "after"}
                  change={(v) => position(v === "before")}
                />
                <Field label={t("spNumber")} value={number} change={write} />
              </>
            ) : (
              source.length > 1 && (
                <>
                  <Lookup
                    label={t("sbFrom")}
                    selected={String(start)}
                    rows={source}
                    choose={(v) => {
                      from(Number(v))
                      through(Math.max(end, Number(v) + 1))
                    }}
                  />
                  <Lookup
                    label={t("sbTo")}
                    selected={String(end - 1)}
                    rows={source}
                    choose={(v) => {
                      through(Number(v) + 1)
                      from(Math.min(start, Number(v)))
                    }}
                  />
                </>
              )
            )}
          </div>
          {issue && <p role="alert">{t(issue)}</p>}
          <Lookup
            label={t(scene ? "scene" : "gmTarget")}
            selected={item.destination}
            rows={options}
            choose={(v) => {
              if (scene) locate(v)
              else {
                place(v)
                move(p.scenes.find((s) => s.id === v)?.blocks.length ?? 0)
              }
            }}
          />
          {scene ? (
            <>
              <Lookup
                label={t("daPath")}
                selected={path ? "path:" + path : "separate"}
                rows={choices}
                choose={(v) => connect(v === "separate" ? undefined : v.slice(5))}
              />
              <small>{t("daInsertNote")}</small>
            </>
          ) : (
            <Lookup label={t("pgPoint")} selected={String(at)} rows={gaps} choose={(v) => move(Number(v))} />
          )}
          <small>{t("daCopy")}</small>
        </section>
        <section className="da-preview">
          <strong>{t("psPreview")}</strong>
          {target && (
            <Excerpt item={item} incoming={incoming} target={target} bindings={bindings} people={roles(p)} />
          )}
          {speakers.length > 0 && (
            <section className="da-roles">
              <strong>
                {t("psCast")} · {speakers.length}
              </strong>
              <small>{t("daCast")}</small>
              <Windowed
                key={start + "-" + end + "-" + mode}
                items={speakers}
                size={5}
                label={t("characters")}
              >
                {(id) => {
                  const c = available.get(id)!
                  const binding = bindings.get(id)
                  return (
                    <div className="da-person" key={id}>
                      <Lookup
                        label={t("speakerLabel") + " · " + c.name}
                        rows={[{ id: "new", label: t("psNewCharacter") }, ...people]}
                        placeholder={t("psSearch")}
                        selected={binding?.existing ? "id:" + binding.existing : binding ? "new" : ""}
                        choose={(v) =>
                          assign(
                            v === "new" ? { source: id, name: c.name } : { source: id, existing: v.slice(3) },
                          )
                        }
                      />
                      {binding && !binding.existing && (
                        <Field
                          label={t("name") + " · " + c.name}
                          value={binding.name ?? ""}
                          change={(name) => assign({ source: id, name })}
                        />
                      )}
                      {invalid.has(id) && <small role="alert">{t("daName")}</small>}
                    </div>
                  )
                }}
              </Windowed>
              {bad && (
                <small role="alert">
                  {t("psIssues")} · {invalid.size}
                </small>
              )}
            </section>
          )}
        </section>
      </div>
    </Popup>
  )
}

function Excerpt({
  focus,
  item,
  incoming,
  target,
  bindings,
  people,
}: {
  focus?: number
  item: Insertion
  incoming: Project
  target: ManuscriptScene
  bindings: Map<string, Binding>
  people: ReturnType<typeof roles>
}) {
  const t = useT()
  const rows = range(item, incoming)
  const before = item.mode === "blocks" ? target.blocks[item.at - 1] : undefined
  const next = item.mode === "blocks" ? target.blocks[item.at] : undefined
  const source = incoming.scenes[item.source]
  return (
    <div className="da-excerpt">
      {before && (
        <small className="ellipsis" dir="auto">
          {before.text}
        </small>
      )}
      <div className="da-pages">
        <header>
          <Plus size={15} />
          <b className="ellipsis">
            {item.mode === "scene"
              ? [item.number ? "#" + item.number : "", source.heading || source.title]
                  .filter(Boolean)
                  .join(" · ")
              : t("psParagraphs") + " · " + rows.length}
          </b>
        </header>
        <Windowed items={rows} label={t("psPreview")} size={5} initialIndex={focus}>
          {(b, i) => {
            const pick = bindings.get(b.speaker)
            const speaker = pick?.existing ? people.get(pick.existing)?.name : pick?.name
            return (
              <div key={b.id} className="da-line" data-focus={i === focus || undefined}>
                <span className="ellipsis">{speaker || t(b.kind)}</span>
                <p className="cd-wrap" dir="auto">
                  {b.kind === "parenthetical" && b.text && !(b.text.startsWith("(") && b.text.endsWith(")"))
                    ? "(" + b.text + ")"
                    : b.text || "—"}
                </p>
              </div>
            )
          }}
        </Windowed>
      </div>
      {next && (
        <small className="ellipsis" dir="auto">
          {next.text}
        </small>
      )}
    </div>
  )
}

export function AdditionReview({ report, queue, books }: { report: Report; queue: Queue; books: Books }) {
  const t = useT()
  const { insertions } = additionsRequest(queue)
  const p = books.current.p,
    people = roles(p)
  const scenes = new Map(p.scenes.map((s, i) => [s.id, { s, name: sceneName(s, i) }]))
  const choices = new Map(routes(p, t).map((c) => [c.id.slice(5), c]))
  const groups = new Map<string, string[]>()
  for (const i of insertions)
    if (i.mode === "scene" && i.path) {
      const ids = groups.get(i.path) ?? []
      ids.push(books.incoming.p.scenes[i.source].title)
      groups.set(i.path, ids)
    }
  return (
    <section className="da-report">
      <strong>
        {t("daTitle")} · {insertions.length}
      </strong>
      <div className="cd-totals">
        {(
          [
            [t("psParagraphs"), report.blocks],
            [t("daNew"), report.scenes],
            [t("daRoles"), report.characters],
            [t("daRoutes"), report.paths],
          ] as const
        ).map(([label, n]) => (
          <div key={label}>
            <span>{label}</span>
            <b>{n}</b>
          </div>
        ))}
      </div>
      <Windowed items={insertions} size={4} label={t("daTitle")}>
        {(entry, i) => {
          const dest = scenes.get(entry.destination)!
          return (
            <section className="da-summary" key={i}>
              <header>
                <ArrowDown size={14} />
                {entry.mode === "scene" ? t(entry.before ? "spBefore" : "spAfter") : t("insert")} ·{" "}
                {dest.name}
              </header>
              <Excerpt
                item={entry}
                target={dest.s}
                incoming={books.incoming.p}
                people={people}
                bindings={queue.cast}
              />
              {entry.mode === "scene" && (
                <small>{entry.path ? choices.get(entry.path)?.label : t("daSeparate")}</small>
              )}
            </section>
          )
        }}
      </Windowed>
      {!!groups.size && (
        <>
          <strong>{t("daPath")}</strong>
          <Windowed items={[...groups]} size={5} label={t("daPath")}>
            {([path, titles]) => {
              const route = choices.get(path)!
              return (
                <div className="da-route" key={path}>
                  <GitBranch size={15} />
                  <p>
                    {route.label} → <b>{titles.join(" → ")}</b> {route.detail}
                  </p>
                </div>
              )
            }}
          </Windowed>
        </>
      )}
      {!!report.cues.length && (
        <>
          <strong>{t("psApprovals")}</strong>
          <Windowed items={report.cues} size={6} label={t("lines")}>
            {(id) => (
              <p key={id} className="cd-wrap">
                {books.current.byId.get(id)?.text}
              </p>
            )}
          </Windowed>
        </>
      )}
      {!!report.tests.length && (
        <>
          <strong>
            {t("daTests")} · {report.tests.length}
          </strong>
          <Windowed items={report.tests} size={5} label={t("daTests")}>
            {(test) => (
              <div className="da-test" key={test.id}>
                <span>{test.name}</span>
                <small>
                  {t("cpVisited")} · {Object.values(test.counts).reduce((a, n) => a + n, 0)}
                </small>
              </div>
            )}
          </Windowed>
        </>
      )}
      <small>{t("daCopy")}</small>
    </section>
  )
}

export function PassagePreview({
  books,
  plan,
  queue,
  group,
  index,
}: {
  books: Books
  plan: Plan
  queue: Queue
  group: Passage
  index: number
}) {
  const t = useT()
  const source = books.incoming.p
  const p = books.current.p
  const suggested = useMemo(() => placement(books, plan, group), [books, plan, group])
  const entry = queue.items.get(group.id)
  const stored = entry?.mode === "blocks" && (index < entry.start || index >= entry.end) ? undefined : entry
  const item: Insertion =
    stored ??
    (group.whole
      ? {
          mode: "scene",
          source: group.source,
          number: source.scenes[group.source].productionNumber,
          ...suggested.scene,
        }
      : { mode: "blocks", source: group.source, start: group.start, end: group.end, ...suggested.blocks })
  const target = p.scenes.findIndex((s) => s.id === item.destination)
  const people = useMemo(() => roles(p), [p])
  const bindings = useMemo(() => {
    const all = new Map(queue.cast)
    for (const c of source.characters) if (!all.has(c.id)) all.set(c.id, { source: c.id, name: c.name })
    return all
  }, [queue, source])
  if (target < 0) return <small>{t("psOmitted")}</small>
  const focus = index - (item.mode === "scene" ? 0 : item.start)
  const route =
    item.mode === "scene" && item.path ? routes(p, t).find((c) => c.id === "path:" + item.path) : undefined
  return (
    <section className="da-context">
      <header>
        <strong>{t(stored ? "takeSelected" : "psPreview")}</strong>
        <small>
          {t(item.mode === "blocks" ? "gmTarget" : item.before ? "spBefore" : "spAfter")} ·{" "}
          {sceneName(p.scenes[target], target)}
        </small>
      </header>
      <Excerpt
        focus={focus}
        item={item}
        incoming={source}
        people={people}
        bindings={bindings}
        target={p.scenes[target]}
      />
      {item.mode === "scene" && (
        <div className="da-route">
          <GitBranch size={15} />
          {route ? (
            <p>
              {route.label} → <b>{source.scenes[group.source].title}</b> {route.detail}
            </p>
          ) : (
            <span>{t("daSeparate")}</span>
          )}
        </div>
      )}
    </section>
  )
}
