import { createContext, memo, useContext } from "react"
import { Button } from "@heroui/react"
import { MessageSquarePlus, MessageSquare } from "lucide-react"
import { useT } from "./i18n"
import { selectedBlock, type ReviewKind } from "./reviewModel"
import type { Reviews } from "./useReviews"

export const ReviewContext = createContext<Reviews["marks"] | null>(null)
export const ReviewMark = memo(function ReviewMark({
  kind,
  id,
  index,
  text = "",
}: {
  kind: ReviewKind
  id: string
  index?: number
  text?: string
}) {
  const r = useContext(ReviewContext)
  const t = useT()
  if (!r) return null
  const count = r.count(kind, id)
  const active = r.active
  const label = t(kind === "block" ? "noteLine" : kind === "choice" ? "noteChoice" : "noteScene")
  const suffix = index === undefined ? "" : " " + (index + 1)
  return (
    <Button
      className="note-mark"
      variant="ghost"
      size="sm"
      data-count={count > 0}
      data-current={active?.kind === kind && id === active.targetId}
      aria-label={(count ? t("notePanel") + " · " + count + " · " : "") + label + suffix}
      onPress={() =>
        r.show(
          kind === "block" ? selectedBlock(r.sceneId, id, text) : { sceneId: r.sceneId, targetId: id, kind },
        )
      }
    >
      {count ? (
        <>
          <MessageSquare />
          {count}
        </>
      ) : (
        <MessageSquarePlus />
      )}
    </Button>
  )
})
