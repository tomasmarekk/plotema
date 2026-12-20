import { Alert, Button } from "@heroui/react"
import { useT } from "./i18n"

export function DialogueSelectionWarning({
  count,
  missing,
  readOnly,
  remove,
  clear,
}: {
  count: number
  missing: number
  readOnly?: boolean
  remove: () => void
  clear?: () => void
}) {
  const t = useT()
  return (
    <Alert className="dialogue-warning" status="warning" role="alert">
      <Alert.Indicator aria-hidden="true" />
      <Alert.Content>
        <Alert.Description>
          {t(count === missing ? "pdNoneAvailable" : "pdUnavailable")}
        </Alert.Description>
      </Alert.Content>
      {!readOnly && (missing < count || clear) && (
        <div className="dialogue-warning-actions">
          {missing < count && (
            <Button size="sm" variant="secondary" onPress={remove}>
              {t("cmRemove")} · {missing}
            </Button>
          )}
          {clear && (
            <Button size="sm" variant="ghost" onPress={clear}>
              {t("findExclude")} · {count}
            </Button>
          )}
        </div>
      )}
    </Alert>
  )
}
