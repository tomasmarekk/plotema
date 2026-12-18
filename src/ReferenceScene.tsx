import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Emphasized } from "./Emphasized"
import { dualLayout } from "./dualDialogue"
import { Button, Disclosure } from "@heroui/react"
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  FileText,
  GitFork,
  History,
  Languages,
  MapPin,
  Mic,
  MicVocal,
  NotebookPen,
} from "lucide-react"
import { useT } from "./i18n"
import { number, type Character, type Emphasis, type LineMeta, type Project, type Scene } from "./model"
import type { Target } from "./navigation"
import { editReference, referenceSceneNames, type LineEdit, type ReferenceLabel, type Wording } from "./referenceSceneModel"
import { useReferenceLines, type ParagraphTools } from "./ReferenceLines"
import { Menu, StatusIcon, WritingArea } from "./ui"
import { useAlternateLinks, type AlternateLinks } from "./AlternateLinks"
import { Windowed } from "./Windowed"
import { choiceReviews } from "./sceneDraft"
import "./reference-scene.css"

type Props = {
  scene: Scene
  original?: Scene
  focus: Target
  labels: ReferenceLabel[]
  project?: Project
  cast?: ReadonlyMap<string, Character>
  speakerSource?: import("./useSpeakerSearch").SpeakerSource
  restructure?: (edit: LineEdit) => void
  editDraft?: (field: Wording, text: string) => void
  change?: (next: Project, key?: string) => void
  alternateLinks?: AlternateLinks
  lineHistory?: (id: string) => void
  readOnly: boolean
  open: (target: Target) => void
}

const blockLimit = 32
const choiceLimit = 16

function LineTools({
  id,
  alternates,
  label,
  text,
  history,
  jump,
  tools,
}: {
  tools?: ParagraphTools
  id: string
  alternates: ReturnType<typeof useAlternateLinks>
  label: string
  text: string
  history?: () => void
  jump?: () => void
}) {
  const t = useT()
  const [notice, notify] = useState<"refCopied" | "refCopyFailed">()
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => notify(undefined), notice === "refCopied" ? 1600 : 4500)
    return () => clearTimeout(timer)
  }, [notice])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      notify("refCopied")
    } catch {
      notify("refCopyFailed")
    }
  }
  return (
    <>
      <Menu
        label={t("refLineTools") + " · " + label}
        style="tool rsheet-tools"
        popoverClassName="rsheet-actions"
        items={[
          ...(jump ? [{ id: "jump", label: t("open"), icon: <ArrowUpRight /> }] : []),
          { id: "copy", label: t("refCopyText"), icon: <Copy />, disabled: !text },
          ...(alternates?.items ?? []),
          ...(history ? [{ id: "history", label: t("revLine"), icon: <History /> }] : []),
          ...(tools?.items ?? []),
        ]}
        select={(action) => {
          if (action === "alternates") alternates?.open(id)
          if (action === "history") history?.()
          if (action === "jump") jump?.()
          if (action === "copy") void copy()
          tools?.select(action)
        }}
      >
        <Ellipsis />
      </Menu>
      {notice && (
        <span role="status" className="rsheet-notice">
          {notice === "refCopied" && <Check size={14} />}
          {t(notice)}
        </span>
      )}
    </>
  )
}

function Progress({ meta }: { meta: LineMeta }) {
  const t = useT()
  const review = Object.values(meta.translations ?? {}).filter((v) => v.status === "review").length
  const recorded = meta.voice === "recorded"
  if (!meta.status && !recorded && meta.voice !== "pickup" && !review) return null
  return (
    <div className="rsheet-progress">
      {meta.status && (
        <span>
          <StatusIcon status={meta.status} />
          {t(meta.status)}
        </span>
      )}
      {(recorded || meta.voice === "pickup") && (
        <span data-pickup={!recorded}>
          {recorded ? <Mic size={13} /> : <MicVocal size={13} />}
          {t(recorded ? "recorded" : "pickup")}
        </span>
      )}
      {review > 0 && (
        <span>
          <Languages size={13} />
          {t("rtReview")} · {review}
        </span>
      )}
    </div>
  )
}

export function ReferenceScene({
  scene,
  original,
  focus,
  labels,
  project,
  change,
  lineHistory,
  alternateLinks,
  editDraft,
  restructure,
  cast,
  speakerSource,
  readOnly,
  open,
}: Props) {
  const t = useT()
  const prefix = useId()
  const alternates = useAlternateLinks(!readOnly && !!(project || alternateLinks), alternateLinks)
  const root = useRef<HTMLDivElement>(null)
  const source = readOnly || !project ? labels : project
  const names = useMemo(() => referenceSceneNames(source), [source])
  const current = readOnly || !project ? scene : project.scenes.find((s) => s.id === scene.id)
  const dual = useMemo(() => dualLayout(current?.blocks ?? []), [current?.blocks])
  const blockIndex =
    focus.kind === "block" ? (current?.blocks.findIndex((b) => b.id === focus.targetId) ?? -1) : -1
  const choiceIndex =
    focus.kind === "choice" ? (current?.choices.findIndex((c) => c.id === focus.targetId) ?? -1) : -1
  const jump = focus.kind + "/" + focus.targetId
  const characters = readOnly ? undefined : project?.characters
  const labelsForCast = characters ? undefined : names.cast
  const roster = useMemo(() => {
    if (characters) return new Map(characters.map((c) => [c.id, c]))
    const result = new Map(cast)
    for (const [id, label] of labelsForCast ?? []) {
      if (!result.has(id)) result.set(id, { id, name: label.name, color: label.color ?? "", description: "" })
    }
    return result
  }, [cast, characters, labelsForCast])
  const lines = useReferenceLines(
    current ?? scene, project, roster, dual, prefix, blockIndex, readOnly ? undefined : restructure, speakerSource,
  )

  // Reveal the pinned paragraph without taking focus from the main editor.
  // Scroll only the companion, including when it sits inside a narrow overlay.
  useLayoutEffect(() => {
    const item = root.current?.querySelector('[data-highlight="true"]')
    const pane = item?.closest(".reference-scroll")
    if (!item || !pane) return
    const frame = requestAnimationFrame(() => {
      const top = item.getBoundingClientRect().top - pane.getBoundingClientRect().top
      pane.scrollTop += top - pane.clientHeight * 0.22
    })
    return () => cancelAnimationFrame(frame)
  }, [jump, scene.id])

  if (!current) return null
  function wording(field: Wording, label: string, value: string, hint: string, emphasis?: Emphasis[], index?: number) {
    if (readOnly) {
      if (!value && typeof field !== "string" && field.kind === "block")
        return <small>{t("emptyBlock")}</small>
      return (
        <p className="rsheet-wording" dir="auto">
          <Emphasized text={value || hint} emphasis={emphasis} />
        </p>
      )
    }
    return (
      <WritingArea
        id={prefix + "-" + (typeof field === "string" ? field : field.kind + "-" + field.targetId)}
        label={t("refWording") + " · " + label}
        placeholder={hint}
        emphasis={emphasis}
        value={value}
        change={(text) => {
          if (editDraft) return editDraft(field, text)
          if (!project || !change) return
          const edit = editReference(project, scene.id, field, text)
          if (edit) change(edit.next, edit.key)
        }}
        focus={typeof field !== "string" && index !== undefined ? () => lines.focus(field.targetId, index) : undefined}
        keys={
          index !== undefined ? (e) => lines.keys(e, index) :
          field === "heading"
            ? (e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault()
              }
            : undefined
        }
      />
    )
  }

  const { blocks, choices, locationId, heading, synopsis, notes } = current
  const place = locationId && (names.locations.get(locationId) ?? t("location"))
  const details = !!(synopsis || notes || !readOnly)
  return (
    <div className="rsheet" ref={root} onKeyDownCapture={(e) => {
      if (!alternateLinks || !alternates || e.nativeEvent.isComposing || e.altKey ||
        !(e.ctrlKey || e.metaKey) || !e.shiftKey || e.key.toLowerCase() !== "l") return
      const id = (e.target as Element).closest<HTMLElement>("[data-alt-id]")?.dataset.altId
      if (!id) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) alternateLinks.open(id)
    }}>
      <div className="rsheet-paper" data-long={Math.max(blocks.length, choices.length) >= 1000}>
        <div className="rsheet-meta">
          {current.productionNumber && <strong>#{current.productionNumber}</strong>}
          <span>
            <StatusIcon status={current.status} />
            {t(current.status)}
          </span>
          {place && locationId && (
            <Button
              className="rsheet-link"
              variant="ghost"
              size="sm"
              onPress={() => open({ kind: "location", targetId: locationId })}
            >
              <MapPin />
              <span>{place}</span>
            </Button>
          )}
        </div>
        {(current.omitted || current.pageBreakBefore) && (
          <div className="rsheet-print">
            {current.omitted && <span>{t("spOmitNotice")}</span>}
            {current.pageBreakBefore && <span>{t("spManual")}</span>}
          </div>
        )}
        {details && (
          <Disclosure key={current.id} className="rsheet-details">
            <Disclosure.Heading>
              <Disclosure.Trigger aria-label={t("refWording") + " · " + t("cbDetails")}>
                <Disclosure.Indicator />
                {t("cbDetails")}
                {synopsis && <span>{synopsis}</span>}
              </Disclosure.Trigger>
            </Disclosure.Heading>
            <Disclosure.Content>
              <Disclosure.Body>
                {(synopsis || !readOnly) && (
                  <>
                    <strong>
                      <FileText size={13} />
                      {t("synopsis")}
                    </strong>
                    {wording("synopsis", t("synopsis"), synopsis, t("synopsisHint"))}
                  </>
                )}
                {(notes || !readOnly) && (
                  <>
                    <strong>
                      <NotebookPen size={13} />
                      {t("notes")}
                    </strong>
                    {wording("notes", t("notes"), notes, t("notesHint"))}
                  </>
                )}
              </Disclosure.Body>
            </Disclosure.Content>
          </Disclosure>
        )}
        {(heading || !readOnly) && (
          <div className="rsheet-heading">{wording("heading", t("heading"), heading, t("heading"))}</div>
        )}
        {lines.warning}
        {lines.speakers}
        {!blocks.length && (
          restructure && !readOnly
            ? <Button size="sm" variant="secondary" onPress={lines.add}>{t("paragraph")}</Button>
            : <small>{t("cbNoScript")}</small>
        )}
        <Windowed
          items={blocks}
          size={blockLimit}
          label={t("lines")}
          cursor={lines.cursor}
        >
          {(b, i) => {
            const speaker = roster.get(b.speaker)
            const type = lines.type(i)
            const listener = b.meta?.listener && names.cast.get(b.meta.listener)
            const label = t(b.kind) + " " + (i + 1)
            const target = { kind: "block" as const, targetId: b.id }
            return (
              <div
                key={b.id}
                className="rsheet-line"
                data-kind={b.kind}
                data-line-id={b.id}
                data-alt-id={readOnly ? undefined : b.id}
                data-highlight={i === blockIndex}
              >
                <span className="rsheet-ordinal" {...alternates?.marker(b.id)}>
                  {type ? (
                    <Menu {...type} label={t("block") + " · " + label} style="rsheet-kind">
                      <span>{number(i)}</span>
                      <ChevronDown size={13} />
                    </Menu>
                  ) : number(i)}
                </span>
                <div className="rsheet-body">
                  {b.pageBreakBefore && <div className="rsheet-print">{t("spManual")}</div>}
                  {dual.paired[i] && (
                    <div className="rsheet-print">
                      {t("dualTitle")} · {t(i < dual.paired[i].mid ? "dualLeft" : "dualRight")}
                    </div>
                  )}
                  {dual.paused(i) && <div className="rsheet-print">{t("dualPending")}</div>}
                  {b.kind === "dialogue" && (
                    <div className="rsheet-cue">
                      {b.speaker ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="rsheet-actor"
                          aria-label={speaker ? t("openProfile") + " · " + speaker.name : t("openProfile")}
                          style={{
                            color:
                              speaker?.color &&
                              "color-mix(in srgb," + speaker.color + " var(--rsheet-tint),var(--foreground))",
                          }}
                          onPress={() => open({ kind: "character", targetId: b.speaker })}
                        >
                          <span>{speaker?.name ?? t("openProfile")}</span>
                        </Button>
                      ) : (
                        <small>{t("rtSpeaker")}</small>
                      )}
                      {b.cueExtension && <small>{b.cueExtension}</small>}
                      {listener && b.meta?.listener && (
                        <span className="rsheet-listener">
                          <ArrowRight size={13} />
                          {listener.name}
                        </span>
                      )}
                    </div>
                  )}
                  {b.meta?.direction && (
                    <p className="rsheet-direction" dir="auto">
                      {b.meta.direction}
                    </p>
                  )}
                  {wording(target, label, b.text, t(b.kind), b.emphasis ?? [], i)}
                  {b.meta && <Progress meta={b.meta} />}
                </div>
                <LineTools
                  id={b.id}
                  tools={lines.tools(i)}
                  alternates={alternates}
                  label={label}
                  text={b.text}
                  history={readOnly || !lineHistory ? undefined : () => lineHistory(b.id)}
                  jump={i === blockIndex ? undefined : () => open(target)}
                />
              </div>
            )
          }}
        </Windowed>
        {!!choices.length && (
          <div className="rsheet-choices">
            <h3>
              <GitFork size={15} />
              {t("choices")}
              <span>{choices.length}</span>
            </h3>
            <Windowed
              items={choices}
              size={choiceLimit}
              label={t("choices")}
              initialIndex={choiceIndex}
              key={"choices/" + jump + "/" + Math.floor(choiceIndex / choiceLimit)}
            >
              {(choice, i) => {
                const destination = names.scenes.get(choice.target) ?? t("issueScene")
                const target = { kind: "choice" as const, targetId: choice.id }
                const label = t("choiceLabel") + " " + (i + 1)
                const review = choiceReviews(choice, original?.choices[i])
                return (
                  <div
                    className="rsheet-choice"
                    data-choice-id={choice.id}
                    data-alt-id={readOnly ? undefined : choice.id}
                    data-highlight={choiceIndex === i}
                    key={choice.id}
                  >
                    <span className="rsheet-ordinal" {...alternates?.marker(choice.id)}>
                      {number(i)}
                    </span>
                    <div className="rsheet-body">
                      {wording(target, label, choice.label, t("continue"))}
                      <Button
                        variant="ghost"
                        size="sm"
                        className="rsheet-link"
                        onPress={() => open({ kind: "scene", targetId: choice.target })}
                      >
                        <ArrowUpRight />
                        <span>{destination}</span>
                      </Button>
                      {review > 0 && (
                        <div className="rsheet-progress">
                          <span><Languages size={13} /> {t("rtReview")} · {review}</span>
                        </div>
                      )}
                    </div>
                    <LineTools
                      id={choice.id}
                      alternates={alternates}
                      label={label}
                      text={choice.label}
                      history={readOnly || !lineHistory ? undefined : () => lineHistory(choice.id)}
                      jump={choiceIndex === i ? undefined : () => open(target)}
                    />
                  </div>
                )
              }}
            </Windowed>
          </div>
        )}
      </div>
    </div>
  )
}
