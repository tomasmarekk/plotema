import { useMemo, useRef, useState } from "react"
import { Button, ComboBox, Input, Label, ListBox, NumberField, TextField } from "@heroui/react"
import { Check, ChevronDown, ChevronUp, Link2Off, MapPin, Search, X } from "lucide-react"
import { KnowledgeForm } from "./FactEditor"
import { useT } from "./i18n"
import {
  eventPosition,
  factPeople,
  factPeopleLimit,
  knowledgeEventCount,
  knowledgeEventLimit,
  knowledgeKinds,
  knowledgeLabels,
  knowledgePair,
  setKnowledgeEvent,
} from "./knowledgeModel"
import { number, sceneLabel, uid, type Block, type Fact, type KnowledgeEvent, type Project } from "./model"
import { fold } from "./navigation"
import { LookupInput, Icon, Picker } from "./ui"
import { Windowed } from "./Windowed"
import { ScriptParagraphs } from "./ScriptParagraphs"
import { lineIndex, type Paragraph } from "./scriptContinuityModel"

const hints = {
  learn: "keLearnHint",
  forget: "keForgetHint",
  tell: "keTellHint",
  knows: "keKnowsHint",
  unaware: "keUnawareHint",
} as const
type Option = { id: string; label: string; detail?: string }
type Anchor = { block: Block; scene: Option; index: number }

export function Lookup({
  label,
  rows,
  selected,
  choose,
  placeholder,
  onOpen,
  popoverClassName,
}: {
  label: string
  rows: Option[]
  selected: string
  choose: (value: string) => void
  placeholder?: string
  onOpen?: () => void
  popoverClassName?: string
}) {
  const t = useT()
  const [query, search] = useState("")
  const [size, show] = useState(40)
  const items = useMemo(() => {
    const term = fold(query)
    const found = []
    for (const row of rows) {
      if (!term || fold([row.label, row.detail, row.id].join(" ")).includes(term)) found.push(row)
      if (found.length === size) break
    }
    if (!term) {
      const current = rows.find((row) => row.id === selected)
      if (current && !found.includes(current)) found.unshift(current)
    }
    return found
  }, [rows, selected, query, size])
  return (
    <ComboBox
      fullWidth
      items={items}
      value={selected || null}
      defaultInputValue={selected ? items.find((item) => item.id === selected)?.label : undefined}
      allowsEmptyCollection
      isDisabled={!rows.length}
      onChange={(v) => {
        if (v !== null) choose(String(v))
      }}
      onOpenChange={(open) => {
        if (open) onOpen?.()
        else {
          search("")
          show(40)
        }
      }}
    >
      <Label>{label}</Label>
      <ComboBox.InputGroup>
        <LookupInput
          placeholder={placeholder}
          autoComplete="off"
          onInput={(e) => {
            search(e.currentTarget.value)
            show(40)
          }}
        />
        <ComboBox.Trigger>
          <ChevronDown size={15} />
        </ComboBox.Trigger>
      </ComboBox.InputGroup>
      <ComboBox.Popover
        className={popoverClassName ? "ke-popup " + popoverClassName : "ke-popup"}
        onScrollCapture={(e) => {
          const el = e.target as HTMLElement
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 60)
            show((n) => Math.min(rows.length, n + 40))
        }}
      >
        <ListBox<Option> renderEmptyState={() => t("noResults")}>
          {(row) => (
            <ListBox.Item id={row.id} textValue={row.label}>
              <span className="ke-item">
                <span dir="auto">{row.label}</span>
                {row.detail && <small dir="auto">{row.detail}</small>}
              </span>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  )
}

function positions(project: Project) {
  const byId = new Map<string, Anchor>()
  const byScene = new Map<string, Anchor[]>()
  const all: Anchor[] = []
  const scenes = project.scenes.map((scene, i) => {
    const row = { id: scene.id, label: sceneLabel(scene, i) + " · " + scene.title, detail: scene.heading }
    const lines = scene.blocks.map((block, index) => {
      const anchor = { block, scene: row, index: lineIndex(block, index) }
      byId.set(block.id, anchor)
      all.push(anchor)
      return anchor
    })
    byScene.set(scene.id, lines)
    return row
  })
  return { byId, byScene, scenes, all }
}

function castOptions(project: Project) {
  const names = new Set<string>()
  const repeated = new Set<string>()
  for (const person of project.characters) {
    if (names.has(person.name)) repeated.add(person.name)
    names.add(person.name)
  }
  const cast: Option[] = project.characters.map((p) => ({
    id: p.id,
    label: repeated.has(p.name) ? p.name + " · " + p.id : p.name,
    detail: p.profile?.aliases || p.id,
  }))
  return { cast, byId: new Map(cast.map((p) => [p.id, p.label])) }
}

export function KnowledgeEditor({
  project,
  fact,
  value,
  blockId,
  person,
  suggestion,
  save,
  remove,
  close,
}: {
  project: Project
  fact: Fact
  value?: KnowledgeEvent
  blockId?: string
  person?: string
  suggestion?: Pick<KnowledgeEvent, "kind" | "characterId" | "recipientId">
  save: (next: Fact, event: KnowledgeEvent, paragraph?: Paragraph) => void
  remove: () => void
  close: () => void
}) {
  const t = useT()
  const index = useMemo(() => positions(project), [project])
  const { cast, byId } = useMemo(() => castOptions(project), [project])
  const [id] = useState(() => value?.id ?? uid())
  const [anchorId, anchor] = useState((value ? value.blockId : blockId) ?? "")
  const [picked, pick] = useState<Anchor>()
  const current = picked?.block.id === anchorId ? picked : index.byId.get(anchorId)
  const pair = knowledgePair(current?.block, person)
  const [actor, setActor] = useState(value?.characterId ?? suggestion?.characterId ?? pair.sender)
  const [recipient, setRecipient] = useState(value?.recipientId ?? suggestion?.recipientId ?? pair.recipient)
  const [kind, type] = useState<KnowledgeEvent["kind"]>(value?.kind ?? suggestion?.kind ?? "learn")
  const [scene, scope] = useState(current?.scene.id ?? "")
  const [query, search] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)
  const [slot, place] = useState<number | undefined>(() => (value ? eventPosition(fact, value) : undefined))
  const tell = kind === "tell"
  const targets = useMemo(() => cast.filter((p) => p.id !== actor), [cast, actor])
  const placements = useMemo(
    () => (current ? fact.events.filter((e) => e.blockId === current.block.id && e.id !== id) : []),
    [fact, current, id],
  )
  const position = slot ?? placements.length + 1
  const existing = useMemo(() => factPeople(fact, id), [fact, id])
  const participants = new Set(existing)
  if (actor) participants.add(actor)
  if (tell && recipient) participants.add(recipient)
  const excess = participants.size > factPeopleLimit
  const limit = useMemo(() => !value && knowledgeEventCount(project) >= knowledgeEventLimit, [project, value])
  const valid =
    !excess &&
    !limit &&
    byId.has(actor) &&
    (!tell || (recipient !== actor && byId.has(recipient))) &&
    (!anchorId || !!current) &&
    Number.isInteger(position) &&
    position > 0 &&
    position <= placements.length + 1
  const all = t("qaAllScenes")
  const scenes = useMemo(() => [{ id: "+", label: all }, ...index.scenes], [index, all])
  const matches = useMemo(() => {
    const rows = index.byScene.get(scene) ?? index.all
    const term = fold(query)
    if (!term) return rows
    const speakers = new Set([...byId].filter(([, label]) => fold(label).includes(term)).map(([id]) => id))
    return rows.filter(
      ({ block, index }) =>
        speakers.has(block.speaker) ||
        fold(block.text).includes(term) ||
        fold(block.id).includes(term) ||
        number(index) === term,
    )
  }, [query, index, byId, scene])
  function choose(row?: Anchor) {
    const next = row?.block.id ?? ""
    if (next === anchorId) return
    pick(row)
    anchor(next)
    place(value && next === value.blockId ? eventPosition(fact, value) : undefined)
    if (row && !value) {
      const pair = knowledgePair(row.block, actor)
      if (!actor) setActor(pair.sender)
      if (!recipient) setRecipient(pair.recipient)
    }
  }
  function summary(event: KnowledgeEvent) {
    return [
      byId.get(event.characterId),
      t(knowledgeLabels[event.kind]),
      event.recipientId && byId.get(event.recipientId),
    ]
      .filter(Boolean)
      .join(" · ")
  }
  function line(row: Anchor) {
    return [row.scene.label, number(row.index), byId.get(row.block.speaker) || t(row.block.kind)].join(" · ")
  }
  const event: KnowledgeEvent = {
    id,
    kind,
    characterId: actor,
    ...(anchorId && { blockId: anchorId }),
    ...(tell && { recipientId: recipient }),
  }
  return (
    <KnowledgeForm
      title={t(value ? "keEditEvent" : "keNewEvent")}
      subtitle={fact.title}
      warning={t("keRemoveEvent")}
      remove={value && remove}
      close={close}
      disabled={!valid}
      save={() => save(setKnowledgeEvent(fact, event, position), event,
        project.paged && current ? {
          scene: current.scene.id, block: { ...current.block, lineIndex: current.index },
        } : undefined,
      )}
    >
      <div className="ke-event">
        <Picker
          label={t("type")}
          options={Object.fromEntries(knowledgeKinds.map((k) => [k, t(knowledgeLabels[k])]))}
          value={kind}
          change={(k) => type(k as KnowledgeEvent["kind"])}
        />
        <p>{t(hints[kind])}</p>
        <Lookup
          label={t("character")}
          placeholder={t("keWho")}
          rows={cast}
          selected={actor}
          choose={(v) => {
            setActor(v)
            if (v === recipient) setRecipient("")
          }}
        />
        {tell && (
          <Lookup
            label={t("keRecipient")}
            placeholder={t("keWho")}
            rows={targets}
            selected={recipient}
            choose={setRecipient}
          />
        )}
        {(!cast.length || (tell && !targets.length)) && (
          <p role="status">{t(cast.length ? "noResults" : "noCast")}</p>
        )}
        {limit && <p role="alert">{t("worldLimit")}</p>}
        {excess && <p role="alert">{t("kePeopleLimit")}</p>}
        <div className="ke-preview">
          {current ? (
            <>
              <strong title={line(current)}>
                <MapPin />
                <span dir="auto">{line(current)}</span>
              </strong>
              <p dir="auto">{current.block.text.trim() || t("emptyBlock")}</p>
            </>
          ) : (
            <p>{t("keNoAnchor")}</p>
          )}
          <Button
            size="sm"
            variant="secondary"
            className="ke-jump"
            onPress={() => {
              inputRef.current?.focus({ preventScroll: true })
              inputRef.current?.closest(".ke-place")?.scrollIntoView({ block: "start" })
            }}
          >
            <MapPin />
            {t("kePlace")}
          </Button>
        </div>
        {placements.length > 0 && (
          <div className="ke-sequence">
            <NumberField
              fullWidth
              value={position}
              minValue={1}
              maxValue={placements.length + 1}
              onChange={(n) => place(Number.isNaN(n) ? undefined : n)}
            >
              <Label>
                {t("kePosition")}
                <span aria-hidden> · {placements.length + 1}</span>
              </Label>
              <NumberField.Group>
                <NumberField.DecrementButton />
                <NumberField.Input />
                <NumberField.IncrementButton />
              </NumberField.Group>
            </NumberField>
            <p>{t("keSequence")}</p>
            <div className="ke-sequence-list">
              {position > 1 && (
                <span>
                  <ChevronUp />
                  <span title={summary(placements[position - 2])}>{summary(placements[position - 2])}</span>
                </span>
              )}
              <strong title={summary(event)}>
                {position} · {summary(event)}
              </strong>
              {position <= placements.length && (
                <span>
                  <ChevronDown />
                  <span title={summary(placements[position - 1])}>{summary(placements[position - 1])}</span>
                </span>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="ke-place">
        <div className="ke-bar">
          <strong>
            <MapPin />
            {t("kePlace")}
          </strong>
          <Button
            size="sm"
            variant={!current ? "secondary" : "ghost"}
            aria-pressed={!current}
            onPress={() => choose()}
          >
            <Link2Off />
            {t("keUnplaced")}
          </Button>
        </div>
        <Lookup
          label={t("scene")}
          rows={scenes}
          selected={scene || "+"}
          choose={(v) => {
            scope(v === "+" ? "" : v)
            search("")
          }}
        />
        {project.paged ? (
          <ScriptParagraphs
            key={scene}
            scene={scene}
            project={project}
            selected={anchorId}
            choose={(row) => {
              const source = index.scenes.find((s) => s.id === row.scene)
              if (source) choose({ scene: source, block: row.block, index: row.block.lineIndex })
            }}
          />
        ) : (
          <>
            <TextField fullWidth aria-label={t("keSearch")} value={query} onChange={search} className="ke-search">
              <Search aria-hidden />
              <Input ref={inputRef} placeholder={t("keSearch")} />
              {query && (
                <Icon
                  label={t("clear")}
                  run={() => {
                    search("")
                    inputRef.current?.focus()
                  }}
                >
                  <X />
                </Icon>
              )}
            </TextField>
            <div className="ke-list" role="group" aria-label={t("psParagraphs")} key={scene + ":" + query}>
              {!matches.length && <p>{t(query ? "noResults" : "emptyScene")}</p>}
              <Windowed
                items={matches}
                size={16}
                label={t("psParagraphs")}
                initialIndex={current ? matches.indexOf(current) : 0}
              >
                {(row) => (
                  <Button
                    key={row.block.id}
                    variant="ghost"
                    className="ke-line"
                    aria-pressed={row === current}
                    onPress={() => choose(row)}
                  >
                    <span>
                      <small title={line(row)} dir="auto">
                        {line(row)}
                      </small>
                      <span dir="auto">{row.block.text.trim().slice(0, 512) || t("emptyBlock")}</span>
                    </span>
                    {row === current && <Check />}
                  </Button>
                )}
              </Windowed>
            </div>
          </>
        )}
      </div>
    </KnowledgeForm>
  )
}
