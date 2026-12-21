import { useState, useRef, useMemo, useLayoutEffect } from "react"
import { Button, Input, Label, Spinner, TextField } from "@heroui/react"
import {
  BookOpen,
  Check,
  ChevronDown,
  ListPlus,
  Plus,
  Search,
  Trash2,
  ArrowDown,
  ArrowUp,
  UserRound,
  X,
  TriangleAlert,
  Files,
  ArrowDownToLine,
  ArrowUpToLine,
} from "lucide-react"
import { move, number } from "./model"
import { failure, useT, type Key } from "./i18n"
import { Icon, Menu, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { Emphasized } from "./Emphasized"
import {
  type SideSummary,
  type SideRange,
  type Excerpt,
  type SceneEntry,
  type SidesPlan,
  openPassage,
  sideExcerpt,
  trimExcerpt,
  meets,
  invalidSideField,
  sizeOf,
} from "./sidesModel"

import { type SideBook, type SideRow, useSideReading, useSideSearch, whole } from "./sidesSource"

export function SourceStatus({ error, retry }: { error?: unknown; retry: () => void }) {
  const t = useT()
  return (
    <div className="sd-empty">
      {error ? (
        <>
          <strong role="alert">{failure(t, (error as { code?: string }).code === "conflict" ? { code: "sdConflict" } : error)}</strong>
          <Button size="sm" variant="secondary" onPress={retry}>{t("retry")}</Button>
        </>
      ) : <Spinner aria-label={t("loading")} />}
    </div>
  )
}

export function SideField({
  label,
  value,
  update,
  limit,
  required = false,
  focus = false,
}: {
  label: string
  value: string
  update: (s: string) => void
  limit: number
  required?: boolean
  focus?: boolean
}) {
  const t = useT(),
    bad = invalidSideField(value, limit)
  return (
    <TextField
      className="sd-field"
      fullWidth
      isRequired={required}
      isInvalid={bad}
      autoFocus={focus}
      value={value}
      onChange={update}
    >
      <Label>{label}</Label>
      <Input dir="auto" />
      {bad && (
        <small role="alert">
          {t("sdLong")} · {sizeOf(value)} / {limit}
        </small>
      )}
    </TextField>
  )
}

type PlanProps = { plan: SidesPlan; summary: SideSummary; change: (patch: Partial<SidesPlan>, source?: SceneEntry) => void }
type Focus = { index: number; excerpt?: Excerpt }
export function Builder({
  project,
  plan,
  summary,
  change,
  choose,
  focus,
  setFocus,
}: PlanProps & {
  project: SideBook
  choose: () => void
  focus?: Focus
  setFocus: (next: Focus) => void
}) {
  const t = useT()
  const index = project.rows
  const person = project.characters.find((c) => c.id === plan.characterId)
  const [q, query] = useState("")
  const [scope, filter] = useState<Key>(() =>
    [...index.values()].some((e) => e.present) ? "castAppearances" : "all",
  )
  const [marked, select] = useState<string[]>([])
  const [pane, show] = useState("source")
  const names = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const search = useSideSearch(project, q, scope)
  const { scenes } = search
  const slots = useMemo(() => {
    const map = new Map<string, number[]>()
    plan.excerpts.forEach((e, i) => {
      const a = map.get(e.sceneId) ?? []
      a.push(i)
      map.set(e.sceneId, a)
    })
    return map
  }, [plan.excerpts])
  // Bulk selection takes whole scenes. Once a range is trimmed, only
  // Add excerpt can include it until the writer restores the full scene.
  const pending = focus?.index === -1 ? focus.excerpt : undefined
  const source = pending && index.get(pending.sceneId)
  const trimmed =
    pending &&
    source &&
    (pending.firstId !== source.firstId || pending.lastId !== source.lastId)
      ? pending.sceneId
      : undefined
  const available = scenes.filter((s) => !slots.has(s.scene.id) && s.scene.id !== trimmed)
  const selected = new Set(marked)
  const checking = available.filter((s) => selected.has(s.scene.id)).length
  const bulk = [...index.values()].filter(
    (s) => selected.has(s.scene.id) && !slots.has(s.scene.id) && s.scene.id !== trimmed,
  )
  const over =
    bulk.length + plan.excerpts.length > 200 ||
    bulk.reduce((n, s) => n + s.size, summary.paragraphs) > 20000
  const editing = focus?.index ?? (plan.excerpts.length ? 0 : -1)
  const selectedScene = scenes[0]
  const excerpt =
    editing >= 0 ? plan.excerpts[editing] : (focus?.excerpt ?? (selectedScene && whole(selectedScene)))
  const reading = useSideReading(project, excerpt)
  const { range } = reading
  const included = range && summary.ranges.some((r, i) => i !== editing && r && meets(range, r))
  const atLimit =
    editing < 0 &&
    (plan.excerpts.length >= 200 || (!!range && summary.paragraphs + range.last - range.first + 1 > 20000))
  const edit = (i: number) => {
    setFocus({ index: i })
    show("source")
  }
  const view = (source: SideRow) => {
    const first = slots.get(source.scene.id)?.[0]
    if (first !== undefined) edit(first)
    else {
      setFocus({ index: -1, excerpt: whole(source) })
      show("source")
    }
  }
  const add = (entries: Excerpt[]) => {
    const ids = new Set(entries.map((e) => e.sceneId))
    select(marked.filter((id) => !ids.has(id)))
    change({ excerpts: [...plan.excerpts, ...entries] }, range?.source)
    edit(plan.excerpts.length)
  }
  const revise = (next: Excerpt) => {
    if (editing >= 0) change({ excerpts: plan.excerpts.map((e, i) => (i === editing ? next : e)) }, range?.source)
    else {
      select(marked.filter((id) => id !== next.sceneId))
      setFocus({ index: -1, excerpt: next })
    }
  }
  const remove = (i: number) => {
    const taken = plan.excerpts[i]
    const excerpts = plan.excerpts.filter((_, at) => at !== i)
    change({ excerpts })
    if (editing === i)
      setFocus(excerpts.length ? { index: Math.min(i, excerpts.length - 1) } : { index: -1, excerpt: taken })
    else if (editing > i) setFocus({ index: editing - 1 })
  }
  const shift = (i: number, delta: number) => {
    change({ excerpts: move(plan.excerpts, i, delta) })
    setFocus({ index: i + delta })
  }
  const gap = range && editing >= 0 ? openPassage(range.source, summary.ranges) : undefined
  const bad = summary.limit
    ? "sdLimit"
    : summary.overlaps.size
      ? "sdOverlap"
      : summary.missing.size
        ? "sdBad"
        : summary.notes.size
          ? "sdLong"
          : undefined
  const tabs = [
    ["scenes", "scenes"],
    ["source", "script"],
    ["packet", "sdExcerpts"],
  ] as const
  return (
    <>
      <div className="sd-mobile row">
        {tabs.map(([id, key]) => (
          <Button size="sm" key={id} variant={pane === id ? "secondary" : "ghost"} onPress={() => show(id)}>
            {t(key)}
            {id === "packet" && " · " + plan.excerpts.length}
          </Button>
        ))}
      </div>
      <div className="sd-builder" data-pane={pane}>
        <aside className="sd-scenes" aria-label={t("sdSelect")}>
          <div className="sd-tools">
            <Button
              fullWidth
              size="sm"
              className="sd-person"
              variant="secondary"
              aria-label={t("character")}
              onPress={choose}
            >
              <UserRound />
              <span className="ellipsis">{person?.name || t("character")}</span>
              <ChevronDown />
            </Button>
            <div className="row search">
              <Search size={14} />
              <Input
                aria-label={t("filterScenes")}
                placeholder={t("filterScenes")}
                value={q}
                maxLength={1024}
                onChange={(e) => query(e.target.value)}
              />
              {q && (
                <Icon label={t("clear")} run={() => query("")}>
                  <X />
                </Icon>
              )}
            </div>
            <div className="row">
              <Menu
                style="sd-scope"
                label={t("filter")}
                items={(["castAppearances", "cpSpeaker", "all"] as const).map((key) => ({
                  id: key,
                  label: t(key),
                  icon: key === scope ? <Check /> : undefined,
                }))}
                select={(s) => filter(s as Key)}
              >
                {t(scope)}
                <ChevronDown />
              </Menu>
              <span className="spacer" />
              <small>
                {scenes.length} / {index.size}
              </small>
            </div>
          </div>
          <div className="sd-scroller" key={q + scope}>
            {search.pending || search.error ? <SourceStatus {...search} /> : !scenes.length && (
              <div className="sd-empty">
                <Search />
                <strong>{t("noResults")}</strong>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    filter("all")
                    query("")
                  }}
                >
                  {t("all")}
                </Button>
              </div>
            )}
            <Windowed
              items={scenes}
              size={45}
              label={t("scenes")}
              initialIndex={scenes.findIndex((s) => s.scene.id === excerpt?.sceneId)}
            >
              {(entry) => {
                const { scene, number: id } = entry
                const title = id + " · " + scene.title,
                  added = slots.has(scene.id)
                return (
                  <div key={scene.id} className="sd-scene row" data-active={excerpt?.sceneId === scene.id}>
                    {added ? (
                      <span className="sd-in" title={t("sdIncluded")}>
                        <Check size={14} />
                      </span>
                    ) : trimmed === scene.id ? (
                      <span className="sd-in" title={t("sdExcerpt")}>
                        <BookOpen size={14} />
                      </span>
                    ) : (
                      <SelectionMark
                        label={t("sdWhole") + " · " + title}
                        checked={selected.has(scene.id)}
                        set={(on) =>
                          select(on ? [...marked, scene.id] : marked.filter((i) => i !== scene.id))
                        }
                      />
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={title}
                      aria-current={excerpt?.sceneId === scene.id || undefined}
                      onPress={() => view(entry)}
                    >
                      <span className="ordinal">{id}</span>
                      <span className="ellipsis">{scene.title}</span>
                      <small title={t("sdLines")}>{entry.speaking || "–"}</small>
                    </Button>
                  </div>
                )
              }}
            </Windowed>
          </div>
          <div className="sd-bulk">
            <div className="row">
              {!!available.length && (
                <SelectionMark
                  label={t("findInclude")}
                  checked={checking === available.length}
                  partial={checking > 0 && checking < available.length}
                  set={(on) => {
                    for (const s of available) {
                      if (on) selected.add(s.scene.id)
                      else selected.delete(s.scene.id)
                    }
                    select([...selected])
                  }}
                />
              )}
              <span className="ellipsis">
                {t("cpSelected")} · {bulk.length}
              </span>
              <span className="spacer" />
              {!!bulk.length && (
                <Icon label={t("clear")} run={() => select([])}>
                  <X />
                </Icon>
              )}
            </div>
            {over && <small className="sd-warn">{t("sdLimit")}</small>}
            <Button
              size="sm"
              fullWidth
              variant="secondary"
              isDisabled={!bulk.length || over}
              onPress={() => add(bulk.map(whole))}
            >
              <ListPlus />
              {t("sdAdd")}
            </Button>
          </div>
        </aside>
        <main className="sd-source">
          {reading.pending || reading.error ? <SourceStatus {...reading} /> : range && excerpt ? (
            <>
              <div className="sd-source-head">
                <div className="row">
                  <span className="ordinal">{range.source.number}</span>
                  <h2 className="ellipsis">{range.source.scene.title}</h2>
                  <span className="spacer" />
                  {gap && (
                    <Icon label={t("sdAddMore")} run={() => setFocus({ index: -1, excerpt: gap })}>
                      <Plus />
                    </Icon>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={range.first === 0 && range.last === range.source.scene.blocks.length - 1}
                    onPress={() =>
                      revise(
                        sideExcerpt(
                          range.source.scene,
                          0,
                          range.source.scene.blocks.length - 1,
                          excerpt.direction,
                        ),
                      )
                    }
                  >
                    {t("sdWhole")}
                  </Button>
                </div>
                <small>{t("sdRange")}</small>
              </div>
              <Manuscript
                key={range.source.scene.id + ":" + editing}
                range={range}
                names={names}
                role={plan.characterId}
                trim={(i, edge) => revise(trimExcerpt(range, i, edge, excerpt.direction))}
              />
              <div className="sd-trim">
                {editing >= 0 && (
                  <SideField
                    label={t("sdDirection")}
                    limit={400}
                    value={excerpt.direction}
                    update={(direction) => revise({ ...excerpt, direction })}
                  />
                )}
                {included ? (
                  <small className="sd-warn">{t("sdOverlap")}</small>
                ) : atLimit ? (
                  <small className="sd-warn">{t("sdLimit")}</small>
                ) : !range.nonblank ? (
                  <small className="sd-warn">{t("sdBad")}</small>
                ) : !range.spoken ? (
                  <small className="sd-warn">{t("sdNoLines")}</small>
                ) : null}
                <div className="row">
                  <span className="sd-count">
                    {t("psParagraphs")} {range.first + 1}–{range.last + 1} · {t("lines")} {range.spoken}
                  </span>
                  <span className="spacer" />
                  {editing >= 0 ? (
                    <span className="sd-badge">
                      <Check size={14} />
                      {t("sdExcerpt")} {editing + 1}
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      isDisabled={included || atLimit || !range.nonblank}
                      onPress={() => add([excerpt])}
                    >
                      <Plus />
                      {t("sdAddOne")}
                    </Button>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="sd-empty">
              <BookOpen />
              <strong>{t(excerpt ? "sdMissing" : "sdEmpty")}</strong>
              {editing >= 0 && (
                <Button size="sm" variant="secondary" onPress={() => remove(editing)}>
                  {t("accessRemove")}
                </Button>
              )}
              <Button className="sd-collapse" size="sm" variant="secondary" onPress={() => show("scenes")}>
                {t("sdSelect")}
              </Button>
            </div>
          )}
        </main>
        <aside className="sd-queue" aria-label={t("sdExcerpts")}>
          <div className="sd-queue-head">
            <div className="row">
              <Files size={16} />
              <h2>{t("sdExcerpts")}</h2>
              <span className="spacer" />
              <b>{plan.excerpts.length}</b>
            </div>
            <small>
              {summary.paragraphs} {t("psParagraphs").toLowerCase()} · {t("sdLines")} {summary.lines}
            </small>
          </div>
          <div className="sd-scroller">
            {!plan.excerpts.length && (
              <div className="sd-empty">
                <Files />
                <span>{t("sdEmpty")}</span>
              </div>
            )}
            {plan.excerpts.map((e, i) => {
              const r = summary.ranges[i]
              const selected = editing === i
              const issue = summary.missing.has(i) || summary.overlaps.has(i) || summary.notes.has(i)
              return (
                <div key={i} className="sd-card" data-active={selected} data-error={issue}>
                  <Button
                    size="sm"
                    variant="ghost"
                    fullWidth
                    onPress={() => edit(i)}
                    aria-current={selected || undefined}
                  >
                    <span className="ordinal">{number(i)}</span>
                    <span className="sd-card-title">
                      <strong className="ellipsis">
                        {r ? r.source.number + " · " + r.source.scene.title : t("sdMissing")}
                      </strong>
                      {r && (
                        <small className="ellipsis">
                          {t("psParagraphs")} {r.first + 1}–{r.last + 1} · {t("lines")} {r.spoken}
                        </small>
                      )}
                      {e.direction && (
                        <small className="ellipsis" dir="auto">
                          {e.direction}
                        </small>
                      )}
                    </span>
                    {(issue || !r?.spoken) && <TriangleAlert className="sd-warn" />}
                  </Button>
                  <div className="sd-order row">
                    <Icon label={t("up") + " · " + (i + 1)} disabled={!i} run={() => shift(i, -1)}>
                      <ArrowUp />
                    </Icon>
                    <Icon
                      label={t("down") + " · " + (i + 1)}
                      disabled={i === plan.excerpts.length - 1}
                      run={() => shift(i, 1)}
                    >
                      <ArrowDown />
                    </Icon>
                    <span className="spacer" />
                    <Icon label={t("accessRemove") + " · " + (i + 1)} run={() => remove(i)}>
                      <Trash2 />
                    </Icon>
                  </div>
                </div>
              )
            })}
          </div>
          {bad && (
            <div className="sd-note sd-warn" role="alert">
              {t(bad)}
            </div>
          )}
          {!person && (
            <Button className="sd-missing" size="sm" variant="secondary" onPress={choose}>
              {t("sdUnavailable")}
            </Button>
          )}
        </aside>
      </div>
    </>
  )
}

function Manuscript({
  range,
  role,
  names,
  trim,
}: {
  range: SideRange
  role: string
  names: Map<string, string>
  trim: (i: number, edge: "first" | "last" | "both") => void
}) {
  const t = useT()
  const { source, first, last } = range
  const blocks = source.scene.blocks
  const [cursor, go] = useState(first)
  const area = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = area.current?.querySelector("[data-at='" + cursor + "']")
    if (node) node.scrollIntoView({ block: "nearest" })
  }, [cursor])
  return (
    <div className="sd-script sd-scroller" ref={area}>
      <Windowed
        items={blocks}
        size={40}
        label={t("psParagraphs")}
        cursor={{ index: cursor, select: (b) => go(source.positions.get(b.id) ?? 0) }}
      >
        {(b, i) => {
          const speaker = b.kind === "dialogue" ? names.get(b.speaker) : undefined
          const here = i >= first && i <= last
          return (
            <article
              className={"sd-paragraph sd-" + b.kind}
              key={b.id}
              data-at={i}
              data-here={here}
              data-focus={speaker && b.speaker === role ? "role" : ""}
            >
              <div className="sd-gutter">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("sdExcerpt") + " · " + (i + 1)}
                  onPress={() => trim(i, "both")}
                >
                  {number(i)}
                </Button>
              </div>
              <div className="sd-reading">
                {speaker && <b>{speaker}</b>}
                <p dir="auto">
                  <Emphasized text={b.text || t("emptyBlock")} emphasis={b.emphasis} />
                </p>
              </div>
              <div className="sd-bounds">
                <Icon
                  className={first === i ? "chosen" : ""}
                  label={t("sdFirst") + " · " + (i + 1)}
                  run={() => trim(i, "first")}
                >
                  <ArrowUpToLine />
                </Icon>
                <Icon
                  className={last === i ? "chosen" : ""}
                  label={t("sdLast") + " · " + (i + 1)}
                  run={() => trim(i, "last")}
                >
                  <ArrowDownToLine />
                </Icon>
              </div>
            </article>
          )
        }}
      </Windowed>
    </div>
  )
}
