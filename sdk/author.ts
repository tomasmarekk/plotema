import {
  makeBlock,
  makeChoice,
  makeScene,
  palette,
  uid,
  type Character,
  type Choice,
  type OutlineItem,
  type Project,
  type Scene,
} from "../src/project.js"
import type { CharacterInput, ChoiceChange, LineInput, Placement, ProjectInput, SceneEdit } from "./types.js"
import { invalid, PlotemaError } from "./transport.js"

export function missing(message: string): never {
  throw new PlotemaError("not_found", message)
}
export function conflict(): never {
  throw new PlotemaError("conflict", "This project changed. Read the current revision before editing.")
}

function line({ id, text, kind, speaker, cueExtension, emphasis }: LineInput) {
  const block = makeBlock(kind ?? (speaker ? "dialogue" : "action"), text, speaker)
  if (id !== undefined) block.id = id
  if (cueExtension !== undefined) block.cueExtension = cueExtension
  if (emphasis !== undefined) block.emphasis = emphasis.map((mark) => ({ ...mark }))
  return block
}

export function person(input: CharacterInput, index: number): Character {
  return {
    ...input,
    id: input.id ?? uid(),
    description: input.description ?? "",
    color: input.color ?? palette[index % palette.length],
  }
}

/** Build an unsaved draft. Set IDs for references between new scenes, actors and choices. */
export function projectDraft(input: ProjectInput): Project {
  const { title, variables, startSceneId } = input
  return {
    id: uid(),
    revision: 0,
    updatedAt: 0,
    title,
    variables,
    startSceneId,
    characters: (input.characters ?? []).map(person),
    scenes: (input.scenes ?? [{ title: "Opening" }]).map(({ blocks, choices, ...scene }) => ({
      ...makeScene(scene.title),
      ...scene,
      id: scene.id ?? uid(),
      ...(blocks && { blocks: blocks.map(line) }),
      choices: (choices ?? []).map((choice) => ({ ...makeChoice(choice.target), ...choice, id: choice.id ?? uid() })),
    })),
  }
}

// Send only screenplay fields. The core reconstructs the original metadata,
// remaps emphasis, checks references and invalidates obsolete approvals.
export function screenplay(scene: Scene, edit: SceneEdit) {
  const changed = new Map((edit.update ?? []).map((item) => [item.id, item]))
  const removed = new Set(edit.remove)
  const ids = new Set(scene.blocks.map((b) => b.id))
  if (changed.size !== (edit.update?.length ?? 0) || removed.size !== (edit.remove?.length ?? 0))
    invalid("Duplicate paragraph in edit")
  for (const id of [...changed.keys(), ...removed]) {
    if (!ids.has(id)) missing("Unknown paragraph")
    if (removed.has(id) && changed.has(id)) invalid("Cannot edit and remove the same paragraph")
  }
  const blocks = scene.blocks
    .filter((b) => !removed.has(b.id))
    .map(({ id, kind, speaker, text }) => {
      const next = changed.get(id)
      return { id, kind: next?.kind ?? kind, speaker: next?.speaker ?? speaker, text: next?.text ?? text }
    })
  const at =
    edit.afterId === undefined
      ? blocks.length
      : edit.afterId === null
        ? 0
        : blocks.findIndex((b) => b.id === edit.afterId) + 1
  if (edit.afterId != null && !at) missing("Unknown insertion anchor")
  const insert = (edit.insert ?? []).map((item) => ({ ...line(item), insert: true }))
  blocks.splice(at, 0, ...insert)
  return {
    title: edit.title ?? scene.title,
    heading: edit.heading ?? scene.heading,
    synopsis: edit.synopsis ?? scene.synopsis,
    notes: edit.notes ?? scene.notes,
    blocks,
    removed: [...removed],
    choiceLabels: edit.choiceLabels,
  }
}

function siblings(items: OutlineItem[], id: string): OutlineItem[] | undefined {
  for (const item of items) {
    if (item.type === "scene") {
      if (item.id === id) return items
    } else {
      const match = siblings(item.children, id)
      if (match) return match
    }
  }
}

/** Mirror placeScriptScene for a Full project, keeping entry point and group membership. */
export function place(project: Project, change: Placement) {
  const { anchorId, before } = change
  const scene =
    "move" in change
      ? (project.scenes.find((s) => s.id === change.move) ?? missing("Unknown scene"))
      : { ...makeScene(change.insert.title), ...change.insert }
  if (scene.id === anchorId) invalid("Choose a different anchor")
  const start = project.startSceneId ?? project.scenes[0].id
  if ("move" in change) {
    project.scenes.splice(project.scenes.indexOf(scene), 1)
    if (project.outline) {
      const group = siblings(project.outline, scene.id) ?? missing("Scene is missing from outline")
      group.splice(
        group.findIndex((s) => s.id === scene.id),
        1,
      )
    }
  }
  const index = project.scenes.findIndex((s) => s.id === anchorId)
  if (index < 0) missing("Unknown anchor")
  const position = index + (before ? 0 : 1)
  project.scenes.splice(position, 0, scene)
  if (project.scenes[0].id !== start) project.startSceneId = start
  if (project.outline) {
    const group = siblings(project.outline, anchorId) ?? missing("Anchor is missing from outline")
    group.splice(group.findIndex((s) => s.id === anchorId) + (before ? 0 : 1), 0, { type: "scene", id: scene.id })
  }
  return { position, sceneId: scene.id }
}

export function choiceEdit(scene: Scene, change: ChoiceChange) {
  if (scene.omitted) invalid("Cannot edit an omitted scene")
  const old = change.kind === "add" ? -1 : scene.choices.findIndex((c) => c.id === change.id)
  if (change.kind !== "add" && old < 0) missing("Unknown choice")
  if (change.kind === "remove") {
    scene.choices.splice(old, 1)
    return { choiceId: change.id, patch: change }
  }
  const base = change.kind === "add" ? makeChoice(change.choice.target) : scene.choices.splice(old, 1)[0]
  const index = change.index ?? (old < 0 ? scene.choices.length : old)
  if (!Number.isInteger(index) || index < 0 || index > scene.choices.length) invalid("Invalid choice position")
  const choice: Choice = { ...base, ...change.choice, id: base.id }
  scene.choices.splice(index, 0, choice)
  const { label, target, condition, effect, once, logic, prior } = choice
  return {
    choiceId: choice.id,
    patch: {
      kind: change.kind,
      id: old < 0 ? undefined : base.id,
      index,
      fields: { label, target, condition, effect, once, logic, prior },
    },
  }
}
