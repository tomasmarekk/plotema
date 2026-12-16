import { useState, type ReactNode } from "react"
import { Button, Checkbox, Input, Label, TextArea } from "@heroui/react"
import { Search } from "lucide-react"
import { failure, useT } from "./i18n"
import { call } from "./api"
import { Lookup } from "./KnowledgeEditor"
import { graphLayoutKey } from "./layout"
import { writePlacements } from "./groupMap"
import type { Project } from "./model"
import { fold } from "./navigation"
import { Popup } from "./ui"
import { Windowed } from "./Windowed"
import {
  countNames,
  explain,
  mappings,
  positions,
  updateSource,
  validName,
  type Decisions,
  type Preview,
  type Source,
  type Story,
  type analyze,
} from "./twineModel"

export function Check({
  value,
  change,
  children,
}: {
  value: boolean
  change: (value: boolean) => void
  children: ReactNode
}) {
  return (
    <Checkbox isSelected={value} onChange={change}>
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        <Label>{children}</Label>
      </Checkbox.Content>
    </Checkbox>
  )
}

export function Filter({
  label,
  value,
  change,
}: {
  label: string
  value: string
  change: (value: string) => void
}) {
  return (
    <label className="tw-filter">
      <Search aria-hidden="true" size={15} />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
    </label>
  )
}

export function Names({
  kind,
  story,
  draft,
  close,
  save,
}: {
  kind: "cast" | "threads"
  story: Story
  draft: Decisions
  close: () => void
  save: (value: Map<string, string>) => void
}) {
  const t = useT()
  const [selected, set] = useState(() => new Map(draft[kind]))
  const [query, filter] = useState("")
  const names = kind === "cast" ? story.cues : story.tags
  const label = t(kind === "cast" ? "characters" : "storylines")
  const term = fold(query)
  const rows = Object.keys(names).filter((s) => !term || fold(s).includes(term))
  const valid = [...selected.values()].every(validName)
  function change(list: string[], on: boolean, alias?: string) {
    const next = new Map(selected)
    for (const name of list) {
      if (on) next.set(name, alias ?? next.get(name) ?? name)
      else next.delete(name)
    }
    set(next)
  }
  return (
    <Popup title={label} wide close={close} disabled={!valid} submit={() => save(selected)}>
      <p>
        {t(kind === "cast" ? "twCast" : "twThreads")} {t("twMerge")}
      </p>
      <div className="tw-bulk">
        <Filter label={t("twFind")} value={query} change={filter} />
        <Button type="button" size="sm" variant="secondary" onPress={() => change(rows, true)}>
          {t("all")}
        </Button>
        <Button type="button" size="sm" variant="secondary" onPress={() => change(rows, false)}>
          {t("none")}
        </Button>
      </div>
      {!valid && <p role="alert">{t("siBadName")}</p>}
      {!rows.length && <small>{t("noResults")}</small>}
      <div className="tw-names">
        <Windowed key={query} label={label} items={rows} size={18}>
          {(name) => (
            <div key={name} className="tw-pair">
              <Check value={selected.has(name)} change={(on) => change([name], on)}>
                <span dir="auto">{name}</span>
              </Check>
              <small>×{names[name]}</small>
              <Input
                aria-label={label + " · " + name}
                disabled={!selected.has(name)}
                value={selected.get(name) ?? name}
                onChange={(e) => change([name], true, e.target.value)}
              />
            </div>
          )}
        </Windowed>
      </div>
    </Popup>
  )
}

export function Destination({
  target,
  rows,
  draft,
  count,
  save,
  close,
}: {
  target: string
  rows: { id: string; label: string }[]
  draft: Decisions
  count: number
  save: (value: number | null) => void
  close: () => void
}) {
  const t = useT()
  const [selected, set] = useState(draft.fixes.has(target) ? String(draft.fixes.get(target) ?? "blank") : "")
  return (
    <Popup
      title={t("twResolve")}
      close={close}
      disabled={!selected}
      submit={() => save(selected === "blank" ? null : Number(selected))}
    >
      <p className="tw-break">
        <b dir="auto">{target}</b> · {t("choices")} {count}
      </p>
      <Lookup
        label={t("twDest")}
        rows={[{ id: "blank", label: t("twBlank"), detail: target }, ...rows]}
        selected={selected}
        choose={set}
      />
    </Popup>
  )
}

export function Edit({
  index,
  story,
  source,
  save,
  close,
}: {
  index: number
  story: Story
  source: Source
  save: (source: Source, story: Story) => void
  close: () => void
}) {
  const t = useT()
  const [text, write] = useState(story.passages[index].body)
  const [error, warn] = useState("")
  const [restore, reset] = useState(false)
  const edited = source.edits?.some((e) => e.passage === index)
  return (
    <Popup
      title={t("twEdit")}
      wide
      close={close}
      disabled={!restore && text === story.passages[index].body}
      submit={async () => {
        const next = updateSource(source, index, restore ? undefined : text)
        try {
          const result = await call<Preview>("twineRead", next)
          if (result.story) save(next, result.story)
        } catch (e) {
          warn(explain(t, e) || failure(t, e))
        }
      }}
    >
      <b className="tw-break" dir="auto">
        {story.passages[index].name}
      </b>
      <TextArea
        aria-label={t("twEdit")}
        autoFocus
        disabled={restore}
        rows={11}
        className="tw-source"
        value={text}
        onChange={(e) => write(e.target.value)}
      />
      <code>
        [[{t("title")}&#45;&gt;{t("twDest")}]]
      </code>
      {edited && (
        <Check value={restore} change={reset}>
          {t("twOriginal")}
        </Check>
      )}
      {error && <p role="alert">{error}</p>}
    </Popup>
  )
}

export function Review({
  comparing,
  story,
  draft,
  source,
  report,
  close,
  save,
}: {
  story: Story
  draft: Decisions
  source: Source
  report: ReturnType<typeof analyze>
  close: () => void
  save: (project: Project) => Promise<void>
  comparing?: boolean
}) {
  const t = useT()
  const [accepted, accept] = useState(false)
  const [error, warn] = useState("")
  const counts = [
    [t("scenes"), story.passages.length + report.blanks],
    [t("choices"), report.choices],
    [t("characters"), countNames(draft.cast)],
    [t("storylines"), countNames(draft.threads)],
  ] as const
  async function create() {
    try {
      const project = await call<Project>("twineBuild", {
        source,
        title: draft.title.trim(),
        entry: draft.entry,
        reviewed: accepted,
        cast: mappings(draft.cast),
        threads: mappings(draft.threads),
        fixes: [...draft.fixes].map(([name, to]) => ({ name, to })),
      })
      await save(project)
      if (draft.position && !comparing) {
        try {
          localStorage.setItem(graphLayoutKey(project.id), writePlacements(positions(story, project)))
        } catch {
          // An unavailable device preference must never cause a second project to be saved.
        }
      }
    } catch (e) {
      warn(explain(t, e) || failure(t, e))
    }
  }
  return (
    <Popup
      title={t("twReview")}
      close={close}
      button={t(comparing ? "compare" : "create")}
      submit={create}
      disabled={report.confirm && !accepted}
    >
      <strong dir="auto" className="tw-break">
        {draft.title}
      </strong>
      <p className="tw-break">
        {t("twStart")} · {story.passages[draft.entry!].name}
      </p>
      <div className="tw-summary">
        {counts.map(([key, count]) => (
          <div key={key}>
            <b>{count}</b>
            <small>{key}</small>
          </div>
        ))}
      </div>
      {report.blanks > 0 && (
        <small>
          {t("twBlank")} · {report.blanks}
        </small>
      )}
      {report.detached.size > 0 && (
        <small>
          {t("twDetached")} · {report.detached.size}
        </small>
      )}
      {story.badMetadata && <small>{t("twMetadata")}</small>}
      {story.scripts + story.styles > 0 && (
        <p>
          {t("twCode")} · {story.scripts + story.styles}
        </p>
      )}
      {(
        [
          [t("siIgnore"), story.excluded],
          [t("twRaw"), report.notes.map((i) => story.passages[i].name)],
        ] as const
      ).map(([label, items]) => {
        if (!items.length) return null
        return (
          <section key={label} className="tw-break">
            <b>
              {label} · {items.length}
            </b>
            <Windowed label={label} items={items} size={10}>
              {(name, i) => (
                <p key={i} dir="auto">
                  {name}
                </p>
              )}
            </Windowed>
          </section>
        )
      })}
      {report.confirm && (
        <Check value={accepted} change={accept}>
          {t("twAccept")}
        </Check>
      )}
      {error && <p role="alert">{error}</p>}
    </Popup>
  )
}
