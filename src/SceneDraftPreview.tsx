import type { LocalScene, SceneDraftView } from "./draftJournal"
import { useT } from "./i18n"
import { sceneFields } from "./sceneDraft"
import { Windowed } from "./Windowed"

type Row = { id: string; label: string; before?: string; after?: string }
type Line = LocalScene["blocks"][number]

export function SceneDraftPreview({ view }: { view: SceneDraftView }) {
  const t = useT()
  const { script, base, latest, saved } = view
  const before = base?.scene
  const after = script.scene
  const stale = latest && base && latest.revision !== base.revision
  const rows: Row[] = []
  const describe = (line: Line, i: number) => {
    const name = base?.speakers[line.speaker] || latest?.speakers[line.speaker] || line.speaker
    return (
      [String(i + 1), t(line.kind), name].filter(Boolean).join(" · ") + "\n" + (line.text || t("wrEmpty"))
    )
  }
  for (const key of sceneFields) {
    if ((before?.[key] ?? "") !== after[key])
      rows.push({ id: key, label: t(key), before: before?.[key], after: after[key] })
  }
  const prior = new Map(before?.blocks.map((b, index) => [b.id, { b, index }]))
  // A single insertion must not mark every following line as moved.
  const kept = new Set(after.blocks.map((b) => b.id))
  const originalOrder = before?.blocks.filter((b) => kept.has(b.id)) ?? []
  let i = 0
  after.blocks.forEach((b, index) => {
    const old = prior.get(b.id)
    if (!old) {
      rows.push({ id: "b/" + b.id, label: t("added"), after: describe(b, index) })
      return
    }
    prior.delete(b.id)
    const moved = originalOrder[i++]?.id !== b.id
    const edited = b.kind !== old.b.kind || b.speaker !== old.b.speaker || b.text !== old.b.text
    if (moved || edited)
      rows.push({
        id: "b/" + b.id,
        label: t(edited ? "edited" : "revMoved"),
        before: describe(old.b, old.index),
        after: describe(b, index),
      })
  })
  for (const [id, { b, index }] of prior)
    rows.push({ id: "b/" + id, label: t("removed"), before: describe(b, index) })
  if (after.choiceLabels?.length) {
    const choices = new Map(before?.choices.map((choice, index) => [choice.id, { choice, index }]))
    for (const { id, label } of after.choiceLabels) {
      const prior = choices.get(id)
      rows.push({
        id: "choice/" + id,
        label: t("choiceLabel") + " " + (prior ? prior.index + 1 : id),
        before: prior && (prior.choice.label || t("continue")),
        after: label || t("continue"),
      })
    }
  }
  return (
    <div className="dr-scene">
      <h2>
        {t("scene")} {script.position + 1} · {after.title || before?.title || after.id}
      </h2>
      <p className="dr-hint">
        {saved
          ? t("drSaved")
          : !base
            ? t("drInvalid")
            : stale
              ? t("drSceneNewer") + " · #" + latest.revision
              : t("drSceneHint")}
      </p>
      <div className="merge-changes">
        <Windowed items={rows} label={t("changes")} size={20}>
          {(row) => (
            <article key={row.id}>
              <strong>{row.label}</strong>
              <div className="dr-columns">
                {row.before !== undefined && (
                  <section>
                    <small>
                      {t("mergeBase")} · #{base?.revision}
                    </small>
                    <p>{row.before}</p>
                  </section>
                )}
                {row.after !== undefined && (
                  <section>
                    <small>{t("mergeMine")}</small>
                    <p>{row.after}</p>
                  </section>
                )}
              </div>
            </article>
          )}
        </Windowed>
      </div>
    </div>
  )
}
