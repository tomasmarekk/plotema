import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Button, Pagination, Table, TextArea } from "@heroui/react"
import { ArrowLeft, ArrowUpRight, ClipboardPaste, Plus, Table2 } from "lucide-react"
import { useT, useGridLabels } from "./i18n"
import { sceneLabel, type Project, type Scene } from "./model"
import { validTitle, type GroupEntry } from "./outline"
import {
  applyTable,
  fields,
  labels,
  stepCell,
  tableRows,
  type FieldName,
  type SceneCell,
  type Report,
} from "./sceneTableModel"
import SceneTablePaste, { type PasteTarget } from "./SceneTablePaste"
import { GroupField } from "./GroupDialogs"
import { StatusIcon } from "./ui"
import "./sceneTable.css"

export type CellDraft = { cell: SceneCell; text: string; invalid: boolean }
type Props = {
  cellDraft?: (draft?: CellDraft) => void
  project: Project
  scene: Scene
  choose: (id: string) => void
  go: (id: string) => void
  change: (p: Project) => void
  groups: GroupEntry[]
  scope: string
  group: (id: string) => void
  matches?: Set<string>
  empty: ReactNode
  search: ReactNode
  clear: () => void
  close: () => void
  flush: () => Promise<Project>
}

const size = 40

function cast(scene: Scene, names: Map<string, string>) {
  const people = new Set(scene.castIds)
  for (const block of scene.blocks) {
    if (block.speaker) people.add(block.speaker)
    if (block.meta?.listener) people.add(block.meta.listener)
  }
  return [...people]
    .map((id) => names.get(id))
    .filter(Boolean)
    .join(", ")
}

export default function SceneTable({
  cellDraft,
  project,
  scene,
  choose,
  go,
  change,
  groups,
  scope,
  group,
  matches,
  empty,
  search,
  clear,
  close,
  flush,
}: Props) {
  const t = useT(),
    l = useGridLabels()
  const entry = groups.find((e) => e.group.id === scope)
  const parent = entry?.group.id ?? ""
  const rows = useMemo(() => tableRows(project, groups, parent, matches), [project, groups, parent, matches])
  const people = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const places = useMemo(() => new Map(project.locations?.map((c) => [c.id, c.name])), [project.locations])
  const [column, setColumn] = useState<FieldName>("title")
  const [draft, write] = useState<{ cell: SceneCell; text: string }>()
  const [notice, warn] = useState("")
  const [paste, show] = useState<PasteTarget>()
  const [pending, seek] = useState<SceneCell>()
  const editor = useRef<HTMLTextAreaElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const cancel = useRef(false)
  const index = Math.max(
    0,
    rows.findIndex((r) => r.scene.id === scene.id),
  )
  const active = rows[index]?.scene
  const start = Math.floor(index / size) * size
  const visible = rows.slice(start, start + size)
  const value = active?.[column] ?? ""
  const writing = draft?.cell.id === active?.id && draft?.cell.field === column ? draft : undefined
  const invalid = !!writing && column === "title" && !validTitle(writing.text.trim())
  useLayoutEffect(() => {
    if (!cellDraft || !writing || writing.text === value) return
    cellDraft({ ...writing, invalid })
    return () => cellDraft()
  }, [cellDraft, writing, value, invalid])
  const address = active ? String.fromCharCode(65 + fields.indexOf(column)) + (rows[index].index + 1) : "—"
  function focus(cell: SceneCell) {
    choose(cell.id)
    setColumn(cell.field)
    seek(cell)
  }
  useLayoutEffect(() => {
    if (!pending) return
    seek(undefined)
    if (pending.id !== active?.id || pending.field !== column) return
    editor.current?.focus()
    editor.current?.select()
  }, [pending, active, column])
  useLayoutEffect(() => {
    const area = grid.current
    if (!area) return
    const observer = new ResizeObserver(() => {
      const cell = area.querySelector<HTMLElement>('[data-current="true"]')
      if (!cell) return
      const box = area.getBoundingClientRect(),
        rect = cell.getBoundingClientRect()
      const top = box.top + (area.querySelector("thead")?.getBoundingClientRect().height ?? 0)
      const left = box.left + (area.querySelector("th")?.getBoundingClientRect().width ?? 0)
      if (rect.top < top) area.scrollTop += rect.top - top
      else if (rect.bottom > box.bottom) area.scrollTop += rect.bottom - box.bottom
      if (rect.left < left) area.scrollLeft += rect.left - left
      else if (rect.right > box.right) area.scrollLeft += Math.min(rect.right - box.right, rect.left - left)
    })
    observer.observe(area)
    return () => observer.disconnect()
  }, [active?.id, column, index])
  function finish() {
    write(undefined)
    if (cancel.current) {
      cancel.current = false
      return
    }
    if (!active || !writing) return
    if (invalid) {
      warn(t("siBadName"))
      return
    }
    const next = column === "title" ? writing.text.trim() : writing.text
    if (next !== value) {
      const scenes = project.scenes.slice()
      scenes[rows[index].index] = { ...active, [column]: next }
      change({ ...project, scenes })
    }
  }
  function startPaste(text?: string) {
    if (active) show({ kind: "existing", rows, start: { id: active.id, field: column }, text })
  }
  function apply(report: Report) {
    const next = applyTable(project, report)
    if (next === project) throw { code: "staleEdit" }
    change(next)
    if (report.group !== undefined) {
      clear()
      setColumn("title")
    }
    choose(next.scenes[report.rows[0].index].id)
    show(undefined)
  }
  return (
    <section className="structure-view sct" aria-label={t("stTable")}>
      <div className="structure-bar row">
        <Button variant="ghost" size="sm" onPress={close}>
          <ArrowLeft />
          {t("structure")}
        </Button>
        <strong>
          <Table2 size={15} />
          {t("stTable")}
        </strong>
        {!!groups.length && (
          <div className="sct-scope">
            <GroupField
              choices={groups}
              value={parent}
              label={t("ptGroups")}
              root={t("cbAll")}
              select={(id) => {
                group(id)
                const next = tableRows(project, groups, id, matches)[0]
                if (next) choose(next.scene.id)
              }}
            />
          </div>
        )}
        <span className="spacer" />
        {search}
        <Button
          variant="secondary"
          size="sm"
          onPress={() =>
            show({ kind: "append", group: parent, name: entry?.path.join(" / ") ?? t("groupRoot") })
          }
        >
          <Plus />
          {t("stAdd")}
        </Button>
      </div>
      <div className="sct-editor">
        <div className="sct-address">
          <strong>{address}</strong>
          <small>{t(labels[column])}</small>
        </div>
        <TextArea
          ref={editor}
          aria-label={t("cwEdit")}
          aria-invalid={invalid}
          dir="auto"
          rows={2}
          disabled={!active}
          value={writing?.text ?? value}
          onFocus={() => warn("")}
          onChange={(e) => {
            if (active) write({ cell: { id: active.id, field: column }, text: e.target.value })
          }}
          onBlur={finish}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text/plain")
            if (!writing && (text.includes("\t") || (column === "title" && /[\n\r]/.test(text)))) {
              e.preventDefault()
              startPaste(text)
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            const key = e.key.toLowerCase()
            if ((e.metaKey || e.ctrlKey) && (key === "z" || key === "y") && writing) {
              e.stopPropagation()
              return
            }
            if ((e.metaKey || e.ctrlKey) && key === "s") {
              e.preventDefault()
              e.stopPropagation()
              if (!invalid) {
                e.currentTarget.blur()
                void flush().catch(() => {})
              }
              return
            }
            if (e.key === "Escape") {
              e.preventDefault()
              e.stopPropagation()
              cancel.current = true
              e.currentTarget.blur()
            } else if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && writing)) {
              e.preventDefault()
              e.stopPropagation()
              if (invalid) return
              const next = stepCell(
                rows,
                index,
                column,
                e.key === "Enter" ? fields.length : e.shiftKey ? -1 : 1,
              )
              e.currentTarget.blur()
              if (next) focus(next)
            }
          }}
        />
        <Button size="sm" variant="ghost" isDisabled={!active} onPress={() => startPaste()}>
          <ClipboardPaste />
          {t("cwPaste")}
        </Button>
      </div>
      {(notice || invalid) && (
        <div role="alert" className="sct-error">
          {invalid ? t("siBadName") : notice}
        </div>
      )}
      <Table variant="secondary" className="sct-grid">
        <Table.ScrollContainer ref={grid}>
          <Table.Content aria-label={t("stTable")}>
            <Table.Header>
              <Table.Column id="number" isRowHeader>
                #
              </Table.Column>
              {fields.map((f, i) => (
                <Table.Column id={f} key={f}>
                  <small>{String.fromCharCode(65 + i)}</small>
                  {t(labels[f])}
                </Table.Column>
              ))}
              <Table.Column id="location">{t("location")}</Table.Column>
              <Table.Column id="cast">{t("cbCast")}</Table.Column>
            </Table.Header>
            <Table.Body renderEmptyState={() => empty}>
              {visible.map(({ scene: s, index: i, group: path }) => {
                const location = places.get(s.locationId ?? "")
                const names = cast(s, people)
                const num = sceneLabel(s, i)
                return (
                  <Table.Row key={s.id} id={s.id} textValue={s.title} data-current-row={s === active}>
                    <Table.Cell>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("cbOpen") + " · " + s.title}
                        onPress={() => go(s.id)}
                      >
                        <StatusIcon status={s.status} />
                        <span className="ellipsis">{num}</span>
                        <ArrowUpRight />
                      </Button>
                    </Table.Cell>
                    {fields.map((field) => {
                      const selected = s === active && column === field
                      const text = selected && writing ? writing.text : s[field]
                      return (
                        <Table.Cell key={field} data-current={selected} data-field={field}>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={num + " · " + t(labels[field])}
                            onPress={() => focus({ id: s.id, field })}
                          >
                            <span className="ellipsis" dir="auto" title={text}>
                              {text || "—"}
                            </span>
                            {field === "title" && (path || s.omitted) && (
                              <small title={path} className="ellipsis">
                                {[s.omitted ? t("spOmitted") : "", path].filter(Boolean).join(" · ")}
                              </small>
                            )}
                          </Button>
                        </Table.Cell>
                      )
                    })}
                    <Table.Cell>
                      <span className="ellipsis" title={location} dir="auto">
                        {location || "—"}
                      </span>
                    </Table.Cell>
                    <Table.Cell>
                      <span className="ellipsis" title={names} dir="auto">
                        {names || "—"}
                      </span>
                    </Table.Cell>
                  </Table.Row>
                )
              })}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
        <Table.Footer>
          <span className="sct-keys">{t("stControls")}</span>
          <span className="spacer" />
          <Pagination size="sm" aria-label={t("scenes")}>
            <Pagination.Summary>
              {rows.length ? start + 1 : 0}–{start + visible.length} / {rows.length}
            </Pagination.Summary>
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  isDisabled={!start}
                  aria-label={l("previous")}
                  onPress={() => choose(rows[start - size].scene.id)}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  isDisabled={start + size >= rows.length}
                  aria-label={l("next")}
                  onPress={() => choose(rows[start + size].scene.id)}
                >
                  <Pagination.NextIcon />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination>
        </Table.Footer>
      </Table>
      {paste && (
        <SceneTablePaste project={project} target={paste} close={() => show(undefined)} apply={apply} />
      )}
    </section>
  )
}
