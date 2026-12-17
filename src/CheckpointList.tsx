import { useState, type ReactNode } from "react"
import { Button, SearchField } from "@heroui/react"
import { ListFilter } from "lucide-react"
import { useT } from "./i18n"
import { fold } from "./navigation"
import { Windowed } from "./Windowed"
import "./checkpoint-list.css"

export function CheckpointSearch({ value, change }: { value: string; change: (v: string) => void }) {
  const t = useT()
  return (
    <SearchField aria-label={t("arFindPoint")} value={value} onChange={change}>
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input
          placeholder={t("arFindPoint")}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault()
          }}
        />
        <SearchField.ClearButton aria-label={t("clear")} />
      </SearchField.Group>
    </SearchField>
  )
}

type Props<T> = {
  items: T[]
  label: (item: T) => string
  different: (item: T) => boolean
  initialIndex?: number
  children: (item: T) => ReactNode
}

// A filter only changes the review list. Saving always uses the full selection.
export function CheckpointList<T>({ items, label, different, initialIndex, children }: Props<T>) {
  const t = useT()
  const [query, search] = useState("")
  const [only, filter] = useState(false)
  const term = fold(query)
  const matches = term ? items.filter((item) => fold(label(item)).includes(term)) : items
  const differences = matches.filter(different)
  const rows = only ? differences : matches
  const filtered = !!term || only
  return (
    <>
      {(items.length > 3 || query || only) && (
        <div className="checkpoint-tools">
          <CheckpointSearch value={query} change={search} />
          <Button
            size="sm"
            type="button"
            variant={only ? "secondary" : "ghost"}
            aria-pressed={only}
            isDisabled={!only && !differences.length}
            onPress={() => filter(!only)}
          >
            <ListFilter size={14} />
            {t("ckGaps")} · {differences.length}
          </Button>
        </div>
      )}
      {!rows.length && <small role="status">{t("noResults")}</small>}
      <Windowed
        key={JSON.stringify([term, only])}
        items={rows}
        label={t("relTurns")}
        size={3}
        initialIndex={filtered ? 0 : (initialIndex ?? Math.max(0, items.findIndex(different)))}
      >
        {children}
      </Windowed>
    </>
  )
}
