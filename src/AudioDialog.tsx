import type { ReactNode } from "react"
import { Modal } from "@heroui/react"
import { AudioLines, X } from "lucide-react"
import { useT } from "./i18n"
import { Icon } from "./ui"

export function AudioDialog({
  title,
  children,
  footer,
  busy,
  close,
  error,
}: {
  title: string
  children: ReactNode
  footer: ReactNode
  busy: boolean
  close: () => void
  error?: string
}) {
  const t = useT()
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="wa-shell">
        <Modal.Dialog className="wa-dialog" aria-busy={busy}>
          <Modal.Header className="wa-row">
            <AudioLines />
            <Modal.Heading>{title}</Modal.Heading>
            <span className="spacer" />
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body>{children}</Modal.Body>
          {error && (
            <p role="alert" className="wa-error">
              {error}
            </p>
          )}
          <Modal.Footer className="wa-row">{footer}</Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
