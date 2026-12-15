import { checkReads, type Draft, type RecordingIndex } from "./recordingModel.ts"

export function missingSpeaker(index: RecordingIndex, draft: Draft) {
  return !!draft.speaker && !index.characters.has(draft.speaker)
}

// Each variant counts separately. Only the script can identify a replacement.
// The role on the public sides may be a pseudonym shared by several characters.
export function replacementSpeakers(index: RecordingIndex, draft: Draft) {
  const counts = new Map<string, number>()
  for (const { lineId } of draft.plan.reads) {
    const source = index.blocks.get(lineId)
    if (source?.block.kind === "dialogue" && source.speaker) {
      const id = source.speaker.id
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
  }
  return Array.from(index.bySpeaker.keys(), (id) => ({
    id,
    label: index.characters.get(id)!.name,
    count: counts.get(id) ?? 0,
  })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

// Rebinding changes only the private speaker ID. Keep incomplete timing and
// translations editable. Their normal issue checks still block publication.
export function recoverDraft(index: RecordingIndex, draft: Draft, speaker: string) {
  const { reads } = draft.plan
  const candidate = { ...draft, speaker }
  const issues = checkReads(index, candidate)
  let mismatch = -1
  let brokenCue = -1
  let matched = 0
  for (const [i, read] of reads.entries()) {
    const line = index.blocks.get(read.lineId)
    if (line?.block.kind === "dialogue" && line.speaker?.id === speaker) matched++
    else if (mismatch < 0) mismatch = i
    if (read.cueId && brokenCue < 0) {
      const cue = index.blocks.get(read.cueId)
      if (!cue || cue.id === read.lineId || cue.block.kind === "transition") brokenCue = i
    }
  }
  const valid = speaker ? index.characters.has(speaker) : !reads.length
  const first = mismatch >= 0 ? mismatch : brokenCue
  return {
    matched,
    usable: reads.length - issues.size,
    first,
    reason: mismatch >= 0 ? ("recMismatch" as const) : brokenCue >= 0 ? ("recBrokenCue" as const) : undefined,
    next: missingSpeaker(index, draft) && valid && first < 0 ? candidate : undefined,
  }
}
