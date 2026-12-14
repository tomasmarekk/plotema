import { useEffect, useRef, useState, type ReactNode } from "react"
import { Button, Tabs } from "@heroui/react"
import { ChevronDown, CheckCheck, TriangleAlert, Copy, Check, ArrowRight, ArrowUpRight } from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { Icon, Menu, StatusIcon, WritingArea } from "./ui"
import { CastInspector } from "./CastInspector"
import { Inspector, type ScriptProps } from "./Script"
import { flagMap } from "./workflow"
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
  tabs,
  value,
  set,
  label,
  children,
}: {
  tabs: [Key, ReactNode][]
  value: string
  set: (v: string) => void
  label: string
  children?: ReactNode
}) {
  const t = useT()
  return (
    <div className="bar row">
      <Tabs className="work-tabs" selectedKey={value} onSelectionChange={(key) => set(String(key))}>
        <Tabs.ListContainer>
          <Tabs.List aria-label={label}>
            {tabs.map(([id, icon]) => (
              <Tabs.Tab id={id} key={id} aria-label={t(id)}>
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
  lineMode,
  setMode,
  ...props
}: ScriptProps & { lineMode: boolean; setMode: (v: boolean) => void }) {
  const t = useT()
  const { scene, project, selected, update } = props
  const block = scene.blocks.find((b) => b.id === selected) ?? scene.blocks[0]
  const meta = block?.meta ?? {}
  const [copied, mark] = useState(false)
  const patch = (p: Partial<LineMeta>, key?: string) =>
    update(
      { blocks: scene.blocks.map((b) => (b === block ? { ...b, meta: { ...meta, ...p } } : b)) },
      key && block.id + key,
    )
  const characters = project.characters.map((c) => ({ id: c.id, label: c.name }))
  const speaker = (id?: string) => characters.find((c) => c.id === id)?.label ?? t("none")
  const person =
    block?.kind === "dialogue" ? project.characters.find((c) => c.id === block.speaker) : undefined
  const [profile, inspect] = useState(false)
  const active = lineMode && profile ? person : undefined
  const tabs: [Key, ReactNode][] = [
    ["scene", null],
    ["line", null],
  ]
  if (person) tabs.push(["character", null])
  useEffect(() => {
    if (!person || !lineMode) inspect(false)
  }, [person, lineMode])
  const id = active?.id ?? (lineMode ? block?.id : scene.id)
  const status = meta.status ?? scene.status,
    voice = meta.voice ?? "pending"
  return (
    <aside className={person ? "properties cast-context-tabs" : "properties"}>
      <Bar
        label={t("details")}
        tabs={tabs}
        value={active ? "character" : lineMode ? "line" : "scene"}
        set={(v) => {
          inspect(v === "character")
          setMode(v !== "scene")
        }}
      />
      <div className="property-scroll" key={active?.id}>
        {active ? (
          <CastInspector
            project={project}
            person={active}
            sceneId={scene.id}
            go={props.go}
            change={props.change}
            open={() => props.character(active)}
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
            <section>
              <WritingArea
                label={t("text")}
                value={block.text}
                change={(text) =>
                  update({ blocks: scene.blocks.map((b) => (b === block ? { ...b, text } : b)) }, block.id)
                }
                placeholder={t("write")}
              />
            </section>
            <section>
              {block.kind === "dialogue" && (
                <>
                  <div className="property">
                    <span>{t("speakerLabel")}</span>
                    <div className="row cast-speaker-open">
                      <Menu
                        label={t("speakerLabel")}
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
}: {
  project: Project
  go: (id: string) => void
  mode: string
}) {
  const t = useT()
  const [result, set] = useState<Analysis>(),
    [err, fail] = useState<unknown>()
  useEffect(() => {
    if (mode !== "issues") return
    let cancelled = false
    const timer = setTimeout(() => {
      call<Analysis>("analyze", { project })
        .then((value) => {
          if (!cancelled) {
            set(value)
            fail(null)
          }
        })
        .catch((e) => {
          if (!cancelled) fail(e)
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
  if (err) return <div role="alert">{failure(t, err)}</div>
  if (!result) return <small>{t("loading")}</small>
  return (
    <div className="diagnostics">
      <div className="row">
        {!result.issues.length && result.complete && (
          <>
            <CheckCheck />
            {t("clean")}
          </>
        )}
        <span className="spacer" />
        {t("reachable")} {result.reachable}/{project.scenes.length} · {t("endings")} {result.endings} ·{" "}
        {result.words} {t("words")}
      </div>
      {result.issues.map((o, i) => (
        <Button key={i} variant="ghost" className="diag-row" onPress={() => go(o.sceneId)}>
          <TriangleAlert />
          {project.scenes.find((s) => s.id === o.sceneId)?.title}
          <ArrowRight />
          {t(o.code as Key) ?? o.message}
        </Button>
      ))}
    </div>
  )
}
