import { useMemo, useState } from "react"
import { Button, Input } from "@heroui/react"
import { ArrowUpRight, CornerDownRight, MapPin, Settings2 } from "lucide-react"
import { Windowed } from "./Windowed"
import { Icon } from "./ui"
import { useSheetPanel } from "./SheetGrid"
import { useT } from "./i18n"
import { label, visible, type Grid, type Setup, type Review } from "./sheetModel"
import type { Project, LineMeta } from "./model"

function Localized({ translations }: { translations: LineMeta["translations"] }) {
  return (
    <>
      {Object.entries(translations ?? {}).map(([locale, s]) => (
        <div className="si-translation" key={locale}>
          <code>{locale}</code>
          <span dir="auto">{s.text}</span>
        </div>
      ))}
    </>
  )
}
export function SheetResult({
  comparing,
  project: p,
  review,
  grid,
  draft,
  back,
}: {
  project: Project
  review: Review
  grid: Grid
  draft: Setup
  back: () => void
  comparing?: boolean
}) {
  const t = useT()
  const [index, select] = useState(0)
  const [panel, toggle] = useSheetPanel()
  const [term, filter] = useState("")
  const { characters, scenes, lineFields } = p
  const cast = useMemo(() => new Map(characters.map((c) => [c.id, c])), [characters])
  const positions = useMemo(() => new Map(scenes.map((s, i) => [s.id, i])), [scenes])
  const totals = useMemo(
    () =>
      scenes.reduce((c, s) => ({ lines: c.lines + s.blocks.length, choices: c.choices + s.choices.length }), {
        lines: 0,
        choices: 0,
      }),
    [scenes],
  )
  const list = useMemo(
    () =>
      scenes.filter((s) =>
        (s.title + " " + s.heading + " " + s.id).toLowerCase().includes(term.trim().toLowerCase()),
      ),
    [scenes, term],
  )
  const scene = scenes[index],
    where = p.locations?.find((l) => l.id === scene.locationId)
  const headings = grid.rows.find((r) => r.n === draft.header)
  const ignored = visible(grid)
    .filter((i) => !draft.links.some((l) => l.index === i))
    .map((i) => label(headings, i))
  const [origin, link] = useState<number>()
  const result = (i: number) => {
    select(i)
    link(undefined)
    if (innerWidth < 800) toggle(false)
  }
  return (
    <>
      {panel && (
        <aside className="si-options">
          <div className="si-panel-head row">
            <strong className="ellipsis">{p.title}</strong>
            <span className="spacer" />
            <Icon label={t("close")} run={() => toggle(false)}>
              <ArrowUpRight />
            </Icon>
          </div>
          <section>
            {[
              [t("scenes"), scenes.length],
              [t("characters"), characters.length],
              [t("lines"), totals.lines],
              [t("choices"), totals.choices],
              [t("castFields"), lineFields?.length ?? 0],
              [t("locSkip"), review.skipped],
            ].map(([key, n]) => (
              <div key={key} className="row">
                <span>{key}</span>
                <span className="spacer" />
                <b>{n}</b>
              </div>
            ))}
            <small>{t(comparing ? "cdHint" : "siNew")}</small>
            {review.regrouped && <small>{t("siRegroup")}</small>}
            {!!ignored.length && (
              <small className="si-dropped">
                {t("siIgnore")} · {ignored.map((n) => n.slice(0, 64)).join(", ")}
              </small>
            )}
            <Button variant="tertiary" size="sm" onPress={back}>
              {t("siColumns")}
            </Button>
          </section>
          <section className="si-scenes">
            <Input
              value={term}
              onChange={(e) => filter(e.target.value)}
              aria-label={t("filter")}
              placeholder={t("filter")}
            />
            {!list.length && <small>{t("noResults")}</small>}
            <Windowed
              key={term + "." + index}
              items={list}
              label={t("scenes")}
              size={36}
              initialIndex={list.indexOf(scene)}
            >
              {(s) => (
                <Button
                  size="sm"
                  key={s.id}
                  aria-current={s === scene ? "page" : undefined}
                  variant="ghost"
                  onPress={() => result(positions.get(s.id)!)}
                >
                  <code>{positions.get(s.id)! + 1}</code>
                  <span className="ellipsis" dir="auto">
                    {s.title}
                  </span>
                  <span className="spacer" />
                  <small>{s.blocks.length}</small>
                </Button>
              )}
            </Windowed>
          </section>
        </aside>
      )}
      <section className="si-view">
        <div className="si-tools row">
          <Icon label={t("settings")} run={() => toggle(!panel)} className={panel ? "si-active" : ""}>
            <Settings2 />
          </Icon>
          <strong className="ellipsis">
            {index + 1} · {scene.title}
          </strong>
          <span className="spacer" />
          {origin !== undefined && (
            <Button size="sm" variant="tertiary" onPress={() => result(origin)}>
              {t("back")} · {scenes[origin].title.slice(0, 24)}
            </Button>
          )}
          <Icon label={t("readerPrevPage")} disabled={!index} run={() => result(index - 1)}>
            <span>←</span>
          </Icon>
          <span>
            {index + 1} / {scenes.length}
          </span>
          <Icon
            label={t("readerNextPage")}
            disabled={index + 1 === scenes.length}
            run={() => result(index + 1)}
          >
            <span>→</span>
          </Icon>
        </div>
        <div className="si-result" key={scene.id}>
          <article>
            <div className="row wrap">
              <small>
                {t("scene")} {index + 1}
              </small>
              {where && (
                <small className="row">
                  <MapPin size={14} />
                  {where.name}
                </small>
              )}
            </div>
            <h2 dir="auto">{scene.title}</h2>
            {scene.heading && <h3 dir="auto">{scene.heading}</h3>}
            <Windowed items={scene.blocks} size={36} label={t("lines")}>
              {(b) => {
                const speaker = cast.get(b.speaker)
                const listener = cast.get(b.meta?.listener ?? "")
                return (
                  <div key={b.id} className="si-line">
                    <div className="row wrap">
                      {speaker ? (
                        <strong className="row">
                          <i style={{ background: speaker.color }} />
                          {speaker.name}
                        </strong>
                      ) : (
                        <small>{t(b.kind)}</small>
                      )}
                      {listener && <small>→ {listener.name}</small>}
                      <span className="spacer" />
                      {draft.links.some((l) => l.role === "lineId") && <code>{b.id}</code>}
                    </div>
                    {b.meta?.direction && <small dir="auto">{b.meta.direction}</small>}
                    <p dir="auto">{b.text}</p>
                    <Localized translations={b.meta?.translations} />
                    {b.meta?.assignee && (
                      <small>
                        {t("assignee")} · {b.meta.assignee}
                      </small>
                    )}
                    {b.meta?.tags && (
                      <small>
                        {t("tags")} · {b.meta.tags}
                      </small>
                    )}
                    {lineFields?.map(
                      (f) =>
                        b.meta?.values?.[f.id] !== undefined && (
                          <small key={f.id}>
                            {f.name} · {b.meta.values[f.id]}
                          </small>
                        ),
                    )}
                  </div>
                )
              }}
            </Windowed>
            {!!scene.choices.length && <h3>{t("choices")}</h3>}
            <Windowed items={scene.choices} size={20} label={t("choices")}>
              {(c) => {
                const next = positions.get(c.target)!
                return (
                  <div key={c.id} className="si-route">
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => {
                        select(next)
                        link(index)
                      }}
                    >
                      <CornerDownRight size={16} />
                      <span dir="auto">{c.label || t("continue")}</span>
                      <span className="spacer" />
                      <span>{scenes[next].title}</span>
                      <ArrowUpRight size={16} />
                    </Button>
                    <Localized translations={c.translations} />
                  </div>
                )
              }}
            </Windowed>
          </article>
        </div>
      </section>
    </>
  )
}
