import { useState } from "react"
import { CharacterDialog } from "./dialogs"
import { SpeakerPicker } from "./SpeakerPicker"
import type { Project, Scene, Character } from "./model"
import type { ParagraphEdit } from "./writingKeys"

export type PendingCue = {
  source: Scene
  plan: ParagraphEdit
  anchor: HTMLTextAreaElement
  offset: number
}

// The choice and a possible new character belong to a single edit. Keep
// the candidate outside the project until a speaker is confirmed.
export function NextSpeaker({
  project,
  pending,
  cast,
  cancel,
  commit,
}: {
  project: Project
  pending: PendingCue
  cast: ReadonlyMap<string, Character>
  cancel: () => void
  commit: (speaker: string, created?: Character) => void
}) {
  const [name, create] = useState<string>()
  const { source, plan, anchor } = pending
  if (name !== undefined) {
    return (
      <CharacterDialog project={project} initialName={name} close={cancel} save={(c) => commit(c.id, c)} />
    )
  }
  return (
    <SpeakerPicker
      scene={{ ...source, blocks: plan.blocks }}
      index={plan.blocks.indexOf(plan.active)}
      cast={cast}
      anchor={anchor}
      cancel={cancel}
      choose={commit}
      create={create}
      pending
    />
  )
}
