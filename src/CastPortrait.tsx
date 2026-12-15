import { Avatar } from "@heroui/react"
import { AssetMedia } from "./Assets"
import type { Asset, Character } from "./model"
import "./cast.css"

export function Portrait({ character: c, assets }: { character: Character; assets: Map<string, Asset> }) {
  const portrait = c.profile?.portrait && assets.get(c.profile.portrait)
  const initials = c.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => Array.from(s)[0])
    .join("")
    .toUpperCase()
  return (
    <Avatar className="cast-portrait" aria-hidden>
      {portrait ? (
        <AssetMedia asset={portrait} className="cast-image" />
      ) : (
        <Avatar.Fallback
          style={{
            background: c.color + "29",
            color: "color-mix(in srgb," + c.color + " 52%,var(--foreground))",
          }}
        >
          {initials}
        </Avatar.Fallback>
      )}
    </Avatar>
  )
}
