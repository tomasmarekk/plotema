import { createContext, useContext, useId } from "react"
import { Kbd, Button, Tooltip } from "@heroui/react"
import { Layers2 } from "lucide-react"
import { keys } from "./shortcuts"
import { useT } from "./i18n"
import "./alternate-links.css"

export type AlternateLinks = {
  open: (id: string) => void
  counts: ReadonlyMap<string, number>
}
export const AlternateContext = createContext<AlternateLinks | undefined>(undefined)

// Keep the manuscript's existing menus. A sparse count lookup and an
// attribute on the ordinal are enough even for long, unpaginated scenes.
export function useAlternateLinks(live = true, provided?: AlternateLinks) {
  const context = useContext(AlternateContext)
  const links = provided ?? context
  const t = useT()
  if (!live || !links) return
  return {
    ...links,
    items: [{ id: "alternates", label: t("altTitle"), icon: <Layers2 /> }],
    marker(id: string) {
      const count = links.counts.get(id)
      if (count) return { "data-alt-count": count, title: t("altCount") + " · " + count }
    },
  }
}

type Props = {
  id: string
} & (
  | { place: "toolbar" }
  | { place: "grid"; localized: boolean }
  | { place: "inspector" | "reply"; line: number }
)

export function AlternateButton(props: Props) {
  const links = useContext(AlternateContext)
  const description = useId()
  const t = useT()
  if (!links) return null
  const { id, place } = props
  const count = links.counts.get(id) || undefined
  const title = t(place === "grid" && props.localized ? "altSource" : "altTitle")
  const saved = count ? t("altCount") + " · " + count : undefined
  const hint = saved ? title + " · " + saved : title
  const name =
    place === "toolbar" ? title : title + " · " + (place === "grid" ? id : t("line") + " " + props.line)
  const button = (
    <Button
      size="sm"
      variant="ghost"
      isIconOnly={place !== "inspector"}
      aria-label={name}
      aria-describedby={saved && place !== "toolbar" ? description : undefined}
      className={"alt-link alt-" + place}
      data-alt-count={count}
      onPress={() => links.open(id)}
    >
      <span className="alt-symbol" title={place === "toolbar" ? undefined : hint}>
        <Layers2 />
        {count && place !== "inspector" && <span>{count}</span>}
      </span>
      {place === "inspector" && (
        <>
          <span>{title}</span>
          {count && <strong>{count}</strong>}
        </>
      )}
      {saved && place !== "toolbar" && (
        <span id={description} hidden>
          {saved}
        </span>
      )}
    </Button>
  )
  if (place !== "toolbar") return button
  return (
    <Tooltip delay={400}>
      {button}
      <Tooltip.Content>
        {hint} <Kbd variant="light">{keys.altTitle}</Kbd>
      </Tooltip.Content>
    </Tooltip>
  )
}
