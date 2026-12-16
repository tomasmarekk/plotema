import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Button, Pagination, Table, TextArea } from "@heroui/react"
import { ChevronDown, ChevronRight, Settings2, Pencil, TriangleAlert, Undo2 } from "lucide-react"
import { SheetFilter, MatchAddress, MatchSteps, matchedText, useSheetSearch } from "./SheetSearch"
import { useT } from "./i18n"
import { Field, Picker, Popup, SelectionMark, Icon } from "./ui"
import {
  changeLink,
  columns,
  grouped,
  keyFor,
  label,
  letter,
  message,
  sheetMatch,
  value,
  visible,
  type Grid,
  type Role,
  type Row,
  type Setup,
  type Review,
  type Issue,
} from "./sheetModel"

type Props = {
  grid: Grid
  setup: Setup
  change: (s: Setup) => void
  title: string
  rename: (s: string) => void
  review?: Review
  sourceOptions: ReactNode
  setHeader: (n: number) => void
}
type Focus = { index: number; row?: Row; issue?: Issue; term?: string }

export function useSheetPanel() {
  const [panel, toggle] = useState(() => innerWidth >= 800)
  useEffect(() => {
    const wide = window.matchMedia("(min-width:800px)")
    const resize = () => toggle(wide.matches)
    wide.addEventListener("change", resize)
    return () => wide.removeEventListener("change", resize)
  }, [])
  return [panel, toggle] as const
}
export function SheetGrid({ grid, setup, change, title, rename, review, sourceOptions, setHeader }: Props) {
  const t = useT()
  const [panel, toggle] = useSheetPanel()
  const [focus, show] = useState<Focus>()
  const [headerChoice, pick] = useState("")
  const { header, links, edits } = setup
  const headings = grid.rows.find((r) => r.n === header)
  const indexes = useMemo(() => visible(grid), [grid])
  const linked = new Map(links.map((l) => [l.index, l]))
  const size = Math.max(6, Math.min(24, Math.floor(350 / Math.max(1, indexes.length))))
  const search = useSheetSearch(grid, setup, size)
  const { rows, page, go, term } = search
  const editMatch = (cell: Focus) => show({ ...cell, term })
  const start = page * size,
    end = Math.min(start + size, rows.length)
  const name = (i: number) => label(headings, i)
  const pages = (
    <Pagination size="sm" aria-label={t("siRows")}>
      <Pagination.Summary>
        {rows.length ? start + 1 + "–" + end : 0} / {rows.length}
      </Pagination.Summary>
      <Pagination.Content>
        <Pagination.Item>
          <Pagination.Previous aria-label={t("findPrevPage")} isDisabled={!page} onPress={() => go(page - 1)}>
            <Pagination.PreviousIcon />
          </Pagination.Previous>
        </Pagination.Item>
        <Pagination.Item>
          <Pagination.Next
            aria-label={t("findNextPage")}
            isDisabled={end >= rows.length}
            onPress={() => go(page + 1)}
          >
            <Pagination.NextIcon />
          </Pagination.Next>
        </Pagination.Item>
      </Pagination.Content>
    </Pagination>
  )
  const roleLabel = (i: number) => {
    const l = linked.get(i)
    return t(columns[l?.role ?? "ignore"]) + (l?.name ? " · " + l.name : "")
  }
  const anyGroup = grouped(links)
  const target = links.some((l) => l.role === "target")
  const hidden = grid.hiddenRows + grid.hiddenSheets + grid.hiddenColumns.length
  const issues = new Set(review?.issues.map((v) => keyFor(v.row, v.index)))
  const tip = !links.some((l) => l.role === "text")
    ? "siText"
    : target && !anyGroup
      ? "siMissing"
      : !title.trim()
        ? "projectName"
        : undefined
  const width = (i: number) =>
    linked.get(i)?.role === "text"
      ? search.available
      : linked.get(i)?.role === "translation"
        ? Math.min(235, search.available)
        : 156
  function address(issue: Issue) {
    const row = grid.rows.find((r) => r.n === issue.row)
    if (row) show({ row, index: issue.index, issue })
  }
  return (
    <>
      {panel && (
        <aside className="si-options">
          <div className="si-panel-head row">
            <strong>{t("settings")}</strong>
            <span className="spacer" />
            <Icon label={t("close")} run={() => toggle(false)}>
              <ChevronRight />
            </Icon>
          </div>
          <section>
            <Field label={t("projectName")} value={title} change={rename} required />
            {sourceOptions}
            <Button size="sm" variant="tertiary" className="si-heading" onPress={() => pick(String(header))}>
              {t("siHeader")}
              <span className="spacer" />
              {header || "—"}
              <Pencil size={14} />
            </Button>
          </section>
          {!!anyGroup && (
            <section>
              <SelectionMark
                caption
                checked={setup.fillDown}
                set={(fillDown) => change({ ...setup, fillDown })}
                label={t("siFill")}
              />
              {!target && (
                <SelectionMark
                  caption
                  checked={setup.linear}
                  set={(linear) => change({ ...setup, linear })}
                  label={t("ptSequence")}
                />
              )}
              {target && (
                <small>
                  {t("pgTo")} → {t(links.some((l) => l.role === "sceneId") ? "siSceneId" : "siScene")}
                </small>
              )}
            </section>
          )}
          <section className="si-map">
            <div className="row">
              <strong>{t("siColumns")}</strong>
              <span className="spacer" />
              <small>
                {links.length} / {indexes.length}
              </small>
            </div>
            {indexes.map((i) => (
              <Button
                variant="ghost"
                className="si-link"
                data-muted={!linked.has(i)}
                key={i}
                size="sm"
                aria-label={t("psMapping") + " · " + letter(i) + " · " + name(i)}
                onPress={() => show({ index: i })}
              >
                <code>{letter(i)}</code>
                <span className="si-col-label">
                  <span className="ellipsis" dir="auto">
                    {name(i)}
                  </span>
                  <small className="ellipsis">{roleLabel(i)}</small>
                </span>
                <ChevronDown size={14} />
              </Button>
            ))}
          </section>
        </aside>
      )}
      <section className="si-view" ref={search.view}>
        <div
          className="si-tools row"
          onFocus={(e) => {
            if (e.target === search.input.current && innerWidth < 800) toggle(false)
          }}
        >
          <Icon label={t("settings")} run={() => toggle(!panel)} className={panel ? "si-active" : ""}>
            <Settings2 />
          </Icon>
          <SheetFilter search={search} edit={editMatch} />
          {term && <MatchSteps search={search} />}
          <span className="spacer" />
          {edits.size > 0 && (
            <small>
              {t("edited")} · {edits.size}
            </small>
          )}
          {!term && pages}
        </div>
        {!!review?.issueCount && (
          <div className="si-issues">
            <div className="row" role="alert">
              <TriangleAlert size={15} />
              <strong>
                {t("issues")} · {review.issues.length} / {review.issueCount}
              </strong>
            </div>
            {review.issues.map((v, k) => (
              <Button key={k} className="si-problem" size="sm" variant="ghost" onPress={() => address(v)}>
                <code>
                  {letter(v.index)}
                  {v.row}
                </code>
                <span>
                  {message(t, v.code)}
                  {v.other ? " · " + t("siRow") + " " + v.other : ""}
                </span>
                <Pencil size={14} />
              </Button>
            ))}
          </div>
        )}
        {tip && <div className="si-tip">{t(tip)}</div>}
        {!!hidden && (
          <small className="si-strip">
            {t("siHidden")} · {grid.hiddenSheets} / {grid.hiddenRows} / {grid.hiddenColumns.length}
          </small>
        )}
        {!!grid.numeric && (
          <small className="si-strip">
            {t("siNumber")} · {grid.numeric}
          </small>
        )}
        {indexes.length ? (
          <Table variant="secondary" className="si-table">
            <Table.ScrollContainer>
              <Table.Content
                aria-label={t("siRows")}
                key={page + ":" + header}
                style={{ width: 56 + indexes.reduce((sum, i) => sum + width(i), 0) }}
              >
                <Table.Header>
                  <Table.Column id="row" isRowHeader style={{ width: 56 }} aria-label={t("siRow")}>
                    #
                  </Table.Column>
                  {indexes.map((i) => (
                    <Table.Column id={"c" + i} key={i} style={{ width: width(i) }} textValue={name(i)}>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="si-tab"
                        data-muted={!linked.has(i)}
                        aria-label={t("dvColumn") + " " + letter(i) + " · " + name(i)}
                        onPress={() => show({ index: i })}
                      >
                        <span className="ellipsis">
                          <code>{letter(i)}</code> {name(i)}
                        </span>
                        <small className="ellipsis">{roleLabel(i)}</small>
                        <ChevronDown size={14} />
                      </Button>
                    </Table.Column>
                  ))}
                </Table.Header>
                <Table.Body renderEmptyState={() => (term ? t("noResults") : t("siNoRows"))}>
                  {rows.slice(start, end).map((row) => (
                    <Table.Row key={row.n} id={row.n} textValue={String(row.n)}>
                      <Table.Cell key="row">
                        <code data-si-current={(search.row === row && search.column < 0) || undefined}>
                          {row.n}
                        </code>
                      </Table.Cell>
                      {indexes.map((i) => {
                        const v = value(row, i, edits),
                          key = keyFor(row.n, i)
                        return (
                          <Table.Cell key={i}>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="si-cell"
                              aria-label={letter(i) + row.n + " · " + name(i)}
                              data-si-current={(search.row === row && search.column === i) || undefined}
                              data-error={issues.has(key) || v === null}
                              data-edited={edits.has(key)}
                              data-muted={!linked.has(i)}
                              onPress={() => show({ row, index: i })}
                            >
                              <span dir="auto">
                                {v === null ? <TriangleAlert size={16} /> : v ? matchedText(v, term) : "—"}
                              </span>
                            </Button>
                          </Table.Cell>
                        )
                      })}
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        ) : (
          <p className="si-strip">{t("siNoRows")}</p>
        )}
        {term ? (
          <footer className="si-bottom si-matches row">
            <MatchAddress search={search} name={name} edit={editMatch} />
            {rows.length > size ? (
              pages
            ) : (
              <small className="ellipsis">
                {t("siRows")} · {rows.length}
              </small>
            )}
          </footer>
        ) : (
          <footer className="si-bottom row">
            <small>{t("siHint")}</small>
            <span className="spacer" />
            <span>
              {t("siIgnore")} · {indexes.length - links.length}
            </span>
          </footer>
        )}
      </section>
      {!!headerChoice && (
        <HeaderRow
          grid={grid}
          initial={headerChoice}
          close={() => pick("")}
          set={(n) => {
            pick("")
            go(0)
            setHeader(n)
          }}
        />
      )}
      {focus && (
        <Assignment focus={focus} grid={grid} setup={setup} change={change} close={() => show(undefined)} />
      )}
    </>
  )
}

function HeaderRow({
  grid,
  initial,
  close,
  set,
}: {
  grid: Grid
  initial: string
  close: () => void
  set: (n: number) => void
}) {
  const t = useT(),
    [s, edit] = useState(initial)
  const n = Number(s),
    row = grid.rows.find((r) => r.n === n)
  const valid = /^\d+$/.test(s) && (n === 0 || row)
  return (
    <Popup title={t("siHeader")} close={close} submit={() => set(n)} disabled={!valid}>
      <Field label={t("siRow")} value={s} change={edit} focus />
      <small>{t("siZero")}</small>
      {row && <p className="ellipsis">{row.cells.join(" · ")}</p>}
    </Popup>
  )
}
function Assignment({
  focus,
  grid,
  setup,
  change,
  close,
}: {
  focus: Focus
  grid: Grid
  setup: Setup
  change: (s: Setup) => void
  close: () => void
}) {
  const t = useT()
  const { row, index, issue } = focus
  const editor = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const term = focus.term
    if (!term) return
    const frame = requestAnimationFrame(() => {
      const field = editor.current
      if (!field) return
      const range = sheetMatch(field.value, term)
      field.focus()
      if (range) field.setSelectionRange(range.start, range.end)
    })
    return () => cancelAnimationFrame(frame)
  }, [focus.term])
  const header = grid.rows.find((r) => r.n === setup.header)
  const name = label(header, index)
  const original = setup.links.find((l) => l.index === index)
  const [role, assign] = useState<Role>(original?.role ?? "ignore")
  const [extra, set] = useState(original?.name ?? (header?.cells[index]?.trim() || ""))
  const [text, write] = useState(row ? (value(row, index, setup.edits) ?? "") : "")
  const multi = role === "field" || role === "translation"
  const taken = setup.links.filter((l) => l.index !== index)
  const duplicate =
    multi && taken.some((l) => l.role === role && l.name?.trim().toLowerCase() === extra.trim().toLowerCase())
  const valid =
    !multi ||
    (!duplicate &&
      (role === "translation"
        ? /^[a-z]{2,8}(-[a-z0-9]{1,8})*$/i.test(extra.trim()) && extra.trim().length <= 64
        : !!extra.trim() &&
          [...extra.trim()].length <= 64 &&
          taken.filter((l) => l.role === "field").length < 32))
  function apply(reset = false) {
    if (row) {
      const edits = new Map(setup.edits),
        key = keyFor(row.n, index)
      if (reset || text === (index < row.cells.length ? row.cells[index] : "")) edits.delete(key)
      else edits.set(key, { n: row.n, index, value: text })
      change({ ...setup, edits })
    } else change(changeLink(setup, { index, role, ...(multi ? { name: extra.trim() } : {}) }))
    close()
  }
  const options = Object.fromEntries(
    (Object.keys(columns) as Role[])
      .filter((r) => r === "field" || r === "translation" || !taken.some((l) => l.role === r))
      .map((r) => [r, t(columns[r])]),
  )
  return (
    <Popup
      title={letter(index) + (row?.n ?? "") + " · " + name.slice(0, 90)}
      close={close}
      submit={() => apply()}
      disabled={!row && !valid}
    >
      {row ? (
        <>
          <small>{original ? t(columns[original.role]) : t("siIgnore")}</small>
          {(issue || row.cells[index] === null) && <p role="alert">{message(t, issue?.code ?? "formula")}</p>}
          <TextArea
            rows={6}
            aria-label={t("text")}
            autoFocus
            ref={editor}
            value={text}
            onChange={(e) => write(e.target.value)}
          />
          {setup.edits.has(keyFor(row.n, index)) && (
            <Button type="button" variant="tertiary" onPress={() => apply(true)}>
              <Undo2 />
              {t("accessReset")}
            </Button>
          )}
        </>
      ) : (
        <>
          <Picker
            label={t("psMapping")}
            value={role}
            options={options}
            change={(v) => {
              assign(v as Role)
              if (v === "translation") set(original?.role === "translation" ? (original.name ?? "") : "")
              if (v === "field") set(original?.role === "field" ? (original.name ?? "") : name)
            }}
          />
          {multi && (
            <Field
              value={extra}
              change={set}
              required
              label={t(role === "field" ? "name" : "rsLocale")}
              hint={role === "translation" ? "fr, pt-BR, ja" : ""}
            />
          )}
          {!valid && <small role="alert">{t("siInvalid")}</small>}
          {role === "type" && <small>action · dialogue · parenthetical · transition · choice</small>}
          {role === "target" && (
            <small>
              {t("pgTo")} → {t(taken.some((l) => l.role === "sceneId") ? "siSceneId" : "siScene")}
            </small>
          )}
          {(role === "sceneId" || role === "lineId") && <small>{t("siBadId")}</small>}
          <div className="si-samples">
            {grid.rows
              .filter((r) => r.n > setup.header)
              .slice(0, 3)
              .map((r) => (
                <div key={r.n}>
                  <code>
                    {letter(index)}
                    {r.n}
                  </code>
                  <span className="ellipsis" dir="auto">
                    {value(r, index, setup.edits) || "—"}
                  </span>
                </div>
              ))}
          </div>
        </>
      )}
    </Popup>
  )
}
