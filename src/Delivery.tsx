import type { ObjectiveFocus } from "./objectiveModel"
import { useId, useContext, useEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner, Tooltip } from "@heroui/react"
import {
  ArrowUpRight,
  BookOpen,
  Boxes,
  CheckCheck,
  ChevronDown,
  Download,
  FileJson,
  Languages,
  PackageOpen,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
  Upload,
} from "lucide-react"
import { call, download } from "./api"
import { failure, Language, useT, type Key } from "./i18n"
import { labels, makeReader, type Words } from "./reader/offline"
import { sceneStart } from "./outline"
import { type Project, sceneLabel } from "./model"
import { Bar } from "./Panels"
import { WorldSearch } from "./WorldLinks"
import { tabPanel, Icon, Menu, Picker, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { RuntimeStrings } from "./RuntimeStrings"
import { RuntimeTest } from "./RuntimeTest"
import type { ReturnedPlaytest, StartDiscussion } from "./PlaytestFeedback"
import { StoryUpdate } from "./StoryUpdate"
import { BuildReport } from "./BuildReport"
import { runtimeLocales } from "./runtimeText"
import {
  changeLanguage,
  deliveryIndex,
  runtimeInput,
  parseSettings,
  releaseDefaults,
  selectedLocales,
  type Build,
  type BuildOptions,
  type BuildReport as Report,
  type DeliveryIndex,
} from "./deliveryModel"
import "./delivery.css"

type Props = {
  translate: (locale: string, id: string, sceneId?: string) => void
  objective: (focus: ObjectiveFocus) => void
  project: Project
  go: (scene: string, id?: string) => void
  flush: () => Promise<Project>
  state: "saved" | "saving" | "unsaved"
  playtest?: ReturnedPlaytest
  keepPlaytest: (playtest?: ReturnedPlaytest) => void
  draft?: StartDiscussion
  settings?: BuildOptions
  update: (options: BuildOptions) => void
} & (
  | {
      paged: { locales: string[]; approve: (locale: string, trigger: Element) => void; failed: (error: unknown) => void; busy: (value: boolean) => void }
      initial?: never
      change?: never
      history?: never
    }
  | {
      paged?: never
      initial?: { id: string; locale: string }
      change: (p: Project, key?: string) => void
      history: (lineId: string, locale?: string) => void
    }
)
type Result = {
  project: Project
  options: BuildOptions
  report?: Report
  error?: unknown
  excerpts?: Build["excerpts"]
}

function EntryScenes({
  index,
  active,
  choose,
  close,
}: {
  index: DeliveryIndex
  active: string
  choose: (id: string) => void
  close: () => void
}) {
  const t = useT(),
    [q, set] = useState("")
  const query = q.trim().toLocaleLowerCase()
  const items = [...index.scenes.values()].filter(({ scene }) =>
    [scene.title, scene.id, scene.heading, scene.productionNumber].some((s) =>
      s?.toLocaleLowerCase().includes(query),
    ),
  )
  return (
    <Popup wide title={t("rtStart")} close={close}>
      <WorldSearch label={t("filterScenes")} value={q} update={set} />
      <Button size="sm" variant={!active ? "secondary" : "ghost"} onPress={() => choose("")}>
        {t("rtDefault")}
      </Button>
      <div className="dl-scenes">
        <Windowed
          key={query}
          items={items}
          size={24}
          label={t("scenes")}
          initialIndex={items.findIndex((i) => i.scene.id === active)}
        >
          {({ scene, index }) => (
            <Button
              variant={scene.id === active ? "secondary" : "ghost"}
              size="sm"
              key={scene.id}
              onPress={() => choose(scene.id)}
            >
              <small>{sceneLabel(scene, index)}</small>
              <span className="ellipsis">{scene.title}</span>
              <code className="ellipsis">{scene.id}</code>
            </Button>
          )}
        </Windowed>
        {!items.length && <p>{t("noResults")}</p>}
      </div>
    </Popup>
  )
}
export function Delivery({
  initial,
  paged,
  translate,
  objective,
  project,
  change,
  go,
  history,
  settings,
  playtest,
  keepPlaytest,
  draft,
  update,
  flush,
  state,
}: Props) {
  const t = useT(),
    panelId = useId(),
    [page, view] = useState(initial ? "runtimeText" : "runtimeBuild")
  const language = useContext(Language)
  const [locale, setLocale] = useState(initial?.locale ?? settings?.locales[0] ?? "")
  const [focus, reveal] = useState(initial?.id ?? "")
  const [showUpdate, setShowUpdate] = useState(false)
  const [entry, choose] = useState(false),
    [busy, wait] = useState(false)
  const [error, fail] = useState<unknown>()
  const [result, set] = useState<Result>(),
    [retry, again] = useState(0)
  const file = useRef<HTMLInputElement>(null)
  const checking = page !== "runtimeText"
  const excerpts = result?.project === project ? result.excerpts : undefined
  const index = useMemo(
    () => (checking ? deliveryIndex(project, excerpts) : undefined),
    [project, checking, excerpts],
  )
  const missingStart = !!(settings?.startSceneId && index && !index.scenes.has(settings.startSceneId))
  const options = useMemo(() => {
    if (!settings) return releaseDefaults
    return missingStart ? { ...settings, startSceneId: "" } : settings
  }, [settings, missingStart])
  const start = index?.scenes.get(options.startSceneId || sceneStart(project))!
  const tags = useMemo(
    () => (checking ? (paged?.locales ?? runtimeLocales(project)) : []),
    [project.scenes, project.objectives, checking, paged?.locales],
  )
  const available = useMemo(() => selectedLocales(tags, options, locale), [tags, options, locale])
  const ready =
    result?.project === project && result.options === options && state === "saved" ? result : undefined
  const report = ready?.report
  const patch = (part: Partial<BuildOptions>) => update({ ...options, ...part })

  useEffect(() => {
    if (!checking || state !== "saved") return
    const task = new AbortController()
    const timer = setTimeout(() => {
      call<Build>(
        project.paged ? "scriptRuntimeBuild" : "runtimeBuild",
        { ...runtimeInput(project), options, emit: false },
        task.signal,
      )
        .then(({ report, excerpts }) => {
          if (!task.signal.aborted) set({ project, options, report, excerpts })
        })
        .catch((error) => {
          if (task.signal.aborted) return
          paged?.failed(error)
          set({ project, options, error })
        })
    }, 175)
    return () => {
      task.abort()
      clearTimeout(timer)
    }
  }, [checking, state, project, options, retry])

  function navigate(key: string) {
    if (paged && key === "runtimeText") return localize(locale)
    reveal("")
    view(key)
  }
  function localize(tag: string, id = "", sceneId?: string) {
    if (paged) return translate(tag || options.locales[0] || "", id, sceneId)
    setLocale(tag)
    reveal(id)
    view("runtimeText")
  }
  async function exportPackage(target: "json" | "reader" | "unreal" | "unity" = "json") {
    if (!report || report.blocked || busy) return
    wait(true)
    paged?.busy(true)
    try {
      const saved = await flush()
      if (saved.revision !== project.revision || saved.id !== project.id) throw { code: "staleEdit" }
      const data = await call<Build>(saved.paged ? "scriptRuntimeBuild" : "runtimeBuild", {
        ...runtimeInput(saved),
        options,
        emit: true,
      })
      if (!data.content || report.sha256 !== data.report.sha256) throw { code: "staleEdit" }
      const name = project.title + "-r" + saved.revision
      if (target === "reader") {
        const { default: bundle } = await import("../node_modules/.plotema/reader.json?raw")
        const words = Object.fromEntries(labels.map((key) => [key, t(key)])) as Words
        const html = makeReader(JSON.parse(bundle), {
          story: data.content,
          sha256: report.sha256,
          language,
          words,
        })
        await download(name + ".playtest", "html", html)
      } else if (target === "unreal" || target === "unity") {
        // Stable filenames keep engine asset references intact across revisions.
        await download(project.title, target === "unreal" ? "plotemastory" : "json", data.content)
      } else {
        await download(name + ".runtime", "json", data.content)
      }
    } catch (e) {
      paged?.failed(e)
      fail(e)
    } finally {
      paged?.busy(false)
      wait(false)
    }
  }
  async function importSettings(f: File) {
    try {
      const next = f.size <= 65536 && parseSettings(await f.text(), project)
      if (!next) {
        fail(t("rtInvalid"))
        return
      }
      update(next)
      setLocale(next.locales[0] ?? "")
    } catch (e) {
      fail(e)
    }
  }
  function option(key: "directions" | "allowFallback" | "requireFinal", label: Key) {
    return (
      <SelectionMark
        caption
        label={t(label)}
        checked={options[key]}
        set={(value) => patch({ [key]: value })}
      />
    )
  }
  return (
    <div className="dl-workspace">
      <Bar
        panelId={panelId}
        label={t("delivery")}
        value={page}
        set={navigate}
        tabs={[
          ["runtimeBuild", <Boxes />],
          ["runtimeText", <Languages />],
          ["runtimeTest", <Play />],
        ]}
      >
        <small>
          {t("revision")} {project.revision}
        </small>
        {page === "runtimeText" && (
          <Button size="sm" variant="tertiary" onPress={() => translate(locale, focus)}>
            <Languages />
            {t("locOpen")}
          </Button>
        )}
        {checking && paged && tags.length > 0 && (
          <Tooltip delay={500}>
            <Button
              size="sm"
              variant="tertiary"
              className="dl-approval"
              aria-label={t("rsApprove")}
              isDisabled={busy}
              onPress={({ target }) => paged.approve(options.locales[0] || tags[0], target)}
            >
              <CheckCheck />
              <span>{t("rsApprove")}</span>
            </Button>
            <Tooltip.Content>{t("rsApprove")}</Tooltip.Content>
          </Tooltip>
        )}
        {checking && (
          <Button
            size="sm"
            isDisabled={busy || !report || report.blocked}
            onPress={() => void exportPackage()}
          >
            {busy ? <Spinner size="sm" /> : <Download />}
            {t("rtPackage")}
          </Button>
        )}
      </Bar>
      {!index ? (
        !paged && <RuntimeStrings {...{ project, change, locale, setLocale, go, focus, history, panelId }} />
      ) : (
        <div className="dl-body" {...tabPanel(panelId, page)}>
          <h2 className="sr-only">{t(page === "runtimeBuild" ? "runtimeBuild" : "runtimeTest")}</h2>
          {page === "runtimeBuild" && (
            <aside className="dl-config">
              <section>
                <div className="dl-row">
                  <h3>
                    <PackageOpen />
                    {t("runtimeExport")}
                  </h3>
                  <span className="spacer" />
                  <input
                    ref={file}
                    type="file"
                    accept=".json,application/json"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      e.target.value = ""
                      if (f) void importSettings(f)
                    }}
                  />
                  <Icon label={t("rtLoad")} run={() => file.current?.click()}>
                    <Upload />
                  </Icon>
                  <Icon
                    label={t("rtOptions")}
                    run={() =>
                      void download(
                        project.title + ".options",
                        "json",
                        JSON.stringify(options, null, 2),
                      ).catch(fail)
                    }
                  >
                    <FileJson />
                  </Icon>
                  <Icon
                    label={t("reset")}
                    run={() => {
                      update(releaseDefaults)
                      setLocale("")
                    }}
                  >
                    <RotateCcw />
                  </Icon>
                </div>
                <p>{t("rtBuildHint")}</p>
              </section>
              <section>
                <h3>{t("rtStart")}</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={
                    t("rtStart") + " · " + sceneLabel(start.scene, start.index) + " " + start.scene.title
                  }
                  className="dl-entry"
                  onPress={() => choose(true)}
                >
                  <small>{sceneLabel(start.scene, start.index)}</small>{" "}
                  <span className="ellipsis">{start.scene.title}</span>
                  <ChevronDown />
                </Button>
                <h3>{t("rtScope")}</h3>
                <div className="dl-scope">
                  {([true, false] as const).map((v) => (
                    <Button
                      size="sm"
                      aria-pressed={options.reachableOnly === v}
                      variant={options.reachableOnly === v ? "secondary" : "ghost"}
                      key={String(v)}
                      onPress={() => patch({ reachableOnly: v })}
                    >
                      {t(v ? "rtReachable" : "rtAll")}
                    </Button>
                  ))}
                </div>
                <p>{t(options.reachableOnly ? "rtScopeHint" : "rtFull")}</p>
                {option("directions", "rtDirections")}
                <SelectionMark
                  caption
                  label={t("rtAudio")}
                  checked={options.audio}
                  set={(enabled) => patch({ audio: enabled, audioPolicy: enabled ? "recorded" : undefined })}
                />
                {options.audio && (
                  <>
                    <Picker
                      label={t("rtVoice")}
                      value={options.audioPolicy ?? "linked"}
                      options={{
                        recorded: t("rtVoiceRecorded"),
                        complete: t("rtVoiceComplete"),
                        linked: t("rtVoiceAll"),
                      }}
                      change={(id) => patch({ audioPolicy: id as BuildOptions["audioPolicy"] })}
                    />
                    <p>{t("rtAudioHint")}</p>
                    {!!options.locales.length && <p>{t("rtDubPolicy")}</p>}
                  </>
                )}
              </section>
              <section>
                <div className="dl-row">
                  <h3>
                    {t("rtLanguages")} · {options.locales.length}
                  </h3>
                  <span className="spacer" />
                  <Icon label={t("runtimeText")} run={() => localize(locale)}>
                    <ArrowUpRight />
                  </Icon>
                </div>
                {!!available.length ? (
                  <div className="dl-tags">
                    <Windowed items={available} size={20} label={t("rtLanguages")}>
                      {([id, name]) => {
                        const included = options.locales.includes(id)
                        return (
                          <Button
                            key={id}
                            size="sm"
                            variant={included ? "secondary" : "ghost"}
                            aria-pressed={included}
                            isDisabled={!included && options.locales.length >= 16}
                            onPress={() => update(changeLanguage(options, id, !included))}
                          >
                            {name}
                          </Button>
                        )
                      }}
                    </Windowed>
                  </div>
                ) : (
                  <p>{t("rtNone")}</p>
                )}
                {available.length >= 16 && <p>{t("rtCountHint")}</p>}
                {!options.locales.length ? (
                  <Button size="sm" variant="tertiary" onPress={() => localize(locale)}>
                    <Languages />
                    {t("runtimeText")}
                  </Button>
                ) : (
                  <>
                    {option("requireFinal", "rtFinal")}
                    {option("allowFallback", "rtFallback")}
                  </>
                )}
              </section>
              <section className="dl-privacy">
                <ShieldCheck />
                <small>{t("rtPrivacy")}</small>
              </section>
            </aside>
          )}
          {!ready ? (
            <div className="dl-pending">
              <Spinner aria-label={t("loading")} />
              {t(state === "saved" ? "loading" : state)}
            </div>
          ) : ready.error || !report ? (
            <div className="dl-pending" role="alert">
              {failure(t, ready.error)}
              <Button
                size="sm"
                onPress={() => {
                  set(undefined)
                  again(retry + 1)
                }}
              >
                <RefreshCw />
                {t("retry")}
              </Button>
            </div>
          ) : page === "runtimeTest" ? (
            report.blocked ? (
              <div className="dl-pending">
                <p>{t("rtBlockedHint")}</p>
                <Button size="sm" onPress={() => navigate("runtimeBuild")}>
                  {t("runtimeBuild")}
                </Button>
              </div>
            ) : (
              <RuntimeTest
                key={report.sha256}
                failed={paged?.failed}
                sha256={report.sha256}
                playtest={playtest?.sha256 === report.sha256 ? playtest : undefined}
                {...{ project, index, options, go, localize, keepPlaytest, draft }}
                initial={locale}
              />
            )
          ) : (
            <div className="dl-report">
              <div className="dl-row dl-report-top">
                <h3>{t("rtSummary")}</h3>
                <Icon
                  label={t("rtRecheck")}
                  run={() => {
                    set(undefined)
                    again(retry + 1)
                  }}
                >
                  <RefreshCw />
                </Icon>
                <div className="dl-row dl-actions">
                  <Menu
                    label={t("rtEngineExport")}
                    items={[
                      {
                        id: "unreal",
                        label: "Unreal Engine (.plotemastory)",
                        disabled: busy || report.blocked,
                      },
                      { id: "unity", label: "Unity (.json)", disabled: busy || report.blocked },
                      { id: "update", label: t("rtUpdate"), disabled: busy || report.blocked },
                    ]}
                    select={(id) => {
                      if (id === "update") setShowUpdate(true)
                      else void exportPackage(id === "unreal" ? "unreal" : "unity")
                    }}
                  >
                    <Boxes />
                    {t("rtEngineExport")}
                    <ChevronDown />
                  </Menu>
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={report.blocked}
                    onPress={() => navigate("runtimeTest")}
                  >
                    <Play />
                    {t("rtSim")}
                  </Button>
                </div>
              </div>
              <section className="dl-reader">
                <div>
                  <h3>
                    <BookOpen />
                    {t("rdTitle")}
                  </h3>
                  <p>{t("rdPrivacy")}</p>
                  {!options.directions && report.lines === 0 && (
                    <p className="dl-row" role="status">
                      <TriangleAlert className="dl-warn" />
                      {t("rtNoParagraphs")}
                    </p>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={busy || report.blocked}
                  onPress={() => void exportPackage("reader")}
                >
                  <Download />
                  {t("rdExport")}
                </Button>
              </section>
              {showUpdate && !report.blocked && (
                <StoryUpdate
                  key={report.sha256}
                  failed={paged?.failed}
                  {...{ project, options }}
                  sha256={report.sha256}
                  close={() => setShowUpdate(false)}
                />
              )}
              <BuildReport
                index={index}
                options={options}
                report={report}
                edit={(item) =>
                  item.objectiveId || item.code.startsWith("objective")
                    ? objective({ id: item.objectiveId, stageId: item.stageId, locale: item.locale })
                    : go(item.sceneId, item.lineId)
                }
                localize={localize}
              />
            </div>
          )}
        </div>
      )}
      {index && entry && (
        <EntryScenes
          index={index}
          active={options.startSceneId}
          close={() => choose(false)}
          choose={(id) => {
            patch({ startSceneId: id })
            choose(false)
          }}
        />
      )}
      {!!error && (
        <Popup title={t("delivery")} close={() => fail(undefined)}>
          <p role="alert">{typeof error === "string" ? error : failure(t, error)}</p>
        </Popup>
      )}
    </div>
  )
}
