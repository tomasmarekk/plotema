import { useLayoutEffect, useRef, useMemo, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowDownRight,
  GitCompareArrows,
  ArrowRight,
  Check,
  LockKeyhole,
  MapPin,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Route,
  Scissors,
  TriangleAlert,
  Waypoints,
} from "lucide-react"
import { useT, failure, type Translate } from "./i18n"
import { number, sceneLabel, type Project, type Choice } from "./model"
import type { PathControls } from "./useScriptPath"
import { pathLimit, throughVisit, type PathReport } from "./scriptPathModel"
import { stopLabel } from "./ScriptPath"
import { customStart, testIndex, type TestIndex } from "./storyTests"
import ComparePaths from "./ComparePaths"
import PathPlanner from "./PathPlanner"
import { unmet } from "./pathComparison"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { Icon } from "./ui"

type Props = { controls: PathControls; project: Project; edit: (c?: Choice) => void }
type PageProps = Props & { index: TestIndex; at: number }
type Menu = NonNullable<PathReport["menu"]>
const label = (c: Choice, t: Translate) => c.label || t("continue")

function Decisions({ controls: c, at, index, edit, project, menu }: PageProps & { menu: Menu }) {
  const t = useT()
  const [query, filter] = useState("")
  const scene = project.scenes[c.visits[at].index]
  const blocked = useMemo(() => new Map(menu.blocked.map((row) => [row.id, row])), [menu])
  const picked = c.path.route.path[at]
  const q = query.trim().toLocaleLowerCase()
  const options = scene.choices.filter(
    (o) =>
      !q ||
      [label(o, t), index.scenes.get(o.target)?.scene.title, o.condition].some((s) =>
        s?.toLocaleLowerCase().includes(q),
      ),
  )
  function modify(choice?: Choice) {
    c.visit(at)
    edit(choice)
  }
  return (
    <>
      <div className="rp-section row">
        <strong>{t("choices")}</strong>
        <span>{scene.choices.length}</span>
        <span className="spacer" />
        <Button variant="ghost" size="sm" onPress={() => modify()}>
          <Plus />
          {t("newChoice")}
        </Button>
      </div>
      {scene.choices.length > 6 && <WorldSearch label={t("filter")} value={query} update={filter} />}
      {at >= pathLimit ? (
        <p className="rp-hint">{t("rpLimit")}</p>
      ) : (
        picked && <p className="rp-hint">{t("rpReplace")}</p>
      )}
      {!options.length && <p className="rp-empty">{t(scene.choices.length ? "noResults" : "ending")}</p>}
      <Windowed
        key={q}
        items={options}
        label={t("choices")}
        size={8}
        initialIndex={options.findIndex((o) => o.id === picked)}
      >
        {(choice) => {
          const target = index.scenes.get(choice.target)!
          const selected = choice.id === picked && choice.target === c.path.scenes[at + 1]
          const denied = blocked.get(choice.id)
          const text = label(choice, t)
          const next = sceneLabel(target.scene, target.index) + " · " + target.scene.title
          return (
            <div key={choice.id} className="rp-option" data-current={selected} data-locked={!!denied}>
              <div className="rp-lead">
                {denied ? (
                  <LockKeyhole aria-label={t("qaLocked")} />
                ) : selected ? (
                  <Check aria-label={t("hcTaken")} />
                ) : (
                  <ArrowDownRight />
                )}
              </div>
              <div className="rp-words">
                <strong>
                  <bdi>{text}</bdi>
                </strong>
                <div>
                  <ArrowRight />
                  <bdi>{next}</bdi>
                </div>
                {denied && <small>{unmet(choice, denied, menu.values, index, t)}</small>}
              </div>
              <div className="rp-actions row">
                <Icon label={t("editChoice") + " · " + text} run={() => modify(choice)}>
                  <Pencil />
                </Icon>
                {!denied && (
                  <Button
                    variant="secondary"
                    size="sm"
                    isDisabled={at >= pathLimit}
                    aria-label={t(selected ? "next" : "rpFollow") + " · " + text}
                    onPress={() => c.follow(at, choice)}
                  >
                    {t(selected ? "next" : "rpFollow")}
                    <ArrowRight />
                  </Button>
                )}
              </div>
            </div>
          )
        }}
      </Windowed>
    </>
  )
}

function Visits({ controls: c, at, index, project, compare }: PageProps & { compare: () => void }) {
  const t = useT()
  const [query, filter] = useState("")
  const q = query.trim().toLocaleLowerCase()
  const steps = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = steps.current
    if (!list) return
    const active = list.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!active) return
    const reveal = () => {
      if (!active.isConnected) return
      const box = active.getBoundingClientRect(),
        area = list.getBoundingClientRect()
      if (box.bottom > area.bottom || box.top < area.top)
        list.scrollTop += box.top - area.top - (area.height - box.height) / 2
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    reveal()
    return () => observer.disconnect()
  }, [at, q])
  const entries = c.visits.filter((v) => {
    if (!q) return true
    const scene = project.scenes[v.index]
    const choice = index.choices.get(c.path.route.path[v.at])
    return [
      number(v.at),
      scene?.title,
      scene?.heading,
      scene && sceneLabel(scene, v.index),
      choice && label(choice.choice, t),
    ].some((s) => s?.toLocaleLowerCase().includes(q))
  })
  return (
    <aside className="rp-list">
      <div className="rp-section row">
        <strong>{t("vpRoute")}</strong>
        <span>{c.visits.length}</span>
        <span className="spacer" />
        {c.restore && (
          <Icon label={t("relCompare")} run={compare}>
            <GitCompareArrows />
          </Icon>
        )}
        {c.restore && (
          <Icon label={t("rpRestore")} run={c.restore}>
            <RotateCcw />
          </Icon>
        )}
      </div>
      <WorldSearch label={t("rpFind")} value={query} update={filter} />
      <div className="rp-steps" ref={steps}>
        {!entries.length && <p className="rp-empty">{t("noResults")}</p>}
        <Windowed
          items={entries}
          key={q + "/" + Math.floor(entries.findIndex((v) => v.at === at) / 12)}
          label={t("vpRoute")}
          size={12}
          initialIndex={entries.findIndex((v) => v.at === at)}
        >
          {(item) => {
            const i = item.at
            const scene = project.scenes[item.index]
            const choice = index.choices.get(c.path.route.path[i])
            const paused = c.report?.stop && i > c.through
            const broken = c.report?.stop && i === c.through
            const name = scene?.title ?? t("qaMoved")
            return (
              <Button
                key={i}
                size="sm"
                variant="ghost"
                className="rp-visit"
                data-stopped={!!paused}
                aria-pressed={i === at}
                aria-label={number(i) + " · " + name}
                onPress={() => c.open(i)}
              >
                <span className="rp-num">{number(i)}</span>
                <span className="rp-copy">
                  <strong className="ellipsis" dir="auto" title={name}>
                    {name}
                  </strong>
                  <small className="ellipsis">
                    {broken ? <TriangleAlert /> : <ArrowDownRight />}
                    <span className="ellipsis">
                      {broken
                        ? stopLabel(c.report!.stop!, t)
                        : choice
                          ? label(choice.choice, t)
                          : i < c.path.route.path.length
                            ? t("qaMissing")
                            : t("rpLast")}
                    </span>
                  </small>
                </span>
                {item.total > 1 && (
                  <span className="rp-repeat">
                    {item.occurrence}/{item.total}
                  </span>
                )}
              </Button>
            )
          }}
        </Windowed>
      </div>
    </aside>
  )
}

export default function PathDesk(props: Props) {
  const { controls: c, project } = props
  const t = useT()
  const index = useMemo(() => testIndex(project, t("continue")), [project, t])
  const at = c.desk!
  const item = c.visits[at]
  const selected = project.scenes[item.index]
  const canPlay = at <= c.through
  const data = c.report
  const page = { ...props, at, index }
  const menu = c.ready && data?.menu?.visit === at ? data.menu : undefined
  const custom = customStart(c.path)
  const [comparing, compare] = useState(false)
  const [planning, plan] = useState(false)
  const prefix = useMemo(() => planning && throughVisit(c.path, at), [planning, c.path, at])
  if (prefix)
    return (
      <PathPlanner
        project={project}
        prefix={prefix}
        replaces={at < c.path.route.path.length}
        close={() => plan(false)}
        write={c.extend}
        preview={c.previewPlan}
      />
    )
  if (comparing)
    return (
      <ComparePaths
        project={project}
        paths={[c.original, c.path]}
        names={[t("pdOriginal"), t("pdCurrent")]}
        close={() => compare(false)}
        play={(i, pos) => (i ? c.preview(pos) : c.playOriginal(pos))}
        write={(i, pos, block) => (i ? c.visit(pos, block) : c.writeOriginal(pos, block))}
      />
    )
  return (
    <Modal.Backdrop
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) c.close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="rp-shell">
        <Modal.Dialog className="rp-dialog" aria-label={t("rpTitle")}>
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <Route />
            <Modal.Heading>{t("rpTitle")}</Modal.Heading>
            <span className="rp-name ellipsis" dir="auto">
              {c.path.name === t("trace")
                ? [c.path.scenes[0], ...(c.path.scenes.length > 1 ? [c.path.scenes.at(-1)!] : [])]
                    .map((id) => index.scenes.get(id)?.scene.title ?? id)
                    .join(" → ")
                : c.path.name}
            </span>
          </Modal.Header>
          <Modal.Body>
            <Visits {...page} compare={() => compare(true)} />
            <section className="rp-detail" key={at}>
              {data?.stop && (
                <div role="alert" className="rp-notice">
                  <TriangleAlert />
                  <div>
                    <strong>
                      {stopLabel(data.stop, t)}
                      {c.through >= 0 && " · " + t("cpStep") + " " + number(c.through)}
                    </strong>
                    <p>{t(c.through < 0 ? "rpChanged" : "rpStopped")}</p>
                  </div>
                  {c.through >= 0 && c.through !== at && (
                    <Button size="sm" variant="secondary" onPress={() => c.open(c.through)}>
                      {t("qaStop")}
                    </Button>
                  )}
                </div>
              )}
              {selected && (
                <>
                  <div className="rp-meta row">
                    <span>
                      {t("cpStep")} {number(at)}
                    </span>
                    <span>
                      {t("scene")} {sceneLabel(selected, item.index)}
                    </span>
                    {custom && (
                      <span>
                        <MapPin />
                        {t("qaManual")}
                      </span>
                    )}
                  </div>
                  <h2 dir="auto">{selected.title}</h2>
                  {selected.heading && (
                    <p className="rp-heading" dir="auto">
                      {selected.heading}
                    </p>
                  )}
                  {item.total > 1 && (
                    <p className="rp-duplicate">
                      {t("cpStep")} {item.occurrence} / {item.total} · {t("rpShared")}
                    </p>
                  )}
                </>
              )}
              {canPlay && selected && at < pathLimit && (
                <Button size="sm" variant="tertiary" className="pl-extend" onPress={() => plan(true)}>
                  <Waypoints />
                  {t("plExtend")}
                </Button>
              )}
              {c.error ? (
                <div className="rp-notice" role="alert">
                  <TriangleAlert />
                  <span>{failure(t, c.error)}</span>
                  <Button size="sm" variant="secondary" onPress={c.retry}>
                    {t("retry")}
                  </Button>
                </div>
              ) : !c.ready ? (
                <Spinner aria-label={t("loading")} />
              ) : menu && selected ? (
                <Decisions {...page} menu={menu} />
              ) : (
                <p className="rp-empty">{t("rpBeyond")}</p>
              )}
            </section>
          </Modal.Body>
          <Modal.Footer>
            <Button
              size="sm"
              variant="ghost"
              isDisabled={!canPlay || at === c.path.route.path.length}
              aria-label={t("rpTrim")}
              onPress={() => c.trim(at)}
            >
              <Scissors />
              <span>{t("rpTrim")}</span>
            </Button>
            <span className="spacer" />
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!canPlay}
              aria-label={t("rpPlay")}
              onPress={() => c.preview(at)}
            >
              <Play />
              <span>{t("rpPlay")}</span>
            </Button>
            <Button size="sm" isDisabled={!selected} onPress={() => c.visit(at)}>
              <Pencil />
              {t("swActivate")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
