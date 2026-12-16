import { Emphasized } from "./Emphasized"
import { Button, TextArea } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  Check,
  ClipboardCopy,
  ArchiveRestore,
  CopyPlus,
  Download,
  MoveRight,
  ScanLine,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { download } from "./api"
import { useT, failure, type Key } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { CutFields, Toggle } from "./CutFields"
import { defaultTitle, validDetails } from "./cutModel"
import { number, uid, sceneLabel, type Block, type Scene } from "./model"
import { caption, stationary, type Edit, type Preview, type Selection } from "./passageModel"
import { Icon, Picker, Popup } from "./ui"
import { exportText, preview, type Handoff, type Passage, type Snapshot, type Task } from "./usePassage"
import "./passage.css"

function label(range: Selection) {
  return number(range.start) + (range.end > range.start ? "–" + number(range.end) : "")
}

export function PassageTools({ p, blocks }: { p: Passage; blocks: Block[] }) {
  const t = useT(),
    r = p.range!
  const words = useMemo(
    () => blocks.slice(r.start, r.end + 1).reduce((n, b) => n + (b.text.match(/\S+/gu)?.length ?? 0), 0),
    [blocks, r],
  )
  return (
    <div className="passage-tools" onKeyDown={(e) => p.keys(e)}>
      <div className="row edit-tools">
        <Icon label={t("pgAll")} run={p.all} disabled={p.busy}>
          <ScanLine />
        </Icon>
        <strong role="status" aria-label={t("pgCount")} title={t("pgRange") + " " + label(r)}>
          {label(r)}
        </strong>
        <span className="spacer" />
        <Icon label={t("up")} run={() => p.move(-1)} disabled={p.busy || !r.start}>
          <ArrowUp />
        </Icon>
        <Icon label={t("down")} run={() => p.move(1)} disabled={p.busy || r.end === blocks.length - 1}>
          <ArrowDown />
        </Icon>
        <i className="divider" />
        <Button
          size="sm"
          variant="tertiary"
          className="passage-move"
          aria-label={t("pgMove")}
          onPress={() => p.show("move")}
          isDisabled={p.busy}
        >
          <MoveRight />
          <span>{t("pgMove")}</span>
        </Button>
        <Icon label={t("pgDuplicate")} run={() => p.show("duplicate")} disabled={p.busy}>
          <CopyPlus />
        </Icon>
        <Icon label={t("pgCopy")} run={() => p.show("copy")} disabled={p.busy}>
          <ClipboardCopy />
        </Icon>
        <Icon label={t("cutAdd")} run={() => p.show("save")} disabled={p.busy}>
          <ArchiveRestore />
        </Icon>
        <Icon label={t("pgDelete")} run={() => p.show("delete")} disabled={p.busy}>
          <Trash2 />
        </Icon>
        <i className="divider" />
        <Icon label={t("pgFinish")} run={p.finish} disabled={p.busy}>
          <X />
        </Icon>
      </div>
      <div className="passage-help">
        <span>
          {words} {t("words")}
        </span>
        <span>{p.busy ? t("loading") : p.copied ? t("pgCopied") : t("pgHelp")}</span>
      </div>
    </div>
  )
}

export function PassageRow({
  p,
  b,
  i,
  cue,
  name,
  color,
}: {
  p: Passage
  b: Block
  i: number
  cue: boolean
  name?: string
  color?: string
}) {
  const t = useT(),
    r = p.range!
  const selected = i >= r.start && i <= r.end
  return (
    <div
      className={"paragraph passage-row " + b.kind}
      data-included={selected}
      data-first={r.start === i}
      data-last={r.end === i}
    >
      <span className="passage-number" aria-hidden>
        {number(i)}
      </span>
      <Button
        key={i}
        id={"passage-" + i}
        variant="ghost"
        className="passage-line"
        excludeFromTabOrder={i !== r.cursor}
        aria-pressed={selected}
        aria-label={t(b.kind) + " " + (i + 1) + " · " + (name ? name + " · " : "") + b.text}
        onKeyDown={(e) => p.keys(e)}
        onPress={() => p.extend(i)}
      >
        {b.pageBreakBefore && <span className="script-break">{t("spManual")}</span>}
        {cue && (
          <b
            style={{ color: color ? "color-mix(in srgb, " + color + " 72%, var(--foreground))" : undefined }}
          >
            {name || t("speaker")}
          </b>
        )}
        <span dir="auto">
          <Emphasized text={b.text || t(b.kind)} emphasis={b.emphasis} />
        </span>
      </Button>
    </div>
  )
}

export function PassageDialog({ p }: { p: Passage }) {
  const t = useT()
  const { task, close } = p
  if (!task) return null
  if (task.kind === "save") return <CaptureDialog p={p} task={task} />
  if (task.kind === "copy")
    return (
      <PassageExport
        title={task.data.scene.title}
        span={label(task.data.range)}
        omitted={task.data.scene.omitted}
        manual={task.manual}
        read={(format) => exportText(task.data, format)}
        close={close}
      />
    )
  if (task.kind === "error")
    return (
      <Popup title={t("pgSelect")} close={close}>
        <p role="alert">{failure(t, task.error)}</p>
      </Popup>
    )
  return <EditDialog task={task} p={p} />
}

type Ready = { forEdit: Edit; check?: Preview; error?: unknown }

function EditDialog({ task, p }: { task: Extract<Task, { kind: "edit" }>; p: Passage }) {
  const t = useT()
  const { data } = task
  const { range, scene, project } = data
  const [edit, change] = useState(task.edit)
  const [result, setResult] = useState<Ready>()
  const [locked, lock] = useState(false)
  const unchanged = stationary(edit, range, scene)
  const ready =
    edit === task.edit && task.check
      ? { check: task.check, error: undefined }
      : result?.forEdit === edit
        ? result
        : undefined
  const check = ready?.check
  const target = project.scenes.find((s) => s.id === edit.destination?.sceneId) ?? scene
  const action = edit.action
  const title = t(action === "delete" ? "pgDelete" : action === "duplicate" ? "pgDuplicate" : "pgMove")
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const scenes = useMemo(
    () =>
      project.scenes.map((s, i) => ({
        id: s.id,
        label: sceneLabel(s, i) + " · " + s.title,
        detail: s.heading,
      })),
    [project],
  )
  const positions = useMemo(() => {
    if (!edit.destination) return []
    const list = target.blocks.flatMap((b, i) => {
      if (action === "move" && target === scene && i >= range.start && i <= range.end) return []
      return [{ id: "at-" + b.id, label: number(i) + " · " + (caption(b, cast) || t(b.kind)) }]
    })
    list.push({ id: "end", label: t("pgEnd") })
    return list
  }, [target, scene, range, action, cast, edit.destination, t])
  useEffect(() => {
    if (unchanged || (edit === task.edit && task.check)) return
    let alive = true
    preview(data, edit).then(
      (check) => {
        if (alive) setResult({ forEdit: edit, check })
      },
      (error) => {
        if (alive) setResult({ forEdit: edit, error })
      },
    )
    return () => {
      alive = false
    }
  }, [data, edit, task, unchanged])
  const dest = edit.destination
  return (
    <Popup
      title={title}
      close={p.close}
      wide
      disabled={!check || locked}
      button={title}
      danger={action === "delete"}
      submit={async () => {
        if (!check) return
        lock(true)
        try {
          await p.commit(data, edit, check, task.caret)
        } finally {
          lock(false)
        }
      }}
    >
      <div className="passage-form">
        <div className="passage-source">
          <strong>{scene.title}</strong>
          <span>
            {t("pgRange")} {label(range)}
          </span>
        </div>
        {dest && !task.check && (
          <div className="passage-target" inert={locked}>
            <Lookup
              label={t("pgTo")}
              rows={scenes}
              selected={dest.sceneId}
              choose={(sceneId) => {
                if (sceneId !== dest.sceneId) change({ ...edit, destination: { sceneId } })
              }}
            />
            <Lookup
              key={dest.sceneId}
              label={t("pgPoint")}
              rows={positions}
              selected={dest.beforeId ? "at-" + dest.beforeId : "end"}
              choose={(id) =>
                change({
                  ...edit,
                  destination: { ...dest, beforeId: id === "end" ? undefined : id.slice(3) },
                })
              }
            />
          </div>
        )}
        {unchanged ? (
          <span className="passage-note">{t("pgHere")}</span>
        ) : ready?.error ? (
          <p role="alert">{failure(t, ready.error)}</p>
        ) : !check ? (
          <span role="status">{t("loading")}</span>
        ) : (
          <>
            <Placement {...{ target, edit, check, data, cast }} />
            <p className="passage-note">
              {t(action === "delete" ? "pgRemove" : action === "duplicate" ? "pgClone" : "pgKeep")}
            </p>
            <Effects {...{ target, data, check, edit, cast }} />
          </>
        )}
      </div>
    </Popup>
  )
}
type Context = { target: Scene; data: Snapshot; edit: Edit; check: Preview; cast: Map<string, string> }

function Placement({ target, data: { scene, range }, edit, check, cast }: Context) {
  const t = useT()
  const deleting = edit.action === "delete"
  const start = check.index
  const count = range.blockIds.length
  function line(block: Block, i: number) {
    return (
      <div key={i}>
        <span>{number(i)}</span>
        <span className="ellipsis" dir="auto">
          {caption(block, cast) || t(block.kind)}
        </span>
      </div>
    )
  }
  function at(i: number) {
    const shift = target === scene && edit.action !== "duplicate" && i >= range.start ? count : 0
    return target.blocks[i + shift]
  }
  const before = at(start - 1),
    after = at(start)
  return (
    <div className="passage-place" aria-label={t("pgAround")}>
      {before ? line(before, start - 1) : <small>{t("pgStart")}</small>}
      <section data-remove={deleting}>
        {line(scene.blocks[range.start], start)}
        {count > 2 && <small>+ {count - 2}</small>}
        {count > 1 && line(scene.blocks[range.end], start + count - 1)}
      </section>
      {after ? line(after, start + count) : <small>{t("pgEnd")}</small>}
    </div>
  )
}

function Effects({ target, data: { project, scene }, edit, check, cast }: Context) {
  const t = useT()
  const { impact: d, affectedIds } = check
  const warnings: Key[] = []
  const stats: [Key, number][] = [
    ["dialogue", d.dialogue],
    ["pgTranslations", d.translations],
    ["recorded", d.recorded],
    ["pgAudio", d.audio],
    ["pgPanels", d.panels],
    ["pgAnchors", d.breakdown],
    ["pgFacts", d.knowledge],
    ["baAnchored", d.beats ?? 0],
    ["wctEvents", d.worldEvents ?? 0],
  ]
  const changes: [Key, number][] = [
    ["pgReview", d.reviews],
    ["pgPickups", d.pickups],
    ["pgTranslation", d.translationReviews],
  ]
  if (edit.action === "delete" && (d.knowledge || d.panels || d.breakdown)) warnings.push("pgDetach")
  if (edit.action === "delete" && d.beats) warnings.push("baDetach")
  if (edit.action === "delete" && d.worldEvents) warnings.push("wctDetach")
  if (edit.action === "move" && target !== scene && d.panels) warnings.push("pgMissing")
  if (!!scene.omitted !== !!target.omitted) warnings.push(target.omitted ? "pgHidden" : "pgVisible")
  if (affectedIds.length) warnings.push("pgDirection")
  const affected = affectedIds.length
    ? project.scenes.flatMap((s) =>
        s !== scene && s !== target
          ? []
          : s.blocks.flatMap((b, i) => (affectedIds.includes(b.id) ? [{ b, i, s }] : [])),
      )
    : []
  function counts(items: [Key, number][]) {
    return items.some(([, n]) => n > 0) ? (
      <dl className="passage-stats">
        {items.map(([k, n]) =>
          n > 0 ? (
            <div key={k}>
              <dt>{t(k)}</dt>
              <dd>{n}</dd>
            </div>
          ) : null,
        )}
      </dl>
    ) : null
  }
  return (
    <>
      {counts(stats)}
      {warnings.length > 0 && (
        <div role="status" className="passage-warnings">
          {warnings.map((k) => (
            <p key={k}>
              <TriangleAlert size={15} />
              {t(k)}
            </p>
          ))}
          {affected.map(({ b, i, s }) => (
            <div key={b.id} className="passage-affected">
              <strong>
                {s.title} · {number(i)}
              </strong>
              <span dir="auto">{caption(b, cast) || t(b.kind)}</span>
            </div>
          ))}
          {counts(changes)}
        </div>
      )}
    </>
  )
}

function CaptureDialog({ p, task }: { p: Passage; task: Extract<Task, { kind: "save" }> }) {
  const t = useT()
  const { data } = task
  const { range, scene, project } = data
  const [cutId] = useState(uid)
  const [value, set] = useState({
    title: defaultTitle(scene.title, range.start, range.blockIds.length),
    note: "",
    shared: false,
  })
  const [remove, toggle] = useState(task.remove)
  const [check, result] = useState<Preview>()
  const [error, fail] = useState<unknown>()
  const [locked, lock] = useState(false)
  const edit = useMemo<Edit>(
    () => ({ action: "delete", sceneId: scene.id, blockIds: range.blockIds }),
    [scene, range],
  )
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  useEffect(() => {
    if (!remove) return
    let alive = true
    fail(undefined)
    preview(data, edit).then(
      (v) => {
        if (alive) result(v)
      },
      (e) => {
        if (alive) fail(e)
      },
    )
    return () => {
      alive = false
    }
  }, [remove, data, edit])
  return (
    <Popup
      title={t("cutAdd")}
      wide
      close={p.close}
      button={t(remove ? "cutRemove" : "cutKeep")}
      disabled={locked || !validDetails(value) || (remove && (!check || !!error))}
      danger={remove}
      submit={async () => {
        lock(true)
        try {
          await p.save(data, {
            ...value,
            cutId,
            sceneId: scene.id,
            blockIds: range.blockIds,
            remove,
            acknowledge: remove,
          })
        } finally {
          lock(false)
        }
      }}
    >
      <div className="passage-form" inert={locked}>
        <div className="passage-source">
          <strong>{scene.title}</strong>
          <span>
            {t("pgRange")} {label(range)}
          </span>
        </div>
        <div className="cut-excerpt" dir="auto">
          {caption(scene.blocks[range.start], cast) || t(scene.blocks[range.start].kind)}
        </div>
        <CutFields value={value} set={set} named={p.named} />
        <div className="cut-option">
          <Toggle label={t("cutRemoval")} checked={remove} set={toggle} />
          <p>{t("cutHow")}</p>
        </div>
        {remove &&
          (error ? (
            <p role="alert">{failure(t, error)}</p>
          ) : check ? (
            <Effects target={scene} {...{ data, edit, check, cast }} />
          ) : (
            <span role="status">{t("loading")}</span>
          ))}
      </div>
    </Popup>
  )
}

type Format = "plain" | "fountain"
export function PassageExport({
  title,
  span,
  omitted,
  manual,
  read,
  close,
}: {
  title: string
  span: string
  omitted?: boolean
  manual?: Handoff
  read: (format: Format) => Promise<Handoff>
  close: () => void
}) {
  const t = useT()
  const fetchText = useRef(read)
  const area = useRef<HTMLTextAreaElement>(null)
  const [format, choose] = useState<Format>("fountain")
  const [result, receive] = useState<Handoff | undefined>(manual)
  const [status, report] = useState<Key | undefined>(manual && "pgManual")
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    if (format === "fountain" && manual) {
      receive(manual)
      return
    }
    let alive = true
    fetchText.current(format).then(
      (value) => {
        if (alive) receive(value)
      },
      (e) => {
        if (alive) fail(e)
      },
    )
    return () => {
      alive = false
    }
  }, [format, manual])
  function select() {
    area.current?.focus()
    area.current?.select()
  }
  async function copy() {
    if (!result) return
    try {
      await navigator.clipboard.writeText(result.text)
      report("pgCopied")
    } catch {
      report("pgManual")
      select()
    }
  }
  async function save() {
    if (!result) return
    try {
      await download(title + " " + span, format === "fountain" ? "fountain" : "txt", result.text)
    } catch (e) {
      fail(e)
    }
  }
  return (
    <Popup title={t("pgCopy")} close={close} wide>
      <div className="passage-form">
        <div className="passage-source">
          <strong>{title}</strong>
          <span>
            {t("pgRange")} {span}
          </span>
        </div>
        <Picker
          label={t("pgFormat")}
          value={format}
          options={{ fountain: "Fountain", plain: t("pgPlain") }}
          change={(id) => {
            if (id === format) return
            receive(undefined)
            report(undefined)
            fail(undefined)
            choose(id as Format)
          }}
        />
        <TextArea
          ref={area}
          rows={9}
          aria-label={t("pgCopy")}
          className="passage-copy"
          readOnly
          value={result?.text ?? ""}
        />
        <p className="passage-note">{t("pgText")}</p>
        {omitted && <p className="passage-warnings">{t("pgOmitted")}</p>}
        {result && !result.pasteable && <p className="passage-warnings">{t("pgLoss")}</p>}
        {!!error && <p role="alert">{failure(t, error)}</p>}
        {status && (
          <span role="status" className="passage-note">
            {status === "pgCopied" && <Check size={14} />} {t(status)}
          </span>
        )}
        <div className="passage-actions row">
          <Button size="sm" variant="ghost" onPress={select} isDisabled={!result}>
            {t("pgSelectText")}
          </Button>
          <span className="spacer" />
          <Button size="sm" variant="tertiary" onPress={save} isDisabled={!result}>
            <Download />
            {t("pgSave")}
          </Button>
          <Button size="sm" onPress={copy} isDisabled={!result}>
            {!result && !error ? t("loading") : t("pgCopyText")}
          </Button>
        </div>
      </div>
    </Popup>
  )
}
