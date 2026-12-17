import { memo } from "react"
import { readingRows } from "./DualRow"
import { Emphasized } from "./Emphasized"
import { number, sceneLabel, type Scene } from "./model"
import { readingBlocks } from "./reading"
import "./reading.css"

export const Chapter = memo(function Chapter({
  scene,
  index,
  cast,
  numbered,
  visits,
}: {
  scene: Scene
  index: number
  cast: Map<string, string>
  numbered: boolean
  visits: boolean
}) {
  const heading = scene.omitted ? "OMITTED" : scene.heading.trim() || scene.title
  const display = scene.omitted ? "OMITTED" : scene.title
  const label = visits ? number(index) : sceneLabel(scene, index)
  const blocks = scene.omitted ? [] : scene.blocks
  const rows = readingBlocks(blocks).map(
    ({ id, kind, cue, cueExtension, continued, body, emphasis, pageBreakBefore }) => (
      <div
        key={id}
        data-break={pageBreakBefore}
        className={"read-block " + kind + (continued ? " continued" : "")}
      >
        {cue && <b>{[cast.get(cue), cueExtension].filter(Boolean).join(" ")}</b>}
        <p>
          <Emphasized text={body} emphasis={emphasis} />
        </p>
      </div>
    ),
  )
  return (
    <section className="read-chapter" aria-label={display} data-break={scene.pageBreakBefore}>
      <div className="read-reference">
        {label}
        {heading !== display && "  ·  " + display}
      </div>
      <h2>
        {numbered && <span className="read-print-number">{scene.productionNumber ?? label} </span>}
        {heading}
      </h2>
      {readingRows(blocks, rows)}
    </section>
  )
})
