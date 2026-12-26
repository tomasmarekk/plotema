import type { Block, Project, Scene } from "./model"
import {
  changedLabels, insertedFormat, separateEdits, type ChoiceLabel, type ParagraphSource, type ParagraphSources,
} from "./sceneDraft.ts"
import { recoverWording, type TextEdit } from "./emphasis.ts"
import { sceneChanges } from "./workspaceChange.ts"

export type DraftRow = {
  id: string
  revision: number
  title: string
  token: string
  digest: string
  time: number
  sceneTitle?: string
}
export type DraftList = { entries: DraftRow[]; damaged: number }
export type DraftView = { project: Project; valid: boolean; latest: number; saved: boolean }

export type SceneContent = {
  position?: number
  revision: number
  updatedAt: number
  scene: Scene
  speakers: Record<string, string>
}
export type LocalScene = Pick<Scene, "id" | "title" | "heading" | "synopsis" | "notes"> & {
  choiceLabels?: ChoiceLabel[]
  blocks: (Pick<Block, "id" | "kind" | "speaker" | "text" | "cueExtension" | "emphasis"> & {
    textEdits?: TextEdit[]
  })[]
}
export type SceneCheckpoint = {
  position: number
  active: string
  scene: LocalScene
  restore?: Record<string, ParagraphSource>
}
export type SceneDraftView = {
  script: SceneCheckpoint
  base?: SceneContent
  latest?: SceneContent
  saved: boolean
}
export type ResumedScene = SceneDraftView & { base: SceneContent; latest: SceneContent; row: DraftRow }

export function resumeScene(base: Scene, draft: LocalScene): Scene {
  if (base.id !== draft.id) throw Error("Unrelated scene")
  const original = new Map(base.blocks.map((b) => [b.id, b]))
  const { title, heading, synopsis, notes } = draft
  const blocks = draft.blocks.map(({ id, kind, speaker, text, emphasis, cueExtension, textEdits }) => {
    const block = original.get(id)
    return block
      ? { ...block, kind, speaker, ...recoverWording(block, text, textEdits) }
      : { id, kind, speaker, text, ...insertedFormat({ emphasis, cueExtension }) }
  })
  let choices = base.choices
  if (draft.choiceLabels?.length) {
    const changes = new Map(draft.choiceLabels.map(({ id, label }) => [id, label]))
    if (changes.size !== draft.choiceLabels.length) throw Error("Duplicate choice")
    choices = choices.map((choice) => {
      const label = changes.get(choice.id)
      if (label === undefined) return choice
      changes.delete(choice.id)
      return { ...choice, label }
    })
    if (changes.size) throw Error("Unrelated choice")
  }
  return { ...base, title, heading, synopsis, notes, blocks, choices }
}

type Packet = Pick<Project, "id" | "revision" | "updatedAt" | "title"> & {
  change: { scenes: Project["scenes"] } | { project: Project } | { script: SceneCheckpoint }
}
export type DraftRequest =
  | { kind: "write"; token: string; draft: Packet }
  | { kind: "clear" | "release"; token: string }
  | { kind: "list" }
  | { kind: "inspect" | "discard" | "resume"; token: string; digest: string }

function packet(base: Project, project: Project): Packet {
  const { id, revision, updatedAt, title } = project
  const edited = sceneChanges(base, project)
  return { id, revision, updatedAt, title, change: edited ? { scenes: edited.scenes } : { project } }
}

// One operation in flight, one superseding draft. A slow disk cannot build
// up an unbounded queue of screenplay copies. The cadence is independent of
// the ordinary idle-save timer so continuous typing is protected as well.
export function draftJournal(
  send: (request: DraftRequest) => Promise<unknown>,
  problem: (failed: boolean) => void,
  interval = 150,
  resumedToken?: string,
) {
  const token = resumedToken ?? crypto.randomUUID()
  let next: (() => Packet) | "clear" | undefined
  let active: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let written = !!resumedToken
  let failed = false

  async function drain() {
    while (next) {
      const request = next
      next = undefined
      try {
        if (request === "clear") {
          if (written) await send({ kind: "clear", token })
          written = false
        } else {
          written = true
          await send({ kind: "write", token, draft: request() })
        }
        failed = false
        problem(false)
      } catch {
        // A full disk or a locked directory must never prevent normal saves.
        failed = true
        problem(true)
      }
    }
  }

  function commit(): Promise<void> {
    clearTimeout(timer)
    timer = undefined
    if (!active) {
      active = drain().finally(() => {
        active = undefined
        if (next) return commit()
      })
    }
    return active
  }

  function schedule(build: () => Packet) {
    next = build
    timer ??= setTimeout(commit, interval)
  }
  return {
    capture(base: Project, project: Project) {
      schedule(() => packet(base, project))
    },
    captureScene(
      id: string,
      title: string,
      base: SceneContent,
      position: number,
      active: string,
      scene: Scene,
      sources?: ParagraphSources,
    ) {
      // Project only when the write is due. Typing never serializes a scene
      // full of translations or queues a series of intermediate copies.
      schedule(() => {
        const original = new Map(base.scene.blocks.map((b) => [b.id, b]))
        const blocks = scene.blocks.map((block) => {
          const { id, kind, speaker, text } = block
          const prior = original.get(id)
          const line = { id, kind, speaker, text }
          if (!prior) {
            // A restored line has no base in this revision. Preserve its visible
            // marks locally so the next save can compare it with the original.
            if (sources?.has(id)) return block.emphasis?.length ? { ...line, emphasis: block.emphasis } : line
            return { ...line, ...insertedFormat(block) }
          }
          const textEdits = separateEdits(prior, block)
          return textEdits ? { ...line, textEdits } : line
        })
        const local = {
          id: scene.id,
          title: scene.title,
          heading: scene.heading,
          notes: scene.notes,
          synopsis: scene.synopsis,
          blocks,
          choiceLabels: changedLabels(base.scene, scene),
        }
        return {
          id,
          title,
          revision: base.revision,
          updatedAt: base.updatedAt,
          change: { script: {
            position, active, scene: local,
            ...(sources?.size ? {
              restore: Object.fromEntries(blocks.filter((b) => sources.has(b.id)).map((b) => [b.id, sources.get(b.id)!])),
            } : {}),
          } },
        }
      })
    },
    async keep() {
      await commit()
      if (failed || !written) return false
      try {
        await send({ kind: "release", token })
        written = false
        return true
      } catch {
        problem(true)
        return false
      }
    },
    commit,
    async clear() {
      next = "clear"
      await commit()
      return !failed && !written
    },
  }
}
