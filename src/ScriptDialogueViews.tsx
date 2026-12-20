import { useEffect, useEffectEvent, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowDownWideNarrow,
  Bookmark,
  ChevronDown,
  Columns3,
  FileSpreadsheet,
  ListFilter,
  RotateCcw,
  Settings2,
  Save,
} from "lucide-react"
import { call, type Failure } from "./api"
import { DialogueViews, ReportColumns } from "./DialogueViews"
import {
  catalog,
  changeLanguage,
  freshView,
  sameView,
  validSettings,
  type Catalog,
  type ViewSettings,
  type ViewState,
} from "./dialogueView"
import { failure, languages, useGridLabels, useT } from "./i18n"
import { gridSettings, type ProductionCatalog } from "./productionViewModel"
import { TargetLanguage, type LineFilter } from "./ScriptLineFilters"
import { validRuntimeLocale } from "./runtimeText"
import { SelectValue } from "./TableOptions"
import { Icon, Popup } from "./ui"
import { ArrangeColumns, FilterLines, SortLines } from "./ViewOptions"
import type { LineColumn } from "./grid"

type Panel = "layout" | "rules" | "sort" | "views" | "save" | "report" | "filters"
type Batch = ProductionCatalog & { revision: number; offset: number; total: number }

async function readCatalog(id: string, revision: number, signal: AbortSignal) {
  const scenes: ProductionCatalog["scenes"] = []
  let first: Batch | undefined
  do {
    const row: Batch = await call<Batch>(
      "scriptDialogue",
      {
        id,
        revision,
        omitted: true,
        catalog: true,
        offset: scenes.length,
      },
      signal,
    )
    first ??= row
    if (
      row.revision !== revision ||
      row.offset !== scenes.length ||
      !Number.isSafeInteger(row.total) ||
      row.total !== first.total ||
      !row.scenes.length ||
      scenes.length + row.scenes.length > row.total
    )
      throw { code: "invalid" }
    scenes.push(...row.scenes)
  } while (scenes.length < first.total)
  return { characters: first.characters, lineFields: first.lineFields, scenes }
}

export function useProductionView(
  id: string,
  revision: number,
  scope: { query: string; filter?: LineFilter; view?: ViewState },
  denied: () => void,
) {
  const t = useT(),
    l = useGridLabels()
  const [panel, present] = useState<Panel>()
  const [attempt, retry] = useState(0)
  const [answer, set] = useState<{
    id: string
    revision: number
    data?: ProductionCatalog
    error?: unknown
  }>()
  const { query, filter, view } = scope
  const loaded = answer?.id === id && answer.revision === revision ? answer : undefined
  const data = loaded?.data
  const needs = !!view || !!panel
  const deny = useEffectEvent(denied)
  useEffect(() => {
    if (!needs || loaded) return
    const task = new AbortController()
    void readCatalog(id, revision, task.signal).then(
      (data) => {
        if (!task.signal.aborted) set({ id, revision, data })
      },
      (error) => {
        if (task.signal.aborted) return
        if ((error as Failure)?.code === "forbidden") deny()
        else set({ id, revision, error })
      },
    )
    return () => task.abort()
  }, [needs, id, revision, attempt, loaded])
  const state = useMemo<ViewState>(
    () => view ?? { settings: gridSettings(query, filter) },
    [view, query, filter],
  )
  const { settings } = state
  const locale = settings.locale
  const defs = useMemo(
    () =>
      data &&
      catalog(data, locale, t, {
        source: l("source"),
        target: languages[locale] ?? locale,
        missing: l("missing"),
      }),
    [data, locale, t, l],
  )
  const valid = !!defs && !!validSettings(settings, defs)
  const modified =
    !!view && !sameView(settings, view.current?.settings ?? view.preset?.settings ?? freshView())
  const label = [
    defs?.get("speaker")?.options?.get(settings.speaker),
    settings.voice && t(settings.voice),
    locale,
    settings.status === "missing" ? l("missing") : settings.status && t(settings.status),
  ]
    .filter(Boolean)
    .join(" · ")
  return {
    id,
    panel,
    present,
    valid,
    state,
    defs,
    label,
    modified,
    error: loaded?.error,
    retry: () => {
      set(undefined)
      retry(attempt + 1)
    },
    close: () => present(undefined),
  }
}

type Controls = ReturnType<typeof useProductionView>

export function ViewBar({
  tools,
  active,
  reset,
  disabled,
  report,
  fields,
}: {
  fields?: () => void
  tools: Controls
  active: boolean
  reset: () => void
  disabled: boolean
  report: boolean
}) {
  const t = useT(),
    l = useGridLabels()
  const { state, present, modified } = tools
  const { groups, since, sorts } = state.settings
  const filters = groups.reduce((n, group) => n + group.rules.length, since ? 1 : 0)
  const label = state.current?.name ?? t(state.preset?.label ?? "dvBase")
  return (
    <div className="row pd-views" aria-label={t("dvViews")} role="group" inert={disabled}>
      <Button
        size="sm"
        variant="tertiary"
        className="pd-current"
        aria-label={t("dvViews") + " · " + label}
        aria-description={modified ? t("dvModified") : undefined}
        onPress={() => present("views")}
      >
        <Bookmark />
        <span className="ellipsis" title={label}>
          {label}
        </span>
        {modified && <i aria-hidden title={t("dvModified")} />}
        <ChevronDown />
      </Button>
      <Icon label={t("dvSaveAs")} run={() => present("save")}>
        <Save />
      </Icon>
      {active && (
        <Icon label={t("dvReset")} run={reset}>
          <RotateCcw />
        </Icon>
      )}
      <Button
        variant={filters ? "secondary" : "ghost"}
        size="sm"
        aria-label={t("dvAdvanced")}
        onPress={() => present("rules")}
      >
        <ListFilter />
        <span>{t("dvAdvanced")}</span>
        {filters || null}
      </Button>
      <Button
        variant={sorts.length ? "secondary" : "ghost"}
        size="sm"
        aria-label={t("dvSort")}
        onPress={() => present("sort")}
      >
        <ArrowDownWideNarrow />
        <span>{t("dvSort")}</span>
        {sorts.length || null}
      </Button>
      <Button variant="ghost" size="sm" aria-label={t("dvLayout")} onPress={() => present("layout")}>
        <Columns3 />
        <span>{l("columns")}</span>
      </Button>
      {fields && (
        <Button size="sm" variant="ghost" aria-label={t("lfManage")} onPress={fields}>
          <Settings2 />
          <span>{t("lfManage")}</span>
        </Button>
      )}
      <span className="spacer" />
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("dvReport")}
        isDisabled={!report}
        onPress={() => present("report")}
      >
        <FileSpreadsheet />
        <span>{t("dvReport")}</span>
      </Button>
    </div>
  )
}

export function ViewPanel({
  tools,
  apply,
  preview,
  report,
  count,
}: {
  tools: Controls
  apply: (next: ViewState) => void
  preview: (columns: LineColumn[], signal: AbortSignal) => Promise<string>
  report: (columns: LineColumn[]) => void
  count: number
}) {
  const t = useT()
  const { panel, defs, valid, state, id, error, close } = tools
  if (!panel) return null
  if (!defs)
    return (
      <Popup title={t("dvViews")} close={close}>
        {error ? (
          <>
            <p role="alert">{failure(t, error)}</p>
            <Button size="sm" onPress={tools.retry}>
              {t("retry")}
            </Button>
          </>
        ) : (
          <Spinner aria-label={t("loading")} />
        )}
      </Popup>
    )
  const settings = state.settings
  const patch = (p: Partial<ViewSettings>) => apply({ ...state, settings: { ...settings, ...p } })
  const common = { settings, defs, close, apply: patch }
  switch (panel) {
    case "views":
    case "save":
      return (
        <DialogueViews
          id={id}
          valid={valid}
          close={close}
          state={state}
          saveAs={panel === "save"}
          apply={apply}
        />
      )
    case "layout":
      return <ArrangeColumns {...common} compact={false} />
    case "rules":
      return <FilterLines {...common} id={id} />
    case "sort":
      return <SortLines {...common} />
    case "filters":
      return <BasicFilters {...common} />
    case "report":
      return (
        <ReportColumns
          count={count}
          settings={settings}
          defs={defs}
          close={close}
          preview={preview}
          submit={async (columns) => {
            close()
            report(columns)
          }}
        />
      )
  }
}

function BasicFilters({
  settings,
  defs,
  apply,
  close,
}: {
  settings: ViewSettings
  defs: Catalog
  apply: (settings: ViewSettings) => void
  close: () => void
}) {
  const t = useT(),
    l = useGridLabels()
  const [locale, language] = useState(settings.locale)
  const [speaker, cast] = useState(settings.speaker)
  const [voice, recording] = useState(settings.voice)
  const [status, progress] = useState(settings.status)
  const target = locale.trim()
  const all = (id: LineColumn) => new Map([["*", t("all")], ...defs.get(id)!.options!])
  const statuses = all("status")
  if (target) statuses.set("missing", l("missing"))
  else statuses.delete("missing")
  const value = (id: string) => (id === "*" ? "" : id)
  return (
    <Popup
      title={t("pgLineFilters")}
      close={close}
      button={t("findDisplay")}
      disabled={!!target && !validRuntimeLocale(target)}
      submit={() => apply({ ...changeLanguage(settings, target), speaker, voice, status })}
    >
      <TargetLanguage
        value={locale}
        change={(v) => {
          language(v)
          progress("")
        }}
        tags={[]}
      />
      <SelectValue
        label={t("speakerLabel")}
        options={all("speaker")}
        value={speaker || "*"}
        set={(id) => cast(value(id))}
      />
      <SelectValue
        label={t("status")}
        options={statuses}
        value={status || "*"}
        set={(id) => progress(value(id) as typeof status)}
      />
      <SelectValue
        label={t("voice")}
        options={all("voice")}
        value={voice || "*"}
        set={(id) => recording(value(id) as typeof voice)}
      />
    </Popup>
  )
}
