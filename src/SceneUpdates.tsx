import { Chip } from "@heroui/react"
import { UsersRound } from "lucide-react"
import { useT } from "./i18n"

export function SceneUpdates() {
  const t = useT()
  const message = t("pgOtherScenes")
  return (
    <span role="status" aria-label={message} title={message}>
      <Chip size="sm" variant="soft" className="scene-updates">
        <UsersRound size={14} aria-hidden="true" />
        <span className="scene-updates-text">{message}</span>
      </Chip>
    </span>
  )
}
