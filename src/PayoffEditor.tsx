import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Checkbox, Input, Label, Modal, Radio, RadioGroup, Spinner, TextField } from "@heroui/react"
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  BookOpen,
  GitBranch,
  ListChecks,
  LockKeyhole,
  Search,
  X,
} from "lucide-react"
import { download, type Failure } from "./api"
import { anchorKey, beatCaptions, setupTiming } from "./beatAnchors"
import { failure, useT } from "./i18n"
import { useContinuity } from "./useContinuity"
import { useSetupDraft, useSetupPage, type ScriptSetups } from "./useScriptSetups"
import type { SceneRow } from "./SceneLookup"
import type { Track } from "./ScriptStoryForm"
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
import { Icon, Menu, Popup } from "./ui"
import { Windowed } from "./Windowed"
import "./payoff-editor.css"

type Preview =
  | { project: Project; story: Storyline }
  | { project?: never; id: string; revision: number; storylineId: string; payoff: Payoff }

function SetupPreview({
  draft,
  beatId,
  reading,
  fail,
}: {
  draft: Preview
  beatId: string
  reading: Reading
  fail: (error: unknown) => void
}) {
  const t = useT()
  const [mode, read] = useState(reading)
  const request = useMemo(() => {
    if (draft.project)
      return {
        project: setStoryline(draft.project, draft.story),
        beatId,
        mode,
        revision: draft.project.revision,
      }
    const { id, revision, storylineId, payoff } = draft
    return { id, revision, query: { storylineId, beatId, payoff, mode } }
  }, [draft, beatId, mode])
  const report = useContinuity(request, 250)
  useEffect(() => {
    if (!draft.project && (report?.error as Failure)?.code === "conflict") fail(report?.error)
  }, [report, draft.project, fail])
  const result = report?.data?.results[0]
  const issues = result?.issues.filter((issue) => mode === "paths" || issue.code !== "neverReady")
  const titles = new Map(Object.entries(report?.data?.titles ?? {}))
  const missing = new Set(issues?.flatMap((issue) => issue.missing ?? []))
  if (missing.size && draft.project)
    for (const owner of draft.project.storylines ?? [])
      for (const b of owner.beats) {
        if (missing.has(b.id))
          titles.set(b.id, b.title + (owner.id === draft.story.id ? "" : " · " + owner.title))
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
                (issue.code === "skipped"
                  ? (draft.project?.scenes.find((s) => s.id === issue.sceneId)?.title ??
                    report.data?.sceneTitles?.[issue.sceneId])
                  : "")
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

type Props = {
  reading: Reading
  beat: Beat
  close: (stale: boolean) => void
} & (
  | { story: Storyline; project: Project; paged?: never; save: (next: Storyline) => void }
  | { story: Track; project?: never; paged: ScriptSetups; save: (payoff?: Payoff) => Promise<void> }
)

export function PayoffEditor(props: Props) {
  const { reading, story, beat, project, paged } = props
  const t = useT()
  const original = beat.payoff
  const [picked, setPicked] = useState(() => {
    const origins = new Map(Object.entries(original?.origins ?? {}))
    return new Map(original?.setups.map((id) => [id, origins.get(id) ?? story.id]))
  })
  const [mode, setMode] = useState<Payoff["mode"]>(beat.payoff?.mode ?? "all")
  const [required, setRequired] = useState(beat.payoff?.required ?? true)
  const [query, search] = useState("")
  const [only, filter] = useState(false)
  const [scope, setScope] = useState("")
  const local = useMemo(() => project && setupStories(project, story), [project, story])
  const stories = local ?? paged!.catalog
  const remote = useSetupPage(paged, beat.id, query, scope, only ? picked : undefined)
  const { page } = remote
  const active = stories.find((s) => s.id === scope)
  const prefix = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const count = useMemo(() => project && payoffCount(project), [project])
  const limit = !original && (count ?? remote.limitCount ?? 0) >= payoffLimit
  const unplaced = t("arcUnplaced")
  const sceneName = (s?: SceneRow, anchor?: Beat["anchor"] | null) =>
    s
      ? [
          (s.number || s.position + 1) + " · " + s.title,
          anchor && t(anchor.kind === "line" ? "line" : "objChoice"),
        ]
          .filter(Boolean)
          .join(" · ")
      : unplaced
  const { target, candidates } = useMemo(() => {
    if (!project || !local) {
      const tracks = new Map(stories.map((s) => [s.id, s]))
      const scenes = new Map(page?.scenes.map((s) => [s.id, s]))
      return {
        target: { order: number(paged!.index), scene: sceneName(paged!.scene, beat.anchor) },
        candidates: (page?.rows ?? []).map((b) => {
          const origin = tracks.get(b.storylineId)!
          return {
            beat: b,
            origin,
            order: number(b.index),
            cycle: b.cycle,
            label: origin.id === story.id ? b.title : b.title + " · " + origin.title,
            scene: sceneName(scenes.get(b.sceneId ?? ""), b.anchor),
            terms: "",
            warning: undefined,
          }
        }),
      }
    }
    const scenes = new Map(
      project.scenes.map((scene, i) => [scene.id, sceneLabel(scene, i) + " · " + scene.title]),
    )
    const focus = project.scenes.find((s) => s.id === beat.sceneId)
    const timing = focus && setupTiming(focus, beat)
    const captions = beatCaptions(project, t)
    const blocked = circularSetups(local, beat.id)
    const index = story.beats.findIndex((b) => b.id === beat.id)
    const sceneFor = (b: Beat) =>
      [scenes.get(b.sceneId ?? "") ?? unplaced, captions.get(anchorKey(b.anchor))].filter(Boolean).join(" · ")
    const candidates = local.flatMap((origin) =>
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
  }, [story, stories, beat, project, unplaced, t, local, page, paged])
  const matches = useMemo(() => {
    if (paged) return candidates
    const q = fold(query)
    const sceneMatches = new Map<string, boolean>()
    return candidates.filter(({ beat, terms, scene, origin }) => {
      if (scope && scope !== origin.id) return false
      if (only && !picked.has(beat.id)) return false
      if (!q || terms.includes(q)) return true
      if (!sceneMatches.has(scene)) sceneMatches.set(scene, fold(scene).includes(q))
      return sceneMatches.get(scene)
    })
  }, [candidates, picked, only, query, scope, paged])
  const full = picked.size >= setupLimit
  const unchanged =
    original &&
    original.required === required &&
    original.mode === mode &&
    original.setups.length === picked.size &&
    original.setups.every((id) => picked.has(id))
  const draft = useMemo<Preview | undefined>(() => {
    if (limit || !picked.size) return
    if (project && local) {
      const next = unchanged
        ? story
        : setPayoff(project, story, beat.id, {
            ...setupLinks(local, new Set(picked.keys())),
            mode,
            required,
          })
      if (next) return { project, story: next }
    } else if (paged) {
      const external = [...picked].filter(([, owner]) => owner !== story.id)
      const payoff: Payoff = { setups: [...picked.keys()], mode, required }
      if (external.length) payoff.origins = Object.fromEntries(external)
      return { id: paged.id, revision: paged.revision, storylineId: story.id, payoff }
    }
  }, [beat.id, project, story, local, picked, mode, required, unchanged, limit, paged?.id, paged?.revision])
  const dirty = original ? !unchanged : !!picked.size
  const pending = useSetupDraft(
    paged,
    story.id,
    beat.id,
    draft && !draft.project ? draft.payoff : undefined,
    dirty,
    remote.error,
  )
  const { busy, stale } = pending
  const [exportError, showError] = useState<unknown>()
  const error = pending.error || remote.error
  const ready = !!draft && dirty && !busy && !stale
  const find = t(paged ? "ctFilter" : "peFind")
  function choose(id: string, owner: string, value: boolean) {
    const next = new Map(picked)
    if (value) {
      if (full || limit) return
      next.set(id, owner)
    } else {
      next.delete(id)
      if (only) inputRef.current?.focus()
    }
    if (!next.size) filter(false)
    setPicked(next)
  }
  function submit(remove = false) {
    if (props.project) {
      const next = remove ? setPayoff(props.project, props.story, beat.id) : draft?.project && draft.story
      if (next) props.save(next)
    } else if (remove || (draft && !draft.project)) {
      const value = !remove && draft && !draft.project ? draft.payoff : undefined
      void pending.submit(() => props.save(value))
    }
  }
  function close() {
    if (busy) return
    if (paged && dirty) pending.ask(true)
    else props.close(stale)
  }
  function changePage(offset: number) {
    remote.go(offset)
    if (list.current) list.current.scrollTop = 0
    inputRef.current?.focus()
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
      isDismissable={!paged}
      isKeyboardDismissDisabled={busy || pending.discard}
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
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </div>
          <div className="pe-body" onKeyDownCapture={keys} inert={busy}>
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
              {draft && !stale && (
                <SetupPreview draft={draft} beatId={beat.id} reading={reading} fail={pending.fail} />
              )}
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
                    remote.go(0)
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
                      remote.go(0)
                    }}
                  >
                    {active && <i className="pe-dot" style={{ background: active.color }} />}
                    <span className="ellipsis" dir="auto">
                      {active?.title ?? t("ctAllStories")}
                    </span>
                    <ChevronDown />
                  </Menu>
                  <span>{paged ? page?.matches : matches.length}</span>
                </div>
              )}
              <TextField
                fullWidth
                aria-label={find}
                value={query}
                onChange={(value) => {
                  search(value)
                  remote.go(0)
                }}
                className="pe-search"
              >
                <Search aria-hidden />
                <Input ref={inputRef} autoFocus placeholder={find} />
                {query && (
                  <Icon
                    label={t("clear")}
                    run={() => {
                      search("")
                      remote.go(0)
                      inputRef.current?.focus()
                    }}
                  >
                    <X />
                  </Icon>
                )}
              </TextField>
              <div className="pe-list" ref={list} role="group" aria-label={t("arcBeats")}>
                {paged && !page
                  ? !remote.error && (
                      <p>
                        <Spinner size="sm" aria-label={t("loading")} />
                      </p>
                    )
                  : !matches.length && (
                      <p>{t(candidates.length || query || scope ? "noResults" : "peEmpty")}</p>
                    )}
                {page && page.matches > page.pageSize && (
                  <div className="play-pages row">
                    <small role="status">
                      {page.offset + 1}–{page.offset + page.rows.length} / {page.matches}
                    </small>
                    <Icon
                      label={t("findPrevPage")}
                      disabled={!page.offset}
                      run={() => changePage(page.offset - page.pageSize)}
                    >
                      <ChevronLeft />
                    </Icon>
                    <Icon
                      label={t("findNextPage")}
                      disabled={page.offset + page.pageSize >= page.matches}
                      run={() => changePage(page.offset + page.pageSize)}
                    >
                      <ChevronRight />
                    </Icon>
                  </div>
                )}
                <Windowed
                  items={matches}
                  size={page?.pageSize ?? 24}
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
                      onChange={(value) => choose(b.id, origin.id, value)}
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
          {!!error && (
            <div className="pe-error" role="alert">
              <span>{stale ? t("pgChanged") : failure(t, error)}</span>
              {!!remote.error && !stale && (
                <Button size="sm" variant="secondary" onPress={remote.retry}>
                  {t("retry")}
                </Button>
              )}
              {dirty && (
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => void download(t("peTitle"), "txt", pending.backup()).catch(showError)}
                >
                  {t("export")}
                </Button>
              )}
              {!!exportError && <span>{failure(t, exportError)}</span>}
            </div>
          )}
          <div className="pe-footer">
            {original && (
              <Button
                size="sm"
                className="pe-remove"
                variant="ghost"
                isDisabled={busy || stale}
                onPress={() => submit(true)}
              >
                {t("peRemove")}
              </Button>
            )}
            <Button size="sm" variant="secondary" isDisabled={busy} onPress={close}>
              {t(stale ? "latest" : "cancel")}
            </Button>
            <Button size="sm" isDisabled={!ready} onPress={() => submit()}>
              {t(busy ? "saving" : "save")}
            </Button>
          </div>
          {pending.discard && (
            <Popup
              title={t("unsaved")}
              danger
              close={() => pending.ask(false)}
              submit={() => props.close(stale)}
              button={t("recDrop")}
            >
              {t("lfDiscard")}
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
