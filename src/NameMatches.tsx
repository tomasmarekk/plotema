import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input } from "@heroui/react"
import { ArrowRight, Check, CircleAlert, FileSearch, LockKeyhole, Maximize2, Search } from "lucide-react"
import { useT } from "./i18n"
import { Icon, Picker, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { areaKeys, fieldLabel, type Area } from "./findModel"
import {
  chooseNames,
  filterOccurrences,
  impact,
  wording,
  excerpt,
  type Filters,
  type NameIndex,
  type Occurrence,
  type Preview,
  type Scan,
  type Settings,
} from "./castNameModel"
import type { Character, Project } from "./model"

function Collision({ report, project }: { report: Scan | Preview; project: Project }) {
  const t = useT()
  if (!report.collisions.length) return null
  const ids = new Set(report.collisions)
  return (
    <div className="cn-note cn-warning">
      <CircleAlert />
      <div>
        {t("cnConflict")}
        <strong>
          {project.characters
            .filter((c) => ids.has(c.id))
            .slice(0, 5)
            .map((c) => c.name)
            .join(" · ")}
          {ids.size > 5 ? " … +" + (ids.size - 5) : ""}
        </strong>
      </div>
    </div>
  )
}
function Caption({ row }: { row: Occurrence }) {
  const t = useT()
  const { field: f } = row
  return (
    <div className="cn-caption">
      <span>
        {fieldLabel(f, t)}
        {f.locale ? " · " + f.locale : ""}
      </span>
      <b className="ellipsis" title={row.caption} dir="auto">
        {row.caption}
      </b>
    </div>
  )
}
function Context({ row, close }: { row: Occurrence; close: () => void }) {
  const t = useT()
  const mark = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const raf = requestAnimationFrame(() => mark.current?.scrollIntoView({ block: "center" }))
    return () => cancelAnimationFrame(raf)
  }, [])
  return (
    <Popup title={t("findContext")} close={close} wide>
      <Caption row={row} />
      <p className="cn-context" dir="auto">
        {row.field.text.slice(0, row.start)}
        <mark ref={mark}>{row.source}</mark>
        {row.field.text.slice(row.end)}
      </p>
    </Popup>
  )
}
// Compact layouts scroll the entire modal. Align only on a pager action
// so typing into a filter never scrolls its input out of view.
function usePageStart(index: number, filters?: Filters) {
  const list = useRef<HTMLDivElement>(null)
  const paging = useRef(false)
  useLayoutEffect(() => {
    const node = list.current
    if (!node) return
    node.scrollTop = 0
    if (paging.current && getComputedStyle(node).overflowY === "visible")
      node.scrollIntoView({ block: "start" })
    paging.current = false
  }, [index, filters])
  return {
    list,
    next: () => {
      paging.current = true
    },
  }
}
type Props = {
  project: Project
  options: Settings
  index: NameIndex
  scan: Scan
  selected: Set<number>
  pick: (picked: Set<number>) => void
  filters: Filters
  filter: (value: Filters) => void
  cursor: number
  focus: (n: number) => void
  disabled: boolean
}
export function NameMatches({
  project,
  options,
  index,
  scan,
  selected,
  pick,
  filters,
  filter,
  cursor,
  focus,
  disabled,
}: Props) {
  const t = useT()
  const [context, expand] = useState<Occurrence>()
  const { rows, counts, byForm } = index
  const matches = useMemo(() => filterOccurrences(rows, filters, selected), [rows, filters, selected])
  const changeable = matches.filter((m) => m.editable)
  const chosen = changeable.filter((m) => selected.has(m.ordinal)).length
  const patch = (p: Partial<Filters>) => filter({ ...filters, ...p })
  const labels = Object.fromEntries(
    [...counts.entries()].map(([key, n]) => [key, t(areaKeys[key]) + " · " + n]),
  )
  const forms = Object.fromEntries(options.forms.map((f, i) => [i, f.from + " · " + (byForm.get(i) ?? 0)]))
  const page = Math.min(Math.max(0, Math.floor((matches.length - 1) / 30)), Math.floor(cursor / 30))
  const { list, next } = usePageStart(page, filters)
  function choose(on: boolean) {
    pick(chooseNames(selected, changeable, on))
  }
  return (
    <div className="cn-work" inert={disabled}>
      <aside className="cn-filters">
        <h3>{t("findFilters")}</h3>
        <div className="cn-find">
          <Search />
          <Input
            aria-label={t("cnFilter")}
            placeholder={t("cnFilter")}
            value={filters.query}
            onChange={(e) => patch({ query: e.target.value })}
          />
        </div>
        <Picker
          label={t("cnScope")}
          value={filters.area || "*"}
          options={{ "*": t("findAll") + " · " + rows.length, ...labels }}
          change={(area) => patch({ area: area === "*" ? "" : (area as Area) })}
        />
        {options.forms.length > 1 && (
          <Picker
            label={t("cnOld")}
            value={String(filters.form)}
            options={{ "-1": t("cnMatched"), ...forms }}
            change={(i) => patch({ form: Number(i) })}
          />
        )}
        <SelectionMark
          label={t("cnSelected")}
          caption
          checked={filters.selected}
          set={(selected) => patch({ selected })}
        />
        <div className="cn-key">
          {options.forms.map(({ from, to }, i) => (
            <div key={from} className="cn-rule" data-shared={scan.sharedForms.includes(i)}>
              <span dir="auto">{from}</span>
              <ArrowRight />
              <b dir="auto">{from === to ? t("cnRetain") : to}</b>
            </div>
          ))}
        </div>
        {!!scan.sharedForms.length && <p className="cn-warning">{t("cnSame")}</p>}
        <small>{t("cnAliasHint")}</small>
      </aside>
      <section className="cn-results">
        <Collision report={scan} project={project} />
        <div className="cn-bar cn-actions">
          <h3>
            {t("findMatches")} · {matches.length}
          </h3>
          <span className="spacer" />
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={changeable.length === chosen}
            onPress={() => choose(true)}
          >
            {t("cnAll")}
          </Button>
          <Button size="sm" variant="ghost" isDisabled={!chosen} onPress={() => choose(false)}>
            {t("cnClear")}
          </Button>
        </div>
        <small>{t(filters.area === "translations" ? "cnReadOnly" : "cnMentionsHelp")}</small>
        <div ref={list} className="cn-scroll">
          {!matches.length && (
            <div className="cn-empty">
              <FileSearch />
              <p>{t(rows.length ? "noResults" : "cnEmpty")}</p>
            </div>
          )}
          <Windowed
            items={matches}
            size={30}
            label={t("findMatches")}
            cursor={{
              index: page * 30,
              select: (first) => {
                next()
                focus(matches.indexOf(first))
              },
            }}
          >
            {(row) => {
              const checked = selected.has(row.ordinal)
              const suffix = " · " + (row.ordinal + 1)
              const { before, after } = excerpt(row)
              const shared = scan.sharedForms.includes(row.form)
              return (
                <div className="cn-hit" key={row.ordinal} data-picked={checked}>
                  {row.editable ? (
                    <SelectionMark
                      label={t("findSelection") + suffix}
                      checked={checked}
                      set={(v) => pick(chooseNames(selected, [row], v))}
                    />
                  ) : (
                    <LockKeyhole aria-label={t("findReadOnly")} />
                  )}
                  <div className="cn-excerpt">
                    <Caption row={row} />
                    <p dir="auto">
                      {before}
                      <mark>{row.source}</mark>
                      {row.editable && (
                        <>
                          <ArrowRight />
                          <ins>{row.replacement}</ins>
                        </>
                      )}
                      {after}
                    </p>
                    {(!row.editable || shared) && (
                      <div className="cn-bar">
                        {!row.editable && <small>{t(row.field.locale ? "findReadOnly" : "cnRetain")}</small>}
                        {shared && <small className="cn-warning">{t("cnSame")}</small>}
                      </div>
                    )}
                  </div>
                  <Icon label={t("findDetail") + suffix} run={() => expand(row)}>
                    <Maximize2 />
                  </Icon>
                </div>
              )
            }}
          </Windowed>
        </div>
      </section>
      {context && <Context row={context} close={() => expand(undefined)} />}
    </div>
  )
}

type ProofProps = {
  source: Project
  person: Character
  options: Settings
  preview: Preview
  rows: Occurrence[]
  selected: Set<number>
}
function Paragraph({ rows }: { rows: Occurrence[] }) {
  const t = useT()
  const [start, jump] = useState(0)
  // A single paragraph may include thousands of selected words. Split it
  // between replacements, never through an edit or a paired surrogate.
  const many = rows.length > 64
  const page = rows.slice(start, start + 64)
  const first = page[0]
  const { pieces, suffix } = wording(page)
  const changes = many
    ? pieces.map((p, i) => (i === 0 ? { ...p, unchanged: excerpt(first).before } : p))
    : pieces
  return (
    <article className="cn-compare">
      <Caption row={first} />
      {many && (
        <div className="cn-bar">
          <Button size="sm" variant="ghost" isDisabled={!start} onPress={() => jump(start - 64)}>
            {t("findPrevPage")}
          </Button>
          <small>
            {start + 1}–{start + page.length} / {rows.length}
          </small>
          <Button
            size="sm"
            variant="ghost"
            isDisabled={start + 64 >= rows.length}
            onPress={() => jump(start + 64)}
          >
            {t("findNextPage")}
          </Button>
        </div>
      )}
      <div className="cn-versions">
        {([false, true] as const).map((after) => (
          <section key={String(after)}>
            <small>{t(after ? "findAfter" : "findBefore")}</small>
            <p dir="auto">
              {changes.map((p, i) => (
                <Fragment key={i}>
                  {p.unchanged}
                  {after ? <ins>{p.replacement}</ins> : <mark>{p.source}</mark>}
                </Fragment>
              ))}
              {many ? excerpt(page.at(-1)!).after : suffix}
            </p>
          </section>
        ))}
      </div>
    </article>
  )
}
export function NameProof({ source, person, options, preview, rows, selected }: ProofProps) {
  const t = useT()
  const result = useMemo(() => impact(source, preview, rows, selected), [source, preview, rows, selected])
  const [offset, setOffset] = useState(0)
  const { list, next } = usePageStart(offset)
  const renamed = person.name !== options.name
  const stats = [
    ["cnWords", selected.size],
    ["findFields", result.changes.length],
    ["findApprovals", result.approvals],
    ["findPickups", result.pickups],
    ["cnTagged", result.tagged],
  ] as const
  return (
    <div className="cn-work">
      <aside className="cn-filters">
        <h3>{t("cnPreview")}</h3>
        {renamed && (
          <div className="cn-key">
            <div className="cn-rule">
              <span dir="auto">{person.name}</span>
              <ArrowRight />
              <b dir="auto">{options.name}</b>
            </div>
            {preview.aliasAdded && (
              <small>
                {t("castAliases")} · {person.name}
              </small>
            )}
          </div>
        )}
        <dl className="cn-totals">
          {stats.map(([label, count], i) => (
            <div key={label} className={count && i > 1 ? "cn-warning" : ""}>
              <dt>{t(label)}</dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
        {renamed && <small>{t("cnRecorded")}</small>}
        {!!result.approvals && <small>{t("cnReadOnly")}</small>}
      </aside>
      <section className="cn-results">
        <Collision project={source} report={preview} />
        {!result.changes.length ? (
          <div className="cn-empty">
            <Check />
            <h3>{t("cnNameOnly")}</h3>
            <p>{t("cnLinkedHelp")}</p>
            <small>{t("cnLinked")}</small>
          </div>
        ) : (
          <div ref={list} className="cn-scroll">
            <Windowed
              items={result.changes}
              size={15}
              label={t("findFields")}
              cursor={{
                index: offset,
                select: (first) => {
                  next()
                  setOffset(result.changes.indexOf(first))
                },
              }}
            >
              {(group) => <Paragraph key={group[0].ordinal} rows={group} />}
            </Windowed>
          </div>
        )}
      </section>
    </div>
  )
}
