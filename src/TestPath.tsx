import { useState } from "react"
import { Button } from "@heroui/react"
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  CirclePlay,
  ChartSpline,
  Flag,
  FlaskConical,
  FilePenLine,
  GitBranch,
  ListRestart,
  MoreHorizontal,
  Pencil,
  Play,
  RotateCw,
  ShieldAlert,
  Trash2,
  TriangleAlert,
} from "lucide-react"
import { useT } from "./i18n"
import { level } from "./characterArc"
import { sceneLabel, type Choice } from "./model"
import { choiceLabels, validValue, valueLabel } from "./stateModel"
import { Windowed } from "./Windowed"
import { CheckpointSearch } from "./CheckpointList"
import { fold } from "./navigation"
import { Icon, Menu } from "./ui"
import {
  canAccept,
  customStart,
  differenceText,
  outcomes,
  playableSteps,
  reasons,
  turnName,
  turnResults,
  type RunResult,
  type StoryTest,
  type TestIndex,
} from "./storyTests"

type Props = {
  index: TestIndex
  test: StoryTest
  result?: RunResult
  busy: boolean
  check: () => void
  replay: (step: number) => void
  write: (step?: number, person?: string) => void
  go: (scene: string) => void
  edit: (scene: string, choice: Choice) => void
  ask: (task: "qaEdit" | "qaUpdate" | "qaDelete") => void
}
export function TestPath({ index, test, result, busy, check, replay, go, edit, ask, write }: Props) {
  const t = useT(),
    { route } = test,
    d = result?.first
  const count = playableSteps(test, result)
  const diff = d ? differenceText(d, index, t) : undefined
  const target =
    d && ["choice", "locked", "available", "blocked"].includes(d.code) && index.choices.get(d.key)
  const start = index.scenes.get(test.scenes[0])?.scene
  const finish = index.scenes.get(test.scenes.at(-1)!)?.scene
  const done = result && result.sceneId && index.scenes.get(result.sceneId)?.scene
  const last = route.path.length
  const partial = count >= 0 && count < last
  const overrides = [
    ...route.initial.map((flag) => ({
      key: flag,
      id: "f:" + flag,
      value: t("onValue"),
    })),
    ...Object.entries(route.initialValues).map(([id, n]) => {
      const v = index.variables.get(id)
      return {
        id: "v:" + id,
        key: v?.name ?? id,
        value: v && validValue(v, n) ? valueLabel(v, n, t) : String(n),
      }
    }),
  ]
  const hint = d ? Math.min(d.at, Math.max(0, count)) : 0
  const turn = test.turn ?? test.turns?.[0]
  return (
    <>
      <header className="qt-line qt-heading">
        <div>
          <h2 dir="auto">{test.name}</h2>
          <div className="qt-line qt-baseline">
            <span>
              {t("qaExpected")} · {test.sourceRevision ? t("qsOrigin") : t("revision")}{" "}
              {test.sourceRevision ?? test.revision}
            </span>
            <bdi>{test.author}</bdi>
          </div>
        </div>
        <div className="qt-line qt-actions">
          <Button size="sm" isDisabled={busy} onPress={check}>
            <FlaskConical />
            {t("qaRun")}
          </Button>
          <Button size="sm" variant="secondary" isDisabled={busy || count < 0} onPress={() => replay(count)}>
            <Play />
            {t(partial ? "qaStop" : "qaRoute")}
          </Button>
          <Icon
            label={t("rpEdit")}
            disabled={busy || !test.scenes.some((id) => index.scenes.has(id))}
            run={() => write()}
          >
            <FilePenLine />
          </Icon>
          <Menu
            label={t("more")}
            select={(key) => ask(key === "qaEdit" || key === "qaUpdate" ? key : "qaDelete")}
            items={[
              {
                id: "qaEdit",
                label: t("qaEdit"),
                icon: <Pencil />,
                disabled: busy,
              },
              {
                id: "qaUpdate",
                label: t("qaUpdate"),
                icon: <RotateCw />,
                disabled: busy || !canAccept(test, result),
              },
              {
                id: "qaDelete",
                label: t("qaDelete"),
                icon: <Trash2 />,
                danger: true,
                disabled: busy,
              },
            ]}
          >
            <MoreHorizontal />
          </Menu>
        </div>
      </header>
      <div className="qt-scroll qt-detail">
        {test.notes && (
          <p className="qt-notes" dir="auto">
            {test.notes}
          </p>
        )}
        <div className="qt-overview">
          <div>
            <small>{t("qaOrigin")}</small>
            <strong>{start?.title || test.scenes[0]}</strong>
            <span>{t(route.start ? "qaManual" : "qaAuto")}</span>
          </div>
          <ChevronRight />
          <div>
            <small>{t("qaSteps")}</small>
            <strong>{last}</strong>
            <span>
              {t("qaOverrides")} · {overrides.length}
            </span>
          </div>
          <ChevronRight />
          <div>
            <small>{t("qaFinish")}</small>
            <strong>{finish?.title || test.scenes.at(-1)}</strong>
            <span>{t(outcomes[test.status])}</span>
          </div>
        </div>
        {customStart(test) && !!overrides.length && (
          <section className="qt-overrides">
            <h3>{t("qaSetup")}</h3>
            <Windowed items={overrides} size={10} label={t("qaOverrides")}>
              {(item) => (
                <div className="qt-line" key={item.id}>
                  <Flag />
                  <bdi>{item.key}</bdi>
                  <span>{item.value}</span>
                </div>
              )}
            </Windowed>
          </section>
        )}
        {turn && (
          <TurnResults key={test.version + ":" + !!result} {...{ test, result, index, busy, write }} />
        )}
        <div
          className="qt-outcome"
          role="status"
          data-state={!result ? "idle" : result.passed ? "pass" : "fail"}
        >
          {!result ? (
            <div className="qt-line">
              <CircleDashed />
              {t("qaIdle")} · {t("qaCompare")}
            </div>
          ) : result.passed ? (
            <div className="qt-line">
              <CheckCircle2 className="qt-good" />
              <b>{t("qaPassed")}</b>
              {t("qaNoTest")}
            </div>
          ) : (
            d &&
            diff && (
              <>
                <div className="qt-line qt-result-head">
                  <ShieldAlert className="qt-bad" />
                  <b>
                    {t("qaChanged")} · {t("qaStep")} {d.at}
                  </b>
                  {count >= 0 && (
                    <Button size="sm" variant="tertiary" isDisabled={busy} onPress={() => replay(hint)}>
                      <ListRestart />
                      {t("qaJump")}
                    </Button>
                  )}
                </div>
                <div className="qt-line qt-why">
                  <strong>{t(reasons[d.code])}</strong>
                  {diff.subject && (!d.turn || test.turns) && <bdi title={d.key}>{diff.subject}</bdi>}
                  {target && (
                    <Icon label={t("editChoice")} run={() => edit(target.scene.id, target.choice)}>
                      <Pencil />
                    </Icon>
                  )}
                </div>
                {(!d.turn || test.turns) && (
                  <div className="qt-values">
                    <div>
                      <small>{t("qaExpected")}</small>
                      <bdi>{diff.expected}</bdi>
                    </div>
                    <div>
                      <small>{t("qaActual")}</small>
                      <bdi>{diff.actual}</bdi>
                    </div>
                  </div>
                )}
                {(partial || result.status === "invalid") && (
                  <div className="qt-line">
                    <TriangleAlert />
                    {t(partial ? "qaPartial" : "qaInvalid")}
                  </div>
                )}
                <div className="qt-line qt-result-tail">
                  {done && (
                    <Button size="sm" variant="ghost" onPress={() => go(done.id)}>
                      {t("qaActual")} · {done.title} · {t(outcomes[result.status])}
                      <ArrowUpRight />
                    </Button>
                  )}
                  {canAccept(test, result) && (
                    <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => ask("qaUpdate")}>
                      <RotateCw />
                      {t("qaUpdate")}
                    </Button>
                  )}
                </div>
              </>
            )
          )}
        </div>
        <section className="qt-trace">
          <div className="qt-line qt-section-title">
            <GitBranch />
            <h3>{t("qaTrace")}</h3>
            <span>{test.scenes.length}</span>
          </div>
          <Windowed
            key={String(d?.at)}
            label={t("qaTrace")}
            items={test.scenes}
            size={32}
            initialIndex={d?.at ?? turn?.step ?? 0}
          >
            {(id, i) => {
              const scene = index.scenes.get(id)
              const choice = index.choices.get(route.path[i])
              const labels = choice && choiceLabels(choice.choice, index.variables, t, index.names)
              const accessible = i <= count
              const step = t("qaStep") + " " + i
              return (
                <div
                  key={i}
                  className="qt-step"
                  data-different={i === d?.at}
                  data-skipped={!accessible && !!result}
                >
                  <div className="qt-line qt-number">
                    <Icon
                      label={t("qaJump") + " · " + step}
                      disabled={busy || !accessible}
                      run={() => replay(i)}
                    >
                      <CirclePlay />
                    </Icon>
                    <span>{i}</span>
                  </div>
                  <div>
                    <div className="qt-line qt-station">
                      {scene ? (
                        <>
                          <b>
                            {sceneLabel(scene.scene, scene.index)} · {scene.scene.title}
                          </b>
                          <Icon label={t("qaGo") + " · " + step} run={() => go(id)}>
                            <ArrowUpRight />
                          </Icon>
                        </>
                      ) : (
                        <s>{id}</s>
                      )}
                      {d?.at === i && <span className="qt-bad">{t("qaChanged")}</span>}
                    </div>
                    {i < last ? (
                      <div className="qt-line qt-transition">
                        <ArrowDownRight />
                        {choice ? (
                          <>
                            <div>
                              <bdi>{choice.choice.label || t("continue")}</bdi>
                              {labels && (labels.condition || labels.effect) && (
                                <small>
                                  {[
                                    labels.condition && t("condition") + " " + labels.condition,
                                    labels.effect && t("effect") + " " + labels.effect,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </small>
                              )}
                            </div>
                            <Icon
                              label={t("editChoice") + " · " + step}
                              run={() => edit(choice.scene.id, choice.choice)}
                            >
                              <Pencil />
                            </Icon>
                          </>
                        ) : (
                          <s>{route.path[i]}</s>
                        )}
                      </div>
                    ) : (
                      <small>{t(outcomes[test.status])}</small>
                    )}
                  </div>
                </div>
              )
            }}
          </Windowed>
        </section>
      </div>
    </>
  )
}

function TurnResults({
  test,
  result,
  index,
  busy,
  write,
}: Pick<Props, "test" | "result" | "index" | "busy" | "write">) {
  const t = useT()
  const all = turnResults(test, result)
  const changed = all.filter((row) => row.status !== "qaPassed" && row.status !== "qaIdle")
  const [differences, filter] = useState(false)
  const [selection, select] = useState((changed[0] ?? all[0]).turn)
  const [query, search] = useState("")
  const term = fold(query)
  const candidates = differences && changed.length ? changed : all
  const rows = term
    ? candidates.filter(({ turn }) => {
        const id = test.scenes[turn.step]
        return fold(
          [
            turnName(turn, index),
            index.scenes.get(id)?.scene.title || id,
            t("qaStep") + " " + turn.step,
          ].join(" · "),
        ).includes(term)
      })
    : candidates
  const position = Math.max(
    0,
    rows.findIndex((row) => row.turn === selection),
  )
  const { turn, reading, status } = rows[position] ?? all[0]
  // Source steps after a divergence might refer to different scenes on the
  // new path. Only link to the portion known to match the recorded route.
  const source =
    reading?.sourceStep !== undefined && (!result?.first || reading.sourceStep < result.first.at)
      ? reading.sourceStep
      : undefined
  const turnLink = (at: number, label: string) => {
    const scene = index.scenes.get(test.scenes[at])?.scene
    if (!scene || !turn || !index.cast.has(turn.characterId)) return null
    return (
      <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => write(at, turn.characterId)}>
        <FilePenLine />
        <span className="ellipsis">
          {label} · {t("qaStep")} {at} · {scene.title}
        </span>
      </Button>
    )
  }

  return (
    <section className="qt-turn" aria-label={t("relTurns")}>
      {all.length > 1 && (
        <div className="qt-turn-list">
          <div className="qt-line">
            <h3>
              {t("relTurns")} · {all.length}
            </h3>
            {result && (
              <small>
                {t("qaPassed")} · {all.length - changed.length}
              </small>
            )}
            {changed.length > 0 && (
              <Button
                size="sm"
                variant={differences ? "secondary" : "ghost"}
                aria-pressed={differences}
                onPress={() => {
                  filter(!differences)
                  if (!differences) select(changed[0].turn)
                }}
              >
                {t("cxDifferences")} · {changed.length}
              </Button>
            )}
          </div>
          {all.length > 4 && (
            <div className="checkpoint-tools">
              <CheckpointSearch value={query} change={search} />
            </div>
          )}
          {!rows.length && <small role="status">{t("noResults")}</small>}
          <Windowed
            items={rows}
            label={t("relTurns")}
            size={4}
            cursor={{ index: position, select: (row) => select(row.turn) }}
          >
            {(row) => {
              const active = row.turn === turn
              const title = turnName(row.turn, index)
              const scene = test.scenes[row.turn.step]
              const name = index.scenes.get(scene)?.scene.title || scene
              const idle = row.status === "qaIdle",
                pass = row.status === "qaPassed"
              const Mark = idle ? CircleDashed : pass ? CheckCircle2 : TriangleAlert
              return (
                <Button
                  key={row.turn.step + ":" + row.turn.arcId}
                  className="qt-turn-row"
                  variant="ghost"
                  size="sm"
                  aria-pressed={active}
                  onPress={() => select(row.turn)}
                >
                  <Mark className={idle ? "qt-idle" : pass ? "qt-good" : "qt-bad"} />
                  <span title={title + " · " + name}>
                    <strong className="ellipsis">{title}</strong>
                    <small className="ellipsis">
                      {t("qaStep")} {row.turn.step} · {name}
                    </small>
                  </span>
                  <span className="qt-turn-scores">
                    <small>
                      {t("qaExpected")}　{level(row.turn.arrival)} → {level(row.turn.after)}
                    </small>
                    {row.reading && !pass && (
                      <small className="qt-bad">
                        {t("qaActual")}　{level(row.reading.arrival)} → {level(row.reading.after)}
                      </small>
                    )}
                  </span>
                  <small className={idle || pass ? "" : "qt-bad"}>{t(row.status)}</small>
                </Button>
              )
            }}
          </Windowed>
        </div>
      )}
      {rows.length > 0 && (
        <>
          <div className="qt-line">
            <ChartSpline />
            <h3>{turnName(turn, index)}</h3>
          </div>
          {!reading && result && (
            <small className="qt-bad">
              {t(status === "objUnreached" ? "objUnreached" : "qtTurnMissing")}
            </small>
          )}
          <div className="qt-levels">
            <span />
            <small>{t("caArrival")}</small>
            <small>{t("caAfter")}</small>
            <small>{t("qaExpected")}</small>
            <b>{level(turn.arrival)}</b>
            <b>{level(turn.after)}</b>
            {reading && (
              <>
                <small>{t("qaActual")}</small>
                <b className={turn.arrival !== reading.arrival ? "qt-bad" : ""}>{level(reading.arrival)}</b>
                <b className={turn.after !== reading.after ? "qt-bad" : ""}>{level(reading.after)}</b>
              </>
            )}
          </div>
          <div className="qt-line">
            {turnLink(turn.step, t("relTurn"))}
            {source !== undefined && turnLink(source, t("caVia"))}
          </div>
        </>
      )}
    </section>
  )
}
