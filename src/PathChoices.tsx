import { useMemo } from "react"
import { Button, Tooltip } from "@heroui/react"
import { CheckCheck, RotateCcw } from "lucide-react"
import { useT } from "./i18n"
import { number, type Choice, type Project, type Scene } from "./model"
import { choiceNames } from "./stateModel"
import { Windowed } from "./Windowed"
import "./pathChoices.css"

const visible = /[^\p{White_Space}\p{Cc}]/u

// Only the active scene's strings come back from runtimePlay. Name the earlier
// choices according to the same locale and approval settings as the package.
function wording(choice: Choice, locale: string, finalOnly: boolean) {
  const { label, translations } = choice
  if (!locale || !translations || !visible.test(label)) return label
  const key = Object.keys(translations).find((key) => key.toLowerCase() === locale)
  const entry = key && translations[key]
  return entry && (!finalOnly || entry.status === "final") && visible.test(entry.text) ? entry.text : label
}

export function usePathChoices(
  project: Project,
  path: string[],
  taken?: string[],
  locale = "",
  finalOnly = true,
  labels?: Record<string,string>,
) {
  const fallback = useT()("continue")
  const names = useMemo(
    () =>
      choiceNames(
        project,
        () => fallback,
        (choice) => labels && Object.hasOwn(labels,choice.id) ? labels[choice.id] : wording(choice, locale, finalOnly),
      ),
    [project.scenes, fallback, locale, finalOnly, labels],
  )
  return useMemo(() => indexPathChoices(names, path, taken), [names, path, taken])
}

export function indexPathChoices(names: Map<string, string>, path: string[], taken?: string[]) {
  // Rust returns a sorted set of relevant decisions. Keep trace order here
  // and rewind before the first use even if the player chose it many times.
  const remaining = new Set(taken)
  const first = new Map<string, number>()
  for (let i = 0; i < path.length && remaining.size; i++) {
    if (remaining.delete(path[i])) first.set(path[i], i)
  }
  return { names, first, ids: Array.from(first.keys()) }
}

type History = {
  history: ReturnType<typeof usePathChoices>
  rewind: (index: number) => void
}

function BeforeChoice({ id, history, rewind }: History & { id: string }) {
  const t = useT()
  const index = history.first.get(id)
  if (index === undefined) return null
  const title = history.names.get(id) ?? id
  return (
    <Tooltip delay={400}>
      <Button
        variant="ghost"
        size="sm"
        className="hp-before"
        aria-label={t("hpRewind") + " · " + number(index) + " · " + title}
        onPress={() => rewind(index)}
      >
        <RotateCcw size={13} />
        {t("qaStep")} {number(index)}
      </Button>
      <Tooltip.Content>{t("hpRewind")}</Tooltip.Content>
    </Tooltip>
  )
}

export function PathChoices({ scene, history, rewind }: History & { scene: Scene }) {
  const t = useT()
  const once = scene.choices.filter((choice) => choice.once)
  if (!history.ids.length && !once.length) return null
  const count = once.filter((choice) => history.first.has(choice.id)).length
  return (
    <section className="hp-history" aria-label={t("hpTaken")}>
      <h3>
        <CheckCheck size={15} />
        {t("hpTaken")} · {history.ids.length}
      </h3>
      {once.length > 0 && (
        <div className="hp-progress">
          <small>
            {t("hpProgress")} · {t("scene")}
          </small>
          <strong>
            {count} / {once.length}
          </strong>
        </div>
      )}
      <Windowed items={history.ids} label={t("hpTaken")} size={5} last>
        {(id) => (
          <div className="hp-entry" key={id} data-choice={id}>
            <bdi title={history.names.get(id)}>{history.names.get(id) ?? id}</bdi>
            <BeforeChoice history={history} rewind={rewind} id={id} />
          </div>
        )}
      </Windowed>
    </section>
  )
}

export function PriorFailures({
  choice,
  consumed,
  failed,
  history,
  rewind,
}: History & { choice: Choice; consumed?: boolean; failed?: number[] }) {
  const t = useT()
  if (!consumed && !failed?.length) return null
  return (
    <div className="hp-reason">
      {consumed && (
        <div className="hp-entry hp-used">
          <span>
            {t("hpConsumed")} · {t("hpOnce")}
          </span>
          <BeforeChoice history={history} rewind={rewind} id={choice.id} />
        </div>
      )}
      {!!failed?.length && choice.prior && (
        <>
          <small>
            {t("hpNeeds")} · {t(choice.prior.mode === "any" ? "hcAny" : "hcAll")}
          </small>
          {failed.map((i) => {
            const test = choice.prior?.tests[i]
            if (!test) return null
            const id = test.choice
            return (
              <div className="hp-entry" key={id} data-prior={id}>
                <div>
                  <bdi>{history.names.get(id) ?? id}</bdi>
                  <small>
                    {t("playActual")} · {t(history.first.has(id) ? "hcTaken" : "hcUntaken")}
                    {" / "}
                    {t("hpNeeds")} · {t(test.taken ? "hcTaken" : "hcUntaken")}
                  </small>
                </div>
                <BeforeChoice history={history} rewind={rewind} id={id} />
              </div>
            )
          })}
        </>
      )}
    </div>
  )
}
