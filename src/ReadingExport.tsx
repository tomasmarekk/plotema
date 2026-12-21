import { Spinner } from "@heroui/react"
import { Download, FileText } from "lucide-react"
import { useT } from "./i18n"
import { number } from "./model"
import { Menu } from "./ui"

export function rangeLabel(start: number, count: number) {
  return count === 1 ? number(start) : number(start) + "–" + number(start + count - 1)
}

export function ReadingExport({
  busy,
  select,
}: {
  busy: boolean
  select: (format: "pdf" | "fountain" | "fdx" | "subtitles") => void
}) {
  const t = useT()
  return (
    <Menu
      style="read-export"
      label={t("export")}
      select={(id) => {
        if (!busy && (id === "pdf" || id === "fountain" || id === "fdx" || id === "subtitles")) select(id)
      }}
      items={[
        { id: "pdf", label: "PDF (.pdf)", icon: <FileText /> },
        { id: "fountain", label: "Fountain (.fountain)", icon: <FileText /> },
        { id: "fdx", label: "Final Draft (.fdx)", icon: <FileText /> },
        { id: "subtitles", label: t("tmSubtitles"), icon: <FileText /> },
      ]}
    >
      {busy ? <Spinner aria-label={t("export")} size="sm" /> : <Download />}
      <span>{t("export")}</span>
    </Menu>
  )
}
