import { useState } from "react"
import { Button, Input } from "@heroui/react"
import { ArrowLeft, ChevronRight, Search, X, MapPin, Pentagon, Route, Clapperboard } from "lucide-react"
import { useT } from "./i18n"
import { Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { planKinds, toggleRows, type Scope, type Item, type Catalog } from "./planSelection"
import type { Paper } from "./planSheets"

const kinds = { scenes: Clapperboard, spot: MapPin, path: Route, zone: Pentagon }

type Props = {
  catalog: Catalog
  scope: Scope
  update: (next: Scope) => void
  rows: Item[]
  total: number
  grid: boolean
  setGrid: (v: boolean) => void
  fullPage: boolean
  layout: (fullPage: boolean) => void
  paper: Paper
  setPaper: (p: Paper) => void
  done: () => void
}
export function PlanOptions({
  catalog,
  scope,
  update,
  rows,
  total,
  grid,
  setGrid,
  fullPage,
  layout,
  paper,
  setPaper,
  done,
}: Props) {
  const t = useT(),
    [detail, show] = useState(false),
    [query, filter] = useState("")
  const { floors } = catalog
  const names = new Map(floors.map((f) => [f.id, f.name || t("atMain")]))
  const toggle = (label: string, list: Item[]) => {
    const selected = list.filter((r) => !scope.excluded.has(r.key)).length
    return (
      <SelectionMark
        caption
        label={label}
        checked={selected > 0 && selected === list.length}
        partial={selected > 0 && selected !== list.length}
        set={(v) =>
          update({
            ...scope,
            excluded: toggleRows(
              scope.excluded,
              list.map((r) => r.key),
              !v,
            ),
          })
        }
      />
    )
  }
  const term = query.trim().toLowerCase()
  const items = detail
    ? rows.filter(
        (r) =>
          !term || [r.name, names.get(r.floor), t(planKinds[r.kind])].join(" ").toLowerCase().includes(term),
      )
    : []
  return (
    <aside className="lp-options">
      <div className="row lp-section-heading">
        {detail && (
          <Icon label={t("lpScope")} run={() => show(false)}>
            <ArrowLeft />
          </Icon>
        )}
        <strong>{t(detail ? "lpSelect" : "lpScope")}</strong>
        <span className="spacer" />
        <small>
          {total} / {rows.length}
        </small>
        <Icon label={t("close")} className="lp-dismiss" run={done}>
          <X />
        </Icon>
      </div>
      {detail ? (
        <div className="lp-filters">
          <div className="row search">
            <Search size={14} />
            <Input
              placeholder={t("filter")}
              aria-label={t("filter")}
              value={query}
              onChange={(e) => filter(e.target.value)}
            />
            {query && (
              <Icon label={t("clear")} run={() => filter("")}>
                <X />
              </Icon>
            )}
          </div>
          {items.length > 0 && (
            <div className="row lp-check">
              {toggle(t("findInclude"), items)}
              <small>{items.length}</small>
            </div>
          )}
        </div>
      ) : null}
      <div className="lp-option-scroll" key={detail ? "items" : "floors"}>
        {detail ? (
          <div className="lp-items">
            {!items.length && <p>{t("noResults")}</p>}
            <Windowed key={term} items={items} label={t("lpSelect")} size={40}>
              {(r) => (
                <div className="lp-item" key={r.key}>
                  {toggle(r.name, [r])}
                  <small className="ellipsis">
                    {names.get(r.floor)} · {t(planKinds[r.kind])}
                  </small>
                </div>
              )}
            </Windowed>
          </div>
        ) : (
          <>
            <section>
              <div className="row lp-paper-size">
                <strong>{t("spPaper")}</strong>
                <span className="spacer" />
                {(["a4", "letter"] as Paper[]).map((p) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    key={p}
                    aria-pressed={p === paper}
                    onPress={() => setPaper(p)}
                  >
                    {p === "a4" ? "A4" : "US Letter"}
                  </Button>
                ))}
              </div>
              <SelectionMark caption checked={fullPage} set={layout} label={t("lpFull")} />
            </section>
            <section>
              <div className="row lp-check">
                <SelectionMark
                  label={t("lpAll")}
                  caption
                  partial={!!scope.floors.size && scope.floors.size !== floors.length}
                  checked={scope.floors.size === floors.length}
                  set={(v) => update({ ...scope, floors: new Set(v ? floors.map((f) => f.id) : []) })}
                />
                <small>
                  {scope.floors.size} / {floors.length}
                </small>
              </div>
              <div className="lp-levels">
                {floors.map((f) => (
                  <div key={f.id} className="row lp-check">
                    <SelectionMark
                      caption
                      checked={scope.floors.has(f.id)}
                      label={names.get(f.id)!}
                      set={(v) => update({ ...scope, floors: toggleRows(scope.floors, [f.id], v) })}
                    />
                    <small>{f.count}</small>
                  </div>
                ))}
              </div>
            </section>
            {!!rows.length && (
              <section>
                <strong>{t("atViews")}</strong>
                {(Object.keys(kinds) as Item["kind"][]).map((k) => {
                  const list = rows.filter((r) => r.kind === k)
                  const Symbol = kinds[k]
                  return list.length ? (
                    <div key={k} className="row lp-check">
                      {toggle(t(planKinds[k]), list)}
                      <Symbol size={14} />
                      <small>
                        {list.filter((r) => !scope.excluded.has(r.key)).length} / {list.length}
                      </small>
                    </div>
                  ) : null
                })}
                <Button size="sm" variant="tertiary" className="lp-choose" onPress={() => show(true)}>
                  {t("lpSelect")}
                  <ChevronRight size={14} />
                </Button>
              </section>
            )}
            <section>
              <strong>{t("lpInclude")}</strong>
              <SelectionMark caption label={t("lpGrid")} checked={grid} set={setGrid} />
              {(["artwork", "choices", "links", "notes"] as const).map((k) => (
                <SelectionMark
                  key={k}
                  caption
                  label={t(
                    ({ artwork: "lpArt", choices: "atTrails", links: "lpLinks", notes: "lpNotes" } as const)[
                      k
                    ],
                  )}
                  checked={scope[k]}
                  set={(v) => update({ ...scope, [k]: v })}
                />
              ))}
              <p className="lp-disclosure">{t("lpNotice")}</p>
            </section>
          </>
        )}
      </div>
    </aside>
  )
}
