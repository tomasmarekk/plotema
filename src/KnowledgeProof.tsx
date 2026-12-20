import { useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  CircleHelp,
  Eye,
  EyeOff,
  MessageCircle,
  Play,
  Route,
  TriangleAlert,
  Lightbulb,
  Brain,
  Pencil,
} from "lucide-react"
import type { Fact, Project, KnowledgeEvent } from "./model"
import type { Check, Entry, Index } from "./knowledgeTrace"
import { eventDescription, eventState } from "./knowledgeTrace"
import { followWitness, type Reading } from "./continuityModel"
import { knowledgeLabels } from "./knowledgeModel"
import { useSnapshot } from "./useKnowledge"
import { Portrait } from "./CastPortrait"
import { useT } from "./i18n"
import { Windowed } from "./Windowed"
import { Icon } from "./ui"

const glyphs = { learn: Lightbulb, forget: EyeOff, tell: MessageCircle, knows: Eye, unaware: CircleHelp }
export function EventLabel({ event, index }: { event: KnowledgeEvent; index: Index }) {
  const t = useT(),
    Mark = glyphs[event.kind]
  return (
    <span className="kn-event-label">
      <span className="kn-verb" data-action={event.kind}>
        <Mark />
        {t(knowledgeLabels[event.kind])}
      </span>
      <strong dir="auto">{index.people.get(event.characterId)?.name}</strong>
      {event.recipientId && (
        <>
          <ArrowRight />
          <strong dir="auto">{index.people.get(event.recipientId)?.name}</strong>
        </>
      )}
    </span>
  )
}

type HolderProps = { ids: string[]; index: Index; character: (id: string) => void }
export function Holders({ ids, index, character }: HolderProps) {
  const t = useT()
  if (!ids.length) return <small>{t("knNoOne")}</small>
  return (
    <div className="kn-holders">
      <Windowed items={ids} label={t("knAtEnd")} size={8}>
        {(id) => {
          const c = index.people.get(id)
          return c ? (
            <Button key={id} size="sm" variant="ghost" onPress={() => character(id)}>
              <Portrait character={c} assets={index.assets} />
              <span title={c.name} dir="auto">
                {c.name}
              </span>
            </Button>
          ) : null
        }}
      </Windowed>
    </div>
  )
}

type Props = Omit<HolderProps, "ids"> & {
  project: Project
  fact: Fact
  entry: Entry
  check?: Check
  mode: Reading
  replay: (path: string[], name: string, blockId?: string) => void
  go: (id: string, block?: string) => void
  retry: () => void
  edit: () => void
}
export function KnowledgeProof({
  project,
  index,
  character,
  fact,
  entry,
  check,
  mode,
  replay,
  go,
  retry,
  edit,
}: Props) {
  const t = useT()
  const { anchor, event } = entry
  const result = check?.result
  const [positive, select] = useState(false)
  const conflict = result?.failure !== undefined && (!positive || result.success === undefined)
  const witness = conflict ? result?.failure : result?.success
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
  const valid = witness !== undefined && (mode === "outline" || !!route)
  const snapshot = useSnapshot(project, valid ? event.blockId : undefined, route, fact.id, event.id)
  const state = useMemo(
    () => eventState(fact, event.id, snapshot.data?.rows[0]),
    [fact, event, snapshot.data],
  )
  const origin = snapshot.data?.rows[0]?.origin
  const cause = origin && fact.events.find((e) => e.id === origin.eventId)
  const source = cause?.blockId && index.anchors.get(cause.blockId)
  const test = event.kind === "knows" || event.kind === "unaware"
  const reason = !anchor
    ? "knUnplaced"
    : mode === "outline" && anchor.scene.omitted
      ? "knOmit"
      : result?.issue === "unreachable"
        ? "knNoPath"
        : conflict
          ? eventDescription(event)
          : !valid
            ? undefined
            : test
              ? "knMet"
              : state && state.before.length === state.after.length
                ? "knNoChange"
                : "knChanged"
  return (
    <aside className="kn-proof" aria-label={t("knInspect")}>
      <header className="kn-row">
        <Brain />
        <h3>{t("knInspect")}</h3>
        <span className="spacer" />
        <Icon label={t("keEditEvent")} run={edit}>
          <Pencil />
        </Icon>
      </header>
      <EventLabel index={index} event={event} />
      {result && result.failure !== undefined && result.success !== undefined && (
        <div className="kn-switch kn-alternatives" role="group" aria-label={t("ctRoute")}>
          <Button size="sm" variant="ghost" aria-pressed={conflict} onPress={() => select(false)}>
            {t("knGap")}
          </Button>
          <Button size="sm" variant="ghost" aria-pressed={!conflict} onPress={() => select(true)}>
            {t("knProof")}
          </Button>
        </div>
      )}
      {reason && (
        <div className={"kn-result " + (valid && !conflict ? "kn-ok" : "kn-alert")} role="status">
          {valid && !conflict ? <CheckCircle2 /> : <TriangleAlert />}
          <span>{t(reason)}</span>
        </div>
      )}
      {result && !result.complete && (
        <div className="kn-alert">
          {t("knLimit")}{" "}
          <Button size="sm" variant="secondary" onPress={retry}>
            {t("knCheckOne")}
          </Button>
        </div>
      )}
      {snapshot.waiting && <Spinner size="sm" aria-label={t("knCheck")} />}
      {snapshot.error && <p role="alert">{snapshot.error}</p>}
      {source && cause && origin ? (
        <Button
          size="sm"
          variant="ghost"
          className="kn-origin"
          onPress={() => go(source.scene.id, source.block.id)}
        >
          <small>
            {t(cause.kind === "forget" ? "knLost" : "knLearned")}
            {trace && " · " + t("ctStep") + " " + (origin.step + 1)} · {source.label} / {source.line}
          </small>
          <strong>{source.scene.title}</strong>
          <span dir="auto" className="kn-quote">
            {source.block.text.trim().slice(0, 320) || t("emptyBlock")}
          </span>
        </Button>
      ) : (
        state &&
        fact.initial.includes(event.characterId) && (
          <small>
            {t("knAtStart")} · {index.people.get(event.characterId)?.name}
          </small>
        )
      )}
      {state && (
        <div className="kn-delta">
          <div>
            <h4>{t("knBeforeEvent")}</h4>
            <Holders character={character} index={index} ids={state.before} />
          </div>
          <div>
            <h4>{t("knAfterEvent")}</h4>
            <Holders character={character} index={index} ids={state.after} />
          </div>
        </div>
      )}
      {anchor && (
        <Button
          size="sm"
          variant="secondary"
          className="kn-action"
          onPress={() => go(anchor.scene.id, anchor.block.id)}
        >
          <BookOpen />
          {t("knScene")}
        </Button>
      )}
      {trace && (
        <section className="kn-route">
          <header className="kn-row">
            <Route />
            <h3>{t(conflict ? "knGap" : "knProof")}</h3>
          </header>
          <Button
            size="sm"
            className="kn-action"
            variant="secondary"
            onPress={() => replay(trace.path, fact.title, anchor?.block.id)}
          >
            <Play />
            {t("knReplay")}
          </Button>
          <Windowed key={witness} items={trace.steps} label={t("ctRoute")} size={12}>
            {({ scene, via }, i) => (
              <Button
                key={i}
                size="sm"
                variant="ghost"
                className="kn-step"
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
        </section>
      )}
    </aside>
  )
}
