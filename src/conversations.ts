import {
  makeScene,
  makeChoice,
  makeBlock,
  uid,
  type Project,
  type Scene,
  type Choice,
  type OutlineItem,
} from "./model.ts"
import {
  groupIndex,
  locate,
  maxGroupDepth,
  groupLimit,
  organize,
  outlineTree,
  pathToScene,
  sceneCapacity,
  validTitle,
} from "./outline.ts"

// Paged lists carry one excerpt, plus the counts and speaker used by the draft form.
export type TopicScene = Scene & { sourceBlockCount?: number; firstSpeaker?: string | null }
export type Edge = { scene: Scene; choice: Choice }
export type Topic = {
  id: string
  prompt: string
  title: string
  reply: string
  speaker: string
  once: boolean
  after: string
}
export type Draft = {
  items: Topic[]
  returnLabel: string
  exit: "keep" | "existing" | "new"
  exitScene: string
  exitLabel: string
  exitTitle: string
  wrap: boolean
  group: string
}
export function blankTopic(speaker = ""): Topic {
  return { id: uid(), prompt: "", title: "", reply: "", speaker, once: true, after: "" }
}
export function incoming(project: Project) {
  const byId = new Map<string, Edge>(),
    to = new Map<string, Edge[]>(),
    users = new Map<string, Edge[]>()
  const scenes = new Map(project.scenes.map((s) => [s.id, s]))
  const add = (map: Map<string, Edge[]>, key: string, e: Edge) => {
    const list = map.get(key)
    if (list) list.push(e)
    else map.set(key, [e])
  }
  for (const scene of project.scenes) {
    for (const choice of scene.choices) {
      const edge = { scene, choice }
      byId.set(choice.id, edge)
      add(to, choice.target, edge)
      for (const test of choice.prior?.tests ?? []) add(users, test.choice, edge)
    }
  }
  return { to, byId, users, scenes }
}
export type Index = ReturnType<typeof incoming>
export function guarded(c: Choice) {
  return !!(c.once || c.condition.trim() || c.prior || c.logic?.tests.length)
}
// One reverse breadth-first traversal gives a shortest structural way back
// for every topic. Only the chosen path is materialized in the inspector.
export function returns(index: Index, hub: Scene) {
  const queue = [hub.id],
    next = new Map<string, Edge>()
  for (let i = 0; i < queue.length; i++) {
    for (const e of index.to.get(queue[i]) ?? []) {
      if (e.scene.id === hub.id || next.has(e.scene.id)) continue
      next.set(e.scene.id, e)
      queue.push(e.scene.id)
    }
  }
  const kind = (c: Choice) =>
    c.target === hub.id
      ? "self"
      : next.get(c.target)?.choice.target === hub.id
        ? "direct"
        : next.has(c.target)
          ? "route"
          : "leaves"
  const path = (c: Choice) => {
    const steps: Edge[] = []
    for (let e = next.get(c.target); e; e = next.get(e.choice.target)) steps.push(e)
    return steps
  }
  return { kind, path, hasExit: hub.choices.some((c) => kind(c) === "leaves" && !guarded(c)) }
}
export function allowGroup(p: Project, scene: Scene) {
  const tree = outlineTree(p)
  return groupIndex(tree).length < groupLimit && pathToScene(tree, scene.id).length < maxGroupDepth
}
export function draftIssue(p: Project, scene: Scene, d: Draft) {
  const count = d.items.length
  const added = count + Number(d.exit === "new")
  const lines = count * 3 + Number(d.exit !== "keep") + Number(d.exit === "new")
  if (
    p.scenes.length + added > sceneCapacity(p) ||
    p.scenes.reduce((n, s: TopicScene) => n + (s.sourceBlockCount ?? s.blocks.length) + s.choices.length, 0) +
      lines >
      (p.paged ? 400000 : 100000)
  )
    return "chMax"
  if (!count || !d.returnLabel.trim() || (d.wrap && (!validTitle(d.group) || !allowGroup(p, scene))))
    return "chCheck"
  const prompts = new Set(scene.choices.map((c) => c.label.trim().toLowerCase()))
  const ids = new Set<string>()
  const cast = new Set(p.characters.map((c) => c.id))
  const encoder = new TextEncoder()
  for (const topic of d.items) {
    if (
      !topic.prompt.trim() ||
      !topic.reply.trim() ||
      (topic.speaker && !cast.has(topic.speaker)) ||
      (topic.after && !ids.has(topic.after)) ||
      ids.has(topic.id)
    )
      return "chCheck"
    if (
      !validTitle(topic.prompt.trim()) ||
      !validTitle(topic.title.trim() || topic.prompt.trim()) ||
      encoder.encode(topic.reply).length > 8192
    )
      return "chTooLong"
    const key = topic.prompt.trim().toLowerCase()
    if (prompts.has(key)) return "chSame"
    prompts.add(key)
    ids.add(topic.id)
  }
  if (!validTitle(d.returnLabel.trim())) return "chTooLong"
  if (d.exit !== "keep") {
    if (!validTitle(d.exitLabel.trim()) || (d.exit === "new" && !validTitle(d.exitTitle.trim())))
      return "chCheck"
    if (prompts.has(d.exitLabel.trim().toLowerCase())) return "chSame"
    if (d.exit === "existing" && (scene.id === d.exitScene || !p.scenes.some((s) => s.id === d.exitScene)))
      return "chCheck"
  }
}
export function addTopics(project: Project, scene: Scene, d: Draft): Project {
  if (!project.scenes.includes(scene) || draftIssue(project, scene, d)) return project
  const at = project.scenes.indexOf(scene)
  const replies: Scene[] = [],
    topics: Choice[] = []
  for (const item of d.items) {
    const answer = makeScene(item.title.trim() || item.prompt.trim())
    answer.blocks = [makeBlock(item.speaker ? "dialogue" : "action", item.reply, item.speaker)]
    answer.choices = [makeChoice(scene.id, d.returnLabel.trim())]
    const choice = makeChoice(answer.id, item.prompt.trim())
    choice.id = item.id
    if (item.once) choice.once = true
    if (item.after) choice.prior = { mode: "all", tests: [{ choice: item.after, taken: true }] }
    topics.push(choice)
    replies.push(answer)
  }
  const end = d.exit === "new" ? makeScene(d.exitTitle.trim()) : undefined
  const leave = d.exit === "keep" ? [] : [makeChoice(end?.id ?? d.exitScene, d.exitLabel.trim())]
  // Keep established IDs and the relative order of existing routes.
  const result = { ...scene, choices: [...topics, ...scene.choices, ...leave] }
  const additions = end ? [...replies, end] : replies
  if (!d.wrap && !project.outline) {
    const scenes = project.scenes.slice()
    scenes.splice(at, 1, result, ...additions.map((s) => ({ ...s, section: scene.section })))
    return { ...project, scenes }
  }
  const tree = structuredClone(outlineTree(project))
  const pos = locate(tree, { type: "scene", id: scene.id })
  if (!pos) return project
  const siblings = pos.parent ? groupIndex(tree).find((g) => g.group.id === pos.parent)?.group.children : tree
  if (!siblings) return project
  const children: OutlineItem[] = replies.map((s) => ({ type: "scene", id: s.id }))
  const nodes: OutlineItem[] = d.wrap
    ? [{ type: "group", id: uid(), kind: "conversation", title: d.group.trim(), summary: "", children }]
    : children
  if (end) nodes.push({ type: "scene", id: end.id })
  siblings.splice(pos.index + 1, 0, ...nodes)
  const expanded = {
    ...project,
    scenes: [...project.scenes.map((s) => (s === scene ? result : s)), ...additions],
  }
  const next = organize(expanded, tree)
  return next === expanded ? project : next
}
export function addReturn(project: Project, from: Scene, to: Scene, label: string) {
  const text = label.trim()
  if (
    !validTitle(text) ||
    from === to ||
    !project.scenes.includes(from) ||
    !project.scenes.includes(to) ||
    from.choices.some((c) => c.target === to.id || c.label.trim().toLowerCase() === text.toLowerCase())
  )
    return project
  return {
    ...project,
    scenes: project.scenes.map((s) =>
      s === from ? { ...s, choices: [...s.choices, makeChoice(to.id, text)] } : s,
    ),
  }
}
export function setOnce(p: Project, scene: Scene, marked: Set<string>, value: boolean) {
  if (!marked.size) return p
  let changed = false
  const choices = scene.choices.map((c) => {
    if (!marked.has(c.id) || !!c.once === value) return c
    changed = true
    return { ...c, once: value || undefined }
  })
  if (!changed) return p
  return { ...p, scenes: p.scenes.map((s) => (s === scene ? { ...s, choices } : s)) }
}
export function removeTopic(items: Topic[], id: string) {
  return items.filter((t) => t.id !== id).map((t) => (t.after === id ? { ...t, after: "" } : t))
}

// Only encode the one edited menu and newly authored replies. Never
// submit a card excerpt as an existing paragraph or a complete scene.
export function conversationPatch(base: Project, draft: Project) {
  const prior = new Map(base.scenes.map((s) => [s.id, s]))
  const changed = draft.scenes.filter((s) => prior.has(s.id) && prior.get(s.id)!.choices !== s.choices)
  if (changed.length !== 1) throw { code: "chCheck" }
  const hub = changed[0]
  const kept = new Set(prior.get(hub.id)!.choices.map((c) => c.id))
  const menu = hub.choices.map((c) => (kept.has(c.id) ? { keep: { id: c.id, once: !!c.once } } : { add: c }))
  const replies = draft.scenes
    .filter((s) => !prior.has(s.id))
    .map((s) => {
      const [block] = s.blocks
      const [back] = s.choices
      return {
        id: s.id,
        title: s.title,
        blockId: block.id,
        text: block.text,
        speaker: block.speaker,
        back: back && { id: back.id, label: back.label },
      }
    })
  const parent =
    replies.length && draft.outline ? pathToScene(draft.outline, replies[0].id).at(-1) : undefined
  const group =
    parent?.kind === "conversation" && !groupIndex(outlineTree(base)).some((g) => g.group.id === parent.id)
      ? { id: parent.id, title: parent.title }
      : undefined
  return { conversation: { sceneId: hub.id, menu, replies, group } }
}
