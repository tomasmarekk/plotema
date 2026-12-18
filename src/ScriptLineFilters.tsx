import { useState } from "react"
import { Button, Checkbox, Label, ListBox, SearchField, Spinner } from "@heroui/react"
import { ChevronRight, Mic, UserRound, X } from "lucide-react"
import { failure, useT } from "./i18n"
import { useSpeakerSearch, type SpeakerSource } from "./useSpeakerSearch"
import { Icon, Picker, Popup } from "./ui"
import type { Kind, Voice } from "./model"

type Person = { id: string; name: string }
type Role = "speaker" | "listener"
export type LineFilter = {
  kind?: Kind
  speaker?: Person
  listener?: Person
  bothWays?: boolean
  voice?: Voice
}

// Labels belong to the reader's history. Server requests use stable IDs.
export function lineRequest(filter?: LineFilter) {
  if (!filter) return
  return { ...filter, speaker: filter.speaker?.id, listener: filter.listener?.id }
}

export function useLineLabel(filter?: LineFilter) {
  const t = useT()
  if (!filter) return ""
  const { speaker, listener, bothWays, voice, kind } = filter
  const pair = listener
    ? [speaker?.name, bothWays ? "↔" : "→", listener.name].filter(Boolean).join(" ")
    : speaker?.name
  return [pair || t(kind ?? "all"), voice && t(voice)].filter(Boolean).join(" · ")
}

const noPriority: never[] = []

function FindPerson({
  source,
  title,
  close,
  select,
}: {
  source: SpeakerSource
  title: string
  close: () => void
  select: (p: Person) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const { rows, loading, matches, error, load } = useSpeakerSearch(source, noPriority, query)!
  function choose(index: number) {
    const row = rows[index]
    if (!row) return
    const { name, id } = row.person
    select({ id, name: row.duplicate ? name + " · " + id : name })
  }
  return (
    <Popup title={title} close={close}>
      <SearchField aria-label={t("castSearch")} autoFocus value={query} onChange={search}>
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input
            placeholder={t("castSearch")}
            maxLength={160}
            onKeyDownCapture={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return
              event.preventDefault()
              event.stopPropagation()
              if (!event.repeat && !loading) choose(0)
            }}
          />
          <SearchField.ClearButton aria-label={t("clear")} />
        </SearchField.Group>
      </SearchField>
      {rows.length > 0 && (
        <ListBox
          aria-label={title}
          className="pg-cue-list"
          onAction={(key) => choose(rows.findIndex((r) => r.person.id === key))}
        >
          {rows.map(({ person, duplicate }) => (
            <ListBox.Item
              key={person.id}
              id={person.id}
              textValue={person.name}
              aria-label={duplicate ? person.name + " · " + person.id : person.name}
            >
              <span style={{ backgroundColor: person.color }} />
              <strong className="ellipsis">{person.name}</strong>
              <small className="ellipsis">{duplicate ? person.id : person.profile?.aliases}</small>
            </ListBox.Item>
          ))}
        </ListBox>
      )}
      {loading ? (
        <Spinner aria-label={t("loading")} />
      ) : error ? (
        <p role="alert">{failure(t, error)}</p>
      ) : !matches ? (
        <small>{t("noResults")}</small>
      ) : matches > rows.length ? (
        <Button variant="secondary" size="sm" onPress={load}>
          {t("spkMore")}
        </Button>
      ) : null}
    </Popup>
  )
}

export function ScriptLineFilters({
  initial,
  source,
  apply,
  close,
}: {
  initial?: LineFilter
  source?: SpeakerSource
  apply: (filter?: LineFilter) => void
  close: () => void
}) {
  const t = useT()
  const [draft, set] = useState<LineFilter>(initial ?? {})
  const [picking, pick] = useState<Role>()
  const { speaker, listener, voice, kind, bothWays } = draft
  const dialogue = !kind || kind === "dialogue"
  const title = (role: Role) => t(role === "speaker" ? "speakerLabel" : "listener")
  function assign(role: Role, person?: Person) {
    const next: LineFilter = { ...draft, [role]: person, kind: "dialogue" }
    if (!next.speaker || !next.listener || next.speaker.id === next.listener.id) next.bothWays = false
    set(next)
    pick(undefined)
  }
  return (
    <Popup
      title={t("pgLineFilters")}
      close={picking ? undefined : close}
      button={t("findDisplay")}
      submit={() => apply(draft)}
      leading={
        <Button variant="ghost" className="pg-filter-clear" onPress={() => apply()}>
          {t("findReset")}
        </Button>
      }
    >
      <Picker
        label={t("findType")}
        value={kind ?? "all"}
        options={{
          all: t("all"),
          dialogue: t("dialogue"),
          action: t("action"),
          parenthetical: t("parenthetical"),
          transition: t("transition"),
        }}
        change={(id) =>
          set(id === "dialogue" ? { ...draft, kind: id } : { kind: id === "all" ? undefined : (id as Kind) })
        }
      />
      {dialogue && source && (
        <>
          {(["speaker", "listener"] as const).map((role) => (
            <div className="pg-cue" key={role}>
              <span>{title(role)}</span>
              <div className="row">
                <Button variant="secondary" aria-label={title(role)} onPress={() => pick(role)}>
                  <UserRound size={15} />
                  <span className="ellipsis">{draft[role]?.name ?? t("knAll")}</span>
                  <ChevronRight size={15} />
                </Button>
                {draft[role] && (
                  <Icon label={t("clear") + " · " + title(role)} run={() => assign(role)}>
                    <X />
                  </Icon>
                )}
              </div>
            </div>
          ))}
          {speaker && listener && speaker.id !== listener.id && (
            <Checkbox isSelected={!!bothWays} onChange={(value) => set({ ...draft, bothWays: value })}>
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Label>{t("pgBothWays")}</Label>
              </Checkbox.Content>
            </Checkbox>
          )}
          {listener && <small>{t("pgCueHint")}</small>}
        </>
      )}
      {dialogue && (
        <Picker
          label={t("voice")}
          value={voice ?? "all"}
          options={{ all: t("all"), pending: t("pending"), recorded: t("recorded"), pickup: t("pickup") }}
          change={(id) =>
            set({ ...draft, kind: "dialogue", voice: id === "all" ? undefined : (id as Voice) })
          }
        />
      )}
      {picking && source && (
        <FindPerson
          title={title(picking)}
          source={source}
          close={() => pick(undefined)}
          select={(person) => assign(picking, person)}
        />
      )}
    </Popup>
  )
}

export function RecordingStatus({ voice }: { voice: Voice }) {
  const t = useT()
  return (
    <span className="pg-take" data-voice={voice}>
      <Mic size={12} />
      {t(voice)}
    </span>
  )
}

export function RecordingReview({
  speaker,
  line,
  close,
  save,
}: {
  speaker?: string
  line: import("./model").Scene["blocks"][number]
  close: () => void
  save: (voice: Voice) => Promise<void>
}) {
  const t = useT()
  const previous = line.meta?.voice ?? "pending"
  const [voice, set] = useState(previous)
  return (
    <Popup
      title={t("pgTake")}
      close={close}
      submit={() => save(voice)}
      button={t("accessSave")}
      disabled={voice === previous}
    >
      <div className="pg-take-copy">
        <strong>{speaker || t("psNone")}</strong>
        {line.meta?.direction && <em>{line.meta.direction}</em>}
        <div>{line.text}</div>
      </div>
      <Picker
        label={t("voice")}
        value={voice}
        change={(id) => set(id as Voice)}
        options={{ pending: t("pending"), recorded: t("recorded"), pickup: t("pickup") }}
      />
      <small>{t("pgTakeNote")}</small>
    </Popup>
  )
}
