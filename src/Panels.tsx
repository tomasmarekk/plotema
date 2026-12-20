import { IssueReport, type CheckActions } from "./IssueReport"
import { useId, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Button, Tabs } from "@heroui/react"
import { ChevronDown, Copy, Check, ArrowUpRight } from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { renderTab, tabPanel, Icon, Menu, StatusIcon, WritingArea } from "./ui"
import { CastInspector } from "./CastInspector"
import { orderedCast, scenePeople, type CastPath } from "./castContext"
import { Inspector, type ScriptProps } from "./Script"
import { AlternateButton } from "./AlternateLinks"
import { flagMap } from "./workflow"
import { EditLineValues } from "./LineFields.tsx"
import { lineValueLabel, valueOfField } from "./lineFields.ts"
import { number, type Project, type LineMeta, type Analysis, type Status, type Voice } from "./model"

export function Resize({
  label,
  axis,
  value,
  resize,
  min,
  max,
  reverse = false,
}: {
  label: string
  axis: "x" | "y"
  value: number
  resize: (v: number) => void
  min: number
  max: number
  reverse?: boolean
}) {
  const origin = useRef({ value, coord: 0 })
  const move = (v: number) => resize(Math.round(Math.min(max, Math.max(min, v))))
  const sign = reverse ? -1 : 1
  return (
    <div
      className={"resizer " + axis}
      role="separator"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      tabIndex={0}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        origin.current = { value, coord: axis === "x" ? e.clientX : e.clientY }
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          move(origin.current.value + sign * ((axis === "x" ? e.clientX : e.clientY) - origin.current.coord))
      }}
      onKeyDown={(e) => {
        const keys = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"]
        if (keys.includes(e.key)) {
          e.preventDefault()
          move(value + (e.key === keys[0] ? -12 : 12) * sign)
        }
      }}
    />
  )
}

export function Bar({
  panelId,
  tabs,
  value,
  set,
  label,
  children,
}: {
  panelId?: string
  tabs: [Key, ReactNode][]
  value: string
  set: (v: string) => void
  label: string
  children?: ReactNode
}) {
  const t = useT()
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Commands and cross-panel links can select a tab outside the visible strip.
    const handle = requestAnimationFrame(() => {
      const tab = strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      if (!tab) return
      const rect = tab.getBoundingClientRect()
      const viewport = strip.current!.querySelector(".work-tabs")?.getBoundingClientRect()
      if (viewport && (rect.left < viewport.left + 18 || rect.right > viewport.right - 18)) {
        tab.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })
      }
    })
    return () => cancelAnimationFrame(handle)
  }, [value])
  return (
    <div className="bar row" ref={strip}>
      <Tabs className="work-tabs" selectedKey={value} onSelectionChange={(key) => set(String(key))}>
        <Tabs.ListContainer>
          <Tabs.List aria-label={label}>
            {tabs.map(([id, icon]) => (
              <Tabs.Tab id={id} key={id} render={renderTab(panelId, id)} aria-label={t(id)}>
                {icon}
                <span>{t(id)}</span>
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
      </Tabs>
      <span className="spacer" />
      {children}
    </div>
  )
}

export function Properties({
  details,
  setDetails,
  pinnedCast,
  pinCast,
  path,
  ...props
}: ScriptProps & {
  brief?: ReactNode
  details: "scene" | "line" | "character"
  setDetails: (v: "scene" | "line" | "character") => void
  pinnedCast: string
  pinCast: (id: string) => void
  path?: CastPath
  showArc: (id: string, arc: string) => void
}) {
  const t = useT()
  const { scene, project, selected, update } = props
  const block = scene.blocks.find((b) => b.id === selected) ?? scene.blocks[0]
  const meta = block?.meta ?? {}
  const [copied, mark] = useState(false)
  const [field, editField] = useState<string>()
  const patch = (p: Partial<LineMeta>, key?: string) =>
    update(
      { blocks: scene.blocks.map((b) => (b === block ? { ...b, meta: { ...meta, ...p } } : b)) },
      key && block.id + key,
    )
  const characters = project.characters.map((c) => ({ id: c.id, label: c.name }))
  const speaker = (id?: string) => characters.find((c) => c.id === id)?.label ?? t("none")
  const person =
    block?.kind === "dialogue" ? project.characters.find((c) => c.id === block.speaker) : undefined
  const panelId = useId()
  const lineMode = details === "line"
  const cueLabel = block?.timing?.durationMs ? block.timing.durationMs + " ms" : t("tmEstimate")
  const hasCast = project.characters.length > 0
  const inspecting = hasCast && details === "character"
  const tabs: [Key, ReactNode][] = [
    ["scene", null],
    ["line", null],
  ]
  if (hasCast) tabs.push(["character", null])
  const people = useMemo(
    () => (inspecting ? scenePeople(scene, block) : undefined),
    [scene, block, inspecting],
  )
  const ordered = useMemo(
    () => (people ? orderedCast(project.characters, people) : []),
    [people, project.characters],
  )
  const active = ordered.find((p) => p.id === pinnedCast) ?? ordered.find((p) => people?.has(p.id))
  const view = inspecting ? "character" : lineMode ? "line" : "scene"
  const id = inspecting ? active?.id : lineMode ? block?.id : scene.id
  const status = meta.status ?? scene.status,
    voice = meta.voice ?? "pending"
  return (
    <aside className={hasCast ? "properties cast-context-tabs" : "properties"}>
      <Bar
        label={t("details")}
        tabs={tabs}
        panelId={panelId}
        value={view}
        set={(v) => setDetails(v === "character" || v === "line" ? v : "scene")}
      />
      <div className="property-scroll" {...tabPanel(panelId, view)} key={inspecting ? "cast" : "details"}>
        {people ? (
          <CastInspector
            {...{ project, scene, block, people, ordered, path, pinnedCast, pinCast }}
            selected={active}
            go={props.go}
            change={props.change}
            open={props.character}
            showArc={props.showArc}
          />
        ) : !lineMode ? (
          <Inspector {...props} />
        ) : !block ? (
          <small>{t("empty")}</small>
        ) : (
          <div className="inspector">
            <h2>
              <span className="ordinal">{number(scene.blocks.indexOf(block))}</span>
              {t(block.kind)}
            </h2>
            <section data-alt-id={block.id}>
              <WritingArea
                label={t("text")}
                value={block.text}
                change={(text) =>
                  update({ blocks: scene.blocks.map((b) => (b === block ? { ...b, text } : b)) }, block.id)
                }
                placeholder={t("write")}
              />
              <AlternateButton place="inspector" id={block.id} line={scene.blocks.indexOf(block) + 1} />
            </section>
            <section>
              <div className="property">
                <span>{t("timing")}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("tmTitle") + " · " + cueLabel}
                  onPress={() => props.showTiming(block.id)}
                >
                  {cueLabel}
                  <ArrowUpRight size={14} />
                </Button>
              </div>
              {block.kind === "dialogue" && (
                <>
                  <div className="property">
                    <span>{t("speakerLabel")}</span>
                    <div className="row cast-speaker-open">
                      <Menu
                        label={t("speakerLabel")}
                        valueLabel={speaker(block.speaker)}
                        style="prop-select"
                        items={[{ id: "+", label: t("newCharacter") }, ...characters]}
                        select={(v) =>
                          v === "+"
                            ? props.character(undefined, block.id)
                            : update({
                                blocks: scene.blocks.map((b) => (b === block ? { ...b, speaker: v } : b)),
                              })
                        }
                      >
                        <span className="ellipsis">{speaker(block.speaker)}</span>
                        <ChevronDown />
                      </Menu>
                      {person && (
                        <Icon
                          label={t("castProfile") + " · " + person.name}
                          run={() => props.character(person)}
                        >
                          <ArrowUpRight />
                        </Icon>
                      )}
                    </div>
                  </div>
                  <div className="property">
                    <span>{t("listener")}</span>
                    <Menu
                      label={t("listener")}
                      valueLabel={speaker(meta.listener)}
                      style="prop-select"
                      items={[{ id: "+", label: t("none") }, ...characters]}
                      select={(v) => patch({ listener: v === "+" ? "" : v })}
                    >
                      <span className="ellipsis">{speaker(meta.listener)}</span>
                      <ChevronDown />
                    </Menu>
                  </div>
                </>
              )}
              <div className="property">
                <span>{t("status")}</span>
                <Menu
                  label={t("status")}
                  valueLabel={t(status)}
                  style="prop-select"
                  items={["draft", "review", "final"].map((id) => ({
                    id,
                    label: t(id as Status),
                    icon: <StatusIcon status={id as Status} />,
                  }))}
                  select={(id) => patch({ status: id as Status })}
                >
                  <StatusIcon status={status} />
                  {t(status)}
                  <ChevronDown />
                </Menu>
              </div>
              {block.kind === "dialogue" && (
                <div className="property">
                  <span>{t("voice")}</span>
                  <Menu
                    label={t("voice")}
                    style={"prop-select " + voice}
                    valueLabel={t(voice)}
                    items={["pending", "recorded", "pickup"].map((id) => ({ id, label: t(id as Voice) }))}
                    select={(id) => patch({ voice: id as Voice })}
                  >
                    {t(voice)}
                    <ChevronDown />
                  </Menu>
                </div>
              )}
            </section>
            <section>
              {(["assignee", "tags", "direction"] as const).map((key) => (
                <div key={key} className="meta-text">
                  <h3>{t(key)}</h3>
                  <WritingArea
                    label={t(key)}
                    value={meta[key] ?? ""}
                    change={(v) => patch({ [key]: v }, key)}
                    placeholder={t("none")}
                  />
                </div>
              ))}
            </section>
            {!!project.lineFields?.length && (
              <section className="lf-inspector">
                <h3>{t("lfManage")}</h3>
                {project.lineFields.map((f) => {
                  const raw = valueOfField(block, f.id)
                  const value =
                    raw === undefined ? t("wtUnset") : lineValueLabel(f, raw, t) || t("lfEmptyText")
                  return (
                    <Button key={f.id} variant="ghost" size="sm" onPress={() => editField(f.id)}>
                      <small title={f.name} dir="auto">
                        {f.name}
                      </small>
                      <span dir="auto" title={value}>
                        {value}
                      </span>
                    </Button>
                  )
                })}
                {field && (
                  <EditLineValues
                    scope="paragraph"
                    ids={new Set([block.id])}
                    initial={field}
                    project={project}
                    change={props.change}
                    close={() => editField(undefined)}
                  />
                )}
              </section>
            )}
            {Object.entries(meta.translations ?? {}).map(([lang, v]) => (
              <section key={lang}>
                <h3>
                  {lang} · {t(v.status)}
                </h3>
                <p>{v.text}</p>
              </section>
            ))}
          </div>
        )}
        {id && (
          <div className="id-line row">
            <span>ID</span>
            <code>{id}</code>
            <Icon
              label={t("copyId")}
              run={() =>
                void navigator.clipboard
                  .writeText(id)
                  .then(() => {
                    mark(true)
                    setTimeout(() => mark(false), 1200)
                  })
                  .catch(() => {})
              }
            >
              {copied ? <Check /> : <Copy />}
            </Icon>
          </div>
        )}
      </div>
    </aside>
  )
}

export function Diagnostics({
  project,
  go,
  mode,
  ...actions
}: CheckActions & {
  project: Project
  mode: string
}) {
  const t = useT()
  const [result, set] = useState<
    { source: Project; report: Analysis } | { source: Project; error: unknown }
  >()
  useEffect(() => {
    if (mode !== "issues") return
    let cancelled = false
    const timer = setTimeout(() => {
      call<Analysis>("analyze", { project })
        .then((value) => {
          if (!cancelled) {
            set({ source: project, report: value })
          }
        })
        .catch((e) => {
          if (!cancelled) set({ source: project, error: e })
        })
    }, 360)
    return () => {
      clearTimeout(timer)
      cancelled = true
    }
  }, [project, mode])
  if (mode === "flags") {
    const flags = flagMap(project)
    return (
      <div className="diagnostics">
        {!flags.size && <small>{t("empty")}</small>}
        {Array.from(flags, ([key, entry]) => (
          <div key={key} className="flag-row row wrap">
            <code>{key}</code>
            <span>{t("effect")}</span>
            {Array.from(entry.write, (s) => (
              <Button variant="secondary" key={s.id} size="sm" onPress={() => go(s.id)}>
                {s.title}
              </Button>
            ))}
            <span>{t("condition")}</span>
            {Array.from(entry.read, (s) => (
              <Button variant="secondary" key={s.id} size="sm" onPress={() => go(s.id)}>
                {s.title}
              </Button>
            ))}
          </div>
        ))}
      </div>
    )
  }
  if (result?.source !== project) return <small>{t("loading")}</small>
  if ("error" in result) return <div role="alert">{failure(t, result.error)}</div>
  return (
    <div className="diagnostics">
      <IssueReport project={project} report={result.report} go={go} {...actions} />
    </div>
  )
}
