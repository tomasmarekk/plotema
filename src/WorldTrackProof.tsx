import { useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowRight, ArrowUpRight, CheckCircle2, GitBranch, History, Play, TriangleAlert } from "lucide-react"
import { AssetMedia } from "./Assets"
import { Windowed } from "./Windowed"
import { useT } from "./i18n"
import type { Project } from "./model"
import type { OpenWorldTarget } from "./WorldLinks"
import { followWitness, type Reading } from "./continuityModel"
import { useWorldAt } from "./useWorldReading"
import {
  problem,
  resultLabel,
  type Row,
  type TrackIndex,
  type Item,
  type Check,
  type StateView,
} from "./worldReading"

export function State({ value, open, photo }: { value: StateView; open?: OpenWorldTarget; photo?: boolean }) {
  if (!value) return null
  const { target, asset, label } = value
  return (
    <div className="wct-state">
      {asset && photo && <AssetMedia className="wct-photo" asset={asset} />}
      {target && open ? (
        <Button variant="ghost" size="sm" onPress={() => open(target.kind, target.target)}>
          <strong title={target.name} dir="auto">
            {label}
          </strong>
          <ArrowUpRight />
        </Button>
      ) : (
        <strong dir="auto">{label}</strong>
      )}
      {target?.name && target.name !== label && <small dir="auto">{target.name}</small>}
    </div>
  )
}

type Props = {
  project: Project
  index: TrackIndex
  item: Item
  row: Row
  check?: Check
  mode: Reading
  busy: boolean
  open: OpenWorldTarget
  go: (sceneId: string, blockId?: string) => void
  replay: (path: string[], name: string, worldBlock: string) => void
}

export function Proof({ project, index, item, row, check, mode, busy, open, go, replay }: Props) {
  const t = useT(),
    { track, states } = item,
    { anchor, event } = row
  const r = check?.result
  const [support, show] = useState(false)
  const passed = r?.failure === undefined || (support && r.success !== undefined)
  const witness = passed ? r?.success : r?.failure
  const trace = useMemo(
    () =>
      mode === "paths" && check && witness !== undefined
        ? followWitness(project, index.scenes, check.routes, witness, check.result.sceneId)
        : undefined,
    [project, index, mode, check, witness],
  )
  const route = useMemo(
    () => (trace ? { start: "", initial: [], initialValues: {}, path: trace.path } : undefined),
    [trace],
  )
  const ready = witness !== undefined && (mode === "outline" || !!route)
  const { data, error, waiting } = useWorldAt(project, ready ? event.blockId : undefined, route, track.id)
  const snapshot = data?.rows[0]?.events.find((x) => x.eventId === event.id)
  const origin = snapshot?.origin
  const source = origin && item.byId.get(origin.eventId)
  const link = source?.anchor
  const before = states.get(snapshot?.before ?? "")
  const after = states.get(snapshot?.after ?? "")
  const warn = problem(row, check)
  return (
    <aside className="wct-proof" aria-label={t("ctIssue")}>
      <h3>
        {t("ctIssue")}
        {busy ? (
          <Spinner size="sm" />
        ) : (
          r && (
            <span className="wct-status" data-warn={warn}>
              {warn ? <TriangleAlert /> : <CheckCircle2 />}
              {t(resultLabel(row, mode, check))}
            </span>
          )
        )}
      </h3>
      {anchor ? (
        <Button
          size="sm"
          variant="ghost"
          className="wct-quote"
          onPress={() => go(anchor.scene.id, anchor.block.id)}
        >
          <small>
            {anchor.label} · {anchor.scene.title} / {anchor.line}
            <ArrowUpRight />
          </small>
          <span dir="auto">{anchor.block.text || t(anchor.block.kind)}</span>
        </Button>
      ) : (
        <p>{t("knUnplaced")}</p>
      )}
      {event.note && <p dir="auto">{event.note}</p>}
      {mode === "paths" && r?.failure !== undefined && r.success !== undefined && (
        <div className="wct-toggle">
          <Button variant="ghost" size="sm" aria-pressed={!passed} onPress={() => show(false)}>
            {t("knGap")}
          </Button>
          <Button variant="ghost" size="sm" aria-pressed={passed} onPress={() => show(true)}>
            {t("knProof")}
          </Button>
        </div>
      )}
      {r && !r.complete && <p className="wct-warning">{t("ctLimit")}</p>}
      {waiting && <Spinner size="sm" />}
      {error && <p role="alert">{error}</p>}
      {snapshot && (
        <>
          {event.expected && (
            <div className="wct-expected" data-warn={!snapshot.passed}>
              <span>
                {snapshot.passed ? <CheckCircle2 /> : <TriangleAlert />}
                {t("wctExpected")}
              </span>
              <strong dir="auto">{states.get(event.expected)?.label}</strong>
            </div>
          )}
          <div className="wct-compare">
            <div>
              <small>{t("wctActual")}</small>
              <State value={before} photo open={open} />
            </div>
            <ArrowRight />
            <div>
              <small>{t("wctNext")}</small>
              <State value={after} open={open} photo={after !== before} />
            </div>
          </div>
          <div className="wct-origin">
            <h4>
              <History />
              {t("caVia")}
            </h4>
            {link ? (
              <Button
                size="sm"
                variant="ghost"
                className="wct-quote"
                onPress={() => go(link.scene.id, link.block.id)}
              >
                <small>
                  {trace && origin && t("ctStep") + " " + (origin.step + 1) + " · "}
                  {link.label} · {link.scene.title} / {link.line}
                  <ArrowUpRight />
                </small>
                <span dir="auto">{link.block.text || t(link.block.kind)}</span>
              </Button>
            ) : (
              <p>
                {t("wctInitial")} · {states.get(track.initial)?.label}
              </p>
            )}
          </div>
        </>
      )}
      {trace && anchor && (
        <div className="wct-route">
          <h4>
            <GitBranch />
            {t("ctRoute")} · {trace.steps.length}
          </h4>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => replay(trace.path, item.entry.name + " · " + track.title, anchor.block.id)}
          >
            <Play />
            {t("knReplay")}
          </Button>
          <Windowed key={witness} items={trace.steps} label={t("ctRoute")} size={10}>
            {({ scene, via }, i) => (
              <Button
                size="sm"
                key={i}
                variant="ghost"
                onPress={() => go(scene.id, i === trace.path.length ? event.blockId : undefined)}
              >
                <span>{i + 1}</span>
                <span>
                  {via && <small dir="auto">{via}</small>}
                  <strong dir="auto">{scene.title}</strong>
                </span>
              </Button>
            )}
          </Windowed>
        </div>
      )}
    </aside>
  )
}
