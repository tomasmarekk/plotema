import type { Project } from "./model"
import { sceneChanges } from "./workspaceChange.ts"

export type DraftRow = {
  id: string
  revision: number
  title: string
  token: string
  digest: string
  time: number
}
export type DraftList = { entries: DraftRow[]; damaged: number }
export type DraftView = { project: Project; valid: boolean; latest: number; saved: boolean }

type Packet = Pick<Project, "id" | "revision" | "updatedAt" | "title"> & {
  change: { scenes: Project["scenes"] } | { project: Project }
}
export type DraftRequest =
  | { kind: "write"; token: string; draft: Packet }
  | { kind: "clear"; token: string }
  | { kind: "list" }
  | { kind: "inspect" | "discard"; token: string; digest: string }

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
) {
  const token = crypto.randomUUID()
  let next: { base: Project; project: Project } | "clear" | undefined
  let active: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let written = false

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
          await send({ kind: "write", token, draft: packet(request.base, request.project) })
        }
        problem(false)
      } catch {
        // A full disk or a locked directory must never prevent normal saves.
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

  return {
    capture(base: Project, project: Project) {
      next = { base, project }
      timer ??= setTimeout(commit, interval)
    },
    commit,
    clear() {
      next = "clear"
      return commit()
    },
  }
}
