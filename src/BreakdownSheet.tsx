import { useMemo, useRef, useState, useLayoutEffect } from "react"
import { Button } from "@heroui/react"
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  CircleDot,
  CircleCheck,
  Pencil,
  Tags,
  TextSelect,
  TriangleAlert,
  Plus,
  BookOpen,
  Link2,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import { categoryLabel, statusLabels, validTagAnchor } from "./breakdownModel"
import {
  canReattach,
  currentAnchor,
  groupTags,
  markedRuns,
  needsReview,
  norm,
  passage,
  stateLabels,
  type Index,
  type Row,
} from "./breakdownIndex"
import type { ProductionElement, ProductionTag, TagAnchor, Project, Scene } from "./model"
import { Lookup } from "./KnowledgeEditor"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./breakdown.css"

export type Actions = {
  project: Project
  index: Index
  go: (sceneId: string, blockId?: string, start?: number, end?: number) => void
  inspect: (elementId: string) => void
  sheet: (sceneId: string, blockId?: string) => void
  tag: (anchor: TagAnchor) => void
  edit: (tag: ProductionTag) => void
  repair: (row: Row) => void
  attach: (row: Row, anchor: TagAnchor) => void
}
const colors: Record<string, string> = {
  props: "#d19a42",
  wardrobe: "#aa8ee1",
  "set dressing": "#77ad8b",
  sound: "#56accc",
  music: "#b084bc",
  "visual effects": "#5c99ea",
  animation: "#db8a6c",
  gameplay: "#96ab56",
  extras: "#ca849d",
  makeup: "#b99985",
  lighting: "#d3b85e",
  other: "#92a0b7",
}
function color(category: string) {
  const key = norm(category)
  return Object.hasOwn(colors, key) ? colors[key] : colors.other
}
export function Category({ item }: { item: Pick<ProductionElement, "category"> }) {
  const t = useT(),
    label = categoryLabel(item.category, t)
  return (
    <span className="bd-category" title={label}>
      <i style={{ background: color(item.category) }} />
      <span className="ellipsis">{label}</span>
    </span>
  )
}
export function ElementStatus({ item }: { item: Pick<ProductionElement, "status"> }) {
  const t = useT()
  const Glyph = { planned: CircleDashed, active: CircleDot, ready: CircleCheck }[item.status]
  return (
    <span className="bd-status" data-status={item.status}>
      <Glyph />
      {t(statusLabels[item.status])}
    </span>
  )
}
export function TagRow({
  row,
  actions,
  where = false,
  review = false,
}: {
  row: Row
  actions: Actions
  where?: boolean
  review?: boolean
}) {
  const t = useT()
  const { place, tag, item, check, line } = row
  const { anchor } = tag
  const name = place ? place.label + " · " + place.scene.title + (line ? " / " + line : "") : t("bdLoose")
  const current = currentAnchor(row)
  const conflict = !!current && !canReattach(actions.project, tag, current)
  return (
    <article className="bd-use" data-review={needsReview(row)}>
      {review && (
        <Button className="bd-name-link" variant="ghost" size="sm" onPress={() => actions.inspect(item.id)}>
          {item.name}
          <ArrowUpRight />
        </Button>
      )}
      {where && (
        <div className="bd-row">
          <strong dir="auto">{name}</strong>
          {check.omitted && <small>{t("spOmitted")}</small>}
        </div>
      )}
      <div className="bd-row">
        <span className="bd-units">× {tag.quantity}</span>
        <span className={needsReview(row) ? "bd-warn" : "bd-meta"}>
          {needsReview(row) && <TriangleAlert />}
          {t(stateLabels[check.state])}
        </span>
        <span className="spacer" />
        <Icon label={t("beEditTag")} run={() => actions.edit(tag)}>
          <Pencil />
        </Icon>
      </div>
      {anchor.quote && (
        <p className="bd-quote" dir="auto">
          {anchor.quote}
        </p>
      )}
      {tag.notes && (
        <p className="bd-notes" dir="auto">
          {tag.notes}
        </p>
      )}
      <div className="bd-row bd-tools">
        {place && (
          <Icon
            label={t("bdShow")}
            run={() =>
              actions.go(
                place.scene.id,
                line ? anchor.blockId : undefined,
                check.start,
                check.start === undefined ? undefined : check.start + (anchor.quote?.length ?? 0),
              )
            }
          >
            <BookOpen />
          </Icon>
        )}
        {place && where && (
          <Icon label={t("bdViewTag")} run={() => actions.sheet(place.scene.id, anchor.blockId)}>
            <Tags />
          </Icon>
        )}
        <Button size="sm" variant="ghost" className="bd-compact" onPress={() => actions.repair(row)}>
          <Link2 />
          {t("bdRelink")}
        </Button>
        {check.state === "shifted" && current && (
          <Button
            size="sm"
            variant="secondary"
            className="bd-compact"
            isDisabled={conflict}
            onPress={() => actions.attach(row, current)}
          >
            <Check />
            {t("bdConfirm")}
          </Button>
        )}
      </div>
      {check.state === "shifted" && conflict && <small className="bd-warn">{t("beDuplicateTag")}</small>}
    </article>
  )
}

type SheetProps = {
  scene: Scene
  initialBlock?: string
  actions: Actions
  repair?: Row
  cancel: () => void
}
function readSelection(node: HTMLElement, scene: Scene) {
  const selection = node.ownerDocument.getSelection()
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const element = (n: Node) =>
    (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>("[data-bd-text]")
  const target = element(range.startContainer)
  if (!target || !node.contains(target)) return
  const id = target.dataset.bdText!
  // Offset through text runs, including nested marks. Text is inserted as
  // plain DOM text so CRLF and non-BMP characters retain JS string offsets.
  const prefix = document.createRange()
  prefix.selectNodeContents(target)
  prefix.setEnd(range.startContainer, range.startOffset)
  const start = prefix.toString().length
  if (target !== element(range.endContainer)) {
    // Triple-click can include the layout newline after the paragraph.
    // Accept that boundary only when the rest of the selection is blank.
    const text = target.textContent
    if (!text || selection.toString().trimEnd() !== text.slice(start).trimEnd()) return
    return passage(scene, id, start, text.length)
  }
  return passage(scene, id, start, start + range.toString().length)
}

function ScriptBody({
  scene,
  actions,
  initialBlock,
  select,
}: {
  scene: Scene
  actions: Actions
  initialBlock?: string
  select: (a?: TagAnchor) => void
}) {
  const t = useT()
  const text = useRef<HTMLDivElement>(null)
  const { index, project } = actions
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const initialIndex = scene.blocks.findIndex((b) => b.id === initialBlock)
  const blocks = scene.blocks
  useLayoutEffect(() => {
    const root = text.current
    const target = root?.querySelector<HTMLElement>("[data-spot=true]")
    if (root && target)
      root.scrollTop += target.getBoundingClientRect().top - root.getBoundingClientRect().top - 50
  }, [initialBlock])
  function capture() {
    if (text.current) select(readSelection(text.current, scene))
  }
  return (
    <div
      className="bd-script"
      ref={text}
      onMouseUp={capture}
      onKeyUp={(e) => {
        if (e.shiftKey) capture()
      }}
      onTouchEnd={() => requestAnimationFrame(capture)}
    >
      <div className="bd-slug">{scene.heading || scene.title}</div>
      <Windowed items={blocks} size={48} label={t("psParagraphs")} initialIndex={Math.max(0, initialIndex)}>
        {(block) => {
          const rows = index.byBlock.get(block.id) ?? []
          const runs = markedRuns(block.text, rows)
          return (
            <div
              key={block.id}
              className="bd-script-line"
              data-kind={block.kind}
              data-spot={initialBlock === block.id}
            >
              <div className="bd-line-header">
                <small>{index.lines.get(block.id)}</small>
                <strong>{block.speaker ? cast.get(block.speaker) : t(block.kind)}</strong>
                <span className="spacer" />
                <Icon
                  label={t("bdShow") + " · " + index.lines.get(block.id)}
                  run={() => actions.go(scene.id, block.id)}
                >
                  <ArrowUpRight />
                </Icon>
              </div>
              <div className="bd-script-text" data-bd-text={block.id} dir="auto" tabIndex={0}>
                {runs.map((run) =>
                  run.top ? (
                    <mark
                      key={run.start}
                      style={{ "--bd-marker": color(run.top.item.category) } as React.CSSProperties}
                      title={run.top.item.name + (run.count > 1 ? " +" + (run.count - 1) : "")}
                    >
                      {run.text}
                    </mark>
                  ) : (
                    run.text
                  ),
                )}
              </div>
              {rows.length > 0 && (
                <div className="bd-chips">
                  <Windowed items={rows} label={t("bdUses")} size={8}>
                    {(row) => (
                      <Button
                        key={row.tag.id}
                        className="bd-chip"
                        variant="ghost"
                        size="sm"
                        onPress={() => actions.edit(row.tag)}
                      >
                        <i style={{ background: color(row.item.category) }} />
                        <span dir="auto">{row.item.name}</span>
                        {needsReview(row) ? (
                          <TriangleAlert className="bd-warn" />
                        ) : (
                          <span>×{row.tag.quantity}</span>
                        )}
                      </Button>
                    )}
                  </Windowed>
                </div>
              )}
            </div>
          )
        }}
      </Windowed>
      {!scene.blocks.length && <p>{t("bdNoScript")}</p>}
    </div>
  )
}
export function BreakdownSheet({ scene, initialBlock, actions, repair, cancel }: SheetProps) {
  const t = useT()
  const { project, index } = actions
  const [selection, select] = useState<TagAnchor>()
  const [focus, setFocus] = useState(initialBlock)
  const [reset, refresh] = useState(0)
  const entries = index.byScene.get(scene.id) ?? []
  const groups = useMemo(() => groupTags(entries), [entries])
  const places = useMemo(
    () =>
      Array.from(index.scenes.values(), ({ scene: s, label }) => ({
        id: s.id,
        label: label + " · " + s.title,
        detail: s.heading,
      })),
    [index],
  )
  const lines = useMemo(
    () => scene.blocks.map((b, i) => ({ id: b.id, label: String(i + 1), detail: b.text.slice(0, 240) })),
    [scene],
  )
  const place = index.scenes.get(scene.id)!
  const whole = { sceneId: scene.id }
  const invalid = !!selection && !validTagAnchor(selection)
  const duplicate = !!(selection && repair && !invalid && !canReattach(project, repair.tag, selection))
  const changeLine = (id: string) => {
    setFocus(id)
    select(undefined)
    refresh((n) => n + 1)
  }
  const chooseScene = (id: string) => {
    if (id !== scene.id) actions.sheet(id)
  }
  return (
    <div className="bd-sheet">
      <div className="bd-main">
        <div className="bd-sheet-head">
          <div className="bd-row bd-choose">
            <Lookup label={t("scene")} selected={scene.id} rows={places} choose={chooseScene} />
            <Icon
              label={t("back")}
              disabled={!place.ordinal}
              run={() => chooseScene(project.scenes[place.ordinal - 1].id)}
            >
              <ChevronLeft />
            </Icon>
            <Icon
              label={t("continue")}
              disabled={place.ordinal + 1 >= places.length}
              run={() => chooseScene(project.scenes[place.ordinal + 1].id)}
            >
              <ChevronRight />
            </Icon>
            <Lookup label={t("knFindLine")} selected={focus ?? ""} rows={lines} choose={changeLine} />
          </div>
          {repair && (
            <div className="bd-repair">
              <div className="bd-row">
                <Link2 />
                <strong>
                  {t("bdRelink")} · {repair.item.name}
                </strong>
                <span className="spacer" />
                <Icon label={t("cancel")} run={cancel}>
                  <X />
                </Icon>
              </div>
              {repair.tag.anchor.quote && <p className="bd-quote">{repair.tag.anchor.quote}</p>}
              <small>{t("bdReviewHint")}</small>
            </div>
          )}
          <div className="bd-row bd-tag-tools">
            <Button
              size="sm"
              isDisabled={!selection || invalid || duplicate}
              onPress={() => {
                if (selection) {
                  if (repair) actions.attach(repair, selection)
                  else actions.tag(selection)
                }
              }}
            >
              <TextSelect />
              {t(repair ? "bdAttach" : "beTag")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!!repair && !canReattach(project, repair.tag, whole)}
              onPress={() => (repair ? actions.attach(repair, whole) : actions.tag(whole))}
            >
              <Plus />
              {t(repair ? "bdMoveScene" : "beAddScene")}
            </Button>
            {scene.omitted && <span className="bd-warn">{t("spOmitted")}</span>}
            <span className="spacer" />
            <Icon label={t("bdSceneEdit")} run={() => actions.go(scene.id)}>
              <BookOpen />
            </Icon>
          </div>
          <small className={"bd-preview" + (invalid || duplicate ? " bd-warn" : "")}>
            {invalid ? t("bdTooLong") : duplicate ? t("beDuplicateTag") : selection?.quote || t("bdLineHelp")}
          </small>
        </div>
        <ScriptBody key={reset} scene={scene} initialBlock={focus} actions={actions} select={select} />
      </div>
      <aside className="bd-inspector" aria-label={t("bdTagsTitle")}>
        <div className="bd-row">
          <h3>{t("bdTagsTitle")}</h3>
          <span className="spacer" />
          {groups.length}
        </div>
        {!groups.length ? (
          <p className="bd-notes">{t("bdEmpty")}</p>
        ) : (
          <Windowed label={t("bdShelf")} size={20} items={groups}>
            {({ item, tags, peak }) => (
              <section key={item.id} className="bd-group">
                <div className="bd-row">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="bd-name-link"
                    onPress={() => actions.inspect(item.id)}
                  >
                    {item.name}
                    <ArrowUpRight />
                  </Button>
                  <span className="spacer" />
                  <span className="bd-units" title={t("bdPeakHelp")}>
                    × {peak}
                  </span>
                </div>
                <div className="bd-row">
                  <Category item={item} />
                  <span className="spacer" />
                  <ElementStatus item={item} />
                </div>
                <Windowed items={tags} size={6} label={t("bdUses")}>
                  {(row) => <TagRow row={row} key={row.tag.id} actions={actions} />}
                </Windowed>
              </section>
            )}
          </Windowed>
        )}
      </aside>
    </div>
  )
}
