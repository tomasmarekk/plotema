import type { sceneMarks } from "./scriptBeats"
import { anchorKey } from "./beatAnchors"
import { ReviewMark } from "./ReviewMark"
import { AlternateButton, useAlternateLinks } from "./AlternateLinks"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel"
import { useMemo, useState, type CSSProperties } from "react"
import { sharedReplies } from "./sceneInsert"
import { Button, Disclosure } from "@heroui/react"
import {
  ArrowDown,
  History,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  Ellipsis,
  GitMerge,
  GitFork,
  Layers3,
  BetweenVerticalStart,
  MessageSquare,
  Plus,
  Pencil,
} from "lucide-react"
import { useT } from "./i18n"
import { makeBlock, move, number, palette, type Project, type Block, type Scene } from "./model"
import type { ScriptProps } from "./Script"
import { characterInk, Icon, Menu, WritingArea } from "./ui"
import "./branches.css"

type Props = Pick<
  ScriptProps,
  "lineHistory" | "scene" | "project" | "change" | "choice" | "go" | "update" | "character" | "showBeats"
> & { marks: ReturnType<typeof sceneMarks> }

// Keep the source scene selected while the author compares the actual destination lines.
// Render one hop only. Converging paths share their edits, loops cannot recurse.
export function Branches({
  lineHistory,
  project,
  scene,
  choice,
  update,
  change,
  go,
  character,
  showBeats,
  marks,
}: Props) {
  const t = useT()
  const alternates = useAlternateLinks()
  const shared = useMemo(() => sharedReplies(project), [project])
  if (!scene.choices.length) return null
  const labels = scene.choices.some((c) => c.prior) ? choiceNames(project, t) : undefined
  const vars = variableIndex(project.variables)
  const targets = new Map(project.scenes.map((s) => [s.id, s]))
  return (
    <div className="branch-list">
      <h2 className="sr-only">{t("choices")}</h2>
      {scene.choices.map((c, index) => {
        const { condition, effect } = choiceLabels(c, vars, t, labels)
        const target = targets.get(c.target)
        if (!target) return null
        const label = c.label || t("continue")
        const variant = target.id !== scene.id && shared.has(target.id)
        const anchor = { kind: "choice" as const, id: c.id }
        const mark = marks.get(anchorKey(anchor))
        return (
          <Disclosure
            key={c.id}
            className="branch"
            style={{ "--branch": palette[index % palette.length] } as CSSProperties}
          >
            {({ isExpanded }) => (
              <>
                <div className="branch-line row" id={"review-choice-" + c.id} data-alt-id={c.id}>
                  <Disclosure.Heading className="branch-heading">
                    <Disclosure.Trigger aria-label={t("branchEdit") + " · " + label}>
                      <Disclosure.Indicator />
                      <span
                        className="branch-number"
                        {...alternates?.marker(c.id)}
                        style={mark ? { borderBottom: "2px solid " + mark.color } : undefined}
                        title={mark?.names.join("\n")}
                      >
                        {number(index)}
                      </span>
                      <span className="branch-caption">
                        <strong>{label}</strong>
                        {(condition || effect) && (
                          <span className="branch-flags">
                            {condition && (
                              <code>
                                {t("condition")} {condition}
                              </code>
                            )}
                            {effect && (
                              <code>
                                {t("effect")} {effect}
                              </code>
                            )}
                          </span>
                        )}
                      </span>
                    </Disclosure.Trigger>
                  </Disclosure.Heading>
                  <ReviewMark kind="choice" id={c.id} index={index} />
                  <Icon label={t("editChoice") + " · " + label} run={() => choice(c)}>
                    <Pencil />
                  </Icon>
                  <Button className="branch-target" variant="ghost" size="sm" onPress={() => go(c.target)}>
                    <span className="ellipsis">{target.title}</span>
                    <ArrowUpRight />
                  </Button>
                  <Menu
                    label={t("more") + " · " + label}
                    style="tool"
                    items={[
                      { id: "beats", label: t("cbBeats"), icon: <Layers3 style={{ color: mark?.color }} /> },
                      { id: "insert", label: t("ipTitle"), icon: <BetweenVerticalStart /> },
                      ...(variant ? [{ id: "variant", label: t("rvTitle"), icon: <GitFork /> }] : []),
                      ...(alternates?.items ?? []),
                      { id: "history", label: t("revLine"), icon: <History /> },
                      { id: "up", label: t("up"), disabled: index === 0, icon: <ArrowUp /> },
                      {
                        id: "down",
                        label: t("down"),
                        disabled: index === scene.choices.length - 1,
                        icon: <ArrowDown />,
                      },
                    ]}
                    select={(id) => {
                      if (id === "beats") showBeats(anchor)
                      else if (id === "insert") choice(c, true)
                      else if (id === "variant") choice(c, "variant")
                      else if (id === "alternates") alternates?.open(c.id)
                      else if (id === "history") lineHistory(c.id)
                      else update({ choices: move(scene.choices, index, id === "up" ? -1 : 1) })
                    }}
                  >
                    {mark ? <Layers3 style={{ color: mark.color }} /> : <Ellipsis />}
                  </Menu>
                </div>
                <Disclosure.Content>
                  {isExpanded && (
                    <Disclosure.Body>
                      <Reply
                        key={target.id}
                        project={project}
                        target={target}
                        variant={variant ? () => choice(c, "variant") : undefined}
                        change={change}
                        go={go}
                        character={character}
                      />
                    </Disclosure.Body>
                  )}
                </Disclosure.Content>
              </>
            )}
          </Disclosure>
        )
      })}
    </div>
  )
}

function Reply({
  project,
  target,
  variant,
  change,
  go,
  character,
}: { project: Project; target: Scene; variant?: () => void } & Pick<Props, "change" | "go" | "character">) {
  const t = useT()
  const [limit, more] = useState(6)
  const alternates = useAlternateLinks()
  const { blocks } = target
  let incoming = 0
  for (const s of project.scenes) for (const c of s.choices) if (c.target === target.id) incoming++
  const apply = (blocks: Block[], key?: string) =>
    change(
      { ...project, scenes: project.scenes.map((s) => (s.id === target.id ? { ...s, blocks } : s)) },
      key,
    )
  const patch = (block: Block, fields: Partial<Block>, typing = false) =>
    apply(
      blocks.map((b) => (b === block ? { ...b, ...fields } : b)),
      typing ? target.id + block.id : undefined,
    )
  const add = (dialogue: boolean) => {
    const line = dialogue ? makeBlock("dialogue", "", project.characters[0]?.id) : makeBlock()
    apply([...blocks, line])
    more(blocks.length + 1)
  }
  return (
    <div className="reply">
      {(incoming > 1 || variant) && (
        <div className="row reply-warning">
          <GitMerge size={15} />
          <span>{t("sharedScene")}</span>
          {variant && (
            <Button size="sm" variant="secondary" onPress={variant}>
              <GitFork size={14} />
              {t("rvTitle")}
            </Button>
          )}
        </div>
      )}
      <div className="reply-script">
        <b>{target.heading || target.title}</b>
        {blocks.slice(0, limit).map((b, i) => {
          const actor = project.characters.find((c) => c.id === b.speaker)
          return (
            <div key={b.id} className={"reply-line " + b.kind} data-alt-id={b.id}>
              {!!alternates?.counts.get(b.id) && <AlternateButton place="reply" id={b.id} line={i + 1} />}
              {b.kind === "dialogue" && (
                <Menu
                  label={t("speaker") + " · " + number(i)}
                  style="speaker"
                  items={[
                    ...project.characters.map((c) => ({ id: c.id, label: c.name })),
                    { id: "+", label: t("newCharacter") },
                  ]}
                  select={(speaker) => (speaker === "+" ? character(undefined, b.id) : patch(b, { speaker }))}
                >
                  <span
                    style={{
                      color: actor
                        ? characterInk(actor.color)
                        : undefined,
                    }}
                  >
                    {actor?.name ?? t("speaker")}
                  </span>
                  <ChevronDown size={13} />
                </Menu>
              )}
              <WritingArea
                label={target.title + " · " + t(b.kind) + " " + (i + 1)}
                placeholder={t(b.kind)}
                value={b.text}
                change={(text) => patch(b, { text }, true)}
              />
            </div>
          )
        })}
      </div>
      <div className="row wrap reply-bar">
        {blocks.length > limit ? (
          <Button variant="tertiary" size="sm" onPress={() => more(limit + 12)}>
            + {blocks.length - limit}
          </Button>
        ) : (
          <>
            <Button size="sm" variant="ghost" onPress={() => add(false)}>
              <Plus />
              {t("action")}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => add(true)}>
              <MessageSquare />
              {t("dialogue")}
            </Button>
          </>
        )}
        <span className="spacer" />
        <Button size="sm" variant="secondary" onPress={() => go(target.id)}>
          {t("open")}
          <ArrowUpRight />
        </Button>
      </div>
    </div>
  )
}
