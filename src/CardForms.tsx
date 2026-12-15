import { useMemo, useState } from "react"
import { ComboBox, Input, Label, ListBox } from "@heroui/react"
import { ChevronDown } from "lucide-react"
import { useT } from "./i18n"
import { call, download } from "./api"
import { Field, Picker, Popup, SelectionMark } from "./ui"
import { validTitle } from "./outline"
import type { Project, Scene, Status } from "./model"
import {
  changeCards,
  createCard,
  moveCards,
  type CardData,
  type CardFilter,
  type Destination,
  type Order,
  type Slot,
} from "./cardModel"

type Option = { id: string; name: string }
type Basic = { project: Project; close: () => void }
const statuses = (t: ReturnType<typeof useT>) => ({
  draft: t("draft"),
  review: t("review"),
  final: t("final"),
})
export function CardSelect({
  label,
  rows,
  value,
  choose,
  empty,
}: {
  label: string
  rows: Option[]
  value: string
  choose: (id: string) => void
  empty?: string
}) {
  const t = useT(),
    [q, search] = useState(""),
    [limit, more] = useState(60)
  const options = useMemo(() => {
    const term = q.trim().toLocaleLowerCase()
    const list = rows.filter((v) => !term || v.name.toLocaleLowerCase().includes(term)).slice(0, limit)
    if (!term) {
      const current = rows.find((v) => v.id === value)
      if (current && !list.includes(current)) list.unshift(current)
    }
    if (empty && (!term || empty.toLocaleLowerCase().includes(term))) list.unshift({ id: "+", name: empty })
    return list
  }, [q, rows, empty, value, limit])
  return (
    <ComboBox
      fullWidth
      value={value || (empty ? "+" : null)}
      items={options}
      allowsEmptyCollection
      onChange={(v) => {
        if (v !== null) choose(v === "+" ? "" : String(v))
      }}
      onOpenChange={(v) => {
        if (!v) {
          search("")
          more(60)
        }
      }}
    >
      <Label>{label}</Label>
      <ComboBox.InputGroup>
        <Input
          autoComplete="off"
          onFocus={(e) => e.target.select()}
          onInput={(e) => {
            search(e.currentTarget.value)
            more(60)
          }}
        />
        <ComboBox.Trigger>
          <ChevronDown size={15} />
        </ComboBox.Trigger>
      </ComboBox.InputGroup>
      <ComboBox.Popover
        onScrollCapture={(e) => {
          const target = e.target as HTMLElement
          if (target.scrollTop + target.clientHeight >= target.scrollHeight - 60)
            more((i) => Math.min(rows.length, i + 60))
        }}
      >
        <ListBox<Option> renderEmptyState={() => t("noResults")}>
          {(o) => (
            <ListBox.Item id={o.id} textValue={o.name}>
              <span className="cb-option">{o.name}</span>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  )
}
function sceneRows(data: CardData, rows: Slot[]) {
  return rows.map((v) => ({ id: v.id, name: v.index + 1 + " · " + data.cards.get(v.id)!.scene.title }))
}
export function CardEdit({
  project,
  scene,
  close,
  add,
  change,
  select,
  data,
}: Basic & {
  scene: Scene
  add: boolean
  change: (p: Project) => void
  select: (id: string) => void
  data: CardData
}) {
  const t = useT()
  const [title, name] = useState(add ? "" : scene.title),
    [heading, slug] = useState(add ? "" : scene.heading),
    [synopsis, describe] = useState(add ? "" : scene.synopsis)
  const [status, set] = useState<Status>(add ? "draft" : scene.status)
  const [anchor, place] = useState(scene.id),
    [seed, start] = useState("")
  const seeds = useMemo(
    () =>
      add
        ? (project.storylines ?? []).flatMap((s) =>
            s.beats
              .filter((b) => !b.sceneId)
              .map((b) => ({
                id: s.id + "/" + b.id,
                storyId: s.id,
                beatId: b.id,
                beat: b,
                name: s.title + " · " + b.title,
              })),
          )
        : [],
    [add, project],
  )
  const rows = useMemo(() => (add ? sceneRows(data, data.index.positions) : []), [add, data])
  return (
    <Popup
      title={t(add ? "cbInsert" : "cbDetails")}
      close={close}
      button={t(add ? "cbMake" : "save")}
      disabled={!validTitle(title.trim())}
      submit={() => {
        const fields = { title: title.trim(), heading, synopsis, status }
        if (add) {
          const made = createCard(
            project,
            anchor,
            fields,
            seeds.find((s) => s.id === seed),
          )
          if (!made) throw { code: "invalid" }
          change(made.project)
          select(made.scene.id)
        } else
          change({
            ...project,
            scenes: project.scenes.map((s) => (s.id === scene.id ? { ...s, ...fields } : s)),
          })
        close()
      }}
    >
      {!!seeds.length && (
        <CardSelect
          label={t("cbSeed")}
          rows={seeds}
          value={seed}
          empty={t("cbBlank")}
          choose={(id) => {
            const target = seeds.find((s) => s.id === id)
            const previous = seeds.find((s) => s.id === seed)
            start(id)
            if (!title || title === previous?.beat.title) name(target?.beat.title ?? "")
            if (!synopsis || synopsis === previous?.beat.description) describe(target?.beat.description ?? "")
          }}
        />
      )}
      <Field label={t("title")} required focus value={title} change={name} />
      <Field label={t("heading")} value={heading} change={slug} />
      <Field label={t("synopsis")} value={synopsis} change={describe} multi />
      <Picker label={t("status")} value={status} options={statuses(t)} change={(v) => set(v as Status)} />
      {add && <CardSelect label={t("cbAfterScene")} rows={rows} value={anchor} choose={place} />}
    </Popup>
  )
}

export function CardBatch({
  project,
  ids,
  close,
  change,
}: Basic & { ids: Set<string>; change: (project: Project) => void }) {
  const t = useT(),
    [story, select] = useState(""),
    [status, set] = useState<Status | "">("")
  const updated = useMemo(() => changeCards(project, ids, status, story), [project, ids, status, story])
  return (
    <Popup
      title={t("cbAdjust") + " · " + ids.size}
      close={close}
      disabled={updated === project}
      submit={() => {
        change(updated)
        close()
      }}
    >
      <Picker
        label={t("status")}
        options={{ "+": t("cbKeep"), ...statuses(t) }}
        value={status || "+"}
        change={(v) => set(v === "+" ? "" : (v as Status))}
      />
      {status && <p>{t("cbStatusNote")}</p>}
      {!!project.storylines?.length && (
        <CardSelect
          label={t("cbAddStory")}
          rows={project.storylines.map((s) => ({ id: s.id, name: s.title }))}
          empty={t("cbKeep")}
          value={story}
          choose={select}
        />
      )}
    </Popup>
  )
}

export function CardFilters({
  project,
  data,
  close,
  filters,
  update,
}: Basic & { data: CardData; filters: CardFilter; update: (v: CardFilter) => void }) {
  const t = useT(),
    [p, set] = useState(filters)
  const select = (key: keyof Omit<CardFilter, "only">, label: string, rows: Option[]) =>
    rows.length > 0 && (
      <CardSelect
        label={label}
        rows={rows}
        value={p[key]}
        choose={(v) => set({ ...p, [key]: v })}
        empty={t("all")}
      />
    )
  return (
    <Popup
      title={t("cbFilters")}
      close={close}
      button={t("confirm")}
      submit={() => {
        update(p)
        close()
      }}
    >
      {select(
        "group",
        t("structure"),
        [...data.paths].map(([id, name]) => ({ id, name })),
      )}
      <Picker
        label={t("status")}
        options={{ "+": t("all"), ...statuses(t), omitted: t("spOmitted") }}
        value={p.status || "+"}
        change={(v) => set({ ...p, status: v === "+" ? "" : v })}
      />
      {select(
        "story",
        t("storylines"),
        (project.storylines ?? []).map((s) => ({ id: s.id, name: s.title })),
      )}
      {select("speaker", t("character"), project.characters)}
      {select("location", t("location"), project.locations ?? [])}
    </Popup>
  )
}

export function CardDestination({
  selected,
  order,
  rows,
  data,
  commit,
  close,
}: {
  selected: Set<string>
  order: Order
  rows: Slot[]
  data: CardData
  commit: (next: Order) => void
  close: () => void
}) {
  const t = useT()
  const targets = useMemo(
    () =>
      sceneRows(
        data,
        rows.filter((r) => !selected.has(r.id)),
      ),
    [data, rows, selected],
  )
  const [anchor, pick] = useState(targets[0]?.id ?? "")
  const [parent, group] = useState(rows.find((r) => selected.has(r.id))?.parent ?? "")
  const [where, set] = useState<Destination["where"]>(targets.length ? "before" : "last")
  const relative = where === "before" || where === "after"
  const next = useMemo(
    () => moveCards(order, selected, { id: relative ? anchor : parent, where }),
    [order, selected, relative, anchor, parent, where],
  )
  return (
    <Popup
      title={t("cbMove") + " · " + selected.size}
      close={close}
      button={t("cbMoveHere")}
      disabled={next === order}
      submit={() => {
        commit(next)
        close()
      }}
    >
      <Picker
        label={t("cbGap")}
        value={where}
        options={{
          ...((targets.length ? { before: t("cbBefore"), after: t("cbAfter") } : {}) as Record<
            string,
            string
          >),
          first: t("cbFirst"),
          last: t("cbLast"),
        }}
        change={(id) => set(id as Destination["where"])}
      />
      {relative ? (
        <CardSelect key="anchor" label={t("cbWhere")} value={anchor} choose={pick} rows={targets} />
      ) : (
        <CardSelect
          key="group"
          label={t("cbWhere")}
          value={parent}
          choose={group}
          rows={[...data.paths].map(([id, name]) => ({ id, name }))}
          empty={t("cbRoot")}
        />
      )}
      <p>{t("cbMoveHint")}</p>
    </Popup>
  )
}
export function CardExport({
  project,
  close,
  order,
  rows,
  marked,
  flush,
}: Basic & { order?: Order; rows: Slot[]; marked: Set<string>; flush: () => Promise<Project> }) {
  const t = useT()
  const [format, kind] = useState("treatment"),
    [scope, range] = useState(
      marked.size ? "marked" : rows.length === project.scenes.length ? "all" : "matches",
    )
  const [omitted, include] = useState(false),
    [cast, people] = useState(true),
    [beats, events] = useState(false),
    [headings, slugs] = useState(true)
  const selected =
    scope === "marked" ? marked : scope === "matches" ? new Set(rows.map((r) => r.id)) : undefined
  const count = project.scenes.filter(
    (s) => (omitted || !s.omitted) && (!selected || selected.has(s.id)),
  ).length
  const scopes: Record<string, string> = { all: t("cbAll"), matches: t("cbFiltered") + " · " + rows.length }
  if (marked.size) scopes.marked = t("cbSelection") + " · " + marked.size
  const formats: Record<string, string> = {
    treatment: t("cbTreatment") + " · HTML",
    cards: t("cbPrintable") + " · HTML",
    csv: t("cbSheet") + " · CSV",
  }
  return (
    <Popup
      title={t("cbReport")}
      button={t("export") + " · " + count}
      disabled={!count}
      close={close}
      submit={async () => {
        const saved = await flush()
        const report = await call<{ content: string; count: number }>("cardReport", {
          id: saved.id,
          revision: saved.revision,
          order,
          sceneIds: selected ? [...selected] : undefined,
          format,
          cast,
          beats,
          headings,
          omitted,
        })
        if (report.count !== count) throw { code: "conflict" }
        if (
          await download(
            project.title + " - " + formats[format].split(" · ")[0],
            format === "csv" ? "csv" : "html",
            report.content,
          )
        )
          close()
      }}
    >
      <Picker label={t("export")} value={format} options={formats} change={kind} />
      <Picker label={t("cbScope")} value={scope} options={scopes} change={range} />
      <div className="cb-options">
        <SelectionMark caption label={t("cbHeadings")} checked={headings} set={slugs} />
        <SelectionMark caption label={t("cbCast")} checked={cast} set={people} />
        <SelectionMark caption label={t("cbBeats")} checked={beats} set={events} />
        <SelectionMark caption label={t("cbOmitted")} checked={omitted} set={include} />
      </div>
      <p>{t("cbPrivate")}</p>
    </Popup>
  )
}
