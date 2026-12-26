import type { Scene } from "./model.ts"
import type { SavedReference } from "./referenceModel.ts"
import { begin, insertedFormat, sceneEdits, type ParagraphSources } from "./sceneDraft.ts"
import { companionBase, type Companion, type PositionedScene } from "./scenePair.ts"
import { resumeScene } from "./draftJournal.ts"

type Attempt = { editor: string; number: number }
export type SentScene = {
  scene: Scene
  cut: boolean
  attempt: Attempt
  other?: { scene: Scene; position: number; attempt: Attempt }
}

type Patch = ReturnType<typeof sceneEdits>
type LocalChanges = {
  patch: Patch
  active: string
  sources?: ParagraphSources
  pending?: { patch: Patch; attempt: Attempt }
}
export type Interrupted = { main: LocalChanges; other?: LocalChanges }
export type Rejoined = {
  main: Companion
  other?: Companion
  uncertain?: SentScene
  locations: Map<string, { revision: number; position: number }>
}

// Keep only local changes and save identities during a loss of access.
// Never retain a closure over the writer, its history or the original scene.
export function localChanges(
  id: string, base: PositionedScene, active: string, draft: Scene, sources?: ParagraphSources,
  pending?: { scene: Scene; attempt: Attempt },
): LocalChanges {
  const changes = (scene: Scene) => sceneEdits(id, base.position, base.revision, base.scene, scene, true)
  return {
    active, sources, patch: changes(draft),
    pending: pending && { patch: changes(pending.scene), attempt: pending.attempt },
  }
}

function apply(base: Scene, patch: Patch) {
  const original = new Map(base.blocks.map((b) => [b.id, b]))
  const changes = new Map(patch.changes.map((b) => [b.id, b]))
  const order = patch.order ?? base.blocks.map((b) => b.id)
  const blocks = order.map((id) => {
    const saved = original.get(id)
    const edit = changes.get(id)
    const kind = edit?.kind ?? saved?.kind
    const text = edit?.text ?? saved?.text
    const speaker = edit?.speaker ?? saved?.speaker
    if (!kind || text === undefined || speaker === undefined || !!saved === !!edit?.insert)
      throw { code: "conflict" }
    return { id, kind, speaker, text, ...(edit?.insert ? insertedFormat(edit) : { textEdits: edit?.textEdits }) }
  })
  return resumeScene(base, { ...base, ...patch.fields, blocks, choiceLabels: patch.choiceLabels })
}

// Fetch the original revision again with the signed-in user's current grants.
// Later changes go through the normal guarded save and comparison workflow.
export async function restoreWriting(
  interrupted: Interrupted,
  read: (id: string, targetId: string, revision: number) => Promise<SavedReference>,
): Promise<Rejoined> {
  const locations: Rejoined["locations"] = new Map()
  async function restore(local: LocalChanges): Promise<Companion> {
    const { id, sceneId, position, revision } = local.patch
    const record = await read(id, sceneId, revision)
    const tab = { kind: "scene", targetId: sceneId, title: "" } as const
    const base = companionBase(record, revision, tab)
    if (!base || base.position !== position) throw { code: "conflict" }
    // A peer may have moved the scene. The cue picker operates on the
    // current script even while the draft is compared against its old base.
    if (record.head > revision) {
      const current = companionBase(await read(id, sceneId, record.head), record.head, tab)
      if (!current) throw { code: "conflict" }
      locations.set(sceneId, { revision: current.revision, position: current.position })
    }
    return { base, history: begin(apply(base.scene, local.patch), local.active), sources: local.sources }
  }
  const main = await restore(interrupted.main)
  const other = interrupted.other && await restore(interrupted.other)
  const sent = interrupted.main.pending
  const second = interrupted.other?.pending
  const uncertain = sent && {
    scene: apply(main.base.scene, sent.patch),
    cut: !!(sent.patch.removed.length || second?.patch.removed.length),
    attempt: sent.attempt,
    other: second && other && {
      scene: apply(other.base.scene, second.patch),
      position: other.base.position,
      attempt: second.attempt,
    },
  }
  return { main, other, uncertain, locations }
}
