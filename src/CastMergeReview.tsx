import { useMemo, useState } from "react"
import { Checkbox, Label, Tabs } from "@heroui/react"
import { AudioLines, CircleAlert, TriangleAlert } from "lucide-react"
import { Portrait } from "./CastPortrait"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { useT, type Key } from "./i18n"
import { sceneLabel, type Asset, type Character, type Project } from "./model"
import { fold } from "./navigation"
import {
  describeLosses,
  distinctNames,
  impactKeys,
  mergeFields,
  mergedLines,
  valueOf,
  type CastPreview,
  type CastSelection,
  type Field,
} from "./castMergeModel"

function Summary({ character: c, assets }: { character: Character; assets: Map<string, Asset> }) {
  const t = useT()
  const fields = (Object.keys(mergeFields) as Field[]).filter((f) => f !== "portrait" && valueOf(c, f).trim())
  return (
    <section className="cm-profile cm-part">
      <h3>{t("cmProfile")}</h3>
      <div className="cm-identity">
        <Portrait character={c} assets={assets} />
        <span>
          <strong dir="auto">{c.name}</strong>
          <code dir="ltr">{c.id}</code>
        </span>
      </div>
      <dl>
        {c.profile?.aliases && (
          <div>
            <dt>{t("castAliases")}</dt>
            <dd dir="auto">{c.profile.aliases}</dd>
          </div>
        )}
        {fields.map((f) => (
          <div key={f}>
            <dt>{t(mergeFields[f])}</dt>
            <dd dir="auto">{valueOf(c, f)}</dd>
          </div>
        ))}
        {c.profile?.fields?.map(({ name, value }, i) => (
          <div key={i}>
            <dt dir="auto">{name}</dt>
            <dd dir="auto">{value}</dd>
          </div>
        ))}
        {!!c.profile?.assetIds?.length && (
          <div>
            <dt>
              {t("castMedia")} · {c.profile.assetIds.length}
            </dt>
            {c.profile.assetIds.map((id) => (
              <dd key={id} dir="auto">
                {assets.get(id)?.name ?? id}
              </dd>
            ))}
          </div>
        )}
      </dl>
    </section>
  )
}

type Props = {
  project: Project
  preview: CastPreview
  selection: CastSelection
  assets: Map<string, Asset>
  acknowledged: boolean
  acknowledge: (v: boolean) => void
}

type Affected = ReturnType<typeof mergedLines>
function Lines({ project, selection, rows }: { project: Project; selection: CastSelection; rows: Affected }) {
  const t = useT()
  const [query, search] = useState("")
  const names = useMemo(() => distinctNames(project.characters), [project.characters])
  const removed = new Set(selection.removeIds)
  function name(id: string) {
    return names.get(id) ?? id
  }
  function roles(a: string, b: string) {
    return [a && name(a), b && name(b)].filter(Boolean).join(" → ") || "—"
  }
  const q = fold(query)
  const filtered = q
    ? rows.filter(({ scene, block: b }) =>
        fold(
          [
            scene.title,
            scene.productionNumber,
            b.id,
            b.text,
            name(b.speaker),
            name(b.meta?.listener ?? ""),
          ].join(" "),
        ).includes(q),
      )
    : rows
  return (
    <section className="cm-lines">
      <WorldSearch label={t("castLineFilter")} value={query} update={search} />
      {!filtered.length && <p>{t("noResults")}</p>}
      <Windowed key={query} label={t("cmLines")} items={filtered} size={12}>
        {({ block: b, scene, index, cleared }) => {
          const listener = b.meta?.listener ?? ""
          const after = (id: string) => (removed.has(id) ? selection.keepId : id)
          return (
            <article key={b.id}>
              <div className="cm-line-head">
                <strong>
                  {sceneLabel(scene, index)} · {scene.title}
                </strong>
                {b.timing?.audioId && <AudioLines size={15} aria-label={t("audio")} />}
              </div>
              <dl>
                <div>
                  <dt>{t("cmBefore")}</dt>
                  <dd>{roles(b.speaker, listener)}</dd>
                </div>
                <div>
                  <dt>{t("cmAfter")}</dt>
                  <dd>{roles(after(b.speaker), cleared ? "" : after(listener))}</dd>
                </div>
              </dl>
              <p dir="auto">{b.text}</p>
              <code>{b.id}</code>
            </article>
          )
        }}
      </Windowed>
    </section>
  )
}

export function CastMergeReview({ project, preview, selection, assets, acknowledged, acknowledge }: Props) {
  const t = useT()
  const [tab, open] = useState("impact")
  const lines = useMemo(() => mergedLines(project, preview), [project, preview])
  const dropped = useMemo(() => describeLosses(project, preview, selection), [project, preview, selection])
  const clips = lines.filter((l) => l.block.timing?.audioId).length
  const entries = (Object.keys(impactKeys) as (keyof typeof impactKeys)[]).flatMap((k) =>
    preview.impact[k] ? [{ key: impactKeys[k], count: preview.impact[k] }] : [],
  )
  const counts: { key: Key; count: number }[] = [...entries]
  if (clips) counts.push({ key: "cmCountClips", count: clips })
  return (
    <div className="cm-columns cm-review">
      <Summary character={preview.character} assets={assets} />
      <div className="cm-results cm-part">
        <Tabs selectedKey={tab} onSelectionChange={(v) => open(String(v))}>
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("cmReview")}>
              <Tabs.Tab id="impact">
                {t("cmImpact")}
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="lines">
                {t("cmLines")} · {lines.length}
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        {tab === "impact" ? (
          <>
            <dl className="cm-stats">
              {counts.map((item) => (
                <div key={item.key}>
                  <dt>{t(item.key)}</dt>
                  <dd>{item.count}</dd>
                </div>
              ))}
            </dl>
            {!counts.length && <p>{t("cmNoChanges")}</p>}
            {clips > 0 && (
              <p className="cm-warning">
                <AudioLines />
                {t("cmClipHint")}
              </p>
            )}
            {dropped.length > 0 && (
              <div className="cm-losses">
                <h3>
                  <TriangleAlert size={15} />
                  {t("cmRemoved")} · {dropped.length}
                </h3>
                {Object.entries(preview.losses).some(([k, ids]) => k !== "aliases" && ids.length > 0) && (
                  <p>{t("cmLossHint")}</p>
                )}
                {!!preview.losses.aliases.length && <p>{t("cmAliasHint")}</p>}
                <Windowed items={dropped} label={t("cmRemoved")} size={8}>
                  {(row, i) => (
                    <div className="cm-loss" key={i}>
                      <small>{t(row.key)}</small>
                      <b dir="auto">{row.title}</b>
                      <span dir="auto">{row.details}</span>
                    </div>
                  )}
                </Windowed>
                <Checkbox className="cm-ack" isSelected={acknowledged} onChange={acknowledge}>
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Label>{t("cmLossAck")}</Label>
                  </Checkbox.Content>
                </Checkbox>
              </div>
            )}
            <p className="cm-hint">
              <CircleAlert />
              <span>
                {t("cmExternal")} {!preview.losses.aliases.length && t("cmSpoilers")}
              </span>
            </p>
            <p className="cm-ready">{t("cmReady")}</p>
          </>
        ) : lines.length ? (
          <Lines project={project} selection={selection} rows={lines} />
        ) : (
          <p>{t("cmNoLines")}</p>
        )}
      </div>
    </div>
  )
}
