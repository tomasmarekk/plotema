import type { Emphasis } from "./model"

export function Emphasized({
  text,
  emphasis,
  svg = false,
  fixedMetrics = false,
}: {
  text: string
  emphasis?: readonly Emphasis[]
  svg?: boolean
  fixedMetrics?: boolean
}) {
  if (!emphasis?.length) return text
  const Tag = svg ? "tspan" : "span"
  const nodes = []
  let pos = 0
  for (const mark of emphasis) {
    if (mark.start > pos) nodes.push(text.slice(pos, mark.start))
    nodes.push(
      <Tag
        key={mark.start}
        className={mark.italic && fixedMetrics ? "script-italic" : undefined}
        style={{
          fontWeight: mark.bold && !fixedMetrics ? 700 : undefined,
          // Keep the textarea's advances. WebKitGTK can carry a text stroke
          // past an underlined span, painting the rest of the line bold.
          textShadow: mark.bold && fixedMetrics ? "0.03em 0 currentColor, -0.03em 0 currentColor" : undefined,
          fontStyle: mark.italic ? "italic" : undefined,
          textDecoration: mark.underline ? "underline" : undefined,
        }}
      >
        {text.slice(mark.start, mark.end)}
      </Tag>,
    )
    pos = mark.end
  }
  if (pos < text.length) nodes.push(text.slice(pos))
  return <>{nodes}</>
}
