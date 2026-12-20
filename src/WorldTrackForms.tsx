import { useMemo, useState } from "react"
import { Button, Label, NumberField } from "@heroui/react"
import { ArrowRight, Check, Plus, Trash2 } from "lucide-react"
import { useT } from "./i18n"
import { KnowledgeForm } from "./FactEditor"
import { Lookup } from "./KnowledgeEditor"
import { ScriptParagraphs } from "./ScriptParagraphs"
import { withParagraph, type Paragraph } from "./scriptContinuityModel"
import { AssetMedia } from "./Assets"
import { Field, Picker, Icon } from "./ui"
import { sceneLabel, uid, type Project, type WorldTrack, type TrackEvent, type TrackState } from "./model"
import {
  stateLimit,
  trackStateCount,
  trackStateLimit,
  trackStateUses,
  trackEventPosition,
  setTrackEvent,
  removeTrackEvent,
  setTrack,
  removeTrack,
  trackProblem,
} from "./worldTrackModel"
import { worldKindKeys } from "./worldModel"
import { summary, type TrackIndex } from "./worldReading"
import "./worldContinuity.css"

export type Form =
  | { kind: "track"; track?: WorldTrack; entryId?: string }
  | { kind: "event"; track: WorldTrack; event?: TrackEvent; blockId?: string }
export type FormProps = {
  project: Project
  index: TrackIndex
  close: () => void
  commit: (project: Project, track?: WorldTrack, event?: TrackEvent) => void
}

export function TrackForm({ form, ...props }: FormProps & { form: Form }) {
  return form.kind === "track" ? (
    <TrackEditor {...props} {...form} />
  ) : (
    <EventEditor {...props} track={form.track} value={form.event} blockId={form.blockId} />
  )
}

function TrackEditor({
  project,
  index,
  track,
  entryId,
  close,
  commit,
}: FormProps & { track?: WorldTrack; entryId?: string }) {
  const t = useT()
  const [draft, set] = useState<WorldTrack>(() => {
    if (track) return track
    const initial = uid()
    return {
      id: uid(),
      title: "",
      entryId: entryId ?? project.world?.entries[0]?.id ?? "",
      initial,
      notes: "",
      states: [{ id: initial, label: t("wctUnknown") }],
      events: [],
    }
  })
  const [original] = useState(draft)
  const [current, focus] = useState(draft.initial)
  const active = draft.states.find((s) => s.id === current) ?? draft.states[0]
  const issue = trackProblem(project, draft)
  const all = trackStateCount(project) - (track?.states.length ?? 0)
  const options = useMemo(() => {
    const entries: { id: string; label: string; detail: string }[] = []
    const links: { id: string; label: string; detail: string }[] = []
    for (const x of index.targets.values()) {
      if (x.kind === "entry") entries.push({ id: x.target, label: x.name, detail: x.detail })
      if (
        (x.kind === "entry" && x.target !== draft.entryId) ||
        x.kind === "character" ||
        x.kind === "location"
      )
        links.push({
          id: x.kind + ":" + x.target,
          label: x.name,
          detail: t(worldKindKeys[x.kind]) + " · " + x.detail + " · " + x.target,
        })
    }
    const images = [...index.assets.values()]
      .filter((a) => a.mime.startsWith("image/"))
      .map((a) => ({ id: a.id, label: a.name, detail: a.description }))
    return { entries, links, images }
  }, [index, draft.entryId])
  function state(patch: Partial<TrackState>) {
    set({ ...draft, states: draft.states.map((s) => (s.id === active.id ? { ...s, ...patch } : s)) })
  }
  function preset(holder: boolean) {
    const labels = holder ? [t("wctUnknown")] : [t("wtIntact"), t("wtDamaged"), t("wtDestroyed")]
    const states = labels.map((label) => ({ id: uid(), label }))
    set({ ...draft, title: t(holder ? "wctHolder" : "wtCondition"), states, initial: states[0].id })
    focus(states[0].id)
  }
  const link = active.link ? active.link.kind + ":" + active.link.target : ":"
  const image = active.assetId && index.assets.get(active.assetId)
  const used = trackStateUses(draft, active.id)
  const blank = draft.states.some((s) => !s.label.trim())
  return (
    <KnowledgeForm
      title={t(track ? "wctEdit" : "wctNew")}
      subtitle={track?.title}
      warning={t("wctDelete")}
      discard={
        draft !== original && JSON.stringify(draft) !== JSON.stringify(original) ? t("lfDiscard") : undefined
      }
      remove={track ? () => commit(removeTrack(project, track.id)) : undefined}
      close={close}
      disabled={!!issue}
      save={() => {
        if (!issue) commit(setTrack(project, draft), draft)
      }}
    >
      <div className="wct-config">
        {track ? (
          <strong>{index.targets.get("entry:" + track.entryId)?.name}</strong>
        ) : (
          <Lookup
            label={t("worldEntry")}
            rows={options.entries}
            selected={draft.entryId}
            choose={(entryId) =>
              set({
                ...draft,
                entryId,
                states: draft.states.map((s) =>
                  s.link?.kind === "entry" && s.link.target === entryId ? { ...s, link: undefined } : s,
                ),
              })
            }
          />
        )}
        {!track &&
          !draft.title &&
          !draft.states.some((s) => s.assetId || s.link) &&
          draft.states.length === 1 &&
          draft.states[0].label === t("wctUnknown") && (
            <div className="ke-bar">
              <small>{t("wtPreset")}</small>
              <Button size="sm" variant="tertiary" onPress={() => preset(true)}>
                {t("wctHolder")}
              </Button>
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={all + 3 > trackStateLimit}
                onPress={() => preset(false)}
              >
                {t("wtCondition")}
              </Button>
            </div>
          )}
        <Field
          label={t("wctTrack")}
          value={draft.title}
          required
          change={(title) => set({ ...draft, title })}
        />
        <Picker
          label={t("wctInitial")}
          value={draft.initial}
          change={(initial) => set({ ...draft, initial })}
          options={Object.fromEntries(
            draft.states.map((s, i) => [s.id, s.label || t("wctState") + " " + (i + 1)]),
          )}
        />
        <Field label={t("notes")} multi value={draft.notes} change={(notes) => set({ ...draft, notes })} />
        <p>{t("wctGuide")}</p>
        {issue && !(issue === "wctInvalidTitle" && !draft.title) && <small role="alert">{t(issue)}</small>}
      </div>
      <div className="ke-place wct-config">
        <div className="ke-bar">
          <strong>
            {t("wctStates")} · {draft.states.length}/{stateLimit}
          </strong>
          <Button
            variant="tertiary"
            size="sm"
            isDisabled={
              blank || draft.states.length >= stateLimit || all + draft.states.length >= trackStateLimit
            }
            onPress={() => {
              const id = uid()
              set({ ...draft, states: [...draft.states, { id, label: "" }] })
              focus(id)
            }}
          >
            <Plus />
            {t("wctNewState")}
          </Button>
        </div>
        <div className="wct-state-options">
          {draft.states.map((s, i) => (
            <Button
              key={s.id}
              size="sm"
              variant="ghost"
              aria-pressed={s.id === active.id}
              onPress={() => focus(s.id)}
            >
              {s.id === draft.initial && <Check />}
              {s.label || t("wctState") + " " + (i + 1)}
            </Button>
          ))}
        </div>
        <div className="wct-name">
          <Field required label={t("wctState")} value={active.label} change={(label) => state({ label })} />
          <Icon
            label={t("accessRemove") + " · " + active.label}
            disabled={!!used}
            run={() => {
              set({ ...draft, states: draft.states.filter((s) => s.id !== active.id) })
              focus(draft.initial)
            }}
          >
            <Trash2 />
          </Icon>
        </div>
        {used > Number(draft.initial === active.id) && <small>{t("wctUsed")}</small>}
        <Lookup
          key={active.id}
          label={t("wlibLinkTo")}
          rows={[{ id: ":", label: t("none") }, ...options.links]}
          selected={link}
          choose={(id) => {
            const o = index.targets.get(id)
            if (!o || !(o.kind === "entry" || o.kind === "location" || o.kind === "character"))
              state({ link: undefined })
            else
              state({
                link: { kind: o.kind, target: o.target },
                label:
                  !active.label || active.label === index.targets.get(link)?.name ? o.name : active.label,
              })
          }}
        />
        {options.images.length > 0 && (
          <Lookup
            key={"asset:" + active.id}
            label={t("image")}
            selected={active.assetId ?? ":"}
            rows={[{ id: ":", label: t("none") }, ...options.images]}
            choose={(id) => state({ assetId: id === ":" ? undefined : id })}
          />
        )}
        {image && <AssetMedia className="wct-photo" asset={image} />}
      </div>
    </KnowledgeForm>
  )
}

function EventEditor({
  project,
  track,
  value,
  blockId,
  close,
  commit,
}: FormProps & { track: WorldTrack; value?: TrackEvent; blockId?: string }) {
  const t = useT()
  const [event, set] = useState<TrackEvent>(() => value ?? { id: uid(), blockId, note: "" })
  const choices = useMemo(() => Object.fromEntries(track.states.map((s) => [s.id, s.label])), [track])
  const [position, order] = useState<number | undefined>(() =>
    value ? trackEventPosition(track, value) : undefined,
  )
  const scenes = useMemo(
    () =>
      project.scenes.map((s, i) => ({
        id: s.id,
        label: sceneLabel(s, i) + " · " + s.title,
        detail: s.heading,
      })),
    [project],
  )
  const [original] = useState({ event, position })
  const [place, scene] = useState(
    () => project.scenes.find((s) => s.blocks.some((b) => b.id === event.blockId))?.id ?? "",
  )
  const [picked, pick] = useState<Paragraph>()
  const placed = useMemo(() => withParagraph(project, picked), [project, picked])
  const active = placed.scenes.find((s) => s.id === place)
  const people = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const lines = useMemo(
    () =>
      active?.blocks.map((b, i) => ({
        id: b.id,
        label: i + 1 + " · " + (people.get(b.speaker) || t(b.kind)) + " · " + b.text.slice(0, 148),
        detail: b.id,
      })) ?? [],
    [active, people],
  )
  const line = active?.blocks.find((b) => b.id === event.blockId)
  const peers = event.blockId
    ? track.events.filter((e) => e.id !== event.id && e.blockId === event.blockId)
    : []
  const slot = Math.min(peers.length, position ?? peers.length)
  const next = setTrackEvent(track, event, slot)
  const problem = trackProblem(placed, next)
  const disabled = !!problem || (!!place && !event.blockId)
  const save = (tr: WorldTrack, e?: TrackEvent) => commit(setTrack(placed, tr), tr, e)
  return (
    <KnowledgeForm
      title={t(value ? "keEditEvent" : "keNewEvent")}
      subtitle={track.title}
      warning={t("keRemoveEvent")}
      discard={
        position !== original.position || JSON.stringify(event) !== JSON.stringify(original.event)
          ? t("eventDrop")
          : undefined
      }
      remove={value ? () => save(removeTrackEvent(track, value.id)) : undefined}
      disabled={disabled}
      save={() => {
        if (!disabled) save(next, event)
      }}
      close={close}
    >
      <div className="wct-config">
        <Lookup
          label={t("scene")}
          rows={[{ id: ":", label: t("keUnplaced") }, ...scenes]}
          selected={place || ":"}
          choose={(id) => {
            if (id === place) return
            scene(id === ":" ? "" : id)
            pick(undefined)
            order(undefined)
            set({ ...event, blockId: undefined })
          }}
        />
        {active && project.paged ? (
          <ScriptParagraphs
            key={place}
            project={project}
            scene={place}
            selected={event.blockId}
            choose={(row) => {
              pick(row)
              order(value?.blockId === row.block.id ? trackEventPosition(track, value) : undefined)
              set({ ...event, blockId: row.block.id })
            }}
          />
        ) : active && (
          <Lookup
            label={t("kePlace")}
            selected={event.blockId ?? ""}
            rows={lines}
            placeholder={t("keSearch")}
            choose={(blockId) => {
              order(value?.blockId === blockId ? trackEventPosition(track, value) : undefined)
              set({ ...event, blockId })
            }}
          />
        )}
        {line && (
          <div className="ke-preview">
            <strong>{people.get(line.speaker) ?? t(line.kind)}</strong>
            <p dir="auto">{line.text}</p>
          </div>
        )}
        {active?.omitted && <small>{t("knOmit")}</small>}
        {!place && <p>{t("keNoAnchor")}</p>}
        {peers.length > 0 && (
          <div className="ke-sequence">
            <NumberField
              value={slot + 1}
              minValue={1}
              maxValue={peers.length + 1}
              onChange={(n) => order(Number.isFinite(n) ? Math.max(0, Math.floor(n) - 1) : undefined)}
            >
              <Label>{t("kePosition")}</Label>
              <NumberField.Group>
                <NumberField.DecrementButton />
                <NumberField.Input />
                <NumberField.IncrementButton />
              </NumberField.Group>
            </NumberField>
            <p>{t("knSame")}</p>
            <div className="ke-sequence-list">
              {slot > 0 && (
                <span>
                  {slot} · {summary(track, peers[slot - 1], t)}
                </span>
              )}
              <strong>
                {slot + 1} · {summary(track, event, t)}
              </strong>
              {slot < peers.length && (
                <span>
                  {slot + 2} · {summary(track, peers[slot], t)}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="ke-place wct-config">
        <Picker
          label={t("wctExpected")}
          value={event.expected ?? ":"}
          options={{ ":": t("wctAny"), ...choices }}
          change={(id) => set({ ...event, expected: id === ":" ? undefined : id })}
        />
        <div className="ke-bar">
          <ArrowRight />
          <small>{t("wctRule")}</small>
        </div>
        <Picker
          label={t("wctNext")}
          value={event.next ?? ":"}
          options={{ ":": t("knNoChange"), ...choices }}
          change={(id) => set({ ...event, next: id === ":" ? undefined : id })}
        />
        <Field multi label={t("notes")} value={event.note} change={(note) => set({ ...event, note })} />
        {problem && <p role={problem === "wctInvalidEvent" ? "status" : "alert"}>{t(problem)}</p>}
      </div>
    </KnowledgeForm>
  )
}
