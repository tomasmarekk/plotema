import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button } from "@heroui/react"
import { ArrowLeft, Check, Undo2 } from "lucide-react"
import { useT } from "./i18n"
import { rewriteImpact } from "./findModel"
import type { Drafts } from "./dialoguePassModel"
import type { Project } from "./model"
import { Windowed } from "./Windowed"
import { LineHeading } from "./PassLines"
import { Emphasized } from "./Emphasized"

type Props = {
  source: Project
  preview: Project
  drafts: Drafts
  back: () => void
  confirm: () => void
  close: () => void
  undo: () => void
  busy: boolean
  disabled: boolean
  saved: boolean
}
export function PassReview({
  source,
  preview,
  drafts,
  back,
  confirm,
  close,
  undo,
  busy,
  disabled,
  saved,
}: Props) {
  const t = useT()
  const details = useMemo(() => rewriteImpact(source, preview), [source, preview])
  const [offset, setOffset] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [offset])
  const rows = useMemo(() => Array.from(drafts.values()), [drafts])
  return (
    <>
      <div className="vp-summary">
        <h3>{t(saved ? "vpSaved" : "vpReview")}</h3>
        <span>
          {t("vpChanges")} <b>{rows.length}</b>
        </span>
        <span data-review={!!details.approvals}>
          {t("findApprovals")} <b>{details.approvals}</b>
        </span>
        <span data-review={!!details.pickups}>
          {t("findPickups")} <b>{details.pickups}</b>
        </span>
      </div>
      <div className="vp-proof" ref={list}>
        <Windowed
          label={t("vpChanges")}
          items={rows}
          size={20}
          cursor={{ index: offset, select: (first) => setOffset(rows.indexOf(first)) }}
        >
          {({ line }) => {
            const before = line.block
            const after = preview.scenes[line.position].blocks[line.index]
            return (
              <article key={before.id}>
                <LineHeading row={line} />
                <div className="vp-diff">
                  {[before, after].map((block, i) => (
                    <div key={i}>
                      <small>{t(i ? "findAfter" : "findBefore")}</small>
                      <p dir="auto">
                        <Emphasized text={block.text} emphasis={block.emphasis} />
                      </p>
                    </div>
                  ))}
                </div>
              </article>
            )
          }}
        </Windowed>
      </div>
      <div className="vp-footer">
        {saved ? (
          <>
            <Button variant="secondary" isDisabled={disabled} onPress={undo}>
              <Undo2 />
              {t("undo")}
            </Button>
            <span className="spacer" />
            <Button onPress={close}>{t("close")}</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" isDisabled={busy} onPress={back}>
              <ArrowLeft />
              {t("back")}
            </Button>
            <small>{t("findNote")}</small>
            <span className="spacer" />
            <Button isDisabled={disabled || busy} onPress={confirm}>
              <Check />
              {t("vpApply")}
            </Button>
          </>
        )}
      </div>
    </>
  )
}
