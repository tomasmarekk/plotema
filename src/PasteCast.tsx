import { useLayoutEffect, useState, useMemo, type RefObject } from "react"
import { Button, TextField, Input, Label, TextArea } from "@heroui/react"
import { ArrowRight, ChevronRight, UserRoundPlus, TriangleAlert, Undo2, Users, Check } from "lucide-react"
import { failure, useT } from "./i18n"
import { Popup, Picker, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { Emphasized } from "./Emphasized"
import { Portrait } from "./CastPortrait"
import { validTitle } from "./outline"
import { number, type Character, type Project, type Kind } from "./model"
import { fold } from "./navigation"
import {
  byteLength,
  characterOptions,
  correctionEmphasis,
  type Speaker,
  type Assignment,
  type Paragraph,
  type Correction,
} from "./pasteModel"

export function castName(speaker: Speaker, cast: Map<string, Character>) {
  const a = speaker.selected
  if (a?.mode === "existing") return cast.get(a.characterId)?.name
  if (a?.mode === "new") return a.name
}

function People({
  project,
  candidates,
  selected,
  choose,
}: {
  project: Project
  candidates: string[]
  selected: string
  choose: (id: string) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project])
  const rows = useMemo(
    () => characterOptions(project.characters, candidates, query),
    [project, candidates, query],
  )
  const person = project.characters.find((c) => c.id === selected)
  return (
    <div className="ps-people">
      <TextField fullWidth aria-label={t("psSearch")} value={query} onChange={search}>
        <Input placeholder={t("psSearch")} maxLength={240} />
      </TextField>
      {person && (
        <p>
          <Check size={14} />
          {person.name} · {person.id}
        </p>
      )}
      <div className="ps-person-list">
        <Windowed
          key={query}
          items={rows}
          label={t("characters")}
          size={12}
          initialIndex={rows.findIndex((c) => c.id === selected)}
        >
          {(c) => (
            <Button
              key={c.id}
              size="sm"
              variant="ghost"
              className="ps-person"
              aria-pressed={selected === c.id}
              onPress={() => choose(c.id)}
            >
              <Portrait character={c} assets={assets} />
              <span>
                <strong dir="auto">{c.name}</strong>
                {c.profile?.aliases && <small dir="auto">{c.profile.aliases}</small>}
                <small>{c.id}</small>
              </span>
              {selected === c.id && <Check size={15} />}
            </Button>
          )}
        </Windowed>
        {!rows.length && <p>{t("noResults")}</p>}
      </div>
    </div>
  )
}

export type PendingEdit = { speaker: Assignment & { cue: number } } | { correction: Correction }

// An open correction is separate from the last successful preview. Only
// include the local fields while their dialog still owns the change.
function usePending(ref: RefObject<PendingEdit | undefined>, edit?: PendingEdit) {
  useLayoutEffect(() => {
    ref.current = edit
    return () => {
      if (ref.current === edit) ref.current = undefined
    }
  }, [ref, edit])
}

export function MatchSpeaker({
  speaker,
  project,
  pending,
  save,
  close,
}: {
  pending: RefObject<PendingEdit | undefined>
  speaker: Speaker
  project: Project
  save: (assignment: Assignment) => Promise<void>
  close: () => void
}) {
  const t = useT(),
    { selected } = speaker
  const initialMode = selected?.mode ?? (project.characters.length ? "existing" : "new")
  const initialTarget = selected?.mode === "existing" ? selected.characterId : ""
  const initialName = selected?.mode === "new" ? selected.name : speaker.name
  const [mode, set] = useState<Assignment["mode"]>(initialMode)
  const [target, choose] = useState(initialTarget)
  const [name, rename] = useState(initialName)
  const assignment: Assignment = mode === "existing" ? { mode, characterId: target }
    : mode === "new" ? { mode, name } : { mode }
  const changed = mode !== initialMode || (mode === "existing" && target !== initialTarget) ||
    (mode === "new" && name !== initialName)
  usePending(pending, changed ? { speaker: { ...assignment, cue: speaker.cue } } : undefined)
  const invalid = mode === "existing" ? !target : mode === "new" && !validTitle(name)
  const options: Record<string, string> = {}
  if (project.characters.length) options.existing = t("psExisting")
  options.new = t("psNewCharacter")
  options.none = t("psNone")
  return (
    <Popup
      title={t("psCast")}
      close={close}
      button={t("save")}
      disabled={invalid}
      wide
      submit={() => save(assignment.mode === "new" ? { ...assignment, name: name.trim() } : assignment)}
    >
      <p className="ps-lead" dir="auto">
        <strong>{speaker.name}</strong> · {t("psParagraphs")} · {speaker.count}
      </p>
      <Picker
        label={t("psMapping")}
        value={mode}
        options={options}
        change={(s) => set(s as Assignment["mode"])}
      />
      {mode === "existing" && (
        <People project={project} candidates={speaker.candidates} selected={target} choose={choose} />
      )}
      {mode === "new" && (
        <TextField autoFocus fullWidth isRequired value={name} onChange={rename}>
          <Label>{t("name")}</Label>
          <Input dir="auto" />
        </TextField>
      )}
    </Popup>
  )
}

export function MatchList({
  speakers,
  cast,
  busy,
  match,
}: {
  speakers: Speaker[]
  cast: Map<string, Character>
  busy: boolean
  match: (cue: Speaker) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [only, filter] = useState(false)
  const key = fold(query)
  const unresolved = speakers.filter((c) => !c.selected)
  const rows = (only ? unresolved : speakers).filter(
    (c) => !key || fold([c.name, castName(c, cast)].join(" ")).includes(key),
  )
  return (
    <section className="ps-speakers">
      <header>
        <h3>
          <Users />
          {t("psCast")}
          <span>{speakers.length}</span>
        </h3>
        {speakers.length > 6 && (
          <TextField fullWidth aria-label={t("psCues")} value={query} onChange={search}>
            <Input placeholder={t("psCues")} maxLength={240} />
          </TextField>
        )}
        {(only || unresolved.length > 0) && (
          <SelectionMark
            label={t("psOnlyIssues") + " · " + unresolved.length}
            checked={only}
            caption
            set={filter}
          />
        )}
      </header>
      <div className="ps-speaker-list">
        {!rows.length && <p>{t(!speakers.length ? "psNoCast" : "noResults")}</p>}
        <Windowed key={query + only} items={rows} label={t("psCast")} size={18}>
          {(c) => {
            const assigned = castName(c, cast)
            const person = c.selected?.mode === "existing" ? cast.get(c.selected.characterId) : undefined
            return (
              <Button
                key={c.cue}
                size="sm"
                variant="ghost"
                isDisabled={busy}
                className="ps-binder"
                onPress={() => match(c)}
              >
                <span>
                  <small dir="auto">{c.name}</small>
                  <strong data-unresolved={!c.selected}>
                    {!c.selected ? (
                      <TriangleAlert />
                    ) : person ? (
                      <i style={{ background: person.color }} />
                    ) : c.selected.mode === "new" ? (
                      <UserRoundPlus />
                    ) : (
                      <ArrowRight />
                    )}
                    <span dir="auto">{assigned ?? t(c.selected ? "psNone" : "psMatch")}</span>
                  </strong>
                  <small>
                    {t("psParagraphs")} · {c.count}
                    {person
                      ? " · " + person.id
                      : c.selected?.mode === "new"
                        ? " · " + t("psNewCharacter")
                        : ""}
                  </small>
                </span>
                <ChevronRight />
              </Button>
            )
          }}
        </Windowed>
      </div>
    </section>
  )
}

export type EditTarget = {
  scene: number
  block: number
  line: Paragraph
  original: Paragraph
  changed: boolean
}
export function CorrectParagraph({
  target,
  project,
  speakers,
  pending,
  save,
  close,
}: {
  pending: RefObject<PendingEdit | undefined>
  target: EditTarget
  project: Project
  speakers: Speaker[]
  save: (edit?: Correction) => Promise<void>
  close: () => void
}) {
  const t = useT(),
    { line, scene, block } = target
  const [restoring, restore] = useState(false)
  const [error, warn] = useState<unknown>()
  async function revert() {
    restore(true)
    try {
      await save()
    } catch (e) {
      warn(e)
      restore(false)
    }
  }
  const [kind, set] = useState<Kind>(line.kind)
  const [text, write] = useState(line.text)
  const [person, choose] = useState(line.characterId ?? "")
  const [mode, select] = useState(line.cue != null ? "cue" : line.characterId ? "person" : "none")
  const speaker = speakers.find((c) => c.cue === line.cue)
  const cue = kind === "dialogue" || kind === "parenthetical"
  const map: Record<string, string> = {}
  if (speaker) map.cue = speaker.name
  if (project.characters.length && kind === "dialogue") map.person = t("psChoose")
  map.none = t("psNone")
  const assign = Object.hasOwn(map, mode) ? mode : "none"
  const invalid = byteLength(text) > 65536 || (cue && assign === "person" && !person)
  const correction: Correction = { scene, block, kind, text }
  if (cue && assign === "cue" && speaker) correction.cue = speaker.cue
  else if (cue && assign === "person") correction.characterId = person
  const changed = text !== line.text || kind !== line.kind ||
    correction.cue !== (line.cue ?? undefined) || correction.characterId !== (line.characterId ?? undefined)
  usePending(pending, changed ? { correction } : undefined)
  return (
    <Popup
      title={t("psCorrect") + " · " + number(block)}
      close={restoring ? undefined : close}
      wide
      button={t("save")}
      submit={() => save(correction)}
      disabled={invalid || restoring}
    >
      <Picker
        label={t("block")}
        value={kind}
        options={{
          action: t("action"),
          dialogue: t("dialogue"),
          parenthetical: t("parenthetical"),
          transition: t("transition"),
        }}
        change={(id) => set(id as Kind)}
      />
      <TextField fullWidth value={text} onChange={write}>
        <Label>{t("text")}</Label>
        <TextArea autoFocus rows={4} dir="auto" className="ps-correction" />
      </TextField>
      {!!target.original.emphasis?.length && text && (
        <p className="ps-anchor" dir="auto" aria-label={t("psPreview")}>
          <Emphasized text={text} emphasis={correctionEmphasis(target.original, text)} />
        </p>
      )}
      {byteLength(text) > 65536 && <p role="alert">{t("psLimit")}</p>}
      {cue && <Picker label={t("speaker")} value={assign} options={map} change={select} />}
      {cue && assign === "person" && (
        <People project={project} candidates={[]} selected={person} choose={choose} />
      )}
      {target.changed && (
        <Button size="sm" variant="tertiary" isDisabled={restoring} onPress={() => void revert()}>
          <Undo2 />
          {t("psRevert")}
        </Button>
      )}
      {!!error && <p role="alert">{failure(t, error)}</p>}
    </Popup>
  )
}
