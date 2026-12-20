import { Button } from "@heroui/react"
import { Check, Undo2, X } from "lucide-react"
import { commitScriptRevision } from "./api"
import { useT } from "./i18n"
import type { Summary } from "./model"
import { Icon } from "./ui"
import "./script-copy.css"

export type CopyUndo<T> = { previous: T; requestId: string }

export async function restoreCopy<T extends Summary>(copy: CopyUndo<T>, revision: number): Promise<T> {
  const { previous, requestId } = copy
  if (revision !== previous.revision + 1) throw { code: "conflict" }
  const result = await commitScriptRevision<Summary>("restoreScriptRevision", {
    id: previous.id,
    revision,
    requestId,
    fromRevision: previous.revision,
  })
  // A replay can observe a later head. Never attribute that version to us.
  if (result.revision !== revision + 1 || result.id !== previous.id) throw { code: "conflict" }
  return { ...previous, revision: result.revision, updatedAt: result.updatedAt }
}

export function ScriptCopyNotice({
  world,
  operation,
  disabled,
  undo,
  close,
}: {
  world?: boolean
  operation?: "merge" | "rename"
  disabled: boolean
  undo: () => void
  close: () => void
}) {
  const t = useT()
  return (
    <div role="status" className="row script-copy-notice">
      <Check size={15} />
      <span className="ellipsis">
        {t(
          world
            ? "wlibSaved"
            : operation === "merge"
              ? "cmDone"
              : operation === "rename"
                ? "cnDone"
                : "ccSaved",
        )}
      </span>
      <Button size="sm" variant="ghost" isDisabled={disabled} onPress={undo}>
        <Undo2 size={14} />
        {t("undo")}
      </Button>
      <Icon label={t("close")} run={close}>
        <X />
      </Icon>
    </div>
  )
}
