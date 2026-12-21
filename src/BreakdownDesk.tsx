import { useMemo, useState, useEffect, useEffectEvent, useContext } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { BookOpen, ClipboardCheck, Download, GitCompare, List, Plus, RotateCw, Tags, X } from "lucide-react"
import { call } from "./api"
import { failure, Language, useT, useGridLabels } from "./i18n"
import { Icon, Picker, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { useVisibleRecord } from "./useNavigation"
import { groupIndex, outlineTree } from "./outline"
import type { Project, ProductionElement, ProductionTag, Scene, TagAnchor } from "./model"
import { breakdownRequest } from "./scriptBreakdownModel"
import { Lookup } from "./KnowledgeEditor"
import { ElementEditor, TagEditor } from "./BreakdownEditor"
import { BreakdownSheet, TagRow, type Actions } from "./BreakdownSheet"
import { BreakdownTable } from "./BreakdownTable"
import { BreakdownChanges } from "./BreakdownChanges"
import { BreakdownReport, Mentions } from "./BreakdownReports"
import {
  categoryLabel,
  elementLimit,
  tagLimit,
  projectCategories,
  removeElement,
  removeTag,
  setElement,
  setTag,
} from "./breakdownModel"
import {
  indexBreakdown,
  inventory,
  needsReview,
  sortInventory,
  type Check,
  type Row,
  type Sort,
  updateElements,
} from "./breakdownIndex"
import "./breakdown.css"

type Mode = "elements" | "scene" | "review" | "changes"
type Form =
  | { kind: "element"; item?: ProductionElement }
  | { kind: "tag"; anchor?: TagAnchor; item?: string; tag?: ProductionTag }
  | { kind: "suggest"; item: ProductionElement }
  | { kind: "export"; rows: Row[] }
  | { kind: "batch" }
  | { kind: "choose"; item: ProductionElement }
type Props = Pick<Actions, "project" | "go"> & {
  contentId: symbol | Project
  onFailure?: (error: unknown) => void
  change: (next: Project) => void
  world: (id: string) => void
  initial?: { sceneId?: string; blockId?: string; elementId?: string; tag?: TagAnchor }
  current: string
}
function usePositions(project: Project, revision: number) {
  const [answer, set] = useState<{ project: Project; revision: number; rows?: Check[]; error?: unknown }>()
  const needed = !!project.breakdown?.length
  useEffect(() => {
    if (!needed) return
    let cancelled = false
    const { action, payload } = breakdownRequest(project, { kind: "breakdownCheck" })
    call<{ rows: Check[] }>(action, payload).then(
      ({ rows }) => {
        if (!cancelled) set({ project, revision, rows })
      },
      (error) => {
        if (!cancelled) set({ project, revision, error })
      },
    )
    return () => {
      cancelled = true
    }
  }, [project, needed, revision])
  const fresh = answer?.project === project && answer.revision === revision ? answer : undefined
  const index = useMemo(() => indexBreakdown(project, fresh?.rows ?? []), [project, fresh])
  return { index, waiting: needed && !fresh, error: fresh?.error }
}

// A revision-pinned directory row has no paragraphs. Load the selected scene
// only while its sheet is open and ignore late answers after navigation.
type Sheet = { scene?: Scene; error?: unknown }
function useSheet(project: Project, scene: Scene, position: number, open: boolean, attempt: number): Sheet {
  const { id, revision, paged, scenes } = project
  const sceneId = scene.id
  const [result, set] = useState<Sheet & { key: symbol }>()
  // A tag-only receipt retains the same directory and cannot change the text.
  const key = useMemo(() => Symbol(), [id, scenes, position, sceneId, attempt])
  useEffect(() => {
    if (!paged || !open || result?.key === key) return
    const task = new AbortController()
    void call<{ scene: Scene; revision: number }>("scriptScene", { id, revision, position, sceneId }, task.signal)
      .then((data) => {
        if (data.revision !== revision || data.scene.id !== sceneId) throw { code: "conflict" }
        if (!task.signal.aborted) set({ key, scene: data.scene })
      })
      .catch((error) => {
        if (!task.signal.aborted) set({ key, error })
      })
    return () => task.abort()
  }, [paged, open, key, id, revision, position, sceneId, result?.key])
  if (!paged || !open) return { scene }
  return result?.key === key ? result : {}
}

export default function BreakdownDesk({ project, contentId, go, change, initial, current, world, onFailure }: Props) {
  const t = useT(),
    language = useContext(Language)
  const [revision, refresh] = useState(0)
  // A save receipt can arrive between selecting a passage and attaching it.
  // Keep the sheet mounted until the text or tags change. Writes below
  // still use the current project revision.
  const content = useMemo(() => project, [contentId, revision])
  const { index, waiting: checking, error: issue } = usePositions(content, revision)
  const [mode, setMode] = useState<Mode>(initial?.sceneId ? "scene" : "elements")
  const [focus, place] = useState({ sceneId: initial?.sceneId ?? current, blockId: initial?.blockId })
  const [picked, select] = useState(initial?.elementId)
  const [form, edit] = useState<Form>()
  const [repair, setRepair] = useState<{ id: string; from: Mode }>()
  const [query, search] = useState("")
  const [category, chooseCategory] = useState("")
  const [range, setRange] = useState("")
  const [status, chooseStatus] = useState("")
  const [omitted, include] = useState(false)
  const [order, sort] = useState<{ key: Sort; desc: boolean }>({ key: "name", desc: false })
  const all = useMemo(
    () =>
      Array.from(index.scenes.values(), ({ scene, label }) => ({
        id: scene.id,
        label: label + " · " + scene.title,
        detail: scene.heading,
      })),
    [index],
  )
  const groups = useMemo(() => groupIndex(outlineTree(project)), [project])
  const categoryOptions = useMemo(
    () => projectCategories(project).map((c) => ({ id: c, label: categoryLabel(c, t) })),
    [project, language],
  )
  const ranges = useMemo(
    () => [
      ...groups
        .filter((g) => g.count)
        .map((g) => ({
          id: "g/" + g.group.id,
          label: g.path.join(" / "),
          detail: g.count + " " + t("scenes"),
        })),
      ...all.map((row) => ({ ...row, id: "s/" + row.id })),
    ],
    [all, groups, language],
  )
  const scope = useMemo(() => {
    if (!range) return
    if (range.startsWith("s/")) return new Set([range.slice(2)])
    const group = groups.find((g) => g.group.id === range.slice(2))
    if (group) return new Set(project.scenes.slice(group.start, group.start + group.count).map((s) => s.id))
  }, [project, groups, range])
  const list = useMemo(
    () => inventory(index, { query, status, category, omitted, scope }, t),
    [index, query, status, category, omitted, scope, language],
  )
  const rows = useMemo(() => sortInventory(list, order.key, order.desc, t), [list, order, language])
  const show = rows.find((row) => row.item.id === picked) ?? rows[0]
  const scene = index.scenes.get(focus.sceneId)?.scene ?? project.scenes[0]
  const page = useSheet(project, scene, index.scenes.get(scene.id)!.ordinal, mode === "scene", revision)
  const error = issue ?? page.error
  const waiting = !error && (checking || !page.scene)
  const [requested, consume] = useState(initial?.tag)
  useEffect(() => {
    if (!requested || waiting || error) return
    consume(undefined)
    const line = page.scene?.blocks.find((b) => b.id === requested.blockId)
    if (mode === "scene" && page.scene?.id === requested.sceneId && requested.quote &&
        line?.text.startsWith(requested.quote, requested.start)) {
      edit({ kind: "tag", anchor: requested })
    }
  }, [requested, mode, page.scene, waiting, error])
  const notify = useEffectEvent((error: unknown) => onFailure?.(error))
  useEffect(() => {
    if (error) notify(error)
  }, [error])
  const repairRow = repair && index.rows.find((r) => r.tag.id === repair.id)
  const grid = useGridLabels()
  const [markers, mark] = useState<Set<string>>(new Set())
  useEffect(() => mark(new Set()), [query, category, status, omitted, range, mode])
  const marked = useMemo(
    () => new Set(list.filter((r) => markers.has(r.item.id)).map((r) => r.item.id)),
    [markers, list],
  )
  function toggle(ids: string[], value: boolean) {
    mark((previous) => {
      const next = new Set(previous)
      for (const id of ids)
        if (value) next.add(id)
        else next.delete(id)
      return next
    })
  }
  const matches = useMemo(() => list.flatMap((r) => r.tags), [list])
  const issues = useMemo(() => matches.filter(needsReview), [matches])
  const inScene = index.byScene.get(scene.id) ?? []
  const toExport =
    mode === "scene"
      ? inScene
      : mode === "review"
        ? issues
        : marked.size
          ? matches.filter((row) => marked.has(row.item.id))
          : matches
  const full = (project.breakdown?.length ?? 0) >= tagLimit
  useVisibleRecord("breakdown", "element", mode === "elements" ? show?.item.id : undefined)
  function close() {
    edit(undefined)
  }
  function clear() {
    search("")
    chooseCategory("")
    chooseStatus("")
    setRange("")
    include(false)
  }
  function view(next: Mode) {
    setMode(next)
    setRepair(undefined)
  }
  function sheet(sceneId: string, blockId?: string) {
    place({ sceneId, blockId })
    setMode("scene")
  }
  function inspect(id: string) {
    clear()
    select(id)
    view("elements")
  }
  function cancel() {
    view(repair?.from ?? "scene")
  }
  function attach(row: Row, anchor: TagAnchor) {
    const next = setTag(project, { ...row.tag, anchor })
    if (next !== project) {
      change(next)
      select(row.item.id)
      if (repair) cancel()
    }
  }
  const actions: Actions = {
    project,
    index,
    go,
    inspect,
    sheet,
    attach,
    tag: (anchor) => edit({ kind: "tag", anchor }),
    edit: (tag) => edit({ kind: "tag", tag }),
    repair: (row) => {
      setRepair({ id: row.tag.id, from: mode })
      sheet(row.place?.scene.id ?? scene.id, row.line ? row.tag.anchor.blockId : undefined)
    },
  }
  const reset = !!query || !!status || !!category || !!range || omitted
  const tabs = [
    ["elements", "bdShelf", List],
    ["scene", "bdScenes", BookOpen],
    ["review", "bdAttention", ClipboardCheck],
    ["changes", "changes", GitCompare],
  ] as const
  const [target, pickScene] = useState(current)

  const add = () => edit({ kind: "element" })
  return (
    <section className="bd" aria-label={t("bdTitle")}>
      <header className="bd-head bd-row">
        <Tags />
        <h2>{t("bdTitle")}</h2>
        <div className="bd-tabs">
          {tabs.map(([id, label, Glyph]) => (
            <Button
              size="sm"
              key={id}
              variant={mode === id ? "tertiary" : "ghost"}
              aria-pressed={mode === id}
              onPress={() => view(id)}
            >
              <Glyph />
              {t(label)}
              {id === "review" && !!issues.length && <span className="bd-issue-count">{issues.length}</span>}
            </Button>
          ))}
        </div>
        <span className="spacer" />
        {mode !== "changes" && (
          <>
            {waiting ? (
              <Spinner size="sm" aria-label={t("bdCheck")} />
            ) : (
              <Icon label={t("bdRefresh")} run={() => refresh((n) => n + 1)}>
                <RotateCw />
              </Icon>
            )}
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!toExport.length || waiting || !!error}
              onPress={() => edit({ kind: "export", rows: toExport })}
            >
              <Download />
              {mode === "elements" && marked.size ? grid("exportSelected") : t("bdReport")}
            </Button>
            <Button size="sm" isDisabled={index.byElement.size >= elementLimit} onPress={add}>
              <Plus />
              {t("beNewElement")}
            </Button>
          </>
        )}
      </header>
      {mode !== "scene" && mode !== "changes" && !!index.byElement.size && (
        <div className="bd-filters">
          <Input
            value={query}
            aria-label={t("bdSearch")}
            placeholder={t("bdSearch")}
            onChange={(e) => search(e.target.value)}
          />
          <div className="bd-row">
            <Lookup
              label={t("beCategory")}
              selected={category}
              placeholder={t("bdAllCats")}
              rows={categoryOptions}
              choose={chooseCategory}
            />
            {category && (
              <Icon label={t("bdAllCats")} run={() => chooseCategory("")}>
                <X />
              </Icon>
            )}
          </div>
          <Picker
            label={t("status")}
            value={status || "all"}
            options={{
              all: t("bdAllStates"),
              planned: t("bePlanned"),
              active: t("beActive"),
              ready: t("beReady"),
            }}
            change={(id) => chooseStatus(id === "all" ? "" : id)}
          />
          <div className="bd-row">
            <Lookup
              label={t("bdScope")}
              selected={range}
              placeholder={t("bdAll")}
              rows={ranges}
              choose={setRange}
            />
            {range && (
              <Icon label={t("bdAll")} run={() => setRange("")}>
                <X />
              </Icon>
            )}
          </div>
          <SelectionMark caption checked={omitted} set={include} label={t("bdOmitted")} />
          <Icon label={t("ctClear")} run={clear} disabled={!reset}>
            <X />
          </Icon>
        </div>
      )}
      {mode === "elements" && !!marked.size && (
        <div className="bd-row bd-bulk">
          <strong>
            {t("bdCount")} · {marked.size}
          </strong>
          <Button size="sm" variant="ghost" onPress={() => mark(new Set(rows.map((r) => r.item.id)))}>
            {grid("selectAll")} · {rows.length}
          </Button>
          <Button size="sm" variant="secondary" onPress={() => edit({ kind: "batch" })}>
            {t("recApplyButton")}
          </Button>
          <Icon label={t("bdSelectNone")} run={() => mark(new Set())}>
            <X />
          </Icon>
        </div>
      )}
      {full && mode !== "changes" && <p className="bd-warn">{t("bdLimit")}</p>}
      {mode === "changes" ? (
        <BreakdownChanges key={project.id + ":" + project.revision} actions={actions} />
      ) : error ? (
        <p role="alert" className="bd-error">
          {failure(t, error)}
        </p>
      ) : waiting ? (
        <div className="bd-empty" role="status">
          {t("bdCheck")}
        </div>
      ) : mode === "scene" ? (
        <BreakdownSheet
          key={JSON.stringify([scene.id, focus.blockId, repair?.id])}
          actions={actions}
          scene={page.scene!}
          initialBlock={focus.blockId}
          repair={repairRow}
          cancel={cancel}
        />
      ) : mode === "review" ? (
        !issues.length ? (
          <div className="bd-empty">
            <ClipboardCheck />
            <h2>{t("bdClean")}</h2>
            {reset && (
              <Button size="sm" variant="secondary" onPress={clear}>
                {t("ctClear")}
              </Button>
            )}
          </div>
        ) : (
          <div className="bd-review" key={JSON.stringify([query, range, category, status, omitted])}>
            <Windowed label={t("bdNeeds")} items={issues} size={24}>
              {(row) => <TagRow actions={actions} row={row} key={row.tag.id} review where />}
            </Windowed>
          </div>
        )
      ) : !index.byElement.size ? (
        <div className="bd-empty">
          <Tags />
          <h2>{t("bdNew")}</h2>
          <p>{t("bdGuide")}</p>
          <Button size="sm" variant="secondary" onPress={() => sheet(scene.id)}>
            {t("bdScenes")}
          </Button>
        </div>
      ) : (
        <BreakdownTable
          marked={marked}
          mark={toggle}
          actions={actions}
          rows={rows}
          row={show}
          select={select}
          sort={order.key}
          desc={order.desc}
          order={(key, desc) => sort({ key, desc })}
          edit={() => edit({ kind: "element", item: show.item })}
          suggest={() => edit({ kind: "suggest", item: show.item })}
          world={world}
          clear={clear}
          add={() => {
            pickScene(scene.id)
            edit({ kind: "choose", item: show.item })
          }}
        />
      )}
      {form?.kind === "element" && (
        <ElementEditor
          project={project}
          value={form.item}
          defaults={category ? { category } : undefined}
          close={close}
          remove={() => {
            if (form.item) change(removeElement(project, form.item.id))
            close()
          }}
          save={(next) => {
            change(setElement(project, next))
            inspect(next.id)
            close()
          }}
        />
      )}
      {form?.kind === "choose" && (
        <Popup
          title={t("beAddScene")}
          button={t("continue")}
          close={close}
          disabled={!index.scenes.has(target)}
          submit={() => edit({ kind: "tag", item: form.item.id, anchor: { sceneId: target } })}
        >
          <strong>{form.item.name}</strong>
          <Lookup rows={all} label={t("bdPickScene")} selected={target} choose={pickScene} />
        </Popup>
      )}
      {form?.kind === "tag" && (
        <TagEditor
          project={project}
          sheet={project.paged ? page.scene : undefined}
          resolved={project.paged && form.tag ? index.rows.find((row) => row.tag.id === form.tag?.id) : undefined}
          anchor={form.anchor}
          elementId={form.item}
          value={form.tag}
          close={close}
          save={(tag, item) => {
            change(setTag(item ? setElement(project, item) : project, tag))
            close()
            if (mode === "elements") inspect(tag.elementId)
          }}
          remove={() => {
            if (form.tag) change(removeTag(project, form.tag.id))
            close()
          }}
        />
      )}
      {form?.kind === "batch" && (
        <Batch
          project={project}
          marked={marked}
          close={close}
          apply={(next) => {
            change(next)
            mark(new Set())
            close()
          }}
        />
      )}
      {form?.kind === "export" && <BreakdownReport project={project} rows={form.rows} close={close} />}
      {form?.kind === "suggest" && (
        <Mentions
          project={project}
          item={form.item}
          scope={scope}
          index={index}
          omitted={omitted}
          close={close}
          apply={(next) => {
            change(next)
            select(form.item.id)
            close()
          }}
        />
      )}
    </section>
  )
}

function Batch({
  project,
  marked,
  close,
  apply,
}: {
  project: Project
  marked: ReadonlySet<string>
  close: () => void
  apply: (next: Project) => void
}) {
  const t = useT()
  const [status, setStatus] = useState<ProductionElement["status"] | "same">("same")
  const [assign, setAssign] = useState(false)
  const [owner, setOwner] = useState("")
  const next = useMemo(
    () =>
      updateElements(project, marked, {
        status: status === "same" ? undefined : status,
        owner: assign ? owner : undefined,
      }),
    [project, marked, status, owner, assign],
  )
  const items = project.elements?.filter((e) => marked.has(e.id)) ?? []
  return (
    <Popup
      title={t("recApplyButton") + " · " + marked.size}
      close={close}
      button={t("recApplyButton")}
      disabled={next === project}
      submit={() => apply(next)}
    >
      <Picker
        label={t("status")}
        options={{ same: t("cbKeep"), planned: t("bePlanned"), active: t("beActive"), ready: t("beReady") }}
        value={status}
        change={(s) => setStatus(s as typeof status)}
      />
      <SelectionMark caption checked={assign} set={setAssign} label={t("beOwner")} />
      {assign && (
        <Input
          aria-label={t("beOwner")}
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
          maxLength={240}
          placeholder={t("bdOwner")}
        />
      )}
      <div className="bd-batch-list">
        <Windowed label={t("bdShelf")} items={items} size={16}>
          {(e) => (
            <div key={e.id} className="bd-row">
              <strong>{e.name}</strong>
              <span className="spacer" />
              <small>{categoryLabel(e.category, t)}</small>
            </div>
          )}
        </Windowed>
      </div>
    </Popup>
  )
}
