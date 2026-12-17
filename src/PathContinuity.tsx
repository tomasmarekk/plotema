import { useMemo } from "react"
import { Button } from "@heroui/react"
import { ArrowUpLeft, ChevronDown, Filter, TriangleAlert, Pencil } from "lucide-react"
import { useT } from "./i18n"
import { number, type Project } from "./model"
import type { TestIndex } from "./storyTests"
import type { Pair, Paths } from "./pathComparison"
import {
  compareContinuity,
  filterContinuity,
  visitFilters,
  type ContinuityRow,
  type VisitScope,
  type VisitState,
} from "./pathContinuityModel"
import { Menu, Icon } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"

type Props = {
  project: Project
  snapshots: Pair<VisitState>
  at: Pair<number>
  write: (side: 0 | 1, step: number, block?: string) => void
  paths: Paths
  index: TestIndex
  jump: (side: 0 | 1, step: number) => void
  scope: VisitScope
  choose: (scope: VisitScope) => void
  search: string
  update: (q: string) => void
}

function Value({
  row,
  side,
  paths,
  index,
  jump,
  write,
  at,
}: Pick<Props, "paths" | "index" | "jump" | "write" | "at"> & { row: ContinuityRow; side: 0 | 1 }) {
  const t = useT()
  const letter = side === 0 ? "A" : "B"
  const { before, changes, from, source, issues, block } = row.cells[side]
  const origin = from === undefined ? undefined : index.scenes.get(paths[side].scenes[from])?.scene.title
  const context = [letter, row.name, row.subject].join(" · ")
  const turn = row.group === "caTitle" ? changes[0] : undefined
  const link = (id: string, step: number, caption?: string) => (
    <Icon
      className="pd-edit"
      label={[letter, t("rsLaunch"), row.name, row.subject, number(step), caption].join(" · ")}
      run={() => write(side, step, id)}
    >
      <Pencil />
    </Icon>
  )
  return (
    <div className="pd-cell" data-side={letter}>
      <div className="pd-value">
        <span className="pd-letter">{letter}</span>
        <span className="pd-before" dir="auto" title={t("caArrival")}>
          {before.text}
        </span>
        {turn && (
          <span className="pd-turn" title={t("caAfter")}>
            → {turn.text}
          </span>
        )}
      </div>
      {from === undefined ? (
        <small>{t("wctInitial")}</small>
      ) : (
        <div className="pd-origin">
          <Button
            className="pd-source"
            variant="ghost"
            size="sm"
            aria-label={[context, t("caVia"), number(from), origin, source].filter(Boolean).join(" · ")}
            onPress={() => jump(side, from)}
          >
            <ArrowUpLeft />
            <span dir="auto">
              {number(from)} · {origin}
              {source && " · " + source}
            </span>
          </Button>
          {block && link(block, from, source)}
        </div>
      )}
      {turn && <small className="pd-turn-title">{turn.title}</small>}
      {!turn && changes.length > 0 && (
        <div className="pd-effects">
          <Windowed items={changes} size={3} label={context + " · " + t("pvHere")}>
            {(change, i) => (
              <div key={i} className="pd-effect">
                <span aria-hidden>→</span>
                <span dir="auto">
                  {change.text}
                  {change.title && <small>{change.title}</small>}
                </span>
              </div>
            )}
          </Windowed>
        </div>
      )}
      {issues.length > 0 && (
        <div className="pd-problems">
          <Windowed items={issues} size={2} label={context + " · " + t("qrReview")}>
            {(issue) => (
              <div key={issue.event} className="pd-issue">
                <TriangleAlert aria-label={t("qrReview")} />
                <span>
                  {issue.line && row.group !== "caTitle" && issue.line + " · "}
                  {t("qaExpected")} {issue.expected}
                  <small>
                    {" "}
                    · {t("playActual")} {issue.actual}
                  </small>
                </span>
                {issue.block && link(issue.block, at[side], issue.line)}
              </div>
            )}
          </Windowed>
        </div>
      )}
    </div>
  )
}

export function PathContinuity({
  project,
  snapshots: [a, b],
  paths,
  index,
  jump,
  write,
  at,
  scope,
  choose,
  search,
  update,
}: Props) {
  const t = useT()
  const rows = useMemo(
    () => ("limited" in a || "limited" in b ? undefined : compareContinuity(project, [a, b], t)),
    [project, a, b, t],
  )
  const { groups, counts } = useMemo(() => filterContinuity(rows ?? [], search, scope), [rows, scope, search])
  if (!rows)
    return (
      <p className="pd-empty" role="alert">
        {t("pvLimit")}
      </p>
    )
  return (
    <>
      <div className="pd-filters pd-review">
        <WorldSearch label={t("pvFind")} value={search} update={update} />
        <Menu
          label={t("filter")}
          style="pd-scope"
          items={visitFilters.map((key) => ({ id: key, label: t(key) + " · " + counts[key] }))}
          select={(key) => choose(key as VisitScope)}
        >
          <Filter />
          <span className="ellipsis">
            {t(scope)} · {counts[scope]}
          </span>
          <ChevronDown />
        </Menu>
        {counts.qrReview > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="pd-warnings"
            aria-pressed={scope === "qrReview"}
            onPress={() => choose(scope === "qrReview" ? "cxDifferences" : "qrReview")}
          >
            <TriangleAlert />
            {t("qrReview")} · {counts.qrReview}
          </Button>
        )}
      </div>
      <div className="pd-results pd-continuity" key={JSON.stringify([scope, search])}>
        {!groups.size && (
          <div className="pd-empty">
            <p>{t(!search.trim() && scope === "cxDifferences" ? "pvSame" : "noResults")}</p>
            <Button
              variant="secondary"
              size="sm"
              onPress={() => {
                choose("all")
                update("")
              }}
            >
              {t("pdAll")}
            </Button>
          </div>
        )}
        {[...groups].map(([group, items]) => (
          <section className="pd-section" key={group} aria-label={t(group)}>
            <h3>
              {t(group)} <span>{items.length}</span>
            </h3>
            <Windowed items={items} label={t(group)} size={12}>
              {(row) => (
                <div key={row.id} className="pd-row" data-different={row.flags.cxDifferences}>
                  <div className="pd-term">
                    <strong dir="auto">{row.name}</strong>
                    <small dir="auto">{row.subject}</small>
                  </div>
                  {([0, 1] as const).map((side) => (
                    <Value key={side} {...{ side, row, paths, index, jump, write, at }} />
                  ))}
                </div>
              )}
            </Windowed>
          </section>
        ))}
      </div>
    </>
  )
}
