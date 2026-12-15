import { useState, type ReactNode } from "react"
import { Button } from "@heroui/react"
import { ArrowRight, Check, ChevronDown, Link2, Plus, X } from "lucide-react"
import type { Asset, WorldTemplate } from "./model"
import type { Key } from "./i18n"
import { useT } from "./i18n"
import { Field, Picker } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { CheckBox, FileInfo } from "./CastCopyFields"
import { normalized, selected, assetKey } from "./castCopyModel"
import { worldKindKeys, type Target } from "./worldModel"
import {
  compatible,
  fieldRows,
  fieldMap,
  template,
  properties,
  place,
  entry,
  related,
  setCover,
  sameFile,
  toggle,
  type Books,
  type Match,
  type Picks,
  type Template,
  type Entry,
  type Place,
  type Property,
  type Source,
} from "./worldCopyModel"

type Option = { id: string; name: string; detail?: string }
type Common = { books: Books; picks: Picks; invalid: Set<string> }

function Choose({
  options,
  select,
  label,
  disable,
}: {
  options: Option[]
  select: (id: string) => void
  label: string
  disable?: (id: string) => boolean
}) {
  const t = useT(),
    [open, show] = useState(false),
    [query, search] = useState("")
  const shown = options.filter((x) =>
    normalized(x.name + " " + x.id + " " + (x.detail ?? "")).includes(normalized(query)),
  )
  return (
    <div className="wlib-choose">
      <Button size="sm" variant="tertiary" aria-expanded={open} onPress={() => show(!open)}>
        {label}
        <ChevronDown />
      </Button>
      {open && (
        <div className="wlib-choice">
          <WorldSearch label={t("worldFindLink")} value={query} update={search} />
          {!shown.length && <p>{t("noResults")}</p>}
          <Windowed key={query} items={shown} size={8} label={label}>
            {(o) => (
              <Button
                variant="ghost"
                key={o.id}
                aria-label={o.name}
                isDisabled={disable?.(o.id)}
                onPress={() => {
                  show(false)
                  select(o.id)
                }}
              >
                <span>
                  <strong dir="auto">{o.name}</strong> {o.detail && <small>{o.detail}</small>}
                </span>
                <code>{disable?.(o.id) ? t("wlibTaken") : o.id}</code>
              </Button>
            )}
          </Windowed>
        </div>
      )}
    </div>
  )
}

export function Destination({
  m,
  options,
  matches,
  change,
  invalid,
  select,
  blocked,
}: {
  m: Match
  options: Option[]
  matches: Match[]
  invalid: boolean
  change: (name: string) => void
  select: (id: string) => void
  blocked?: boolean
}) {
  const t = useT()
  const b = options.find((x) => x.id === m.targetId)
  return (
    <div className="wlib-destination">
      {b ? (
        <div className="wlib-pair">
          <ArrowRight />
          <strong dir="auto">{b.name}</strong>
          <code>{b.id}</code>
          <Button size="sm" variant="ghost" onPress={() => select("")}>
            <Plus />
            {t("wlibCreate")}
          </Button>
        </div>
      ) : (
        <Field label={t("ccName")} value={m.name} change={change} />
      )}
      {!!options.length && (
        <Choose
          options={options}
          label={t("wlibExisting")}
          select={select}
          disable={(id) => matches.some((x) => x.targetId === id)}
        />
      )}
      {blocked && <small>{t("wlibType")}</small>}
      {invalid && <p role="alert">{t("ccDuplicate")}</p>}
      {(b || options.length > 0) && <small>{t("wlibClear")}</small>}
    </div>
  )
}
const kinds: Record<WorldTemplate["fields"][number]["kind"], Key> = {
  text: "text",
  number: "varNumber",
  paragraph: "wtParagraph",
  list: "varEnum",
  switch: "varSwitch",
}
export function Schema({
  books,
  m,
  change,
  picks,
  invalid,
}: Common & { m: Template; change: (next: Template) => void }) {
  const t = useT()
  const a = books.source.templates.get(m.id)!,
    b = books.local.templates.get(m.targetId)
  return (
    <>
      <Destination
        options={[...books.local.templates.values()]}
        matches={picks.templates}
        m={m}
        invalid={invalid.has("templates:" + m.id)}
        select={(id) => change(template(a, books.local.templates.get(id)))}
        change={(name) => change({ ...m, name })}
      />
      <h3>
        {t("wlibMap")} <small>{a.fields.length}</small>
      </h3>
      <p>{t(b ? "wlibShared" : "wlibSchema")}</p>
      {a.fields.map((f) => {
        const d = fieldMap(f, m, books.local)
        const options = b?.fields.filter(
          (x) => compatible(f, x) && !m.fields.some((y) => y.targetId === x.id && y.id !== f.id),
        )
        const old = books.previous?.templates.get(m.id)?.fields.find((x) => x.id === f.id)
        return (
          <div className="wlib-schema" key={f.id}>
            <div>
              <strong>{f.name}</strong>
              <small>{t(kinds[f.kind])}</small>
              {f.options && <p>{f.options.map((x) => x.name).join(" · ")}</p>}
              {old && JSON.stringify(f) !== JSON.stringify(old) && (
                <small>
                  {t("wlibPrevious")} · {old.name} · {t(kinds[old.kind])}{" "}
                  {old.options?.map((x) => x.name).join(" · ")}
                </small>
              )}
            </div>
            {b && options && (
              <div>
                <Picker
                  label={t("ccLocal") + " · " + f.name}
                  value={d?.id ?? ":"}
                  options={{ ":": t("wlibSkip"), ...Object.fromEntries(options.map((x) => [x.id, x.name])) }}
                  change={(id) => {
                    const fields = m.fields.filter((x) => x.id !== f.id)
                    if (id !== ":") fields.push({ id: f.id, targetId: id })
                    change({ ...m, fields })
                  }}
                />
                {d?.options && <p>{d.options.map((x) => x.name).join(" · ")}</p>}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

type Row = {
  id: string
  label: string
  from: string
  to: string
  before: string
  destination?: string
  available: boolean
  same?: boolean
  problem?: Key
  on: boolean
  change: (on: boolean) => void
}
function ValueGrid({ rows, previous, existing }: { rows: Row[]; previous: boolean; existing: boolean }) {
  const t = useT()
  const columns = [
    ...(previous ? ["before" as const] : []),
    "from" as const,
    ...(existing ? ["to" as const] : []),
  ]
  const labels = { before: "wlibPrevious", from: "ccSource", to: "ccLocal" } as const
  return (
    <div className="wlib-values" data-history={previous} data-existing={existing}>
      <div className="wlib-cols">
        <small>{t("wtFields")}</small>
        {columns.map((k) => (
          <small key={k}>{t(labels[k])}</small>
        ))}
      </div>
      {rows.map((r) => (
        <div key={r.id} className="wlib-value" data-on={r.on} data-changed={previous && r.before !== r.from}>
          <div>
            <CheckBox
              label={t("wlibUse") + " · " + r.label}
              checked={r.on}
              disabled={!r.available || r.same}
              change={r.change}
            >
              {r.label}
            </CheckBox>
            {r.destination && r.destination !== r.label && <small>→ {r.destination}</small>}
            {r.problem ? (
              <small className="wlib-warn">{t(r.problem)}</small>
            ) : r.same ? (
              <small>{t("ccSame")}</small>
            ) : existing && !r.on && r.to ? (
              <small>{t("wlibKeep")}</small>
            ) : null}
          </div>
          {columns.map((k) => (
            <div key={k} className={"wlib-" + k}>
              <small>{t(labels[k])}</small>
              <span dir="auto">{r[k] || "—"}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

function PrimaryFile({
  label,
  from,
  to,
  before,
  checked,
  select,
  children,
}: {
  label: string
  from?: Asset
  to?: Asset
  before?: Asset
  checked: boolean
  select: (v: boolean) => void
  children?: ReactNode
}) {
  const t = useT()
  if (!from && !before) return null
  return (
    <div className="wlib-primary-file">
      <CheckBox
        label={t("wlibUse") + " · " + label}
        checked={checked}
        change={select}
        disabled={!from || sameFile(from, to)}
      >
        {label}
      </CheckBox>
      {before && !sameFile(before, from) && (
        <div>
          <small>{t("wlibPrevious")}</small>
          <FileInfo asset={before} />
        </div>
      )}
      {from && (
        <div>
          <small>{t("ccSource")}</small>
          <FileInfo asset={from} />
        </div>
      )}
      {to && (
        <div>
          <small>{t(sameFile(from, to) ? "ccSame" : "ccLocal")}</small>
          <FileInfo asset={to} />
        </div>
      )}
      {children}
    </div>
  )
}
function Attachments({
  books,
  source,
  local = [],
  ids,
  change,
  cover,
}: {
  books: Books
  source?: string[]
  local?: string[]
  ids: string[]
  change: (ids: string[]) => void
  cover?: string
}) {
  const t = useT()
  const files = new Set(local.map((id) => assetKey(books.local.assets.get(id)!)))
  if (!source?.length) return null
  return (
    <>
      <h3>{t("assets")}</h3>
      <p>{t("ccMedia")}</p>
      <Windowed items={source} label={t("assets")} size={12}>
        {(id) => {
          const asset = books.source.assets.get(id)!,
            same = files.has(assetKey(asset))
          return (
            <div key={id} className="wlib-attachment">
              <CheckBox
                label={t("cbInclude") + " · " + asset.name}
                checked={id === cover || ids.includes(id)}
                disabled={same || id === cover}
                change={(v) => change(selected(ids, id, v))}
              />
              <FileInfo asset={asset} />
              {same && <small>{t("ccSame")}</small>}
            </div>
          )
        }}
      </Windowed>
    </>
  )
}
export function LocationFields({
  books,
  picks,
  m,
  invalid,
  pins,
  marks,
  change,
}: Common & { m: Place; change: (next: Place) => void; pins: number; marks: number }) {
  const t = useT()
  const a = books.source.locations.get(m.id)!,
    b = books.local.locations.get(m.targetId),
    old = books.previous?.locations.get(m.id)
  return (
    <>
      <Destination
        options={[...books.local.locations.values()]}
        m={m}
        matches={picks.locations}
        invalid={invalid.has("locations:" + m.id)}
        select={(id) => change(place(a, id))}
        change={(name) => change({ ...m, name })}
      />
      <ValueGrid
        existing={!!b}
        previous={!!books.previous}
        rows={[
          {
            id: "description",
            label: t("description"),
            from: a.description,
            before: old?.description ?? "",
            to: b?.description ?? "",
            available: !!a.description.trim(),
            same: !!a.description && a.description === b?.description,
            on: m.description,
            change: (description) => change({ ...m, description }),
          },
        ]}
      />
      <PrimaryFile
        label={t("wlibMapFile")}
        from={books.source.assets.get(a.mapId ?? "")}
        to={books.local.assets.get(b?.mapId ?? "")}
        before={books.previous?.assets.get(old?.mapId ?? "")}
        checked={m.map}
        select={(map) => change({ ...m, map })}
      >
        {pins > 0 && (
          <p className="wlib-warn">
            {t("wlibPins")} ({pins})
          </p>
        )}
        {marks > 0 && (
          <p className="wlib-warn">
            {t("atMarks")} · {marks} · {t("atImageHint")}
          </p>
        )}
        {a.mapId && <p>{t("ccMedia")}</p>}
      </PrimaryFile>
      <Attachments
        books={books}
        source={a.assetIds}
        local={b?.assetIds}
        ids={m.assetIds}
        change={(assetIds) => change({ ...m, assetIds })}
      />
    </>
  )
}
export function EntryFields({
  books,
  picks,
  m,
  invalid,
  change,
  edit,
}: Common & { m: Entry; change: (next: Entry) => void; edit: (id: string) => void }) {
  const t = useT()
  const a = books.source.entries.get(m.id)!,
    b = books.local.entries.get(m.targetId),
    old = books.previous?.entries.get(m.id)
  const schema = picks.templates.find((x) => x.id === a.templateId)!
  const fields: Row[] = fieldRows(books, a, schema, b, t).map((f) => ({
    ...f,
    id: "field:" + f.id,
    on: m.fields.includes(f.id),
    change: (v) => change({ ...m, fields: selected(m.fields, f.id, v) }),
  }))
  const rows: Row[] = (["description", "aliases", "tags"] as const).map((k) => ({
    id: k,
    label: t(properties[k]),
    from: a[k],
    to: b?.[k] ?? "",
    before: old?.[k] ?? "",
    available: !!a[k].trim(),
    same: !!a[k] && a[k] === b?.[k],
    on: m.properties.includes(k),
    change: (v) => change({ ...m, properties: selected<Property>(m.properties, k, v) }),
  }))
  const options = [...books.local.entries.values()].filter((x) => x.templateId === schema.targetId)
  return (
    <>
      <div className="wlib-template">
        <strong>{books.source.templates.get(a.templateId)!.name}</strong>
        <ArrowRight />
        <span>{schema.name || books.local.templates.get(schema.targetId)?.name}</span>
        {invalid.has("templates:" + schema.id) && <small className="wlib-warn">{t("ccDuplicate")}</small>}
        <Button variant="ghost" size="sm" onPress={() => edit(schema.id)}>
          {t("wlibMap")}
        </Button>
      </div>
      <Destination
        options={options}
        blocked={!schema.targetId && books.local.templates.size > 0}
        m={m}
        matches={picks.entries}
        invalid={invalid.has("entries:" + m.id)}
        select={(id) => change(entry(a, schema, books, id))}
        change={(name) => change({ ...m, name })}
      />
      <div className="cc-toolbar wlib-actions">
        <p>{t("ccPick")}</p>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            const blank = entry(a, schema, books, m.targetId, true)
            change({
              ...m,
              fields: [...new Set([...m.fields, ...blank.fields])],
              properties: [...new Set([...m.properties, ...blank.properties])],
            })
          }}
        >
          {t("ccBlank")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => change({ ...m, fields: [], properties: m.properties.filter((k) => k === "cover") })}
        >
          {t("ccClear")}
        </Button>
      </div>
      <ValueGrid previous={!!books.previous} existing={!!b} rows={[...rows, ...fields]} />
      <PrimaryFile
        label={t("wlibCover")}
        from={books.source.assets.get(a.cover ?? "")}
        to={books.local.assets.get(b?.cover ?? "")}
        before={books.previous?.assets.get(old?.cover ?? "")}
        checked={m.properties.includes("cover")}
        select={(v) => change(setCover(m, a.cover!, v))}
      />
      <Attachments
        books={books}
        source={a.assetIds}
        local={b?.assetIds}
        ids={m.assetIds}
        cover={m.properties.includes("cover") ? a.cover : undefined}
        change={(assetIds) => change({ ...m, assetIds })}
      />
    </>
  )
}

export function Links({
  books,
  picks,
  m,
  source,
  targets,
  change,
  include,
}: Common & {
  m: Entry
  source: Source
  targets: Map<string, Target>
  change: (x: Entry) => void
  include: (p: Picks) => void
}) {
  const t = useT(),
    a = books.source.entries.get(m.id)!,
    b = books.local.entries.get(m.targetId)
  if (!a.links.length) return null
  const assigned = new Set(b?.links.map((e) => e.kind + ":" + e.target))
  if (b) assigned.add("entry:" + b.id)
  for (const x of m.links) {
    const edge = a.links[x.index]
    const target = x.targetId || related(picks, edge.kind, edge.target)?.targetId
    if (target) assigned.add(edge.kind + ":" + target)
  }
  return (
    <>
      <h3>
        <Link2 />
        {t("worldLinks")}{" "}
        <small>
          {m.links.length} / {a.links.length}
        </small>
      </h3>
      <p>{t("wlibLinks")}</p>
      <Windowed items={a.links} label={t("worldLinks")} size={8}>
        {(edge, i) => {
          const section =
            edge.kind === "entry" ? "entries" : edge.kind === "location" ? "locations" : undefined
          const other = related(picks, edge.kind, edge.target)
          const title = section
            ? books.source[section].get(edge.target)?.name
            : source.targets.find((o) => o.kind === edge.kind && o.target === edge.target)?.name
          const match = m.links.find((l) => l.index === i)
          const set = (id?: string) => {
            const links = m.links.filter((l) => l.index !== i)
            if (id !== undefined) links.push({ index: i, targetId: id })
            change({ ...m, links })
          }
          const taken = (id: string) => assigned.has(edge.kind + ":" + id)
          const same = !match && other?.targetId && taken(other.targetId)
          return (
            <div key={i} className="wlib-link">
              <div>
                <small>
                  {t(worldKindKeys[edge.kind])} · {edge.label}
                </small>
                <strong dir="auto">{title}</strong>
              </div>
              <ArrowRight />
              <div>
                {other ? (
                  <CheckBox
                    label={t("wlibLinkTo") + " · " + title}
                    checked={!!match}
                    disabled={!!same}
                    change={(on) => set(on ? "" : undefined)}
                  >
                    {other.name || targets.get(edge.kind + ":" + other.targetId)?.name}
                    {same ? " · " + t("ccSame") : ""}
                  </CheckBox>
                ) : match ? (
                  <Button variant="tertiary" size="sm" onPress={() => set()}>
                    <Check />
                    {targets.get(edge.kind + ":" + match.targetId)?.name}
                    <X />
                  </Button>
                ) : (
                  <>
                    {section && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => include(toggle(books, picks, section, [edge.target], true))}
                      >
                        <Plus />
                        {t("wlibRelated")}
                      </Button>
                    )}
                    <Choose
                      label={t("wlibLinkTo")}
                      options={[...targets.values()]
                        .filter((x) => x.kind === edge.kind)
                        .map((x) => ({ ...x, id: x.target }))}
                      disable={taken}
                      select={set}
                    />
                  </>
                )}
              </div>
            </div>
          )
        }}
      </Windowed>
    </>
  )
}
