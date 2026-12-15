import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  GitBranch,
  LockKeyhole,
  Milestone,
  Pencil,
  Route,
  ShieldCheck,
} from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { sceneLabel, type Choice } from "./model"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { Icon, Menu, Popup } from "./ui"
import {
  coverageIndex,
  coverageRows,
  filters,
  type Filter,
  type Hit,
  type Coverage,
  type TestIndex,
  type TestPlay,
} from "./storyTests"

type Props = {
  index: TestIndex
  data: Coverage
  special: number
  go: (scene: string) => void
  edit: (scene: string, choice: Choice) => void
  reference: { id: string; revision: number }
  launch: (test: TestPlay) => void
}
type Search = { hit: Hit; error?: unknown; reason?: Key }

export function TestCoverage({ index, data, go, edit, launch, reference, special }: Props) {
  const t = useT(),
    [filter, set] = useState<Filter>("qaUntaken"),
    [query, search] = useState("")
  const [probe, check] = useState<Search>()
  const active = useRef<Search | undefined>(undefined)
  useEffect(
    () => () => {
      active.current = undefined
    },
    [],
  )
  const reach = useMemo(() => coverageIndex(data), [data])
  const rows = useMemo(() => coverageRows(index, reach, filter, query), [index, reach, filter, query])
  const counts: Record<Filter, number> = {
    qaAllScenes: index.scenes.size,
    qaVisited: reach.visited.size,
    qaUnvisited: index.scenes.size - reach.visited.size,
    choices: index.choices.size,
    qaUntaken: index.choices.size - reach.taken.size,
    qaTaken: reach.taken.size,
    qaAllowed: reach.allowed.size,
    qaDenied: reach.denied.size,
    qaBoth: reach.both.size,
  }
  const metric: [Key, Filter, number, number][] = [
    ["qaVisited", "qaVisited", reach.visited.size, index.scenes.size],
    ["qaTaken", "qaTaken", reach.taken.size, index.choices.size],
    ["qaAllowed", "qaAllowed", reach.allowed.size, index.choices.size],
    ["qaDenied", "qaDenied", reach.denied.size, index.choices.size],
    ["qaBoth", "qaBoth", reach.both.size, index.choices.size],
  ]
  function switchFilter(v: Filter) {
    set(v)
    search("")
  }
  function cancel() {
    active.current = undefined
    check(undefined)
  }
  async function find(hit: Hit) {
    const job = { hit }
    active.current = job
    check(job)
    const { scene, choice } = hit
    try {
      const suggestion = await call<{ path: string[] | null; complete: boolean }>("storyTestSuggest", {
        ...reference,
        sceneId: scene.id,
        ...(choice && { choiceId: choice.id }),
      })
      if (active.current !== job) return
      if (suggestion.path === null) {
        check({ hit, reason: suggestion.complete ? "qaNoPath" : "qaBudget" })
        return
      }
      cancel()
      launch({
        name: choice?.label || scene.title,
        route: { start: "", initial: [], initialValues: {}, path: suggestion.path },
      })
    } catch (e) {
      if (active.current === job) check({ hit, error: e })
    }
  }
  const scenes = filter === "qaUnvisited" || filter === "qaVisited" || filter === "qaAllScenes"
  const filtersMenu = filters.map((id) => ({ id, label: t(id) + " · " + counts[id] }))
  return (
    <article className="qt-coverage qt-scroll">
      <div className="qt-metrics">
        {metric.map(([label, scope, n, total]) => (
          <Button
            variant="ghost"
            key={scope}
            aria-pressed={filter === scope}
            aria-label={t(scope)}
            onPress={() => switchFilter(scope)}
          >
            <span>{t(label)}</span>
            <strong>
              {n} <small>/ {total}</small>
            </strong>
            <i>
              <i style={{ width: total ? (100 * n) / total + "%" : "0%" }} />
            </i>
          </Button>
        ))}
      </div>
      <div className="qt-line qt-context">
        <ShieldCheck />
        <p>{t("qaCoverageHint")}</p>
        {!!special && (
          <small>
            {t("qaManual")} · {special}
          </small>
        )}
      </div>
      <div className="qt-line qt-subbar">
        <Menu label={t("filter")} items={filtersMenu} select={(id) => switchFilter(id as Filter)}>
          {t(filter)} · {rows.length}
          <ChevronDown />
        </Menu>
        <span className="spacer" />
        <WorldSearch label={t("search")} value={query} update={search} />
      </div>
      {!rows.length ? (
        <div className="qt-blank">
          <Milestone />
          <p>{t("noResults")}</p>
        </div>
      ) : (
        <div className="qt-hits" key={filter + "/" + query}>
          <Windowed items={rows} size={40} label={t("qaCoverage")}>
            {({ scene, choice }, i) => {
              const num = sceneLabel(scene, index.scenes.get(scene.id)!.index)
              const label = choice ? choice.label || t("continue") : scene.title
              const destination = choice && index.scenes.get(choice.target)
              return (
                <div key={i} className="qt-line qt-hit">
                  <div className="qt-hit-title">
                    <small className="ellipsis">
                      {num} · {choice ? scene.title : scene.heading || scene.id}
                    </small>
                    <b dir="auto">{label}</b>
                    {destination && (
                      <span className="qt-line">
                        <GitBranch />
                        {destination.scene.title}
                      </span>
                    )}
                    {scenes && !scene.choices.length && <span>{t("qaNoChoice")}</span>}
                  </div>
                  <div className="qt-line qt-tags">
                    {reach.visited.has(scene.id) ? (
                      <span>
                        <Check />
                        {t("qaVisited")}
                      </span>
                    ) : (
                      <span>{t("qaUnvisited")}</span>
                    )}
                    {choice && reach.taken.has(choice.id) && (
                      <span className="qt-good">
                        <Check />
                        {t("qaTaken")}
                      </span>
                    )}
                    {choice && reach.allowed.has(choice.id) && <span>{t("qaAllowed")}</span>}
                    {choice && reach.denied.has(choice.id) && (
                      <span>
                        <LockKeyhole />
                        {t("qaDenied")}
                      </span>
                    )}
                  </div>
                  <div className="qt-line qt-hit-actions">
                    {choice && (
                      <Icon label={t("editChoice") + " · " + label} run={() => edit(scene.id, choice)}>
                        <Pencil />
                      </Icon>
                    )}
                    <Icon label={t("qaGo") + " · " + scene.title} run={() => go(scene.id)}>
                      <ArrowUpRight />
                    </Icon>
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={t("qaFindPath") + " · " + label}
                      onPress={() => void find({ scene, choice })}
                    >
                      <Route />
                      <span>{t("qaFindPath")}</span>
                    </Button>
                  </div>
                </div>
              )
            }}
          </Windowed>
        </div>
      )}
      {probe && (
        <Popup title={t("qaFindPath")} close={cancel}>
          <strong>{probe.hit.choice?.label || probe.hit.scene.title}</strong>
          {probe.reason ? (
            <p>{t(probe.reason)}</p>
          ) : probe.error ? (
            <p role="alert">{failure(t, probe.error)}</p>
          ) : (
            <Spinner aria-label={t("loading")} />
          )}
        </Popup>
      )}
    </article>
  )
}
