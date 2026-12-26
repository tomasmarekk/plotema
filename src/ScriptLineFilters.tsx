import { useState } from "react"
import { Button, Checkbox, ComboBox, Label, ListBox, SearchField, Spinner } from "@heroui/react"
import { ChevronDown, ChevronRight, Mic, UserRound, X } from "lucide-react"
import { failure, languages, useT } from "./i18n"
import { useSpeakerSearch, type SpeakerSource } from "./useSpeakerSearch"
import { Icon, LookupInput, Picker, Popup } from "./ui"
import { runtimeLocales, validRuntimeLocale } from "./runtimeText"
import type { Kind, Scene, Status, Voice } from "./model"
import type { Limits } from "./localization"
import { TranslationLimitFields, useTranslationLimits } from "./TranslationLimits"
import "./script-controls.css"

type Person = { id: string; name: string }
type Role = "speaker" | "listener"
export type Progress = Status | "unfinished" | "missing"
export type LineFilter = {
  locale?: string
  translation?: Progress
  termId?: string
  termIssueOnly?: boolean
  glossaryIssues?: boolean
  placeholderIssues?: boolean
  translationLimits?: Limits
  inconsistentFinals?: boolean
  choicesOnly?: boolean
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

export function useLineLabel(filter?: LineFilter, termSource?: string) {
  const t = useT()
  if (!filter) return ""
  const { speaker, listener, bothWays, voice, kind } = filter
  const pair = listener
    ? [speaker?.name, bothWays ? "↔" : "→", listener.name].filter(Boolean).join(" ")
    : speaker?.name
  const scope = filter.choicesOnly ? t("locChoice") : pair || t(kind ?? "all")
  return [
    filter.locale,
    filter.termIssueOnly && t("locIssuesOnly"),
    filter.glossaryIssues && t("locGlossaryIssues"),
    filter.placeholderIssues && t("pdVariables"),
    filter.translationLimits && t("locReadingLimits"),
    filter.inconsistentFinals && t("locInconsistentFinals"),
    termSource,
    filter.translation && t(progressKey(filter.translation)),
    scope,
    voice && t(voice),
  ]
    .filter(Boolean)
    .join(" · ")
}

export function progressKey(value: Progress) {
  return value === "unfinished" ? "axOpen" : value === "missing" ? "locMissing" : value
}

export function ProgressPicker({ value, change, translatedOnly, finalOnly }: {
  value?: Progress
  change: (v?: Progress) => void
  translatedOnly?: boolean
  finalOnly?: boolean
}) {
  const t = useT()
  return (
    <Picker
      label={t("pgTargetState")}
      value={finalOnly ? "final" : value ?? "all"}
      disabled={finalOnly}
      options={{
        all: t("all"),
        unfinished: t("axOpen"),
        ...(!translatedOnly && { missing: t("locMissing") }),
        draft: t("draft"),
        review: t("review"),
        final: t("final"),
      }}
      change={(id) => change(id === "all" ? undefined : (id as Progress))}
    />
  )
}

export function TargetLanguage({
  value,
  change,
  tags,
  disabled,
}: {
  value: string
  change: (v: string) => void
  tags: string[]
  disabled?: boolean
}) {
  const t = useT()
  const options = new Map<string, string>()
  for (const tag of [...tags, ...Object.keys(languages)]) {
    if (!options.has(tag.toLowerCase())) options.set(tag.toLowerCase(), tag)
  }
  return (
    <ComboBox
      fullWidth
      allowsCustomValue
      isDisabled={disabled}
      isInvalid={!!value && !validRuntimeLocale(value)}
      inputValue={value}
      onInputChange={change}
      onChange={(key) => {
        if (key) change(String(key))
      }}
    >
      <Label>{t("locLanguage")}</Label>
      <ComboBox.InputGroup>
        <LookupInput placeholder="fr, pt-BR, ja…" maxLength={64} spellCheck={false} autoComplete="off" />
        <ComboBox.Trigger>
          <ChevronDown size={16} />
        </ComboBox.Trigger>
      </ComboBox.InputGroup>
      <ComboBox.Popover>
        <ListBox>
          {Array.from(options.values(), (tag) => (
            <ListBox.Item key={tag} id={tag} textValue={tag}>
              {tag}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  )
}

const noPriority: never[] = []

export function FindPerson({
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
  dialogueOnly = false,
  initial,
  termSource,
  scene,
  source,
  apply,
  close,
}: {
  dialogueOnly?: boolean
  initial?: LineFilter
  termSource?: string
  scene?: Scene
  source?: SpeakerSource
  apply: (filter?: LineFilter) => void
  close: () => void
}) {
  const t = useT()
  const [draft, set] = useState<LineFilter>(initial ?? {})
  const [picking, pick] = useState<Role>()
  const { speaker, listener, voice, kind, bothWays } = draft
  const [locale, setLocale] = useState(initial?.locale ?? "")
  const [progress, setProgress] = useState(initial?.translation)
  const [term, keepTerm] = useState(initial?.termId)
  const [issuesOnly, setIssuesOnly] = useState(!!initial?.termIssueOnly)
  const limits = useTranslationLimits(initial?.translationLimits)
  const [quality, setQuality] = useState(
    initial?.translationLimits ? "limits"
      : initial?.inconsistentFinals ? "inconsistent"
      : initial?.glossaryIssues ? "terms"
      : initial?.placeholderIssues ? "placeholders"
      : "off",
  )
  const language = locale.trim()
  const termId = language.toLowerCase() === initial?.locale?.toLowerCase() ? term : undefined
  const termIssueOnly = !!termId && issuesOnly
  const canCheck = !!language && !termId && !!source && !dialogueOnly
  const checkingLimits = canCheck && quality === "limits"
  const checkingFinals = canCheck && quality === "inconsistent"
  const translatedOnly = termIssueOnly || (canCheck && quality !== "off")
  const translation = translatedOnly && progress === "missing" ? undefined : progress
  const invalid = !!language && !validRuntimeLocale(language)
  const dialogue = !draft.choicesOnly && (!kind || kind === "dialogue")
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
      disabled={invalid || (checkingLimits && (limits.invalid || limits.empty))}
      submit={() =>
        apply({
          ...draft,
          kind: dialogueOnly ? "dialogue" : draft.kind,
          locale: language || undefined,
          termId,
          termIssueOnly: termIssueOnly || undefined,
          glossaryIssues: (canCheck && quality === "terms") || undefined,
          placeholderIssues: (canCheck && quality === "placeholders") || undefined,
          translationLimits: checkingLimits ? limits.values : undefined,
          inconsistentFinals: checkingFinals || undefined,
          translation: language && !checkingFinals ? translation : undefined,
        })
      }
      leading={
        <Button variant="ghost" className="pg-filter-clear" onPress={() => apply()}>
          {t("findReset")}
        </Button>
      }
    >
      <TargetLanguage
        tags={scene ? runtimeLocales({ scenes: [scene] }) : []}
        value={locale}
        change={(tag) => {
          setLocale(tag)
          if (!tag.trim() && draft.choicesOnly) set({})
        }}
      />
      {invalid && <small role="alert">{t("pgLanguageHint")}</small>}
      {termId && termSource && (
        <div className="pg-cue">
          <span>{t("locTerm")}</span>
          <div className="row">
            <bdi className="ellipsis" title={termSource}>{termSource}</bdi>
            <Icon label={t("clear") + " · " + termSource} run={() => keepTerm(undefined)}>
              <X />
            </Icon>
          </div>
          <Checkbox isSelected={issuesOnly} onChange={setIssuesOnly}>
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              <Label>{t("locTermIssuesOnly")}</Label>
            </Checkbox.Content>
          </Checkbox>
        </div>
      )}
      {language && (
        <ProgressPicker value={translation} change={setProgress} translatedOnly={translatedOnly} finalOnly={checkingFinals} />
      )}
      {canCheck && (
        <Picker
          label={t("locQuality")}
          value={quality}
          options={{
            off: t("offValue"),
            limits: t("locReadingLimits"),
            inconsistent: t("locInconsistentFinals"),
            terms: t("locGlossaryIssues"),
            placeholders: t("pdVariables"),
          }}
          change={setQuality}
        />
      )}
      {checkingLimits && <TranslationLimitFields draft={limits} required />}
      {checkingFinals && <small>{t("locInconsistent")}</small>}
      {!dialogueOnly && (
        <Picker
          label={t("findType")}
          value={draft.choicesOnly ? "choice" : (kind ?? "all")}
          options={{
            all: t("all"),
            dialogue: t("dialogue"),
            action: t("action"),
            parenthetical: t("parenthetical"),
            transition: t("transition"),
            ...(language && { choice: t("locChoice") }),
          }}
          change={(id) =>
            set(
              id === "dialogue"
                ? { ...draft, choicesOnly: false, kind: id }
                : id === "choice"
                  ? { choicesOnly: true }
                  : { kind: id === "all" ? undefined : (id as Kind) },
            )
          }
        />
      )}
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
