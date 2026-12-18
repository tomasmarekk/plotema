import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { ArrowLeft, ArrowRight, Download, Eye, Flag, Play, TriangleAlert } from "lucide-react"
import { call, download } from "./api"
import { failure, useT, type Translate } from "./i18n"
import { fileBase64 } from "./media"
import { effectLabel, testLabel, valueLabel, variableIndex } from "./stateModel"
import type { Choice, Project } from "./model"
import { Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./screenplayExchange.css"
import "./articy-import.css"

const Playback = lazy(() => import("./Review").then(({ Playback }) => ({ default: Playback })))

const reasons = {
  composition: "adComposition",
  script: "adScript",
  speaker: "adSpeaker",
  blocked: "adBlocked",
  route: "adRoute",
} as const
type Source = {
  technical: string
  source: string
  kind: string
  package: number
  menu: string
  issues: { kind: keyof typeof reasons; detail: string; destination?: string }[]
}
type Copy = {
  project: Project
  nodes: Source[]
  packages: string[]
  excluded: number
  custom: number
  blocked: number
  localized: boolean
  canTranslate: boolean
  omitted: string[]
}
type Missing = { title: string; missing: string[]; missingCount: number }

async function read(text: string, files: File[], rules: boolean) {
  if (files.length > 16 || files.reduce((n, file) => n + file.size, 0) > 4 * 1024 * 1024)
    throw { code: "adLimit" }
  const payload = { text, rules, workbooks: await Promise.all(files.map(fileBase64)) }
  if (new TextEncoder().encode(JSON.stringify(payload)).length > 16 * 1024 * 1024 - 1024)
    throw { code: "adLimit" }
  return call<Copy | Missing>("articyRead", payload)
}

function explain(t: Translate, err: unknown, books: boolean) {
  const message = (err as { message?: string })?.message
  switch (message) {
    case "Duplicate articy variable":
      return t("adDuplicate")
    case "Too many variables":
      return t("adTooMany")
    case "No articy flow objects":
      return t("adEmpty")
    case "Invalid articy export":
      return t("adInvalid")
    case "Articy import exceeds limits":
    case "Project exceeds 8 MiB":
      return t("adLimit")
    case "Conflicting articy translations":
      return t("adConflict")
    case "Names and titles must be nonempty, single-line and at most 1024 bytes":
      return t("siBadName")
    default:
      return books && (err as { code?: string })?.code === "invalid" ? t("adBadBook") : failure(t, err)
  }
}

export default function ArticyImport({
  text,
  save,
  close,
  back,
  comparing,
}: {
  text: string
  save: (project: Project) => Promise<void>
  close: () => void
  back: () => void
  comparing?: boolean
}) {
  const t = useT()
  const [files, choose] = useState<File[]>([])
  const [preview, show] = useState<Copy | Missing>()
  const [error, fail] = useState<unknown>()
  const [accepted, accept] = useState(false)
  const [saving, busy] = useState(false)
  const [start, change] = useState("")
  const [rules, translate] = useState(false)
  const [trial, play] = useState<Project>()
  function reset(next: boolean) {
    show(undefined)
    fail(undefined)
    accept(false)
    translate(next)
  }
  useEffect(() => {
    let current = true
    void read(text, files, rules)
      .then((value) => {
        if (!current) return
        if ("project" in value)
          change((previous) =>
            value.project.scenes.some((s) => s.id === previous)
              ? previous
              : (value.project.startSceneId ?? value.project.scenes[0].id),
          )
        show(value)
      })
      .catch((err) => {
        if (current) fail(err)
      })
    return () => {
      current = false
    }
  }, [text, files, rules])
  const copy = preview && "project" in preview ? preview : undefined
  const missing = preview && "missing" in preview ? preview : undefined
  const warnings = copy?.nodes.filter((n) => n.issues.length).length ?? 0
  const title = copy?.project.title ?? missing?.title
  const requiresReview = !!warnings || !!copy?.omitted.length
  const ready = copy && !trial && (accepted || !requiresReview)
  return (
    <Popup
      wide
      title={"articy:draft" + (title ? " · " + title : "")}
      button={t(comparing ? "compare" : "import")}
      disabled={!ready}
      close={close}
      leading={
        <Button type="button" variant="secondary" isDisabled={saving} onPress={back}>
          <ArrowLeft />
          {t("back")}
        </Button>
      }
      submit={async () => {
        if (!ready || !copy) return
        busy(true)
        try {
          await save({ ...copy.project, startSceneId: start })
        } finally {
          busy(false)
        }
      }}
    >
      {(missing || copy?.localized || files.length > 0) && (
        <div className="ad-books">
          {!copy && <p>{t("adBooks")}</p>}
          <Input
            type="file"
            multiple
            accept=".xlsx"
            aria-label={t("adBooks")}
            disabled={saving}
            onChange={(e) => {
              reset(false)
              choose(Array.from(e.target.files ?? []))
            }}
          />
          {missing && (
            <div role="status">
              <b>
                {t("adMissing")} · {missing.missingCount}
              </b>
              {missing.missing.map((id) => (
                <code key={id}>{id}</code>
              ))}
            </div>
          )}
        </div>
      )}
      {(copy?.canTranslate || rules) && (
        <div className="ad-confirm ad-translate">
          <SelectionMark
            caption
            label={t("adTranslate")}
            checked={rules}
            set={(v) => {
              if (!saving) reset(v)
            }}
          />
          <small>{t("adRuleHelp")}</small>
        </div>
      )}
      {error ? (
        <p role="alert">{explain(t, error, !!files.length)}</p>
      ) : !preview ? (
        <Spinner aria-label={t("loading")} />
      ) : null}
      {copy && (
        <Flow
          copy={copy}
          start={start}
          change={change}
          warnings={warnings}
          rules={rules}
          play={() => play({ ...copy.project, startSceneId: start })}
        />
      )}
      {trial && (
        <Popup wide title={t("adTry") + " · " + trial.title} close={() => play(undefined)}>
          <div className="ad-player">
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <Playback
                project={trial}
                start={trial.startSceneId!}
                close={() => play(undefined)}
                previewReturn="adReturn"
              />
            </Suspense>
          </div>
        </Popup>
      )}
      {requiresReview && (
        <div className="ad-confirm">
          <SelectionMark
            caption
            label={t(rules ? "adAccept" : "adConfirm")}
            checked={accepted}
            set={accept}
          />
        </div>
      )}
    </Popup>
  )
}

function index(copy: Copy) {
  const { scenes, characters } = copy.project
  const cast = new Map(characters.map((c) => [c.id, c.name]))
  const rows = scenes.map((scene, i) => {
    const source = copy.nodes[i],
      block = scene.blocks[0]
    const speaker = cast.get(block?.speaker)
    return { scene, source, speaker, block, i }
  })
  const byId = new Map(rows.map((r) => [r.scene.id, r]))
  const count = scenes.reduce((n, s) => n + s.choices.length, 0)
  const variables = variableIndex(copy.project.variables)
  const withRules = rows.filter(({ scene }) => scene.choices.some((c) => c.logic)).length
  const incoming = new Set<string>()
  for (const { scene, source } of rows) {
    for (const choice of scene.choices) incoming.add(choice.target)
    for (const issue of source.issues) if (issue.destination) incoming.add(issue.destination)
  }
  const entries = new Set(
    rows.filter((r) => !incoming.has(r.scene.id) && r.scene.choices.length > 0).map((r) => r.scene.id),
  )
  return { rows, byId, count, entries, variables, withRules }
}
type Index = ReturnType<typeof index>

function reachable(index: Index, start: string) {
  const ids = new Set([start])
  for (const id of ids) for (const edge of index.byId.get(id)?.scene.choices ?? []) ids.add(edge.target)
  return ids
}

function describe(c: Choice, index: Index, t: Translate) {
  if (!c.logic) return ""
  const { tests, mode, effects } = c.logic
  return [
    tests
      .map((test) => testLabel(index.variables.get(test.variable)!, test, t))
      .join(mode === "all" ? " ∧ " : " ∨ "),
    effects.map((effect) => effectLabel(index.variables.get(effect.variable)!, effect, t)).join(", "),
  ]
    .filter(Boolean)
    .join(" → ")
}

function report(t: Translate, copy: Copy, start: string, index: Index, visited: Set<string>, rules: boolean) {
  const lines = [
    copy.project.title,
    t("start") + " · " + index.byId.get(start)?.source.source,
    t(rules ? "adTranslated" : "adScope"),
    t("adExcluded") + " · " + copy.excluded,
    t("adCustom") + " · " + copy.custom,
    t("adBlocked") + " · " + copy.blocked,
  ]
  if (rules) {
    lines.push(t("adRuleHelp"), "", t("variables"))
    for (const variable of index.variables.values())
      lines.push(variable.name + " = " + valueLabel(variable, variable.initial, t))
    for (const name of copy.omitted) lines.push(t("adSkipped") + " · " + name)
  }
  for (const { scene, source } of index.rows) {
    lines.push("", [source.source, source.technical, source.kind, scene.title, scene.id].join(" · "))
    if (!visited.has(scene.id)) lines.push(t("adOutside"))
    if (source.menu) lines.push(source.menu)
    for (const issue of source.issues) lines.push(t(reasons[issue.kind]) + " · " + issue.detail)
    for (const c of scene.choices) {
      lines.push("→ " + index.byId.get(c.target)?.source.source + " " + c.label)
      if (c.logic) lines.push("  " + describe(c, index, t))
    }
  }
  return lines.join("\n")
}

function Flow({
  copy,
  start,
  change,
  warnings,
  rules,
  play,
}: {
  copy: Copy
  start: string
  change: (value: string) => void
  warnings: number
  rules: boolean
  play: () => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [filter, show] = useState<"all" | "adEntries" | "adReview" | "adOutside" | "adRules">("all")
  const [selected, focus] = useState(start)
  const [error, fail] = useState<unknown>()
  const [showVariables, expand] = useState(false)
  const map = useMemo(() => index(copy), [copy])
  const visited = useMemo(() => reachable(map, start), [map, start])
  const term = query.trim().toLowerCase()
  const results = useMemo(() => {
    const matches = (s?: string) => s?.toLowerCase().includes(term)
    return map.rows.filter(({ scene, source, block, speaker }) => {
      if (filter === "adEntries" && !map.entries.has(scene.id)) return false
      if (filter === "adRules" && !scene.choices.some((c) => c.logic)) return false
      if (filter === "adReview" && !source.issues.length) return false
      if (filter === "adOutside" && visited.has(scene.id)) return false
      return (
        !term ||
        [
          scene.title,
          speaker,
          source.source,
          source.technical,
          source.kind,
          block?.text,
          block?.meta?.direction,
          source.menu,
        ].some(matches) ||
        scene.choices.some((c) => matches(c.label) || matches(describe(c, map, t))) ||
        source.issues.some((e) => matches(e.detail))
      )
    })
  }, [map, filter, term, visited, t])
  const cursor = Math.max(
    0,
    results.findIndex((r) => r.scene.id === selected),
  )
  const row = results[cursor]
  function jump(id: string) {
    show("all")
    search("")
    focus(id)
  }
  const totals = {
    all: map.rows.length,
    adEntries: map.entries.size,
    adRules: map.withRules,
    adReview: warnings,
    adOutside: map.rows.length - visited.size,
  }
  const origin = map.byId.get(start)
  return (
    <div
      className="ox-reader ad-review"
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.type === "text")
          e.preventDefault()
      }}
    >
      <div className="ox-top">
        <WorldSearch label={t("search")} value={query} update={search} />
        <div className="ox-counts">
          <span>
            <b>{map.rows.length}</b> {t("scenes")}
          </span>
          <span>
            <b>{copy.project.characters.length}</b> {t("characters")}
          </span>
          <span>
            <b>{map.count}</b> {t("choices")}
          </span>
          {rules && (
            <Button
              size="sm"
              type="button"
              variant="secondary"
              aria-expanded={showVariables}
              onPress={() => expand(!showVariables)}
            >
              {t("variables")} · {map.variables.size}
            </Button>
          )}
          <span>
            <b>{copy.blocked}</b> {t("adBlocked")}
          </span>
        </div>
      </div>
      {rules && !!copy.omitted.length && (
        <div className="ad-missing" role="status">
          {t("adSkipped")} · {copy.omitted.length} —{" "}
          {copy.omitted
            .slice(0, 3)
            .map((k) => k.slice(0, 80))
            .join(", ")}
          {copy.omitted.length > 3 ? " …" : ""}
        </div>
      )}
      {showVariables && (
        <div className="ad-variables">
          <Windowed items={copy.project.variables ?? []} label={t("variables")} size={8}>
            {(v) => (
              <div key={v.id}>
                <strong>{v.name}</strong>
                <span>
                  {t("initialValue")} · {valueLabel(v, v.initial, t)}
                </span>
              </div>
            )}
          </Windowed>
        </div>
      )}
      <div className="ad-bar">
        {(["all", "adEntries", "adRules", "adReview", "adOutside"] as const)
          .filter((k) => k !== "adRules" || rules)
          .filter((k) => k !== "adEntries" || map.entries.size > 1)
          .map((value) => (
            <Button
              key={value}
              type="button"
              size="sm"
              aria-pressed={value === filter}
              variant={filter === value ? "secondary" : "ghost"}
              onPress={() => show(value)}
            >
              {t(value)} · {totals[value]}
            </Button>
          ))}
        <Button className="ad-origin" size="sm" type="button" variant="ghost" onPress={() => jump(start)}>
          <Flag />
          {t("start")}
          <span>{origin?.scene.title}</span>
        </Button>
      </div>
      <div className="ox-columns">
        <nav aria-label={t("scenes")}>
          {!row && <p>{t("noResults")}</p>}
          <Windowed
            items={results}
            label={t("scenes")}
            size={40}
            cursor={{ index: cursor, select: (r) => focus(r.scene.id) }}
          >
            {({ scene, block, source, i }) => {
              const current = scene.id === row.scene.id
              const title = block?.text || scene.title
              return (
                <Button
                  type="button"
                  variant="ghost"
                  className="ox-item"
                  key={scene.id}
                  ref={(element) => {
                    if (current && element) {
                      const raf = requestAnimationFrame(() => element.scrollIntoView({ block: "nearest" }))
                      return () => cancelAnimationFrame(raf)
                    }
                  }}
                  aria-current={current || undefined}
                  onPress={() => focus(scene.id)}
                >
                  <small>{String(i + 1).padStart(2, "0")}</small>
                  <span title={scene.title}>{title}</span>
                  {scene.id === start && <Flag />}
                  {!!source.issues.length && <TriangleAlert className="ad-warning" />}
                </Button>
              )
            }}
          </Windowed>
        </nav>
        {row && (
          <article key={row.scene.id}>
            <div className="ad-head">
              <small>
                {copy.packages[row.source.package]} · {row.source.kind} · {row.source.source}
              </small>
              {row.scene.id !== start && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    change(row.scene.id)
                    jump(row.scene.id)
                  }}
                >
                  <Flag />
                  {t("setStart")}
                </Button>
              )}
            </div>
            <h3>{row.scene.title}</h3>
            {row.source.menu && <small>{row.source.menu}</small>}
            {row.block && (
              <div className="ad-line">
                {row.speaker && <b>{row.speaker}</b>}
                {row.block.meta?.direction && <em>{row.block.meta.direction}</em>}
                {row.block.text}
              </div>
            )}
            {!!row.source.issues.length && (
              <section className="ad-issues">
                <Windowed size={20} items={row.source.issues} label={t("adReview")}>
                  {(issue, i) => (
                    <div key={i}>
                      <small>{t(reasons[issue.kind])}</small>
                      <code>{issue.detail}</code>
                      {issue.destination && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onPress={() => jump(issue.destination!)}
                        >
                          <Eye />
                          <span>{map.byId.get(issue.destination)?.scene.title}</span>
                        </Button>
                      )}
                    </div>
                  )}
                </Windowed>
              </section>
            )}
            {!!row.scene.choices.length && (
              <section className="ad-paths">
                <small>
                  {t("choices")} · {row.scene.choices.length}
                </small>
                <Windowed size={20} items={row.scene.choices} label={t("choices")}>
                  {(choice) => {
                    const to = map.byId.get(choice.target)!
                    return (
                      <Button
                        type="button"
                        variant="tertiary"
                        key={choice.id}
                        onPress={() => jump(choice.target)}
                      >
                        <span>
                          {choice.label || to.block?.text || to.scene.title}
                          {choice.logic && <small className="ad-clause">{describe(choice, map, t)}</small>}
                        </span>
                        <small>{to.i + 1}</small>
                        <ArrowRight />
                      </Button>
                    )
                  }}
                </Windowed>
              </section>
            )}
          </article>
        )}
      </div>
      <div className="ad-foot">
        <div>
          {t(rules ? "adTranslated" : "adScope")}
          <br />
          {t("adExcluded")} · {copy.excluded}　{t("adCustom")} · {copy.custom}
        </div>
        <Button size="sm" type="button" variant="secondary" onPress={play}>
          <Play />
          {t("adTry")}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="secondary"
          onPress={() => {
            fail(undefined)
            void download(
              copy.project.title + " - articy",
              "txt",
              report(t, copy, start, map, visited, rules),
            ).catch(fail)
          }}
        >
          <Download />
          {t("adReport")}
        </Button>
      </div>
      {!!error && <p role="alert">{failure(t, error)}</p>}
    </div>
  )
}
