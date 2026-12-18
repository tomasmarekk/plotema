import { Chip, Spinner } from "@heroui/react"
import { Brain, Milestone, Route } from "lucide-react"
import { useT } from "./i18n"
import { number, type Block, type Scene } from "./model"
import { Windowed } from "./Windowed"
import "./paragraph-removal.css"

export type CutImpact = { beats: number; titles: string[]; knowledge: number; tracks: number }
type Removed = { scene: string; block: Block; index: number }

export function removedParagraphs(before: Scene, current: Block[]) {
  const ids = new Set(current.map((b) => b.id))
  const removed: Removed[] = []
  before.blocks.forEach((block, index) => {
    if (!ids.has(block.id)) removed.push({ scene: before.title, block, index })
  })
  return removed
}

export function ParagraphRemoval({ items, impact }: { items: Removed[]; impact?: CutImpact }) {
  const t = useT()
  return (
    <div className="paragraph-removal">
      <Windowed items={items} label={t("lines")} size={8}>
        {({ scene, block, index }) => (
          <div className="removal-line" key={block.id}>
            <strong><bdi>{scene}</bdi> · {t(block.kind)} {number(index)}</strong>
            <p dir="auto">{block.text || t("emptyBlock")}</p>
          </div>
        )}
      </Windowed>
      <div role="status" aria-busy={!impact}>
        {!impact && <Spinner size="sm" />}
        {!!impact?.beats && (
          <div>
            <Milestone />
            <p>
              {t("baDetach")}
              <strong>{impact.titles.join(", ")}{impact.beats > impact.titles.length && "…"}</strong>
            </p>
            <Chip size="sm" variant="soft">{impact.beats}</Chip>
          </div>
        )}
        {!!impact?.knowledge && (
          <div>
            <Brain />
            <p>{t("knDetach")}</p>
            <Chip size="sm" variant="soft">{impact.knowledge}</Chip>
          </div>
        )}
        {!!impact?.tracks && (
          <div>
            <Route />
            <p>{t("wctDetachLine")}</p>
            <Chip size="sm" variant="soft">{impact.tracks}</Chip>
          </div>
        )}
      </div>
    </div>
  )
}
