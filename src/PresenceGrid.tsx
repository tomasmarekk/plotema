import { useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent } from "react"
import { Button, Table, Tooltip } from "@heroui/react"
import { Circle, ChevronLeft, ChevronRight, Ear, Mic, TriangleAlert, Users } from "lucide-react"
import { Portrait } from "./CastPortrait"
import { useT, type Translate } from "./i18n"
import { sceneLabel, type Asset } from "./model"
import { cellValue, type Visit, type Role, type Scope, type Credit, type Metric } from "./presenceModel"
import { formatClock } from "./timing"
import { Icon } from "./ui"

const pageRows = 20,
  pageColumns = 22
type Props = {
  scope: Scope
  rows: Role[]
  assets: Map<string, Asset>
  row: number
  column: number
  metric: Metric
  test: boolean
  choose: (row: number, column: number) => void
}

export function evidence(t: Translate, c?: Credit) {
  if (!c) return t("cpNoRole")
  return [
    c.lines && t("lines") + " " + c.lines,
    c.listens && t("cpHeard") + " " + c.listens,
    c.listed && t("cpCastLink"),
    c.shot && t("seCast"),
    c.paired && t("cpOverlap"),
  ]
    .filter(Boolean)
    .join(" · ")
}
const tint = (color: string) => ({ "--cp-ink": color }) as CSSProperties
function cell(c: Credit | undefined, metric: Metric) {
  if (!c) return <span aria-hidden className="cp-dot" />
  if (!c.lines && !c.listens) return <Circle className="cp-silent" />
  if (!c.lines && metric !== "cpHeard") return <Ear />
  const value = cellValue(c, metric)
  if (metric === "cpTime")
    return (c.estimated ? "≈" : "") + formatClock(value).slice(0, value < 60_000 ? -2 : -4)
  return value
}
function Cell({
  role,
  visit,
  metric,
  active,
  choose,
}: {
  role: Role
  visit: Visit
  metric: Metric
  active: boolean
  choose: () => void
}) {
  const t = useT(),
    c = visit.cast.get(role.person),
    heading = sceneLabel(visit.scene, visit.index) + " · " + visit.scene.title
  const value = cellValue(c, metric)
  const label = [
    role.character.name,
    heading,
    evidence(t, c),
    metric === "words" && c?.lines && t("words") + " " + value,
    metric === "cpTime" && c?.lines && t("cpTime") + " " + (c.estimated ? "≈ " : "") + formatClock(value),
  ]
    .filter(Boolean)
    .join(" · ")
  const intensity = Math.min(
    56,
    15 + Math.round(11 * Math.log2(1 + value / (metric === "cpTime" ? 3000 : metric === "words" ? 8 : 1))),
  )
  const style = { "--cp-tone": intensity + "%" } as CSSProperties
  return (
    <Tooltip delay={500}>
      <Button
        variant="ghost"
        size="sm"
        className={"cp-cell" + (metric === "cpTime" ? " cp-time" : "")}
        aria-pressed={active}
        onPress={choose}
        data-person={role.person}
        data-step={visit.step}
        data-credit={!c ? "away" : c.lines ? "voice" : c.listens ? "ear" : "cast"}
        aria-label={label}
        style={style}
      >
        {cell(c, metric)}
        {c?.paired && <TriangleAlert className="cp-overlap" />}
        {!!c?.lines && !!c.listens && <i className="cp-hears" />}
        {c?.listed && <i className="cp-list" />}
      </Button>
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip>
  )
}
export function PresenceGrid({ scope, rows, row, column, assets, metric, choose, test }: Props) {
  const t = useT(),
    start = Math.floor(row / pageRows) * pageRows,
    first = Math.floor(column / pageColumns) * pageColumns
  const visible = rows.slice(start, start + pageRows),
    visits = scope.visits.slice(first, first + pageColumns)
  const area = useRef<HTMLDivElement>(null)
  const keyboard = useRef(false)
  const volume = useMemo(() => {
    const sizes = new Map(
      scope.distinct.map(({ scene, data }) => [
        scene.id,
        data.cast.reduce((n, c) => n + (c.lines ?? 0), data.unassigned),
      ]),
    )
    return { sizes, max: Math.max(1, ...sizes.values()) }
  }, [scope])
  function navigate(e: KeyboardEvent) {
    if (e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return
    let y = row,
      x = column
    switch (e.key) {
      case "Enter":
      case " ": {
        if (!(e.target instanceof HTMLElement) || e.target.closest("button")) return
        const button = e.target.closest("td,th")?.querySelector("button")
        if (button) {
          e.stopPropagation()
          e.preventDefault()
          button.focus({ preventScroll: true })
          button.click()
        }
        return
      }
      case "ArrowUp":
        y--
        break
      case "ArrowDown":
        y++
        break
      case "ArrowRight":
        x++
        break
      case "ArrowLeft":
        x--
        break
      case "Home":
        x = 0
        break
      case "End":
        x = scope.visits.length - 1
        break
      case "PageUp":
        y = Math.max(0, y - pageRows)
        break
      case "PageDown":
        y = Math.min(y + pageRows, rows.length - 1)
        break
      default:
        return
    }
    e.stopPropagation()
    e.preventDefault()
    if (rows[y] && scope.visits[x] && (y !== row || x !== column)) {
      keyboard.current = true
      choose(y, x)
    }
  }
  // Never scroll the workspace or push the pinned name column off screen.
  useLayoutEffect(() => {
    const box = area.current
    if (!box) return
    // React Aria tracks the cell key only when the gridcell itself receives
    // keyboard focus. Focusing only its button can restore an old row header.
    const follow = keyboard.current
    keyboard.current = false
    function reveal(focus?: "cell" | "button") {
      const target = box!.querySelector<HTMLElement>('.cp-cell[aria-pressed="true"]')
      if (!target) return
      if (focus && (box!.contains(document.activeElement) || document.activeElement === document.body)) {
        const element = focus === "cell" ? target.closest("td") : target
        element?.focus({ preventScroll: true })
      }
      const frame = box!.getBoundingClientRect(),
        rect = target.getBoundingClientRect()
      const left = box!.querySelector("th")?.getBoundingClientRect().right ?? frame.left
      const top = frame.top + (box!.querySelector("thead")?.clientHeight ?? 0)
      const right = frame.left + box!.clientWidth,
        bottom = frame.top + box!.clientHeight
      if (rect.left < left) box!.scrollLeft -= left - rect.left + 3
      else if (rect.right > right) box!.scrollLeft += rect.right - right + 3
      if (rect.top < top) box!.scrollTop -= top - rect.top + 3
      else if (rect.bottom > bottom) box!.scrollTop += rect.bottom - bottom + 3
      const desk = box!.closest<HTMLElement>(".cp-desk")
      if (desk) {
        const bounds = desk.getBoundingClientRect()
        const chosen = target.getBoundingClientRect()
        if (chosen.top < bounds.top) desk.scrollTop -= bounds.top - chosen.top + 10
        else if (chosen.bottom > bounds.bottom) desk.scrollTop += chosen.bottom - bounds.bottom + 10
      }
    }
    const observer = new ResizeObserver(() => reveal())
    observer.observe(box)
    let raf = requestAnimationFrame(() => {
      reveal(follow ? "cell" : undefined)
      if (follow) raf = requestAnimationFrame(() => reveal("button"))
    })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [row, column, scope, rows])
  return (
    <>
      <Table
        variant="secondary"
        className="cp-table"
        style={{ "--cp-grid-height": visible.length * 49 + 136 + "px" } as CSSProperties}
      >
        <Table.ScrollContainer ref={area} onKeyDownCapture={navigate}>
          <Table.Content aria-label={t("cpGrid")}>
            <Table.Header>
              <Table.Column isRowHeader id="person">
                <div className="cp-grid-name">
                  <span>{t("character")}</span>
                  <b>{t("lines")}</b>
                </div>
              </Table.Column>
              {visits.map((v, i) => {
                const label = sceneLabel(v.scene, v.index)
                const title = [
                  test && t("cpStep") + " " + (v.step + 1),
                  label,
                  v.scene.title,
                  v.data.omitted && t("spOmitted"),
                  v.data.unassigned && t("cpUnknown") + " " + v.data.unassigned,
                ]
                  .filter(Boolean)
                  .join(" · ")
                return (
                  <Table.Column id={"s" + v.step} key={v.step} textValue={title}>
                    <Tooltip delay={450}>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={title}
                        className="cp-column"
                        data-selected={first + i === column || undefined}
                        onPress={() => choose(row, first + i)}
                      >
                        <b className="ellipsis" data-omit={v.data.omitted || undefined}>
                          {test && v.step + 1 + " · "}
                          {label}
                        </b>
                        <span className="ellipsis">{v.scene.title}</span>
                        {!!v.data.unassigned && <i />}
                      </Button>
                      <Tooltip.Content>{title}</Tooltip.Content>
                    </Tooltip>
                  </Table.Column>
                )
              })}
            </Table.Header>
            <Table.Body>
              {visible.map((role, y) => {
                const current = start + y === row
                return (
                  <Table.Row
                    key={role.character.id}
                    id={role.character.id}
                    textValue={role.character.name}
                    style={tint(role.character.color)}
                  >
                    <Table.Cell>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="cp-name"
                        data-selected={current || undefined}
                        aria-label={t("relSelect") + " · " + role.character.name}
                        onPress={() => choose(start + y, column)}
                      >
                        <Portrait character={role.character} assets={assets} />
                        <span className="cp-id">
                          <b className="ellipsis" title={role.character.name}>
                            {role.character.name}
                          </b>
                          <small className="ellipsis">
                            {role.character.profile?.actor || role.character.profile?.role || t("character")}
                          </small>
                        </span>
                        <b>{role.lines}</b>
                      </Button>
                    </Table.Cell>
                    {visits.map((visit, i) => (
                      <Table.Cell
                        key={visit.step}
                        className={i + first === column || current ? "cp-axis" : ""}
                      >
                        <Cell
                          role={role}
                          visit={visit}
                          metric={metric}
                          active={current && i + first === column}
                          choose={() => choose(start + y, first + i)}
                        />
                      </Table.Cell>
                    ))}
                  </Table.Row>
                )
              })}
              <Table.Row id="cp:total" textValue={t("dvBase")} style={tint(rows[row].character.color)}>
                <Table.Cell>
                  <div className="cp-volume-name">
                    <span>{t("dvBase")}</span>
                    <b>{scope.lines}</b>
                  </div>
                </Table.Cell>
                {visits.map((visit, i) => {
                  const total = volume.sizes.get(visit.scene.id) ?? 0
                  const part = visit.cast.get(rows[row].person)?.lines ?? 0
                  const title =
                    visit.scene.title + " · " + rows[row].character.name + " " + part + " / " + total
                  return (
                    <Table.Cell key={visit.step}>
                      <Button
                        className="cp-volume"
                        variant="ghost"
                        size="sm"
                        onPress={() => choose(row, first + i)}
                        aria-label={title}
                      >
                        <span title={title}>{total}</span>
                        <i style={{ height: Math.max(1, Math.round((34 * total) / volume.max)) }}>
                          <i style={{ height: (total ? (100 * part) / total : 0) + "%" }} />
                        </i>
                      </Button>
                    </Table.Cell>
                  )
                })}
              </Table.Row>
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
      <div className="cp-legend row">
        {rows.length > pageRows && (
          <div className="row">
            <Icon label={t("relMapPrevious")} run={() => choose(start - pageRows, column)} disabled={!start}>
              <ChevronLeft />
            </Icon>
            <Users size={14} />
            {start + 1}–{start + visible.length} / {rows.length}
            <Icon
              label={t("relMapNext")}
              run={() => choose(start + pageRows, column)}
              disabled={start + visible.length >= rows.length}
            >
              <ChevronRight />
            </Icon>
          </div>
        )}
        {scope.visits.length > pageColumns && (
          <div className="row">
            <Icon label={t("readerPrevPage")} disabled={!first} run={() => choose(row, first - pageColumns)}>
              <ChevronLeft />
            </Icon>
            {t(test ? "cpVisited" : "scenes")} {first + 1}–{first + visits.length} / {scope.visits.length}
            <Icon
              label={t("readerNextPage")}
              disabled={first + visits.length >= scope.visits.length}
              run={() => choose(row, first + pageColumns)}
            >
              <ChevronRight />
            </Icon>
          </div>
        )}
        <span>
          <Mic />
          {t("cpSpoken")}
        </span>
        <span>
          <Ear />
          {t("cpHeard")}
        </span>
        <span>
          <Circle />
          {t("cpSilent")}
        </span>
        <span>
          <i className="cp-dot" />
          {t("cpAway")}
        </span>
        {!!scope.overlaps && (
          <span className="cp-warn">
            <TriangleAlert />
            {t("cpOverlap")} · {scope.overlaps}
          </span>
        )}
      </div>
    </>
  )
}
