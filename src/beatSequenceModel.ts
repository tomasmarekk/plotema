import { uid, type Project } from "./model.ts"
import { sceneLimit, validTitle } from "./outline.ts"
import { fold } from "./navigation.ts"

export type Part = {
  key: string
  existing?: string
  storyId: string
  title: string
  description: string
  sceneTitle: string
  heading: string
  synopsis: string
}
export type Cards = Part[][]
export type Route =
  { kind: "script" } | { kind: "extend" } | { kind: "through"; choiceId: string; targetId: string }
export type Placement = { anchorId: string; before: boolean; route: Route }
export type Sequence = ReturnType<typeof sequenceData>
export type ApplySequence = (
  revision: number,
  data: { sequence: Sequence; stamp: string },
) => Promise<Project>

function part(storyId: string, title: string, description: string, existing?: string): Part {
  return {
    key: existing ? "beat-" + existing : uid(),
    existing,
    storyId,
    title,
    description,
    sceneTitle: title,
    heading: "",
    synopsis: description,
  }
}

export function availableBeats(project: Project) {
  return (project.storylines ?? []).flatMap((story) =>
    story.beats.flatMap((beat) =>
      beat.sceneId || beat.anchor
        ? []
        : [
            {
              part: part(story.id, beat.title, beat.description, beat.id),
              search: fold([story.title, beat.title, beat.description, beat.id].join(" ")),
            },
          ],
    ),
  )
}

// A tab distinguishes the synopsis from the title. Do not interpret punctuation
// in scene names or silently drop extra columns of a spreadsheet.
export function parseBeatLines(text: string, storyId: string) {
  const parts: Part[] = []
  for (const [index, raw] of text.replace(/\r\n?/g, "\n").split("\n").entries()) {
    if (!raw.trim()) continue
    const [name, summary = "", extra] = raw.split("\t")
    const title = name.trim()
    if (extra !== undefined || !validTitle(title) || parts.length >= sceneLimit)
      return { parts: [], error: index + 1 }
    parts.push(part(storyId, title, summary.trim()))
  }
  return { parts, error: 0 }
}

// Keep the individual headings and synopsis contributions while scenes are
// joined. Separating them again restores each author's edits.
export function joinPrevious(cards: Cards, at: number) {
  if (!cards[at] || !cards[at - 1]) return cards
  const next = cards.slice()
  next.splice(at - 1, 2, [...cards[at - 1], ...cards[at]])
  return next
}

export function separate(cards: Cards, at: number, key: string) {
  const row = cards[at]
  const selected = row?.find((part) => part.key === key)
  if (!selected || row.length < 2) return cards
  const result = cards.slice()
  result.splice(
    at,
    1,
    row.filter((part) => part !== selected),
    [selected],
  )
  return result
}

export function validCard(row: Part[]) {
  const first = row[0]
  return !!first && validTitle(first.sceneTitle) && (!first.heading || validTitle(first.heading))
}

export function sequenceData(cards: Cards, placement: Placement) {
  return {
    ...placement,
    scenes: cards.map((row) => ({
      title: row[0].sceneTitle.trim(),
      heading: row[0].heading.trim(),
      synopsis: row
        .map((p) => p.synopsis.trim())
        .filter(Boolean)
        .join("\n\n"),
      beats: row.map(({ existing, storyId, title, description }) =>
        existing
          ? { kind: "existing" as const, id: existing }
          : { kind: "new" as const, storyId, title, description },
      ),
    })),
  }
}
