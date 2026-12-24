import { useEffect, useLayoutEffect, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowUpRight, Ellipsis, GitFork, History, Languages, Layers2, RefreshCw } from "lucide-react"
import { call } from "./api"
import { useT } from "./i18n"
import { number, type Scene } from "./model"
import type { LineTool } from "./scenePair"
import { choiceReviews } from "./sceneDraft"
import { Menu, WritingArea } from "./ui"
import { Windowed } from "./Windowed"
import "./scene-choices.css"

type Destination = { id: string; title: string; position: number }
type Props = {
  id: string
  revision: number
  position: number
  scene: Scene
  base: Scene
  counts: ReadonlyMap<string, number>
  tools: (kind: LineTool, lineId: string) => void
  jumpTo?: { id: string }
  change: (choiceId: string, label: string) => void
  open?: (target: Destination) => void
}

export function SceneLineMenu({ label, open, split }: {
  label: string
  open: (kind: LineTool) => void
  split?: { allowed: boolean; run: () => void }
}) {
  const t = useT()
  return (
    <Menu
      style="tool sw-line-actions"
      label={t("refLineTools") + " · " + label}
      items={[
        { id: "alternates", label: t("altTitle"), icon: <Layers2 /> },
        { id: "history", label: t("revLine"), icon: <History /> },
        ...(split ? [{ id: "split", label: t("splitScene"), icon: <GitFork />, disabled: !split.allowed }] : []),
      ]}
      select={(action) => action === "split" ? split?.run() : open(action === "history" ? "history" : "alternates")}
    >
      <Ellipsis />
    </Menu>
  )
}

const size = 16

export function SceneChoices({ id, revision, position, scene, base, change, open, tools, counts, jumpTo }: Props) {
  const t = useT()
  const [offset, select] = useState(0)
  const [retry, refresh] = useState(0)
  const [response, receive] = useState<{ key: string; targets?: Destination[] }>()
  const sceneId = scene.id
  const choices = scene.choices
  const start = Math.min(offset, Math.floor((choices.length - 1) / size) * size)
  const key = [revision, position, sceneId, start, retry].join("/")
  const ready = response?.key === key ? response : undefined

  useLayoutEffect(() => {
    if (!jumpTo) return
    const index = choices.findIndex((c) => c.id === jumpTo.id)
    if (index < 0) return
    select(Math.floor(index / size) * size)
    // Wait for both the destination page and the dialog's focus restoration.
    const events = new AbortController()
    const cancel = () => events.abort()
    const options = { capture: true, signal: events.signal }
    window.addEventListener("pointerdown", cancel, options)
    window.addEventListener("keydown", cancel, options)
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (events.signal.aborted) return
      events.abort()
      const field = document.getElementById("scene-choice-" + jumpTo.id)
      field?.focus()
      field?.scrollIntoView({ block: "nearest" })
    }))
    return cancel
  }, [jumpTo])

  // Keep the text editable during the read. Never attach a late
  // destination to a different page, scene or revision.
  useEffect(() => {
    let live = true
    call<{ targets: Destination[] }>("scriptChoiceContext", {
      id, revision, position, sceneId, targetOffset: start,
    }).then(({ targets }) => {
      if (live) receive({ key, targets })
    }).catch(() => {
      if (live) receive({ key })
    })
    return () => { live = false }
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
            <div className="sw-choice" key={choice.id} data-choice-id={choice.id} data-alt-id={choice.id}>
              <span className="sw-choice-number" data-alt-count={counts.get(choice.id)}>{number(i)}</span>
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
              <SceneLineMenu label={t("choiceLabel") + " " + (i + 1)} open={(kind) => tools(kind, choice.id)} />
            </div>
          )
        }}
      </Windowed>
    </section>
  )
}
