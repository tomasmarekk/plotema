import { useMemo } from "react"
import { Button } from "@heroui/react"
import { ArrowUpRight, BookOpen, CornerDownRight, Images, Library } from "lucide-react"
import { AssetMedia } from "./Assets"
import { useT } from "./i18n"
import { contextTitle } from "./LocalizationDialogs"
import { type Segment, unitKey } from "./localization"
import { sceneLabel, type Asset, type Character, type Block, type Project, type LineMeta } from "./model"
import { formatClock } from "./timing"
import type { memoryIndex } from "./translationMemory"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./language-context.css"

type Props = {
  project: Project
  segment: Segment
  memory: ReturnType<typeof memoryIndex>
  insert: (text: string) => void
  select: (key: string) => void
  go: (sceneId: string, block?: string) => void
}

function Memory({ segment, memory, insert, select }: Omit<Props, "project" | "go">) {
  const t = useT()
  const matches = memory.matches(segment)
  return (
    <section className="lc-memory">
      <h3>
        <Library />
        {t("locMemory")}
      </h3>
      {!matches.length && <small>{t("lcNoMatch")}</small>}
      <Windowed items={matches} size={2} label={t("lcMore")}>
        {({ segment: source, text, sameContext, revision }) => {
          const label = contextTitle(source, t)
          return (
            <article key={source.key + "-" + revision}>
              <div className="lc-row">
                <small className={sameContext ? "lc-match" : ""}>
                  {t(sameContext ? "lcSame" : "lcOther")}
                </small>
                {revision !== undefined && (
                  <small>
                    {t("revision")} #{revision}
                  </small>
                )}
                <Button size="sm" variant="tertiary" className="lc-copy" onPress={() => insert(text)}>
                  {t("locAsDraft")}
                </Button>
              </div>
              <p lang={source.locale} dir="auto" className="lc-copy-text">
                {text}
              </p>
              <div className="lc-row">
                <small dir="auto" className="lc-clip" title={label}>
                  {label}
                </small>
                {revision === undefined && source.key !== segment.key && (
                  <Icon label={t("lcFrom") + " · " + label} run={() => select(source.key)}>
                    <ArrowUpRight />
                  </Icon>
                )}
              </div>
            </article>
          )
        }}
      </Windowed>
    </section>
  )
}

function Person({
  person,
  speaking,
  assets,
}: {
  person: Character
  speaking?: boolean
  assets: Map<string, Asset>
}) {
  const t = useT()
  const p = person.profile
  const portrait = p?.portrait && assets.get(p.portrait)
  const details = [p?.role, p?.age, p?.gender].filter(Boolean).join(" · ")
  return (
    <div className="lc-person">
      {portrait && <AssetMedia asset={portrait} className="lc-portrait" />}
      <div>
        <small>{t(speaking ? "speakerLabel" : "listener")}</small>
        <strong dir="auto">{person.name}</strong>
        {details && <small dir="auto">{details}</small>}
        {p?.pronunciation && (
          <p>
            <small>{t("castPronunciation")}</small> <bdi>{p.pronunciation}</bdi>
          </p>
        )}
        {speaking && p?.voice && (
          <p>
            <small>{t("castVoice")}</small> <bdi>{p.voice}</bdi>
          </p>
        )}
      </div>
    </div>
  )
}

type Nearby = {
  key: string
  label: string
  name?: string
  source: string
  translations?: LineMeta["translations"]
}

function neighbors(project: Project, s: Segment, t: ReturnType<typeof useT>) {
  const items: Nearby[] = []
  function add(item: Nearby) {
    if (item.key !== s.key && /[^\p{White_Space}\p{Cc}]/u.test(item.source)) items.push(item)
  }
  function line(label: string, block?: Block) {
    if (!block) return
    const speaker = project.characters.find((c) => c.id === block.speaker)
    add({
      key: unitKey({ kind: "block", id: block.id }),
      label,
      name: speaker?.name ?? t(block.kind),
      source: block.text,
      translations: block.meta?.translations,
    })
  }
  const { row, objective, stage } = s
  if (row) {
    const blocks = row.scene.blocks
    if ("label" in row.entry) {
      line(t("rsBefore"), blocks.at(-1))
      line(t("target"), row.destination?.blocks[0])
    } else {
      const previous = blocks[row.index - 1]
      if (row.entry.kind === "dialogue" && previous?.kind === "parenthetical") {
        line(t("rsBefore"), blocks[row.index - 2])
        line(t("direction"), previous)
      } else line(t("rsBefore"), previous)
      line(t("rsAfter"), blocks[row.index + 1])
      if (row.index === blocks.length - 1) {
        for (const choice of row.scene.choices) {
          add({
            key: unitKey({ kind: "choice", id: choice.id }),
            label: t("objChoice"),
            source: choice.label,
            translations: choice.translations,
          })
        }
      }
    }
  } else if (objective) {
    if (stage)
      add({
        key: unitKey({ kind: "objective", id: objective.id }),
        label: t("objOne"),
        source: objective.title,
        translations: objective.translations,
      })
    for (const item of objective.stages) {
      if (stage && !stage.requires.includes(item.id) && !item.requires.includes(stage.id)) continue
      add({
        key: unitKey({ kind: "stage", id: item.id }),
        label: stage?.requires.includes(item.id) ? t("objPrereqs") : t("objStage"),
        name: item.title,
        source: item.text,
        translations: item.translations,
      })
    }
  }
  return items
}

function Excerpt({ item, locale, select }: { item: Nearby; locale: string; select: Props["select"] }) {
  const t = useT()
  const translation = Object.entries(item.translations ?? {}).find(
    ([tag]) => tag.toLowerCase() === locale.toLowerCase(),
  )?.[1]
  const title = [item.label, item.name].filter(Boolean).join(" · ")
  return (
    <article>
      <div className="lc-row">
        <small>{title}</small>
        <Icon label={t("locRead") + " · " + title} run={() => select(item.key)}>
          <CornerDownRight />
        </Icon>
      </div>
      <p dir="auto">{item.source}</p>
      {translation?.text && (
        <p className="lc-target" lang={locale} dir="auto">
          <small>{t(translation.status)}</small> {translation.text}
        </p>
      )}
    </article>
  )
}

type Reference = { asset: Asset; label: string; description?: string }

function references(s: Segment, assets: Map<string, Asset>, t: ReturnType<typeof useT>) {
  const items: Reference[] = []
  const seen = new Set<string>()
  function add(id: string | undefined, label: string, description?: string, audioOnly?: boolean) {
    if (!id || seen.has(id)) return
    const asset = assets.get(id)
    if (!asset || (audioOnly && !asset.mime.startsWith("audio/"))) return
    seen.add(id)
    items.push({ asset, label, description })
  }
  const row = s.row
  if (!row) return items
  if ("kind" in row.entry && row.entry.timing?.audioId) seen.add(row.entry.timing.audioId)
  for (const shot of row.scene.shots ?? []) {
    for (const panel of shot.panels) {
      if (s.kind === "block" && panel.lineId === s.id)
        add(panel.imageId, shot.title || t("storyboard"), panel.action)
    }
  }
  for (const id of row.speaker?.profile?.assetIds ?? []) add(id, t("castAudio"), undefined, true)
  for (const id of row.scene.assetIds ?? []) add(id, t("lcSceneMedia"))
  return items
}

export function LanguageContext({ project, segment, memory, insert, select, go }: Props) {
  const t = useT()
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const { row, stage } = segment
  const block = row && "kind" in row.entry ? row.entry : undefined
  const timing = block?.timing
  const offset = timing?.offsetMs ?? 0
  const refs = references(segment, assets, t)
  const lines = neighbors(project, segment, t)
  const heading = row
    ? sceneLabel(row.scene, row.sceneIndex) + " · " + row.scene.title
    : stage?.title || t("objOne")
  return (
    <div className="lc-context" key={segment.key}>
      <Memory segment={segment} memory={memory} insert={insert} select={select} />
      <section>
        <h3>
          <BookOpen />
          {t("revContext")}
        </h3>
        <div className="lc-row">
          <strong dir="auto">{heading}</strong>
          {row && (
            <Icon label={t("objBack")} run={() => go(row.scene.id, block?.id)}>
              <ArrowUpRight />
            </Icon>
          )}
        </div>
        {row?.scene.heading && <small dir="auto">{row.scene.heading}</small>}
        {row?.destination && (
          <div className="lc-row">
            <p>
              <small>{t("target")}</small> <bdi>{row.destination.title}</bdi>
            </p>
            <Icon label={t("objNavigate")} run={() => go(row.destination!.id)}>
              <ArrowUpRight />
            </Icon>
          </div>
        )}
        {stage && (
          <small>
            {t(
              ({ active: "objActive", completed: "objCompleted", failed: "objFailed" } as const)[
                stage.outcome
              ],
            )}
          </small>
        )}
        {row?.speaker && <Person person={row.speaker} speaking assets={assets} />}
        {row?.listener && <Person person={row.listener} assets={assets} />}
        {block?.meta?.direction && (
          <p className="lc-direction">
            <small>{t("direction")}</small> <bdi>{block.meta.direction}</bdi>
          </p>
        )}
        {timing?.durationMs && (
          <p>
            <small>{t("tmSpan")}</small> {timing.durationMs}
          </p>
        )}
        {timing?.audioId && (
          <div
            className="lc-recording"
            onLoadedMetadataCapture={(e) => {
              const player = e.target
              if (player instanceof HTMLAudioElement && offset < player.duration * 1000)
                player.currentTime = offset / 1000
            }}
          >
            <small>
              {t("lcClip")}
              {offset > 0 && " · " + formatClock(offset)}
            </small>
            <AssetMedia asset={assets.get(timing.audioId)} className="lc-audio" />
          </div>
        )}
      </section>
      {!!refs.length && (
        <section>
          <h3>
            <Images />
            {t("castMedia")}
          </h3>
          <Windowed items={refs} size={1} label={t("lcSceneMedia")}>
            {({ asset, label, description }) => (
              <figure key={asset.id}>
                <AssetMedia
                  asset={asset}
                  className={asset.mime.startsWith("image/") ? "lc-image" : "lc-audio"}
                />
                <figcaption>
                  <small>
                    {label} · <bdi>{asset.name}</bdi>
                  </small>
                  {description && <p dir="auto">{description}</p>}
                </figcaption>
              </figure>
            )}
          </Windowed>
        </section>
      )}
      {!!lines.length && (
        <section>
          <Windowed items={lines} size={3} label={t("revContext")}>
            {(item) => <Excerpt key={item.key} item={item} locale={segment.locale} select={select} />}
          </Windowed>
        </section>
      )}
    </div>
  )
}
