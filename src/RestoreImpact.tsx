import { useMemo } from "react"
import { AlertCircle } from "lucide-react"
import { useT } from "./i18n"
import type { LineSource } from "./historyModel"
import { affectedApprovals } from "./affectedApprovals"
import "./approval-impact.css"

export function RestoreImpact({
  project,
  lineId,
  replacement,
  locale,
  kind,
}: {
  project: LineSource
  lineId: string
  replacement: string
  locale: string
  kind?: "block" | "choice"
}) {
  const t = useT()
  const changes = useMemo(
    () => affectedApprovals(project, lineId, replacement, locale, kind),
    [project, lineId, replacement, locale, kind],
  )
  if (!changes.length) return null
  return (
    <div className="rev-approvals">
      <strong className="row">
        <AlertCircle size={15} />
        {t("mergeReviewFlags")}
      </strong>
      {changes.map((c) => (
        <p key={c.id}>
          {[
            c.speaker || t(c.kind),
            c.status && t("final") + " → " + t("review"),
            c.pickup && t("recorded") + " → " + t("pickup"),
            c.locales.length > 0 && c.locales.join(", ") + " → " + t("review"),
          ]
            .filter(Boolean)
            .map((value, index) => (
              <span key={index}>{value}</span>
            ))}
        </p>
      ))}
    </div>
  )
}
