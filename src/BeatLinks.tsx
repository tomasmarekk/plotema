import { useMemo, useState, type ReactNode } from "react"
import { Button, Modal } from "@heroui/react"
import {
  ArrowDown,
  ArrowLeft,
  ChevronDown,
  GitBranch,
  Layers3,
  Link2,
  Pencil,
  Plus,
  Unlink,
  Waypoints,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import { number, palette, uid, sceneLabel, type Project, type Scene, type Storyline } from "./model"
import { anchorKey, beatOptions } from "./beatAnchors"
import { accepts, nearbyBeats, needsMove, placeBeat, preferredStory, type Moment } from "./scriptBeats"
import { indexBeats, type Entry, type Index } from "./continuityModel"
import { BeatForm } from "./Storylines"
import { PayoffEditor } from "./PayoffEditor"
import { setStoryline } from "./storylineBoard"
import { Windowed } from "./Windowed"
import { Field, Icon, Menu, Popup, StatusIcon } from "./ui"
import { Lookup } from "./KnowledgeEditor"
import { WorldSearch } from "./WorldLinks"
import "./beat-links.css"

type Props = {
  project: Project
  scene: Scene
  anchor?: Moment
  preferred: string
  close: () => void
  save: (project: Project, storyId: string) => void
}
type Form = { kind: "new" } | { kind: "edit" | "payoff" | "move" | "whole"; id: string }

function NewBeat({
  project,
  scene,
  anchor,
  preferred,
  close,
  save,
  quote,
}: Omit<Props, "save"> & {
  save: (story: Storyline) => void
  quote: ReactNode
}) {
  const t = useT()
  const tracks = project.storylines ?? []
  const [fresh] = useState<Storyline>(() => ({
    id: uid(),
    color: palette[tracks.length % palette.length],
    title: "",
    status: "draft",
    summary: "",
    beats: [],
  }))
  const [name, rename] = useState("")
  const [owner, choose] = useState(preferred || fresh.id)
  const existing = tracks.find((s) => s.id === owner)
  const story = existing ?? { ...fresh, title: name.trim() }
  const choices = useMemo(
    () => [
      { id: fresh.id, label: t("arcNew") },
      ...tracks.map((s, i) => ({
        id: s.id,
        label: s.title,
        detail: [number(i), s.summary].filter(Boolean).join(" · "),
      })),
    ],
    [tracks, fresh.id, t],
  )
  return (
    <BeatForm
      project={project}
      story={story}
      columns={[]}
      sceneId={scene.id}
      at={{
        anchor,
        newStory: !existing,
        context: (
          <>
            {quote}
            {!!tracks.length && (
              <Lookup
                label={t("arcOne")}
                rows={choices}
                selected={owner}
                choose={choose}
                popoverClassName="arc-options"
              />
            )}
            {!existing && <Field label={t("btAtNewStory")} value={name} change={rename} required focus />}
          </>
        ),
      }}
      save={save}
      close={close}
    />
  )
}

// The link button disappears on success. Keep keyboard events in the dialog
// and announce the linked beat before the next Tab or Escape.
function focusLinked(title: HTMLElement | null) {
  title?.focus({ preventScroll: true })
  title?.scrollIntoView({ block: "nearest" })
}

function relationships(row: Entry, index: Index) {
  return {
    incoming: row.beat.payoff?.setups.flatMap((id) => index.byId.get(id) ?? []) ?? [],
    outgoing: index.outgoing.get(row.beat.id) ?? [],
  }
}
function Connections({ row, index }: { row: Entry; index: Index }) {
  const t = useT()
  const { incoming, outgoing } = relationships(row, index)
  const describe = (rows: Entry[]) =>
    rows.map((r) => (r.story === row.story ? r.beat.title : r.story.title + " · " + r.beat.title)).join(", ")
  return (
    <>
      {!!incoming.length && (
        <small>
          {t("ctSetups")} · <bdi>{describe(incoming)}</bdi>
        </small>
      )}
      {!!outgoing.length && (
        <small>
          {t("ctOutgoing")} · <bdi>{describe(outgoing)}</bdi>
        </small>
      )}
    </>
  )
}

export default function BeatLinks(props: Props) {
  const { project, scene, anchor, close } = props
  const t = useT()
  const [form, edit] = useState<Form>()
  const [query, search] = useState("")
  const [scope, filter] = useState("")
  const [browse, show] = useState(false)
  const [recent, select] = useState("")
  const place = useMemo(() => ({ sceneId: scene.id, anchor }), [scene.id, anchor])
  const index = useMemo(() => indexBeats(project, t), [project, t])
  const { linked, candidates } = useMemo(
    () => nearbyBeats(index, place, scope, query),
    [index, place, scope, query],
  )
  const moment = useMemo(() => {
    if (!anchor) return
    const names = new Map(project.characters.map((c) => [c.id, c.name]))
    return beatOptions(scene, names, t).find((o) => anchorKey(o.anchor) === anchorKey(anchor))
  }, [project.characters, scene, anchor, t])
  const quote = (
    <div className="beat-at-point">
      <strong>{moment?.label ?? t("bdScene")}</strong>
      <bdi className="ellipsis">
        {sceneLabel(scene, project.scenes.indexOf(scene))} · {scene.title}
      </bdi>
      {moment?.detail && <p dir="auto">{moment.detail}</p>}
      {anchor?.kind === "choice" && (
        <small>
          <GitBranch />
          {t("baExit")}
        </small>
      )}
    </div>
  )
  const all = project.storylines ?? []
  const story = all.find((s) => s.id === scope)
  const choosing = browse || !linked.length
  const at = (row: Entry) =>
    row.scene
      ? [row.label + " · " + row.scene.title, row.caption ?? t("bdScene")].join(" · ")
      : t("arcUnplaced")
  const submit = (story: Storyline, id?: string) => {
    props.save(setStoryline(project, story), story.id)
    select(id ?? "")
    show(false)
    edit(undefined)
    search("")
    filter("")
  }
  const link = (row: Entry) => submit(placeBeat(row.story, row.beat.id, scene, anchor), row.beat.id)
  const dismiss = () => edit(undefined)
  const record = form && form.kind !== "new" ? index.byId.get(form.id) : undefined
  if (!accepts(scene, anchor))
    return (
      <Popup title={t("cbBeats")} close={close}>
        {t("staleEdit")}
      </Popup>
    )
  const canBrowse = index.entries.length > linked.length
  return (
    <>
      <Modal.Backdrop
        isOpen
        onOpenChange={(v) => {
          if (!v) close()
        }}
      >
        <Modal.Container size="lg" placement="center" scroll="inside" className="beat-at-shell">
          <Modal.Dialog className="beat-at-ledger" aria-label={t("cbBeats")}>
            <div className="beat-at-head">
              {choosing && !!linked.length ? (
                <Icon label={t("back")} run={() => show(false)}>
                  <ArrowLeft />
                </Icon>
              ) : (
                <Layers3 />
              )}
              <Modal.Heading>{t(choosing && linked.length ? "btAtExisting" : "cbBeats")}</Modal.Heading>
              <Icon label={t("close")} run={close}>
                <X />
              </Icon>
            </div>
            <Modal.Body>
              {quote}
              {choosing ? (
                !index.entries.length ? (
                  <p className="beat-at-empty">{t("btAtEmpty")}</p>
                ) : (
                  <>
                    <div className="beat-at-tools">
                      <WorldSearch label={t("ctFind")} value={query} update={search} />
                      <Menu
                        label={t("ctFilter")}
                        style="beat-at-scope"
                        items={[
                          { id: "+", label: t("ctAllStories") },
                          ...all.map((s) => ({
                            id: s.id,
                            label: s.title,
                            icon: <i className="beat-at-dot" style={{ background: s.color }} />,
                          })),
                        ]}
                        select={(id) => filter(id === "+" ? "" : id)}
                      >
                        <span className="ellipsis" dir="auto">
                          {story?.title ?? t("ctAllStories")}
                        </span>
                        <ChevronDown />
                      </Menu>
                    </div>
                    <h3>
                      {t("btAtExisting")} · {candidates.length}
                    </h3>
                    {!candidates.length && <p className="beat-at-empty">{t("ctNone")}</p>}
                    <Windowed
                      key={JSON.stringify([query, scope])}
                      label={t("ctAll")}
                      items={candidates}
                      size={8}
                    >
                      {(row) => {
                        const { beat, story } = row
                        const move = needsMove(beat, place)
                        return (
                          <div key={beat.id} className="beat-at-row">
                            <div className="beat-at-info">
                              <small>
                                <i className="beat-at-dot" style={{ background: story.color }} />
                                {story.title} · {number(row.index)}
                              </small>
                              <strong dir="auto">{beat.title}</strong>
                              <span dir="auto">{at(row)}</span>
                            </div>
                            <Button
                              size="sm"
                              variant={move ? "ghost" : "tertiary"}
                              aria-label={
                                t(move ? "cbMoveHere" : "btAtLink") + " · " + beat.title + " · " + story.title
                              }
                              onPress={() => (move ? edit({ kind: "move", id: beat.id }) : link(row))}
                            >
                              {!move && <Link2 />}
                              {t(move ? "cbMoveHere" : "btAtLink")}
                            </Button>
                          </div>
                        )
                      }}
                    </Windowed>
                  </>
                )
              ) : (
                <>
                  <h3>
                    {t("btAtHere")} · {linked.length}
                  </h3>
                  <Windowed
                    key={recent}
                    label={t("btAtHere")}
                    items={linked}
                    size={6}
                    initialIndex={linked.findIndex((row) => row.beat.id === recent)}
                  >
                    {(row) => {
                      const { story, beat } = row
                      const name = " · " + beat.title + " · " + story.title
                      return (
                        <div key={beat.id} className="beat-at-linked">
                          <div className="beat-at-info">
                            <small>
                              <i className="beat-at-dot" style={{ background: story.color }} />
                              {story.title} · {number(row.index)}
                            </small>
                            <strong dir="auto" tabIndex={-1} ref={beat.id === recent ? focusLinked : undefined}>
                              {beat.title}
                            </strong>
                            {beat.description && <span dir="auto">{beat.description}</span>}
                            <Connections row={row} index={index} />
                          </div>
                          <div className="row beat-at-actions">
                            <StatusIcon status={beat.status} />
                            {index.entries.length > 1 && (
                              <Button
                                size="sm"
                                variant="ghost"
                                aria-label={t(beat.payoff ? "ctEdit" : "ctNew") + name}
                                onPress={() => edit({ kind: "payoff", id: beat.id })}
                              >
                                <Waypoints />
                                {t(beat.payoff ? "ctEdit" : "ctNew")}
                              </Button>
                            )}
                            <span className="spacer" />
                            {anchor && (
                              <Icon
                                label={t("btAtKeep") + name}
                                run={() => edit({ kind: "whole", id: beat.id })}
                              >
                                <Unlink />
                              </Icon>
                            )}
                            <Icon
                              label={t("arcEditBeat") + name}
                              run={() => edit({ kind: "edit", id: beat.id })}
                            >
                              <Pencil />
                            </Icon>
                          </div>
                        </div>
                      )
                    }}
                  </Windowed>
                </>
              )}
            </Modal.Body>
            <Modal.Footer>
              {!choosing && canBrowse && (
                <Button size="sm" variant="secondary" onPress={() => show(true)}>
                  <Link2 />
                  {t("btAtExisting")}
                </Button>
              )}
              <Button size="sm" onPress={() => edit({ kind: "new" })}>
                <Plus />
                {t("arcAddBeat")}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {form?.kind === "new" && (
        <NewBeat
          {...props}
          quote={quote}
          preferred={scope || preferredStory(all, scene, props.preferred)?.id || ""}
          close={dismiss}
          save={(next) => {
            const added = next.beats.find((b) => !index.byId.has(b.id))
            submit(next, added?.id)
          }}
        />
      )}
      {record && form?.kind === "edit" && (
        <BeatForm
          project={project}
          story={record.story}
          value={record.beat}
          columns={project.scenes.map((scene, index) => ({ scene, index }))}
          close={dismiss}
          save={(s) => submit(s, record.beat.id)}
        />
      )}
      {record && form?.kind === "payoff" && (
        <PayoffEditor
          project={project}
          story={record.story}
          beat={record.beat}
          reading={project.scenes.some((s) => s.choices.length) ? "paths" : "outline"}
          close={dismiss}
          save={(s) => submit(s, record.beat.id)}
        />
      )}
      {record && (form?.kind === "move" || form?.kind === "whole") && (
        <Popup
          title={t(form.kind === "move" ? "btAtMove" : "btAtKeep")}
          close={dismiss}
          button={t(form.kind === "move" ? "cbMoveHere" : "btAtKeep")}
          submit={() =>
            form.kind === "whole" ? submit(placeBeat(record.story, record.beat.id, scene)) : link(record)
          }
        >
          <div className="beat-at-confirm">
            <small>{record.story.title}</small>
            <strong dir="auto">{record.beat.title}</strong>
            <span dir="auto">{at(record)}</span>
            <ArrowDown />
            {form.kind === "move" ? (
              quote
            ) : (
              <div className="beat-at-point">
                <strong>{t("bdScene")}</strong>
                <bdi>{scene.title}</bdi>
              </div>
            )}
            <p>{t("btAtMoveHint")}</p>
            <Connections row={record} index={index} />
          </div>
        </Popup>
      )}
    </>
  )
}
