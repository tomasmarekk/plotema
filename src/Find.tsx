import { useMemo, useState } from "react"
import { Button, Checkbox, Label } from "@heroui/react"
import { ArrowRight } from "lucide-react"
import { lookup, replaceMatches, type Match } from "./workflow"
import { useT } from "./i18n"
import { Popup, Field } from "./ui"
import { type Project } from "./model"

export function Find({
  project,
  change,
  go,
  close,
  replace,
}: {
  project: Project
  change: (p: Project) => void
  go: (id: string, b?: string) => void
  close: () => void
  replace: boolean
}) {
  const t = useT()
  const [query, search] = useState(""),
    [sensitive, toggle] = useState(false),
    [replacement, set] = useState("")
  const [mode, enable] = useState(replace),
    [pending, ask] = useState<Match[]>()
  const [limit, more] = useState(40)
  const found = useMemo(
    () => lookup(project, query, sensitive, replacement),
    [project, query, sensitive, replacement],
  )
  const matches = mode ? found.filter((f) => f.replaceable) : found
  if (pending)
    return (
      <Popup
        title={t("replace") + " · " + pending.length}
        close={() => ask(undefined)}
        button={t("confirm")}
        submit={() => {
          change(replaceMatches(project, pending))
          close()
        }}
        wide
      >
        <div>
          <b>{query}</b> → <b>{replacement || t("delete")}</b>
        </div>
        {pending.slice(0, 40).map((m, i) => (
          <div key={i}>
            <small>{m.scene.title}</small>
            <del>{m.source}</del>
            <p>{m.after}</p>
          </div>
        ))}
        {pending.length > 40 && <small>+{pending.length - 40}</small>}
      </Popup>
    )
  return (
    <Popup title={t(mode ? "replace" : "projectSearch")} close={close} wide>
      <Field label={t("search")} focus value={query} change={search} />
      {mode && <Field label={t("replace")} value={replacement} change={set} />}
      <div className="row wrap">
        <Checkbox isSelected={sensitive} onChange={toggle}>
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            <Label>{t("matchCase")}</Label>
          </Checkbox.Content>
        </Checkbox>
        <span className="spacer" />
        <Button size="sm" variant="tertiary" onPress={() => enable(!mode)}>
          {t(mode ? "projectSearch" : "replace")}
        </Button>
        {mode && (
          <Button size="sm" isDisabled={!matches.length} onPress={() => ask(matches)}>
            {t("replaceAll")} ({matches.length})
          </Button>
        )}
      </div>
      {query && !matches.length && <small>{t("noResults")}</small>}
      {matches.slice(0, limit).map((m, i) => (
        <Button
          key={i}
          variant="secondary"
          className="issue"
          onPress={() => (mode ? ask([m]) : go(m.scene.id, m.block?.id))}
        >
          <span>
            <small>
              {m.scene.title} · {t(m.block?.kind ?? m.field)} {m.block?.id.slice(0, 8)}
            </small>
            {m.source}
          </span>
          <ArrowRight />
        </Button>
      ))}
      {matches.length > limit && (
        <Button variant="ghost" onPress={() => more(limit + 40)}>
          +{matches.length - limit}
        </Button>
      )}
    </Popup>
  )
}
