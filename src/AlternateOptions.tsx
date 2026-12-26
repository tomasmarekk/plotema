import { useLayoutEffect, useRef, useState } from "react"
import { Button, Input, Label, TextField, TextArea } from "@heroui/react"
import {
  ChevronDown,
  Copy,
  Ellipsis,
  Layers2,
  LockKeyhole,
  Pencil,
  Plus,
  Users,
  Star,
  Square,
  SquareCheck,
  Trash2,
} from "lucide-react"
import { useT } from "./i18n"
import { Icon, Menu, SelectionMark, Popup } from "./ui"
import { Windowed } from "./Windowed"
import { Emphasized } from "./Emphasized"
import { byline } from "./historyModel"
import {
  lineNumber,
  lineMatches,
  canSave,
  applyProblem,
  alternateEmphasis,
  type Line,
  type LineRow,
  type Alternate,
  type Draft,
  type AltFilter,
} from "./alternateModel"

export function LineRows({
  rows,
  selected,
  picked,
  open,
  busy,
}: {
  rows: LineRow[]
  selected?: string
  picked?: ReadonlyMap<string, Alternate>
  open: (id: string) => void
  busy: boolean
}) {
  const t = useT()
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [selected, rows])
  return !rows.length ? (
    <p className="alt-hint">{t("noResults")}</p>
  ) : (
    <Windowed
      items={rows}
      label={t("lines")}
      size={20}
      initialIndex={rows.findIndex((l) => l.id === selected)}
    >
      {(line) => (
        <Button
          variant="ghost"
          key={line.id}
          size="sm"
          isDisabled={busy}
          ref={line.id === selected ? ref : undefined}
          className="alt-line"
          aria-pressed={selected === line.id}
          onPress={() => open(line.id)}
        >
          <small>
            <span className="ellipsis">
              {lineNumber(line)}
              {line.scene && " · "}
              {line.scene?.title ?? t("revMissing")}
            </span>
            {picked?.has(line.id) && <SquareCheck size={14} aria-label={t("altPicked")} />}
            {line.summary?.preferred && <Star size={12} fill="currentColor" aria-label={t("altPreferred")} />}
          </small>
          <strong>
            <span className="ellipsis">{line.cue}</span>
            {line.summary && <span className="alt-n">{line.summary.count}</span>}
          </strong>
          <span className="alt-excerpt" dir="auto">
            <Emphasized
              text={line.text || (line.scene ? (line.kind === "choices" ? t("continue") : "—") : line.id)}
              emphasis={line.emphasis}
            />
          </span>
        </Button>
      )}
    </Windowed>
  )
}

export function AddLine({
  all,
  open,
  close,
}: {
  all: ReadonlyMap<string, Line>
  open: (id: string) => void
  close: () => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const rows = Array.from(all.values()).filter((l) => l.scene && !l.scene.omitted && lineMatches(l, query))
  return (
    <Popup title={t("altAdd")} close={close} wide>
      <TextField fullWidth autoFocus aria-label={t("search")} value={query} onChange={search}>
        <Input placeholder={t("search")} maxLength={240} />
      </TextField>
      <div className="alt-search">
        <LineRows key={query} rows={rows} open={open} busy={false} />
      </div>
    </Popup>
  )
}
const filters: AltFilter[] = ["all", "altPreferred", "altMine", "altTeam", "altMissing"]
export function LineBrowser({
  scoped,
  query,
  search,
  filter,
  narrow,
  rows,
  selected,
  picked,
  open,
  add,
  busy,
}: {
  query: string
  search: (s: string) => void
  scoped: boolean
  filter: AltFilter
  narrow: (f: AltFilter) => void
  rows: LineRow[]
  selected?: string
  picked: ReadonlyMap<string, Alternate>
  open: (id: string) => void
  add: () => void
  busy: boolean
}) {
  const t = useT()
  return (
    <section className="alt-list">
      <header>
        <TextField fullWidth aria-label={t("altFind")} value={query} onChange={search} isDisabled={busy}>
          <Input placeholder={t("search")} title={t("altFind")} maxLength={240} />
        </TextField>
        <div className="alt-filter">
          <Menu
            items={filters.filter((id) => !scoped || id !== "altMissing").map((id) => ({ id, label: t(id) }))}
            label={t("filter")}
            select={(s) => {
              if (!busy) narrow(s as AltFilter)
            }}
          >
            {t(filter)} · {rows.length}
            <ChevronDown />
          </Menu>
          <Icon label={t("altAdd")} run={add} disabled={busy}>
            <Plus />
          </Icon>
        </div>
      </header>
      <div className="alt-lines">
        <LineRows
          key={filter + "-" + query + "-" + selected}
          rows={rows}
          selected={selected}
          picked={picked}
          open={open}
          busy={busy}
        />
      </div>
    </section>
  )
}

export type Editing = { lineId: string; initial: Draft; value: Draft; item?: Alternate; copied?: Alternate }
export function AlternateForm({
  edit,
  set,
  busy,
  save,
  cancel,
  original,
}: {
  edit: Editing
  set: (next: Editing) => void
  busy: boolean
  save: () => void
  cancel: () => void
  original?: string
}) {
  const t = useT()
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const field = input.current
    if (!field) return
    // At narrow widths the preview moves below this form. WebKit can
    // otherwise retain the scroll offset of the New alternate button.
    field.focus({ preventScroll: true })
    field.select()
    field.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [])
  const { value } = edit
  const update = (patch: Partial<Draft>) => set({ ...edit, value: { ...value, ...patch } })
  const valid = canSave(value)
  return (
    <section
      className="alt-compose"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault()
          if (valid && !busy) save()
        }
      }}
    >
      <h3>{t(edit.item ? "altEdit" : "altNew")}</h3>
      <TextField fullWidth isDisabled={busy} value={value.text} onChange={(text) => update({ text })}>
        <Label>{t("altText")}</Label>
        <TextArea className="alt-wording" ref={input} dir="auto" rows={5} />
      </TextField>
      {original !== undefined && (
        <Button
          size="sm"
          variant="ghost"
          isDisabled={busy || original === value.text}
          onPress={() => update({ text: original })}
        >
          {t("altOriginal")}
        </Button>
      )}
      <TextField fullWidth isDisabled={busy} value={value.note} onChange={(note) => update({ note })}>
        <Label>{t("altNote")}</Label>
        <TextArea dir="auto" rows={3} />
      </TextField>
      <SelectionMark
        label={t("altShare")}
        caption
        checked={value.shared}
        set={(shared) => {
          if (!busy) update({ shared })
        }}
      />
      {!valid && (
        <p role="alert">
          {t("invalid")} · {new TextEncoder().encode(value.text).length} / 65,536 · {[...value.note].length} /
          2,000
        </p>
      )}
      <footer>
        <Button size="sm" variant="tertiary" onPress={cancel} isDisabled={busy}>
          {t("cancel")}
        </Button>
        <Button
          size="sm"
          isDisabled={busy || !valid}
          onPress={save}
          aria-keyshortcuts="Control+Enter Meta+Enter"
        >
          {t("altSave")}
        </Button>
      </footer>
    </section>
  )
}

export function AlternateList({
  line,
  options,
  active,
  picked,
  limit,
  busy,
  inspect,
  write,
  reuse,
  remove,
  prefer,
  pick,
}: {
  line: Line
  options: Alternate[]
  active?: Alternate
  picked?: Alternate
  limit: boolean
  busy: boolean
  inspect: (id: string) => void
  write: (a?: Alternate, copy?: boolean) => void
  reuse: (a: Alternate) => void
  remove: (a: Alternate) => void
  prefer: (a: Alternate) => void
  pick: (a: Alternate) => void
}) {
  const t = useT()
  return (
    <section className="alt-stack">
      <header>
        <strong>
          {t("altCount")} · {options.length}
        </strong>
        {line.scene && !line.scene.omitted && (
          <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => write()}>
            <Plus />
            {t("altNew")}
          </Button>
        )}
      </header>
      <div className="alt-options">
        {!options.length && (
          <div className="alt-empty">
            <Layers2 />
            <p>{t("altEmpty")}</p>
          </div>
        )}
        <Windowed
          items={options}
          label={t("altCount")}
          size={12}
          initialIndex={options.findIndex((o) => o.altId === active?.altId)}
        >
          {(a, i) => {
            const preferred = a.preferred
            const chosen = picked?.altId === a.altId
            const problem = applyProblem(line, a)
            const Visibility = a.shared ? Users : LockKeyhole
            const Mark = chosen ? SquareCheck : Square
            return (
              <article key={a.altId} data-active={active?.altId === a.altId} data-chosen={chosen}>
                <header>
                  <small>{String(i + 1).padStart(2, "0")}</small>
                  <Icon
                    label={t(preferred ? "altUnprefer" : "altPrefer")}
                    run={() => prefer(a)}
                    disabled={busy}
                    className={preferred ? "alt-star" : ""}
                  >
                    <Star fill={preferred ? "currentColor" : "none"} />
                  </Icon>
                  <small className="ellipsis" title={t(a.shared ? "altTeam" : "altPersonal")}>
                    <Visibility size={13} aria-label={t(a.shared ? "altTeam" : "altPersonal")} />{" "}
                    {byline(a.author, t)}
                  </small>
                  <span className="spacer" />
                  {a.owned && (
                    <Icon label={t("altEdit")} run={() => write(a)} disabled={busy}>
                      <Pencil />
                    </Icon>
                  )}
                  <Menu
                    style="tool"
                    items={[
                      ...(line.scene && !line.scene.omitted
                        ? [{ id: "duplicate", label: t("duplicate"), icon: <Copy /> }]
                        : []),
                      { id: "reuse", label: t("altReuse"), icon: <Copy /> },
                      ...(a.owned
                        ? [{ id: "delete", label: t("altDelete"), icon: <Trash2 />, danger: true }]
                        : []),
                    ]}
                    label={t("more")}
                    select={(id) => {
                      if (!busy) {
                        if (id === "duplicate") write(a, true)
                        else if (id === "reuse") reuse(a)
                        else remove(a)
                      }
                    }}
                  >
                    <Ellipsis />
                  </Menu>
                </header>
                <Button
                  size="sm"
                  className="alt-read"
                  variant="ghost"
                  isDisabled={busy}
                  aria-pressed={active?.altId === a.altId}
                  onPress={() => inspect(a.altId)}
                >
                  <span dir="auto">
                    <Emphasized
                      text={a.text || (a.kind === "choices" ? t("continue") : "—")}
                      emphasis={alternateEmphasis(line, a)}
                    />
                  </span>
                  {a.note && <small dir="auto">{a.note}</small>}
                </Button>
                {problem ? (
                  <small className="alt-problem">{t(problem)}</small>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="alt-pick"
                    isDisabled={busy || (!picked && limit)}
                    aria-pressed={chosen}
                    onPress={() => pick(a)}
                  >
                    <Mark />
                    {t(chosen ? "altPicked" : "altPick")}
                  </Button>
                )}
              </article>
            )
          }}
        </Windowed>
      </div>
      {options.length > 0 && <p className="alt-hint">{t("altPickHint")}</p>}
    </section>
  )
}
