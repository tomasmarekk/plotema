import { useContext, useMemo, useState } from "react"
import { Button } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  Boxes,
  Check,
  ChevronRight,
  CircleAlert,
  History,
  Layers,
  MapPin,
  Plus,
} from "lucide-react"
import { Messages, useT } from "./i18n"
import { Picker } from "./ui"
import { WorldSearch } from "./WorldLinks"
import { worldKindKeys, worldTargets, worldValue } from "./worldModel"
import { Windowed } from "./Windowed"
import { CheckBox } from "./CastCopyFields"
import { normalized } from "./castCopyModel"
import { EntryFields, Links, LocationFields, Schema } from "./WorldCopyFields"
import {
  book,
  properties,
  replace,
  required,
  reconcile,
  remap,
  sections,
  sourceChanged,
  toggle,
  fileLabel,
  fieldMap,
  type Books,
  type Entry,
  type Picks,
  type Receipt,
  type Section,
  type Source,
} from "./worldCopyModel"
import type { Project } from "./model"

type Props = {
  books: Books
  source: Source
  project: Project & { mapUsage?: { pins: Record<string, number>; marks: Record<string, number> } }
  lost: number
  picks: Picks
  invalid: Set<string>
  change: (p: Picks) => void
}
const keys = Object.keys(sections) as Section[]
const icons = { entries: Boxes, locations: MapPin, templates: Layers }

export function WorldTransfer({ books, source, project, lost, picks, invalid, change }: Props) {
  const messages = useContext(Messages)
  const t = useMemo(() => (k: keyof typeof messages.ui) => messages.ui[k], [messages])
  const [category, choose] = useState(":")
  const [problems, check] = useState(false)
  const [section, tab] = useState<Section>(
    () => keys.find((k) => !!picks[k].length) ?? keys.find((k) => books.source[k].size > 0) ?? "entries",
  )
  const [query, search] = useState(""),
    [only, filter] = useState(false),
    [changed, diff] = useState(false)
  const [current, focus] = useState(picks[section][0]?.id ?? ""),
    [panel, setPanel] = useState("list")
  const targets = useMemo(() => worldTargets(project), [project])
  const changedSchemas = useMemo(
    () =>
      new Set(
        [...books.source.templates.keys()].filter(
          (id) => books.previous && sourceChanged(books.source, books.previous, "templates", id),
        ),
      ),
    [books],
  )
  const records = useMemo(
    () =>
      [...books.source[section].values()].map((a) => {
        const schema = "templateId" in a ? books.source.templates.get(a.templateId) : undefined
        const subtitle = schema?.name ?? ("fields" in a ? t("wtFields") + " · " + a.fields.length : "")
        const text = [
          a.name,
          a.id,
          subtitle,
          "fields" in a ? a.fields.map((f) => f.name).join(" ") : a.description,
          "templateId" in a
            ? [a.aliases, a.tags, ...schema!.fields.map((f) => worldValue(a, f, t))].join(" ")
            : "",
        ]
        return {
          id: a.id,
          name: a.name,
          subtitle,
          schema: schema?.id,
          color: schema?.color ?? ("color" in a ? a.color : undefined),
          search: normalized(text.join(" ")),
          changed:
            books.previous && sourceChanged(books.source, books.previous, section, a.id, changedSchemas),
        }
      }),
    [section, books, t, changedSchemas],
  )
  const chosen = new Set(picks[section].map((x) => x.id))
  const term = normalized(query)
  const conflicts = records.filter((x) => invalid.has(section + ":" + x.id)).length
  const matches = records.filter(
    (x) =>
      (!only || chosen.has(x.id)) &&
      (!problems || invalid.has(section + ":" + x.id)) &&
      (category === ":" || x.schema === category) &&
      (!changed || x.changed) &&
      x.search.includes(term),
  )
  const item = matches.find((x) => x.id === current) ?? matches[0]
  const type = item && picks.templates.find((x) => x.id === item.id)
  const entry = item && picks.entries.find((x) => x.id === item.id)
  const location = item && picks.locations.find((x) => x.id === item.id)
  const common = { books, picks, invalid }
  const Icon = icons[section]
  const all = matches.length > 0 && matches.every((x) => chosen.has(x.id))
  const bulkOver =
    chosen.size + matches.filter((x) => !chosen.has(x.id)).length > (section === "templates" ? 256 : 500)
  const disabled = (id: string) => section === "templates" && required(books.source, picks, id)
  const setTab = (next: Section, id = "") => {
    tab(next)
    search("")
    choose(":")
    check(false)
    filter(false)
    diff(false)
    focus(id)
    setPanel(id ? "detail" : "list")
  }
  function select(id: string) {
    focus(id)
    setPanel("detail")
  }
  function mark(id: string, on: boolean) {
    change(toggle(books, picks, section, [id], on))
    if (on) select(id)
    else setPanel("list")
  }
  function resolve(next: Picks) {
    // Keep the record being renamed mounted while the name is being edited.
    if (problems) {
      focus(item.id)
      check(false)
    }
    change(next)
  }
  function update(x: Entry) {
    resolve(reconcile(books.source, picks, { ...picks, entries: replace(picks.entries, x) }))
  }
  if (keys.every((k) => !books.source[k].size)) return <p className="wlib-empty">{t("wlibNone")}</p>
  return (
    <div className="cc-split" data-panel={panel}>
      <aside>
        <div className="cc-roster-top">
          <div className="wlib-tabs">
            {keys.map((k) => {
              const TabIcon = icons[k]
              return (
                <Button
                  key={k}
                  variant="ghost"
                  size="sm"
                  aria-pressed={section === k}
                  aria-label={t(sections[k])}
                  onPress={() => setTab(k)}
                >
                  <span>
                    <TabIcon />
                    {books.source[k].size}
                  </span>
                  {t(sections[k])}
                  {picks[k].some((x) => invalid.has(k + ":" + x.id)) && <CircleAlert className="wlib-warn" />}
                </Button>
              )
            })}
          </div>
          {section === "entries" && books.source.templates.size > 1 && (
            <div className="wlib-categories">
              <Picker
                label={t("worldTemplate")}
                value={category}
                options={{
                  ":": t("worldAll"),
                  ...Object.fromEntries(source.world.templates.map((s) => [s.id, s.name])),
                }}
                change={choose}
              />
            </div>
          )}
          <WorldSearch
            label={t(section === "entries" ? "worldSearch" : "worldFindLink")}
            value={query}
            update={search}
          />
          <div className="cc-toolbar">
            <Button
              variant="ghost"
              size="sm"
              isDisabled={(!all && bulkOver) || !matches.length || matches.every((x) => disabled(x.id))}
              onPress={() =>
                change(
                  toggle(
                    books,
                    picks,
                    section,
                    matches.filter((x) => !disabled(x.id)).map((x) => x.id),
                    !all,
                  ),
                )
              }
            >
              {t(all ? "findExclude" : "ccAdd")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={only}
              aria-label={t("wlibOnly")}
              onPress={() => filter(!only)}
            >
              <Check />
              {t("takeSelected")} · {chosen.size}
            </Button>
          </div>
          {bulkOver && !all && <p>{t("wlibLimit")}</p>}
          {(problems || conflicts > 0) && (
            <div className="cc-toolbar">
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={problems}
                onPress={() => {
                  check(!problems)
                  choose(":")
                  search("")
                  filter(false)
                  diff(false)
                }}
              >
                <CircleAlert />
                {t("ccCheckNames")} · {conflicts}
              </Button>
            </div>
          )}
          {books.previous && (
            <div className="cc-toolbar">
              <Button size="sm" variant="ghost" aria-pressed={changed} onPress={() => diff(!changed)}>
                <History />
                {t("wlibChanged")} · {records.filter((x) => x.changed).length}
              </Button>
            </div>
          )}
          {lost > 0 && (
            <p className="wlib-warn">
              {t("wlibLost")} · {lost}
            </p>
          )}
        </div>
        <div className="cc-list" key={JSON.stringify([section, only, query, changed, problems, category])}>
          {!matches.length && <p>{t("noResults")}</p>}
          <Windowed
            items={matches}
            size={25}
            cursor={{ index: matches.indexOf(item), select: (x) => focus(x.id) }}
            label={t(sections[section])}
          >
            {(x) => {
              const bad = invalid.has(section + ":" + x.id),
                active = chosen.has(x.id)
              return (
                <div key={x.id} className="cc-row" data-invalid={bad} data-active={x.id === item?.id}>
                  <CheckBox
                    label={t("cbInclude") + " · " + x.name}
                    checked={active}
                    disabled={disabled(x.id)}
                    change={(v) => mark(x.id, v)}
                  />
                  <Button size="sm" variant="ghost" aria-label={x.name} onPress={() => select(x.id)}>
                    <span className="wlib-item">
                      <strong dir="auto">{x.name}</strong>
                      {!!x.subtitle && (
                        <small>
                          {x.color && <i style={{ background: x.color }} />}
                          {x.subtitle}
                        </small>
                      )}
                    </span>
                    {bad ? <CircleAlert /> : x.changed ? <History /> : <ChevronRight />}
                  </Button>
                </div>
              )
            }}
          </Windowed>
        </div>
      </aside>
      <section className="cc-inspector wlib-detail" key={section + ":" + item?.id}>
        <Button size="sm" variant="ghost" className="cc-return" onPress={() => setPanel("list")}>
          <ArrowLeft />
          {t("wlibBack")}
        </Button>
        {item ? (
          <>
            <div className="wlib-head">
              <Icon />
              <strong dir="auto">{item.name}</strong>
              {disabled(item.id) ? (
                <small>{t("wlibRequired")}</small>
              ) : (
                <Button
                  variant={chosen.has(item.id) ? "tertiary" : "primary"}
                  size="sm"
                  onPress={() => mark(item.id, !chosen.has(item.id))}
                >
                  {chosen.has(item.id) ? (
                    <>
                      <Check />
                      {t("takeSelected")}
                    </>
                  ) : (
                    <>
                      <Plus />
                      {t("cbInclude")}
                    </>
                  )}
                </Button>
              )}
            </div>
            {section === "templates" && type ? (
              <Schema {...common} m={type} change={(m) => resolve(remap(books, picks, m))} />
            ) : section === "entries" && entry ? (
              <>
                <EntryFields {...common} m={entry} change={update} edit={(id) => setTab("templates", id)} />
                <Links
                  {...common}
                  m={entry}
                  change={update}
                  targets={targets}
                  source={source}
                  include={change}
                />
              </>
            ) : section === "locations" && location ? (
              <LocationFields
                {...common}
                m={location}
                pins={
                  project.mapUsage?.pins[location.targetId] ?? project.scenes.filter(
                    (s) => location.targetId && s.locationId === location.targetId && !s.floorId && s.pin,
                  ).length
                }
                marks={
                  project.mapUsage?.marks[location.targetId] ?? project.mapMarks?.filter((m) => m.locationId === location.targetId && !m.floorId).length ??
                  0
                }
                change={(m) =>
                  resolve(
                    reconcile(books.source, picks, { ...picks, locations: replace(picks.locations, m) }),
                  )
                }
              />
            ) : (
              <div className="wlib-summary">
                {section === "templates" ? (
                  books.source.templates.get(item.id)?.fields.map((f) => (
                    <div key={f.id}>
                      {f.name} <small>{f.options?.map((o) => o.name).join(" · ")}</small>
                    </div>
                  ))
                ) : (
                  <p dir="auto">{books.source[section].get(item.id)?.description}</p>
                )}
                {section === "entries" && (
                  <>
                    {books.source.templates
                      .get(books.source.entries.get(item.id)!.templateId)
                      ?.fields.map((f) => (
                        <div key={f.id}>
                          <strong>{f.name}</strong>
                          <span dir="auto">
                            {worldValue(books.source.entries.get(item.id)!, f, t) || "—"}
                          </span>
                        </div>
                      ))}
                  </>
                )}
              </div>
            )}
          </>
        ) : (
          <p>{t("noResults")}</p>
        )}
      </section>
    </div>
  )
}

function Difference({ label, from, to }: { label: string; from?: string; to: string }) {
  return (
    <div className="wlib-difference">
      <small>{label}</small>
      {from !== undefined && (
        <>
          <span dir="auto">{from || "—"}</span>
          <ArrowRight />
        </>
      )}
      <strong dir="auto">{to}</strong>
    </div>
  )
}

export function WorldReview({ books, picks, preview }: { books: Books; picks: Picks; preview: Receipt }) {
  const t = useT(),
    after = book(preview.project),
    targets = worldTargets(preview.project)
  const heading = (name: string, local: string | undefined, detail: string) => (
    <h3>
      <span>{t(local ? "wlibUpdated" : "wlibAdded")}</span>
      {name}
      {local && local !== name && (
        <>
          <ArrowRight />
          {local}
        </>
      )}
      <small>{detail}</small>
    </h3>
  )
  const files = (ids: string[]) =>
    ids.map((id) => <Difference key={id} label={t("assets")} to={fileLabel(books.source.assets.get(id))} />)
  return (
    <section className="wlib-review">
      <p>
        {t("wlibReview")} {t("ccAccess")}
      </p>
      <Windowed label={t("worldTemplates")} size={10} items={picks.templates}>
        {(m, i) => {
          const a = books.source.templates.get(m.id)!,
            b = after.templates.get(preview.templateIds[i])!
          return (
            <article key={m.id}>
              <h3>
                <Layers />
                <span>{t(m.targetId ? "wlibMap" : "wlibAdded")}</span>
                {a.name}
                {a.name !== b.name && (
                  <>
                    <ArrowRight />
                    {b.name}
                  </>
                )}
                <small>{t("worldTemplate")}</small>
              </h3>
              <div className="wlib-schema-list">
                {a.fields.map((f) => {
                  const d = fieldMap(f, m, books.local)
                  if (!d) return null
                  return (
                    <span key={f.id}>
                      {f.name}
                      {f.name !== d.name && " → " + d.name}
                    </span>
                  )
                })}
              </div>
            </article>
          )
        }}
      </Windowed>
      <Windowed label={t("worldEntries")} size={10} items={picks.entries}>
        {(x, i) => {
          const a = books.source.entries.get(x.id)!,
            b = books.local.entries.get(x.targetId),
            next = after.entries.get(preview.entryIds[i])!
          const m = picks.templates.find((m) => m.id === a.templateId)!,
            schema = after.templates.get(next.templateId)!
          const links = next.links.slice(b?.links.length ?? 0)
          return (
            <article key={x.id}>
              {heading(a.name, b?.name, schema.name + " · " + t(next.status))}
              {!b && a.name !== next.name && <Difference label={t("ccName")} to={next.name} />}
              {x.properties.map((k) => (
                <Difference
                  key={k}
                  label={t(properties[k])}
                  from={k === "cover" ? b && fileLabel(books.local.assets.get(b.cover ?? "")) : b?.[k]}
                  to={k === "cover" ? fileLabel(after.assets.get(next.cover ?? "")) : next[k]}
                />
              ))}
              {books.source.templates.get(m.id)!.fields.map((f, n) => {
                if (!x.fields.includes(f.id)) return null
                const d = m.targetId ? fieldMap(f, m, books.local)! : schema.fields[n]
                return (
                  <Difference
                    key={"field:" + f.id}
                    label={d.name}
                    from={b && worldValue(b, d, t)}
                    to={worldValue(next, d, t)}
                  />
                )
              })}
              {files(x.assetIds)}
              {links.map((l) => (
                <Difference
                  key={l.kind + ":" + l.target}
                  label={l.label || t("worldLink")}
                  to={t(worldKindKeys[l.kind]) + " · " + targets.get(l.kind + ":" + l.target)?.name}
                />
              ))}
              {b && !x.assetIds.length && !x.fields.length && !x.properties.length && !x.links.length && (
                <p>{t("ccUnchanged")}</p>
              )}
            </article>
          )
        }}
      </Windowed>
      <Windowed label={t("locations")} size={10} items={picks.locations}>
        {(x, i) => {
          const a = books.source.locations.get(x.id)!,
            b = books.local.locations.get(x.targetId),
            next = after.locations.get(preview.locationIds[i])!
          return (
            <article key={x.id}>
              {heading(a.name, b?.name, t("location"))}
              {!b && a.name !== next.name && <Difference label={t("ccName")} to={next.name} />}
              {x.description && (
                <Difference label={t("description")} from={b?.description} to={next.description} />
              )}
              {x.map && (
                <Difference
                  label={t("wlibMapFile")}
                  from={b && fileLabel(books.local.assets.get(b.mapId ?? ""))}
                  to={fileLabel(after.assets.get(next.mapId ?? ""))}
                />
              )}
              {files(x.assetIds)}
              {b && !x.assetIds.length && !x.description && !x.map && <p>{t("ccUnchanged")}</p>}
            </article>
          )
        }}
      </Windowed>
    </section>
  )
}
