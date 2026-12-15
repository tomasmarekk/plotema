import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  FileText,
  ListFilter,
  ListChecks,
  Network,
} from "lucide-react"
import { useT } from "./i18n"
import { fold } from "./navigation"
import { castIndex, matchesCast } from "./castMergeModel"
import { toneKeys } from "./relationshipModel"
import type { Character, Relationship, Summary } from "./model"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"
import { CheckBox, Configure, Fields, Person } from "./CastCopyFields"
import {
  catalog,
  copyLimit,
  batchFields,
  batchUpdate,
  copyLabels,
  hasChanges,
  newChoice,
  selected,
  type Catalog,
  type Choices,
  type CopyChoice,
  type CopyResult,
  type eligibleLinks,
} from "./castCopyModel"

export function Projects({
  items,
  pick,
  title,
}: {
  items: Summary[]
  pick: (p: Summary) => void
  title?: string
}) {
  const t = useT(),
    [query, search] = useState("")
  const shown = items.filter((p) => fold(p.title + " " + p.id).includes(fold(query)))
  return (
    <section className="cc-projects">
      <h3>{title ?? t("ccChoose")}</h3>
      <p>{t(items.length ? "ccHint" : "ccNone")}</p>
      {!!items.length && <WorldSearch label={t("ccSearch")} value={query} update={search} />}
      {!shown.length && !!items.length && <p>{t("noResults")}</p>}
      <Windowed key={query} label={t("ccSource")} items={shown} size={15}>
        {(p) => (
          <Button variant="ghost" key={p.id} aria-label={p.title} onPress={() => pick(p)}>
            <FileText />
            <span>
              <strong dir="auto">{p.title}</strong>
              <code dir="ltr">{p.id}</code>
            </span>
            <small>
              {t("revision")} {p.revision}
            </small>
            <ChevronRight />
          </Button>
        )}
      </Windowed>
    </section>
  )
}

type Books = { local: Catalog; source: Catalog }
type RosterProps = Books & {
  people: Character[]
  choices: Choices
  duplicate: Set<string>
  invalid: Set<string>
  change: (next: Choices) => void
  links: ReturnType<typeof eligibleLinks>
  chosen: string[]
  mark: (ids: string[]) => void
}

function Edge({ link, book }: { link: Relationship; book: Catalog }) {
  const t = useT()
  return (
    <span className="cc-edge">
      <strong>
        <bdi>{book.people.get(link.from)?.name}</bdi> <ArrowRight />{" "}
        <bdi>{book.people.get(link.to)?.name}</bdi>
      </strong>
      <span>
        <bdi>{link.label}</bdi>
        {link.tone && " · " + t(toneKeys[link.tone])}
      </span>
      {link.description && <small dir="auto">{link.description}</small>}
    </span>
  )
}
function Relations({ source, links, choices, chosen, mark }: RosterProps) {
  const t = useT(),
    [query, search] = useState("")
  const shown = links.filter(({ link: r }) =>
    fold(
      [r.label, r.description, source.people.get(r.from)?.name, source.people.get(r.to)?.name].join(" "),
    ).includes(fold(query)),
  )
  return (
    <section className="cc-relations">
      <h3>
        <Network />
        {t("castRelationships")} · {chosen.length} / {links.length}
      </h3>
      <p>{t(choices.size < 2 ? "ccLinks" : links.length ? "ccTurns" : "ccNoLinks")}</p>
      {links.length > 8 && <WorldSearch label={t("relSearch")} value={query} update={search} />}
      {!!links.length && !shown.length && <p>{t("noResults")}</p>}
      <Windowed key={query} items={shown} size={20} label={t("castRelationships")}>
        {({ link, disabled }) => (
          <div key={link.id} className="cc-relationship">
            <CheckBox
              label={link.label + " · " + link.id}
              checked={chosen.includes(link.id)}
              change={(v) => mark(selected(chosen, link.id, v))}
              disabled={disabled || (!chosen.includes(link.id) && chosen.length >= copyLimit)}
            >
              <Edge link={link} book={source} />
            </CheckBox>
            {disabled && <small>{t("ccSame")}</small>}
          </div>
        )}
      </Windowed>
    </section>
  )
}

function Bulk({ choices, source, local, change }: RosterProps) {
  const t = useT()
  const groups = batchFields(choices, source, local)
  return (
    <section className="cc-bulk">
      <h3>
        <ListChecks />
        {t("ccBatch")} · {choices.size}
      </h3>
      <p>{t("ccBulkHelp")}</p>
      <p>{t("ccBulkIndividual")}</p>
      {groups.some((g) => g.field === "portrait") && <p className="cc-note">{t("ccMedia")}</p>}
      {groups.length ? (
        <div className="cc-bulk-head">
          <strong>{t("ccFields")}</strong>
          <span>{t("ccBulkMixed")}</span>
        </div>
      ) : (
        <p>{t("noResults")}</p>
      )}
      {groups.map((g) => (
        <div key={g.field} className="cc-bulk-row">
          <CheckBox
            label={t(copyLabels[g.field])}
            checked={g.count === g.items.length}
            mixed={!!g.count && g.count < g.items.length}
            change={(on) => change(batchUpdate(choices, g, on))}
          >
            {t(copyLabels[g.field])}
          </CheckBox>
          <span>
            {g.count} / {g.items.length}
          </span>
        </div>
      ))}
    </section>
  )
}

export function Roster(props: RosterProps) {
  const { source, local, choices, change, duplicate, invalid, people, links, chosen } = props
  const t = useT()
  const [query, search] = useState(""),
    [only, filter] = useState(false)
  const [active, focus] = useState(
    () => invalid.values().next().value ?? choices.keys().next().value ?? people[0]?.id,
  )
  const [section, show] = useState<"list" | "detail" | "links" | "bulk">("list")
  const [issuesOnly, issues] = useState(false)
  const panel = useRef<HTMLElement>(null),
    roster = useRef<HTMLElement>(null)
  const item = choices.get(active),
    person = source.people.get(active)
  const index = useMemo(() => castIndex(people), [people])
  const matches = useMemo(() => index.rows.filter((r) => matchesCast(r.search, query)), [index, query])
  const checking = issuesOnly && invalid.size > 0
  const rows = checking
    ? index.rows.filter((r) => invalid.has(r.person.id))
    : only
      ? matches.filter((r) => choices.has(r.person.id))
      : matches
  const additions = matches.filter((r) => !choices.has(r.person.id))
  const limit = choices.size + additions.length > copyLimit
  function save(c: CopyChoice) {
    change(new Map(choices).set(c.sourceId, c))
  }
  function inspect(c: Character) {
    focus(c.id)
    show("detail")
  }
  function toggle(c: Character, on: boolean) {
    if (on) {
      save(newChoice(c))
      inspect(c)
    } else {
      const next = new Map(choices)
      next.delete(c.id)
      change(next)
    }
  }
  useLayoutEffect(() => {
    if (section === "list") return
    const node = panel.current
    if (!node) return
    node.scrollTop = 0
    if (section === "links" || section === "bulk" || !roster.current?.offsetWidth)
      node.focus({ preventScroll: true })
  }, [active, section])
  function back() {
    show("list")
    requestAnimationFrame(() => {
      const node = roster.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')
      if (node) node.focus()
      else roster.current?.focus()
    })
  }
  return (
    <div className="cc-split" data-panel={section}>
      <aside ref={roster} tabIndex={-1}>
        <div className="cc-roster-top">
          <WorldSearch
            label={t("cmSearch")}
            value={query}
            update={(q) => {
              issues(false)
              search(q)
            }}
          />
          <div className="cc-toolbar">
            <Button
              size="sm"
              variant={only ? "secondary" : "ghost"}
              onPress={() => {
                issues(false)
                filter(!only)
              }}
              aria-pressed={only}
            >
              <ListFilter />
              {t("cnSelected")} · {choices.size}
            </Button>
            {!!invalid.size && (
              <Button
                size="sm"
                variant={checking ? "secondary" : "ghost"}
                onPress={() => {
                  issues(!checking)
                  search("")
                  filter(false)
                }}
                aria-pressed={checking}
              >
                <CircleAlert />
                {t("ccCheckNames")} · {invalid.size}
              </Button>
            )}
            {!only && !checking && (
              <Button
                size="sm"
                variant="ghost"
                isDisabled={limit || !additions.length}
                onPress={() => {
                  const next = new Map(choices)
                  for (const r of additions) next.set(r.person.id, newChoice(r.person))
                  change(next)
                }}
              >
                {t("ccAdd")}
              </Button>
            )}
          </div>
          {limit && !only && <small>{t("ccLimit")}</small>}
        </div>
        <div className="cc-list" key={JSON.stringify([only, query, checking])}>
          <Windowed
            label={t("characters")}
            items={rows}
            initialIndex={rows.findIndex((r) => r.person.id === active)}
            size={20}
          >
            {({ person: c }) => {
              const name = c.name + " · " + c.id
              return (
                <div
                  key={c.id}
                  data-active={section !== "links" && section !== "bulk" && active === c.id}
                  className="cc-row"
                  data-invalid={invalid.has(c.id)}
                >
                  <CheckBox
                    label={name}
                    checked={choices.has(c.id)}
                    disabled={!choices.has(c.id) && choices.size === copyLimit}
                    change={(v) => toggle(c, v)}
                  />
                  <Button
                    variant="ghost"
                    aria-label={name}
                    aria-current={active === c.id || undefined}
                    onPress={() => inspect(c)}
                  >
                    <Person person={c} book={source} compact />
                    {invalid.has(c.id) ? (
                      <CircleAlert aria-label={t("ccBad")} />
                    ) : choices.get(c.id)?.targetId ? (
                      <ArrowRight aria-label={t("ccUpdate")} />
                    ) : (
                      <ChevronRight />
                    )}
                  </Button>
                </div>
              )
            }}
          </Windowed>
          {!rows.length && <p>{t(people.length ? "noResults" : "noCast")}</p>}
        </div>
        {(choices.size > 1 || section === "bulk") && (
          <Button
            className="cc-links-button"
            variant={section === "bulk" ? "secondary" : "ghost"}
            aria-label={t("ccBatch")}
            aria-pressed={section === "bulk"}
            onPress={() => show(section === "bulk" ? "list" : "bulk")}
          >
            <ListChecks />
            {t("ccBatch")}
            <span className="spacer" />
            {choices.size}
            <ChevronRight />
          </Button>
        )}
        <Button
          className="cc-links-button"
          variant={section === "links" ? "secondary" : "ghost"}
          aria-label={t("castRelationships")}
          aria-pressed={section === "links"}
          onPress={() => show(section === "links" ? "list" : "links")}
        >
          <Network />
          {t("castRelationships")}
          <span className="spacer" />
          {chosen.length} / {links.length}
          <ChevronRight />
        </Button>
      </aside>
      <section className="cc-inspector" tabIndex={-1} ref={panel}>
        <Button variant="ghost" size="sm" className="cc-return" onPress={back}>
          <ArrowLeft />
          {t("ccReturn")}
        </Button>
        {section === "bulk" ? (
          <Bulk {...props} />
        ) : section === "links" ? (
          <Relations {...props} />
        ) : !person ? (
          <p>{t("noCast")}</p>
        ) : item ? (
          <Configure
            key={person.id}
            source={source}
            local={local}
            item={item}
            choices={choices}
            duplicate={duplicate.has(person.id)}
            invalid={invalid.has(person.id)}
            save={save}
          />
        ) : (
          <div className="cc-unselected" key={person.id}>
            <div className="cc-toolbar">
              <Person person={person} book={source} />
              <Button size="sm" isDisabled={choices.size >= copyLimit} onPress={() => toggle(person, true)}>
                {t("ccInclude")}
              </Button>
            </div>
            {person.description && <p dir="auto">{person.description}</p>}
            <p>{t("ccHint")}</p>
          </div>
        )}
      </section>
    </div>
  )
}

export function Review({
  source,
  local,
  preview,
  choices,
  existing,
}: Books & { preview: CopyResult; choices: Choices; existing: Relationship[] }) {
  const t = useT()
  const after = useMemo(() => catalog(preview.project), [preview])
  const rows = [...choices.values()]
  const added = rows.filter((c) => !c.targetId).length
  const updated = rows.filter((c) => c.targetId && hasChanges(c)).length
  const prior = new Set(existing.map((r) => r.id))
  const links = (preview.project.relationships ?? []).filter((r) => !prior.has(r.id))
  const media = rows.some((c) => c.fields.includes("portrait") || c.assetIds.length > 0)
  return (
    <section className="cc-review">
      <div className="cc-summary">
        <h3>{t("findChange")}</h3>
        <span>
          {t("newCharacter")} <strong>{added}</strong>
        </span>
        <span>
          {t("ccUpdate")} <strong>{updated}</strong>
        </span>
        <span>
          {t("assets")} <strong>+{after.media.size - local.media.size}</strong>
        </span>
      </div>
      <p className="cc-note">
        {t("ccAccess")} {media && t("ccMedia")}
      </p>
      <Windowed size={8} items={rows} label={t("characters")}>
        {(item, i) => {
          const person = source.people.get(item.sourceId)!,
            dest = after.people.get(preview.characterIds[i])!
          return (
            <article key={person.id}>
              <div className="cc-identity">
                <Person person={person} book={source} compact />
                <ArrowRight />
                <Person person={dest} book={after} compact />
              </div>
              <h3>
                <Check />
                {t(!item.targetId ? "newCharacter" : hasChanges(item) ? "ccUpdate" : "ccUnchanged")}
              </h3>
              <Fields source={source} local={local} item={item} />
            </article>
          )
        }}
      </Windowed>
      {!!links.length && (
        <>
          <h3>
            {t("castRelationships")} · {links.length}
          </h3>
          <p>{t("ccTurns")}</p>
          <Windowed items={links} size={12} label={t("castRelationships")}>
            {(link) => <Edge key={link.id} book={after} link={link} />}
          </Windowed>
        </>
      )}
    </section>
  )
}
