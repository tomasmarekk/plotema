import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Checkbox, Input, Label, Modal, Radio, RadioGroup, TextField } from "@heroui/react"
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  BookOpen,
  GitBranch,
  ListChecks,
  LockKeyhole,
  Search,
  X,
} from "lucide-react"
import { anchorKey, beatCaptions, setupTiming } from "./beatAnchors"
import { failure, useT } from "./i18n"
import { useContinuity } from "./useContinuity"
import { descriptions, type Reading } from "./continuityModel"
import { setStoryline } from "./storylineBoard"
import { number, sceneLabel, type Beat, type Project, type Storyline } from "./model"
import { fold } from "./navigation"
import {
  circularSetups,
  payoffCount,
  payoffLimit,
  setPayoff,
  setupLimit,
  setupLinks,
  setupStories,
  type Payoff,
} from "./payoffModel"
import { Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import "./payoff-editor.css"

function SetupPreview({
  project,
  draft,
  beat,
  reading,
}: {
  project: Project
  draft: Storyline
  beat: Beat
  reading: Reading
}) {
  const t = useT()
  const [mode, read] = useState(reading)
  const request = useMemo(
    () => ({ project: setStoryline(project, draft), beatId: beat.id, mode, revision: project.revision }),
    [project, draft, beat.id, mode],
  )
  const report = useContinuity(request, 250)
  const result = report?.data?.results[0]
  const issues = result?.issues.filter((issue) => mode === "paths" || issue.code !== "neverReady")
  const titles = new Map<string, string>()
  const missing = new Set(issues?.flatMap((issue) => issue.missing ?? []))
  if (missing.size)
    for (const owner of project.storylines ?? [])
      for (const b of owner.beats) {
        if (missing.has(b.id)) titles.set(b.id, b.title + (owner.id === draft.id ? "" : " · " + owner.title))
      }
  return (
    <section className="pe-preview" aria-label={t("ctIssue")}>
      <Menu
        label={t("ctIssue")}
        items={[
          { id: "paths", label: t("ctPaths"), icon: <GitBranch /> },
          { id: "outline", label: t("ctOutline"), icon: <BookOpen /> },
        ]}
        select={(id) => read(id === "paths" ? "paths" : "outline")}
      >
        {mode === "paths" ? <GitBranch /> : <BookOpen />}
        <span>{t(mode === "paths" ? "ctPaths" : "ctOutline")}</span>
        <ChevronDown />
      </Menu>
      <div role="status" aria-atomic="true" aria-busy={!report}>
        {!report ? (
          <small>{t("ctCheck")}</small>
        ) : report.error ? (
          <small>{failure(t, report.error)}</small>
        ) : !result ? (
          <small>{t("ctUnknown")}</small>
        ) : (
          <>
            {!result.complete && <small>{t("ctLimit")}</small>}
            {issues?.map((issue) => {
              const note =
                (issue.code === "needsPath"
                  ? t("baSwitch")
                  : issue.missing?.map((id) => titles.get(id)).join(", ")) ||
                (issue.code === "skipped" ? project.scenes.find((s) => s.id === issue.sceneId)?.title : "")
              return (
                <div key={issue.code} className="pe-finding">
                  {issue.code === "needsPath" ? <GitBranch aria-hidden /> : <CircleAlert aria-hidden />}
                  <div>
                    {t(descriptions[issue.code])}
                    {note && (
                      <small dir="auto">
                        {issue.code === "early" ? t("ctMissing") + " · " : ""}
                        {note}
                      </small>
                    )}
                  </div>
                </div>
              )
            })}
            {result.complete && !issues?.length && (
              <div className="pe-finding" data-pass>
                <CircleCheck aria-hidden />
                <div>{t(mode === "paths" ? "ctSound" : "ctInOrder")}</div>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  )
}

export function PayoffEditor({
  reading,
  story,
  beat,
  project,
  save,
  close,
}: {
  reading: Reading
  story: Storyline
  beat: Beat
  project: Project
  save: (next: Storyline) => void
  close: () => void
}) {
  const t = useT()
  const [picked, setPicked] = useState(() => new Set(beat.payoff?.setups))
  const [mode, setMode] = useState<Payoff["mode"]>(beat.payoff?.mode ?? "all")
  const [required, setRequired] = useState(beat.payoff?.required ?? true)
  const [query, search] = useState("")
  const [only, filter] = useState(false)
  const [scope, setScope] = useState("")
  const stories = useMemo(() => setupStories(project, story), [project, story])
  const active = stories.find((s) => s.id === scope)
  const prefix = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const limit = useMemo(() => !beat.payoff && payoffCount(project) >= payoffLimit, [beat, project])
  const unplaced = t("arcUnplaced")
  const { target, candidates } = useMemo(() => {
    const scenes = new Map(
      project.scenes.map((scene, i) => [scene.id, sceneLabel(scene, i) + " · " + scene.title]),
    )
    const focus = project.scenes.find((s) => s.id === beat.sceneId)
    const timing = focus && setupTiming(focus, beat)
    const captions = beatCaptions(project, t)
    const blocked = circularSetups(stories, beat.id)
    const index = story.beats.findIndex((b) => b.id === beat.id)
    const sceneFor = (b: Beat) =>
      [scenes.get(b.sceneId ?? "") ?? unplaced, captions.get(anchorKey(b.anchor))].filter(Boolean).join(" · ")
    const candidates = stories.flatMap((origin) =>
      origin.beats.flatMap((b, i) =>
        b.id === beat.id
          ? []
          : [
              {
                beat: b,
                origin,
                label: origin === story ? b.title : b.title + " · " + origin.title,
                warning: timing?.(b, origin === story, i < index),
                order: number(i),
                scene: sceneFor(b),
                cycle: blocked.has(b.id),
                terms: fold([number(i), origin.title, b.title, b.description, b.id].join(" ")),
              },
            ],
      ),
    )
    return { target: { order: number(index), scene: sceneFor(beat) }, candidates }
  }, [story, stories, beat, project, unplaced, t])
  const matches = useMemo(() => {
    const q = fold(query)
    const sceneMatches = new Map<string, boolean>()
    return candidates.filter(({ beat, terms, scene, origin }) => {
      if (scope && scope !== origin.id) return false
      if (only && !picked.has(beat.id)) return false
      if (!q || terms.includes(q)) return true
      if (!sceneMatches.has(scene)) sceneMatches.set(scene, fold(scene).includes(q))
      return sceneMatches.get(scene)
    })
  }, [candidates, picked, only, query, scope])
  const full = picked.size >= setupLimit
  const original = beat.payoff
  const unchanged =
    original &&
    original.required === required &&
    original.mode === mode &&
    original.setups.length === picked.size &&
    original.setups.every((id) => picked.has(id))
  const draft = useMemo(() => {
    if (limit || !picked.size) return
    if (unchanged) return story
    return setPayoff(project, story, beat.id, { ...setupLinks(stories, picked), mode, required })
  }, [beat.id, project, story, stories, picked, mode, required, unchanged, limit])
  const ready = !!draft && !unchanged
  function choose(id: string, value: boolean) {
    const next = new Set(picked)
    if (value) {
      if (full || limit) return
      next.add(id)
    } else {
      next.delete(id)
      if (only) inputRef.current?.focus()
    }
    if (!next.size) filter(false)
    setPicked(next)
  }
  function submit(remove = false) {
    const next = remove ? setPayoff(project, story, beat.id) : draft
    if (next) save(next)
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault()
      if (ready) submit()
      return
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    const input = e.target
    if (!(input instanceof HTMLInputElement) || !list.current) return
    if (input !== inputRef.current && !list.current.contains(input)) return
    const options = [...list.current.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:enabled')]
    const index = options.indexOf(input)
    if (e.key === "ArrowUp" && index === 0) {
      e.preventDefault()
      inputRef.current?.focus()
      return
    }
    const option =
      e.key === "ArrowDown" ? options[index + 1] : options[index < 0 ? options.length - 1 : index - 1]
    if (option) {
      e.preventDefault()
      option.focus()
      option.closest(".pe-row")?.scrollIntoView({ block: "nearest" })
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="pe-shell">
        <Modal.Dialog className="pe-editor" aria-label={t("peTitle")}>
          <div className="pe-head">
            <Modal.Heading>{t("peTitle")}</Modal.Heading>
            <span className="pe-story" title={story.title}>
              <i style={{ backgroundColor: story.color }} />
              <span dir="auto">{story.title}</span>
            </span>
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </div>
          <div className="pe-body" onKeyDownCapture={keys}>
            <div className="pe-target">
              <div className="pe-caption">
                <ArrowDownRight />
                {t("pePayoff")} · {target.order}
              </div>
              <strong title={beat.title} dir="auto">
                {beat.title}
              </strong>
              <small title={target.scene} dir="auto">
                {target.scene}
              </small>
            </div>
            <div className="pe-options">
              <RadioGroup
                className="pe-modes"
                aria-label={t("peSetups")}
                value={mode}
                onChange={(v) => setMode(v === "any" ? "any" : "all")}
                isDisabled={limit}
              >
                {(["all", "any"] as const).map((value) => (
                  <Radio key={value} value={value}>
                    <Radio.Content>
                      <Radio.Control>
                        <Radio.Indicator />
                      </Radio.Control>
                      <Label>{t(value === "all" ? "peAll" : "peAny")}</Label>
                    </Radio.Content>
                  </Radio>
                ))}
              </RadioGroup>
              <Checkbox
                isSelected={required}
                onChange={setRequired}
                isDisabled={limit}
                aria-describedby={prefix}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label>{t("peRequire")}</Label>
                </Checkbox.Content>
              </Checkbox>
              <p id={prefix}>{t("peRequireHint")}</p>
              {draft && <SetupPreview project={project} draft={draft} beat={beat} reading={reading} />}
            </div>
            <div className="pe-candidates">
              <div className="pe-filter">
                <div className="pe-caption">
                  <ArrowUpRight />
                  {t("peSetups")}
                  <span aria-live="polite">
                    {picked.size} / {setupLimit}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant={only ? "secondary" : "ghost"}
                  aria-pressed={only}
                  onPress={() => {
                    filter(!only)
                    setScope("")
                    search("")
                  }}
                  isDisabled={!picked.size}
                >
                  <ListChecks />
                  {t("peSelected")}
                </Button>
              </div>
              {stories.length > 1 && (
                <div className="pe-scope">
                  <Menu
                    label={t("ctFilter")}
                    items={[
                      { id: "+", label: t("ctAllStories") },
                      ...stories.map((s) => ({
                        id: s.id,
                        label: s.title,
                        icon: <i className="pe-dot" style={{ background: s.color }} />,
                      })),
                    ]}
                    select={(id) => {
                      setScope(id === "+" ? "" : id)
                      filter(false)
                    }}
                  >
                    {active && <i className="pe-dot" style={{ background: active.color }} />}
                    <span className="ellipsis" dir="auto">
                      {active?.title ?? t("ctAllStories")}
                    </span>
                    <ChevronDown />
                  </Menu>
                  <span>{matches.length}</span>
                </div>
              )}
              <TextField
                fullWidth
                aria-label={t("peFind")}
                value={query}
                onChange={search}
                className="pe-search"
              >
                <Search aria-hidden />
                <Input ref={inputRef} autoFocus placeholder={t("peFind")} />
                {query && (
                  <Icon
                    label={t("clear")}
                    run={() => {
                      search("")
                      inputRef.current?.focus()
                    }}
                  >
                    <X />
                  </Icon>
                )}
              </TextField>
              <div className="pe-list" ref={list} role="group" aria-label={t("arcBeats")}>
                {!matches.length && <p>{t(candidates.length ? "noResults" : "peEmpty")}</p>}
                <Windowed
                  items={matches}
                  size={24}
                  label={t("arcBeats")}
                  key={JSON.stringify([only, scope, query])}
                >
                  {({ beat: b, order, scene, warning, cycle, origin, label }) => (
                    <Checkbox
                      key={b.id}
                      className="pe-row"
                      aria-label={label}
                      aria-describedby={prefix + b.id}
                      isSelected={picked.has(b.id)}
                      isDisabled={limit || cycle || (full && !picked.has(b.id))}
                      onChange={(value) => choose(b.id, value)}
                    >
                      <Checkbox.Content>
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                        <Label>
                          <span className="pe-order">{order}</span>
                          <span className="pe-copy">
                            <strong dir="auto" title={b.title}>
                              {b.title}
                            </strong>
                            <span id={prefix + b.id} className="pe-detail">
                              {stories.length > 1 && (
                                <small className="pe-origin" title={origin.title}>
                                  <i className="pe-dot" style={{ background: origin.color }} />
                                  <span dir="auto" className="ellipsis">
                                    {origin.title}
                                  </span>
                                </small>
                              )}
                              <small dir="auto" title={scene}>
                                {scene}
                              </small>
                              {cycle ? (
                                <small className="pe-reason">
                                  <LockKeyhole />
                                  {t("peCycle")}
                                </small>
                              ) : (
                                warning && (
                                  <small className="pe-reason">
                                    <CircleAlert />
                                    {t(warning)}
                                  </small>
                                )
                              )}
                            </span>
                          </span>
                        </Label>
                      </Checkbox.Content>
                    </Checkbox>
                  )}
                </Windowed>
              </div>
              <p role="status">
                {t(limit ? "peLimit" : full ? "peFull" : beat.anchor ? "baOrder" : "peOrder")}
              </p>
            </div>
          </div>
          <div className="pe-footer">
            {original && (
              <Button size="sm" className="pe-remove" variant="ghost" onPress={() => submit(true)}>
                {t("peRemove")}
              </Button>
            )}
            <Button size="sm" variant="secondary" onPress={close}>
              {t("cancel")}
            </Button>
            <Button size="sm" isDisabled={!ready} onPress={() => submit()}>
              {t("save")}
            </Button>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
