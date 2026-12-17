import { clip } from "./emphasis.ts"
import { makeBlock, type Block, type Character, type Kind, type Scene } from "./model.ts"
import { speakerAfter } from "./speakerModel.ts"

export const paragraphKinds = ["action", "dialogue", "parenthetical", "transition"] as const
export type Stroke = "enter" | "tab"
export type Next = "action" | "reply" | "speaker" | "same" | "direction" | "transition" | "cycle" | "focus"
export type WritingKeys = Record<Kind, Record<Stroke, Next>>

export const keyProfiles = {
  plotema: {
    action: { enter: "action", tab: "cycle" },
    dialogue: { enter: "reply", tab: "cycle" },
    parenthetical: { enter: "reply", tab: "cycle" },
    transition: { enter: "action", tab: "cycle" },
  },
  screenplay: {
    action: { enter: "action", tab: "speaker" },
    dialogue: { enter: "action", tab: "direction" },
    parenthetical: { enter: "same", tab: "same" },
    transition: { enter: "action", tab: "speaker" },
  },
  conversation: {
    action: { enter: "speaker", tab: "speaker" },
    dialogue: { enter: "speaker", tab: "direction" },
    parenthetical: { enter: "same", tab: "same" },
    transition: { enter: "action", tab: "speaker" },
  },
} as const satisfies Record<string, WritingKeys>

export type Profile = keyof typeof keyProfiles

export function identifyKeys(keys: WritingKeys) {
  return (Object.keys(keyProfiles) as Profile[]).find((profile) =>
    paragraphKinds.every((kind) => {
      const rule = keyProfiles[profile][kind]
      return rule.enter === keys[kind].enter && rule.tab === keys[kind].tab
    }),
  )
}

export function choicesFor(kind: Kind, key: Stroke) {
  const list: Next[] = ["action", "reply", "speaker"]
  if (kind === "dialogue" || kind === "parenthetical") list.push("same")
  if (kind === "dialogue") list.push("direction")
  list.push("transition")
  if (key === "tab") list.push("cycle", "focus")
  return list
}

// Read only the known rules, even when device settings came from another version.
export function readWritingKeys(value: unknown): WritingKeys {
  const saved = value as Partial<WritingKeys> | null
  const keys = { ...keyProfiles.plotema } as WritingKeys
  for (const kind of paragraphKinds) {
    const row = saved?.[kind]
    const read = (key: Stroke) =>
      row && choicesFor(kind, key).includes(row[key]) ? row[key] : keyProfiles.plotema[kind][key]
    keys[kind] = { enter: read("enter"), tab: read("tab") }
  }
  return keys
}

export type ParagraphEdit = { blocks: Block[]; active: Block; offset: number }

function direction(blocks: Block[], at: number, caret: number): ParagraphEdit {
  const source = blocks[at]
  const note = makeBlock("parenthetical")
  const next = blocks.slice()
  if (caret === 0) {
    // Keep the cue, references and page break with the original words.
    if (source.pageBreakBefore) {
      note.pageBreakBefore = true
      next[at] = { ...source, pageBreakBefore: undefined }
    }
    next.splice(at, 0, note)
  } else {
    const continuation = makeBlock("dialogue", source.text.slice(caret), source.speaker)
    if (source.cueExtension) continuation.cueExtension = source.cueExtension
    if (caret < source.text.length) {
      next[at] = {
        ...source,
        text: source.text.slice(0, caret),
        emphasis: clip(source.emphasis, 0, caret),
      }
      continuation.emphasis = clip(source.emphasis, caret, source.text.length)
    }
    // The right column of a simultaneous speech points to the last spoken
    // paragraph on the left, including a continuation after a direction.
    for (let i = at + 1; i < blocks.length; i++) {
      if (blocks[i].kind === "parenthetical") continue
      if (blocks[i].kind === "dialogue" && blocks[i].dualWith === source.id)
        next[i] = { ...blocks[i], dualWith: continuation.id }
      break
    }
    next.splice(at + 1, 0, note, continuation)
  }
  return { blocks: next, active: note, offset: 0 }
}

// Return a proposed edit. The speaker picker can show the new row before
// committing it, so cancelling never adds a blank line or an undo step.
export function nextParagraph(
  scene: Scene,
  at: number,
  cast: ReadonlyMap<string, Character>,
  action: Next,
  key: Stroke,
  start: number,
  end: number,
): ParagraphEdit | undefined {
  const { blocks } = scene
  const source = blocks[at]
  if (!source || action === "focus" || action === "cycle" || start !== end) return
  if (action === "direction" && source.kind === "dialogue" && (key === "tab" || end === source.text.length)) {
    if (end > 0 && /[\uD800-\uDBFF]/.test(source.text[end - 1]) && /[\uDC00-\uDFFF]/.test(source.text[end]))
      return
    return direction(blocks, at, end)
  }
  if (end !== source.text.length || action === "direction") return
  const after = blocks[at + 1]
  if (
    action === "same" &&
    source.kind === "parenthetical" &&
    after?.kind === "dialogue" &&
    (!source.speaker || source.speaker === after.speaker)
  )
    return { blocks, active: after, offset: 0 }

  const kind = action === "action" || action === "transition" ? action : "dialogue"
  const reuse = key === "tab" && !source.text && source.kind === "action" && kind !== "action"
  const speaker = kind === "dialogue" ? speakerAfter(scene, reuse ? at - 1 : at, cast) : ""
  const active: Block = reuse ? { ...source, kind, speaker } : makeBlock(kind, "", speaker)
  if (action === "same") {
    let i = at
    while (i >= 0 && blocks[i].kind === "parenthetical" && !blocks[i].speaker) i--
    const prior = blocks[i]
    if (prior?.kind === "dialogue" || prior?.kind === "parenthetical") {
      active.speaker = prior.speaker
      if (prior.cueExtension) active.cueExtension = prior.cueExtension
    }
  }
  const next = blocks.slice()
  if (reuse) next[at] = active
  else next.splice(at + 1, 0, active)
  return { blocks: next, active, offset: 0 }
}
