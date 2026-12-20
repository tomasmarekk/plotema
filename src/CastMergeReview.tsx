import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Button, Checkbox, Label, Pagination, Spinner, Tabs } from "@heroui/react"
import { ArrowLeft, AudioLines, Check, CircleAlert, ListFilter, TriangleAlert } from "lucide-react"
import { Portrait } from "./CastPortrait"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { call, type Failure } from "./api"
import { failure, useT, type Key } from "./i18n"
import { sceneLabel, type Asset, type Character, type Project } from "./model"
import { fold } from "./navigation"
import {
  describeLosses,
  distinctNames,
  impactKeys,
  mergeFields,
  mergedLines,
  mergeLinePage,
  mergePageSize,
  type MergeStart,
  type MergeCursor,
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
  stale: (error: unknown) => void
}

type Affected = ReturnType<typeof mergedLines>
type Line = {
  block: {
    id: string
    text: string
    speaker: string
    meta?: { listener?: string | null }
    timing?: { audioId?: string | null }
  }
  scene: { title: string; productionNumber?: string }
  index: number
  cleared: boolean
}
type Page = { rows: Line[]; next: MergeStart | null }
type Filter = Pick<Props, "project" | "selection" | "stale"> & { cleared: boolean }

function ScriptLines({
  project: { id, revision },
  selection,
  stale,
  cleared,
  query,
  children,
}: Filter & {
  query: string
  children: (row: Line) => ReactNode
}) {
  const t = useT()
  const [trail, move] = useState<MergeStart[]>([])
  const [page, show] = useState<Page>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const offset = trail.length * mergePageSize

  useEffect(() => {
    const task = new AbortController()
    async function read() {
      const result = await mergeLinePage<Line>(trail.at(-1), async (cursor) => {
        const part = await call<{ rows: Line[]; next: MergeCursor | null }>(
          "scriptMergeLines",
          {
            id,
            revision,
            ...selection,
            cleared,
            query,
            cursor,
          },
          task.signal,
        )
        task.signal.throwIfAborted()
        return part
      })
      if (!task.signal.aborted) show(result)
    }
    const timer = window.setTimeout(
      () => {
        void read().catch((e) => {
          if (task.signal.aborted) return
          if ((e as Failure)?.code === "conflict") stale(e)
          else fail(e)
        })
      },
      query && !trail.length ? 180 : 0,
    )
    return () => {
      task.abort()
      window.clearTimeout(timer)
    }
  }, [id, revision, selection, stale, query, cleared, trail, attempt])

  function navigate(next: typeof trail) {
    show(undefined)
    fail(undefined)
    move(next)
  }
  return (
    <>
      {(trail.length > 0 || page?.next) && (
        <Pagination aria-label={t("cmLines")} size="sm" className="play-pages">
          <Pagination.Summary aria-live="polite">
            {!!page?.rows.length && offset + 1 + "–" + (offset + page.rows.length)}
          </Pagination.Summary>
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous
                aria-label={t("findPrevPage")}
                isDisabled={!trail.length}
                onPress={() => navigate(trail.slice(0, -1))}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                aria-label={t("findNextPage")}
                isDisabled={!page?.next}
                onPress={() => page?.next && navigate([...trail, page.next])}
              >
                <Pagination.NextIcon />
              </Pagination.Next>
            </Pagination.Item>
          </Pagination.Content>
        </Pagination>
      )}
      {error ? (
        <div className="row" role="alert">
          {failure(t, error)}
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              fail(undefined)
              retry(attempt + 1)
            }}
          >
            {t("retry")}
          </Button>
        </div>
      ) : !page ? (
        <Spinner size="sm" aria-label={t("loading")} />
      ) : page.rows.length ? (
        page.rows.map(children)
      ) : (
        <p>{t("noResults")}</p>
      )}
    </>
  )
}

function Lines({
  project,
  selection,
  rows,
  cleared,
  toggle,
  lost,
  stale,
}: Filter & {
  rows: Affected
  toggle: (next: boolean) => void
  lost: number
}) {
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
  const local = cleared ? rows.filter((r) => r.cleared) : rows
  const q = fold(query)
  const filtered = q
    ? local.filter(({ scene, block: b }) =>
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
    : local
  function render({ block: b, scene, index, cleared }: Line) {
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
  }
  return (
    <section className="cm-lines">
      <WorldSearch label={t("vpFind")} value={query} update={search} />
      {lost > 0 && (
        <Button
          size="sm"
          className="cm-cleared"
          variant={cleared ? "secondary" : "ghost"}
          aria-pressed={cleared}
          onPress={() => toggle(!cleared)}
        >
          {cleared ? <Check size={14} /> : <ListFilter size={14} />}
          {t("cmListener")} · {lost}
        </Button>
      )}
      {project.paged ? (
        <ScriptLines
          key={JSON.stringify([query, cleared])}
          {...{ project, selection, stale, cleared, query }}
        >
          {render}
        </ScriptLines>
      ) : filtered.length ? (
        <Windowed
          key={JSON.stringify([query, cleared])}
          label={t("cmLines")}
          items={filtered}
          size={mergePageSize}
        >
          {render}
        </Windowed>
      ) : (
        <p>{t("noResults")}</p>
      )}
    </section>
  )
}

export function CastMergeReview({
  project,
  preview,
  selection,
  assets,
  acknowledged,
  acknowledge,
  stale,
}: Props) {
  const t = useT()
  const [tab, open] = useState("impact")
  const results = useRef<HTMLDivElement>(null)
  const destination = useRef<string | undefined>(undefined)
  function inspect(view: "lines" | "impact") {
    destination.current = view === "lines" ? ".cm-lines input" : ".cm-losses h3"
    open(view)
  }
  useLayoutEffect(() => {
    if (!destination.current) return
    const target = results.current?.querySelector<HTMLElement>(destination.current)
    destination.current = undefined
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: "nearest" })
  }, [tab])
  const lines = useMemo(() => mergedLines(project, preview), [project, preview])
  const dropped = useMemo(() => describeLosses(project, preview, selection), [project, preview, selection])
  const [cleared, toggle] = useState(false)
  const lost = preview.paged?.cleared ?? preview.losses.listeners.length
  const removed = dropped.length + (preview.paged?.cleared ?? 0)
  const affected = preview.paged?.affected ?? lines.length
  const media = useMemo(
    () => (preview.paged ? new Map(preview.paged.assets.map((a) => [a.id, a])) : assets),
    [assets, preview.paged],
  )
  const clips = preview.paged?.clips ?? lines.filter((l) => l.block.timing?.audioId).length
  const entries = (Object.keys(impactKeys) as (keyof typeof impactKeys)[]).flatMap((k) =>
    preview.impact[k] ? [{ key: impactKeys[k], count: preview.impact[k] }] : [],
  )
  const counts: { key: Key; count: number }[] = [...entries]
  if (clips) counts.push({ key: "cmCountClips", count: clips })
  return (
    <div className="cm-columns cm-review">
      <Summary character={preview.character} assets={media} />
      <div className="cm-results cm-part" ref={results}>
        <Tabs selectedKey={tab} onSelectionChange={(v) => open(String(v))}>
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("cmReview")}>
              <Tabs.Tab id="impact">
                {t("cmImpact")}
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="lines">
                {t("cmLines")} · {affected}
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
            {removed > 0 && (
              <div className="cm-losses">
                <h3 tabIndex={-1}>
                  <TriangleAlert size={15} />
                  {t("cmRemoved")} · {removed}
                </h3>
                {(lost > 0 ||
                  Object.entries(preview.losses).some(([k, ids]) => k !== "aliases" && ids.length > 0)) && (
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
                {lost > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      toggle(true)
                      inspect("lines")
                    }}
                  >
                    {t("cmListener")} · {lost}
                  </Button>
                )}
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
        ) : affected ? (
          <>
            {removed > 0 && !acknowledged && (
              <Button size="sm" className="cm-return" variant="ghost" onPress={() => inspect("impact")}>
                <ArrowLeft size={14} />
                {t("cmRemoved")} · {removed}
              </Button>
            )}
            <Lines rows={lines} {...{ project, selection, stale, cleared, toggle, lost }} />
          </>
        ) : (
          <p>{t("cmNoLines")}</p>
        )}
      </div>
    </div>
  )
}
