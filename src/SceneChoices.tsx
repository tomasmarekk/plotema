import { useEffect, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowUpRight, GitFork, Languages, RefreshCw } from "lucide-react"
import { call } from "./api"
import { useT } from "./i18n"
import { number, type Scene } from "./model"
import { choiceReviews } from "./sceneDraft"
import { WritingArea } from "./ui"
import { Windowed } from "./Windowed"
import "./scene-choices.css"

type Destination = { id: string; title: string; position: number }
type Props = {
  id: string
  revision: number
  position: number
  scene: Scene
  base: Scene
  change: (choiceId: string, label: string) => void
  open?: (target: Destination) => void
}

const size = 16

export function SceneChoices({ id, revision, position, scene, base, change, open }: Props) {
  const t = useT()
  const [offset, select] = useState(0)
  const [retry, refresh] = useState(0)
  const [response, receive] = useState<{ key: string; targets?: Destination[] }>()
  const sceneId = scene.id
  const choices = scene.choices
  const start = Math.min(offset, Math.floor((choices.length - 1) / size) * size)
  const key = [revision, position, sceneId, start, retry].join("/")
  const ready = response?.key === key ? response : undefined

  // Keep the text usable during cold verification. Never attach a late
  // destination to a different page, scene or revision.
  useEffect(() => {
    let live = true
    let timer: number | undefined
    async function read(attempt: number) {
      try {
        const result = await call<{ targets: Destination[] } | { pending: true }>("scriptChoiceContext", {
          id, revision, position, sceneId, targetOffset: start, background: attempt < 20,
        })
        if (!live) return
        if ("pending" in result) {
          timer = window.setTimeout(() => void read(attempt + 1), Math.min(250, 80 + attempt * 40))
          return
        }
        receive({ key, targets: result.targets })
      } catch {
        if (live) receive({ key })
      }
    }
    void read(0)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, revision, position, sceneId, start, key])

  return (
    <section className="sw-choices" aria-label={t("choices")}>
      <div className="row sw-choice-head">
        <GitFork size={15} />
        <h3>{t("choices")}</h3>
        <span>{choices.length}</span>
        {!ready ? <Spinner size="sm" aria-label={t("loading")} /> : !ready.targets && (
          <Button size="sm" variant="ghost" onPress={() => refresh(retry + 1)}>
            <RefreshCw size={14} />{t("retry")}
          </Button>
        )}
      </div>
      <Windowed items={choices} label={t("choices")} size={size}
        cursor={{ index: start, select: (first) => select(choices.indexOf(first)) }}>
        {(choice, i) => {
          const target = ready?.targets?.[i - start]
          const review = choiceReviews(choice, base.choices[i])
          return (
            <div className="sw-choice" key={choice.id} data-choice-id={choice.id}>
              <span className="sw-choice-number">{number(i)}</span>
              <div>
                <WritingArea
                  id={"scene-choice-" + choice.id}
                  label={t("choiceLabel") + " " + (i + 1)}
                  value={choice.label}
                  placeholder={t("continue")}
                  change={(text) => change(choice.id, text)}
                />
                <div className="row sw-choice-detail">
                  {target?.id === choice.target && (
                    <Button size="sm" variant="ghost" isDisabled={!open}
                      onPress={() => open?.(target)}
                      aria-label={t("refAlongside") + " · " + (target.position + 1) + " · " + target.title}>
                      <ArrowUpRight size={14} />
                      <span className="ellipsis" title={target.title}>{target.position + 1} · {target.title}</span>
                    </Button>
                  )}
                  {review > 0 && <span><Languages size={14} /> {t("rtReview")} · {review}</span>}
                </div>
              </div>
            </div>
          )
        }}
      </Windowed>
    </section>
  )
}
