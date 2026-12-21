import { useMemo, useRef, useState } from "react"
import { Button } from "@heroui/react"
import { Plus, Trash2, TriangleAlert } from "lucide-react"
import { type Project, number, sceneLabel } from "./model"
import { useT } from "./i18n"
import {
  addTopics,
  allowGroup,
  blankTopic,
  draftIssue,
  removeTopic,
  type Draft,
  type Topic,
  type TopicScene,
} from "./conversations"
import { Field, Popup, Picker, Icon, SelectionMark } from "./ui"
import { Lookup } from "./KnowledgeEditor"

type Props = {
  project: Project
  scene: TopicScene
  exit: boolean
  close: () => void
  apply: (next: Project, select: string) => Promise<void>
}
const empty = "+"
export function TopicDraft({ project, scene, exit, close, apply }: Props) {
  const t = useT()
  const group = useMemo(() => allowGroup(project, scene), [project, scene])
  const [draft, set] = useState<Draft>(() => ({
    items: [blankTopic(scene.firstSpeaker ?? scene.blocks.find((b) => b.speaker)?.speaker)],
    wrap: group,
    group: scene.title,
    exit: scene.choices.length ? "keep" : "new",
    exitLabel: t("chExit"),
    exitScene: "",
    exitTitle: t("chExit"),
    returnLabel: t("chReturn"),
  }))
  const speakers = [
    { id: empty, label: t("chAction") },
    ...project.characters.map((c) => ({ id: c.id, label: c.name })),
  ]
  const scenes = useMemo(
    () =>
      project.scenes
        .map((s, i) => ({ id: s.id, label: s.title, detail: sceneLabel(s, i) }))
        .filter((s) => s.id !== scene.id),
    [project, scene],
  )
  const patch = (update: Partial<Draft>) => set((old) => ({ ...old, ...update }))
  const issue = draftIssue(project, scene, draft)
  const [attention, focus] = useState("")
  const last = useRef<HTMLDivElement>(null)
  const add = () => {
    const next = blankTopic(draft.items.at(-1)?.speaker)
    patch({ items: [...draft.items, next] })
    focus(next.id)
    requestAnimationFrame(() => last.current?.querySelector("input")?.focus())
  }
  const earlier = [{ id: empty, label: t("none") }]
  return (
    <Popup
      wide
      close={close}
      title={t("chAdd") + " · " + scene.title}
      button={t("chFinish")}
      disabled={!!issue}
      submit={() => apply(addTopics(project, scene, draft), draft.items[0].id)}
    >
      <p className="ch-note">{t("chBatchHelp")}</p>
      {draft.items.map((item, i) => {
        const change = (fields: Partial<Topic>) =>
          patch({ items: draft.items.map((row) => (row === item ? { ...row, ...fields } : row)) })
        const after = earlier.slice()
        earlier.push({ id: item.id, label: number(i) + " · " + (item.prompt.trim() || t("chPrompt")) })
        const used = draft.items.some((row) => row.after === item.id)
        return (
          <div key={item.id} className="ch-card" ref={item.id === attention ? last : undefined}>
            <div className="ch-row">
              <strong className="ch-order">{number(i)}</strong>
              <SelectionMark
                caption
                label={t("hcOnce")}
                checked={item.once}
                set={(once) => change({ once })}
              />
              {draft.items.length > 1 && (
                <>
                  <span className="spacer" />
                  <Icon
                    label={t("chRemove")}
                    disabled={used}
                    run={() => patch({ items: removeTopic(draft.items, item.id) })}
                  >
                    <Trash2 />
                  </Icon>
                </>
              )}
            </div>
            {used && (
              <small>
                {t("chOpens")} ·{" "}
                {draft.items.flatMap((row, n) => (row.after === item.id ? [number(n)] : [])).join(", ")}
              </small>
            )}
            <Field
              label={t("chPrompt")}
              value={item.prompt}
              required
              change={(prompt) => change({ prompt })}
              focus={!i}
            />
            <div className="ch-pair">
              <Lookup
                label={t("chSpeaker")}
                selected={item.speaker || empty}
                rows={speakers}
                choose={(id) => change({ speaker: id === empty ? "" : id })}
              />
              {i > 0 && (
                <Lookup
                  label={t("chAfter")}
                  rows={after}
                  selected={item.after || empty}
                  choose={(id) => change({ after: id === empty ? "" : id })}
                />
              )}
            </div>
            <Field
              label={t("chReply")}
              value={item.reply}
              multi
              required
              change={(reply) => change({ reply })}
            />
            <Field
              label={t("chAnswerTitle")}
              value={item.title}
              hint={item.prompt}
              change={(title) => change({ title })}
            />
          </div>
        )
      })}
      <Button size="sm" variant="tertiary" onPress={add}>
        <Plus />
        {t("chNext")}
      </Button>
      <Field
        label={t("chReturnLabel")}
        value={draft.returnLabel}
        required
        change={(returnLabel) => patch({ returnLabel })}
      />
      {group && (
        <SelectionMark caption label={t("chWrap")} checked={draft.wrap} set={(wrap) => patch({ wrap })} />
      )}
      {draft.wrap && (
        <Field label={t("chGroup")} value={draft.group} required change={(group) => patch({ group })} />
      )}
      <Picker
        label={t("chExitMode")}
        value={draft.exit}
        options={{
          keep: t("chExitNone"),
          new: t("chExitNew"),
          ...(scenes.length ? { existing: t("chExitExisting") } : {}),
        }}
        change={(exit) => patch({ exit: exit as Draft["exit"] })}
      />
      {draft.exit === "keep" && !exit && (
        <p className="ch-warning">
          <TriangleAlert />
          {t("chNoExit")}
        </p>
      )}
      {draft.exit === "existing" && (
        <Lookup
          label={t("chExitScene")}
          rows={scenes}
          selected={draft.exitScene}
          choose={(exitScene) => patch({ exitScene })}
        />
      )}
      {draft.exit === "new" && (
        <Field
          required
          label={t("chEndTitle")}
          value={draft.exitTitle}
          change={(exitTitle) => patch({ exitTitle })}
        />
      )}
      {draft.exit !== "keep" && (
        <Field
          required
          label={t("chExitLabel")}
          value={draft.exitLabel}
          change={(exitLabel) => patch({ exitLabel })}
        />
      )}
      {issue && issue !== "chCheck" && <p role="alert">{t(issue)}</p>}
    </Popup>
  )
}
