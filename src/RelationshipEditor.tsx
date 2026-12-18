import { useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  Button,
  ComboBox,
  Input,
  Label,
  ListBox,
  Modal,
  TextArea,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from "@heroui/react"
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  ChevronDown,
  Download,
  GitBranch,
  Link2,
  Trash2,
  Unlink,
  X,
} from "lucide-react"
import { failure, useT } from "./i18n"
import { download } from "./api"
import { SceneLookup, type SceneRow } from "./SceneLookup"
import { Portrait } from "./CastPortrait"
import {
  sceneLabel,
  uid,
  type Project,
  type Relationship,
  type RelationshipTone,
  type RelationshipTurn,
} from "./model"
import { toneColors, toneKeys } from "./relationshipModel"
import { Icon, Popup } from "./ui"
import "./relationshipEditor.css"

export type RelationshipEdit =
  | { kind: "relationship"; from: string; to?: string; id?: string }
  | { kind: "turn"; relationshipId: string; sceneId?: string; id?: string }

type Props = {
  project: Project
  edit: RelationshipEdit
  close: () => void
  save: (next: Project, link?: Relationship, turn?: RelationshipTurn) => void | Promise<void>
  paged?: {
    current: SceneRow
    locations: Map<string, SceneRow>
    backup: { current?: object }
    stale: boolean
    busy: boolean
  }
}
type Option = { id: string; name: string; detail?: string; color?: string; occupied?: boolean }
const tones = Object.keys(toneKeys) as RelationshipTone[]
const batch = 64

export function Lookup({
  label,
  items,
  selected,
  change,
  scene,
  remote,
}: {
  label: string
  items: Option[]
  selected: string
  change: (id: string) => void
  scene?: boolean
  remote?: {
    current: Option
    query: string
    loading: boolean
    search: (value: string) => void
    more: () => void
  }
}) {
  const t = useT()
  const [query, search] = useState("")
  const [count, show] = useState(batch)
  const { visible, current } = useMemo(() => {
    if (remote) return { current: remote.current, visible: items }
    const current = items.find((item) => item.id === selected)
    const term = query.trim().toLocaleLowerCase()
    const visible: Option[] = []
    for (const item of items) {
      if (
        !term ||
        [item.name, item.detail, item.id].some((value) => value?.toLocaleLowerCase().includes(term))
      )
        visible.push(item)
      if (visible.length === count) break
    }
    if (!term && current && !visible.includes(current)) visible.unshift(current)
    return { visible, current }
  }, [items, selected, query, count, remote])
  return (
    <div className="re-lookup">
      <ComboBox
        fullWidth
        allowsEmptyCollection
        items={visible}
        inputValue={remote?.query}
        value={selected || null}
        isDisabled={!remote && !items.length}
        isInvalid={current?.occupied}
        onOpenChange={(open) => {
          if (!open) {
            if (remote) remote.search("")
            else search("")
            show(batch)
          }
        }}
        onChange={(id) => {
          if (id !== null) change(String(id))
        }}
      >
        <Label>{label}</Label>
        <ComboBox.InputGroup>
          {current?.color && <i className="re-dot" aria-hidden style={{ background: current.color }} />}
          <Input
            placeholder={remote?.current.name ?? t(scene ? "relUnplaced" : "castSearch")}
            aria-description={remote?.current.name}
            autoComplete="off"
            onFocus={(event) => event.target.select()}
            maxLength={remote ? 160 : undefined}
            onInput={(event) => {
              if (remote) return remote.search(event.currentTarget.value)
              search(event.currentTarget.value)
              show(batch)
            }}
          />
          <ComboBox.Trigger>
            <ChevronDown size={15} />
          </ComboBox.Trigger>
        </ComboBox.InputGroup>
        <ComboBox.Popover
          className="re-options"
          onScrollCapture={(event) => {
            const el = event.target as HTMLElement
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 60) {
              if (remote) remote.more()
              else show((n) => Math.min(items.length, n + batch))
            }
          }}
        >
          <ListBox<Option> renderEmptyState={() => t(remote?.loading ? "loading" : "noResults")}>
            {(option) => (
              <ListBox.Item id={option.id} textValue={option.name} isDisabled={option.occupied}>
                {option.color && <i className="re-dot" aria-hidden style={{ background: option.color }} />}
                <div className="re-option">
                  <bdi className="ellipsis" title={option.name}>
                    {option.name}
                  </bdi>
                  {!!option.detail && (
                    <small className="ellipsis" title={option.detail}>
                      {option.detail}
                    </small>
                  )}
                </div>
                <ListBox.ItemIndicator />
              </ListBox.Item>
            )}
          </ListBox>
        </ComboBox.Popover>
      </ComboBox>
      {scene && selected && (
        <Icon label={t("clear") + " · " + label} run={() => change("")}>
          <X />
        </Icon>
      )}
    </div>
  )
}

function Tone({ tone, change }: { tone?: RelationshipTone; change: (value?: RelationshipTone) => void }) {
  const t = useT()
  return (
    <div className="re-tone">
      <div className="re-title">{t("relTone")}</div>
      <ToggleButtonGroup
        aria-label={t("relTone")}
        size="sm"
        isDetached
        selectionMode="single"
        selectedKeys={tone ? [tone] : []}
        onSelectionChange={(keys) => change(Array.from(keys)[0] as RelationshipTone | undefined)}
      >
        {tones.map((value) => (
          <ToggleButton id={value} key={value}>
            <i className="re-dot" aria-hidden style={{ background: toneColors[value] }} />
            {t(toneKeys[value])}
            {tone === value && <Check size={13} aria-hidden />}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {tone ? (
        <Icon label={t("clear") + " · " + t("relTone")} run={() => change()}>
          <X />
        </Icon>
      ) : (
        <small>{t("wtUnset")}</small>
      )}
    </div>
  )
}

function initialData(project: Project, edit: RelationshipEdit) {
  const linkId = edit.kind === "turn" ? edit.relationshipId : edit.id
  const link = project.relationships?.find((item) => item.id === linkId)
  const turn = edit.kind === "turn" ? link?.turns?.find((item) => item.id === edit.id) : undefined
  const row = edit.kind === "turn" ? turn : link
  // Existing direction belongs to the link, regardless of which character opened the dialog.
  const from = link?.from ?? (edit.kind === "relationship" ? edit.from : "")
  const to =
    link?.to ??
    (edit.kind === "relationship" ? edit.to : undefined) ??
    project.characters.find((c) => c.id !== from)?.id ??
    ""
  return {
    projectId: project.id,
    link,
    linkId,
    row,
    draft: {
      from,
      to,
      label: row?.label ?? "",
      description: row?.description ?? "",
      tone: row?.tone,
      sceneId: edit.kind === "turn" ? ((turn ? turn.sceneId : edit.sceneId) ?? "") : "",
    },
  }
}

export function RelationshipEditor(props: Props) {
  return <Editor key={JSON.stringify(props.edit)} {...props} />
}

function Editor({ project, edit, save, close, paged }: Props) {
  const t = useT()
  const [original] = useState(() => initialData(project, edit))
  const { link, linkId, row } = original
  const [draft, setDraft] = useState(original.draft)
  const [confirm, ask] = useState<"delete" | "discard">()
  const [picking, choose] = useState(false)
  const [picked, pick] = useState<SceneRow>()
  const [error, fail] = useState<unknown>()
  const sending = useRef(false)
  const patch = (change: Partial<typeof draft>) => setDraft((prev) => ({ ...prev, ...change }))
  const turn = edit.kind === "turn"
  const title = t(turn ? (edit.id ? "relEditTurn" : "relAddTurn") : edit.id ? "relEdit" : "relNew")
  const remove = t(turn ? "relDeleteTurn" : "relDelete")
  const { from, to, label, description, tone, sceneId } = draft
  const changed = JSON.stringify(draft) !== JSON.stringify(original.draft)
  useLayoutEffect(() => {
    if (!paged || !changed) return
    // Keep only the writer's own changes if project access is revoked.
    const fields = Object.fromEntries(
      Object.entries(draft)
        .filter(([key, value]) => Reflect.get(original.draft, key) !== value)
        .map(([key, value]) => [key, value ?? null]),
    )
    paged.backup.current = { id: project.id, revision: project.revision, edit, fields }
    function requestClose(event: Event) {
      event.preventDefault()
      if (!sending.current && !paged?.busy) {
        choose(false)
        ask("discard")
      }
    }
    window.addEventListener("plotema:before-close", requestClose)
    return () => {
      window.removeEventListener("plotema:before-close", requestClose)
      paged.backup.current = undefined
    }
  }, [changed, paged, project.id, project.revision, edit, original, draft])
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c])), [project.characters])
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const peers = useMemo(() => {
    if (link || paged) return
    const people = project.characters.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      detail: c.profile?.role,
    }))
    return { from: people.filter((c) => c.id !== to), to: people.filter((c) => c.id !== from) }
  }, [project.characters, link, from, to, paged])
  const used = useMemo(
    () =>
      new Map(
        link?.turns
          ?.filter((item) => item.sceneId && item.id !== edit.id)
          .map((item) => [item.sceneId!, item.label]),
      ),
    [link, edit.id],
  )
  const scenes = useMemo(() => {
    if (!turn || paged) return []
    return project.scenes.map((s, i) => ({
      id: s.id,
      name: sceneLabel(s, i) + " · " + s.title,
      occupied: used.has(s.id),
      detail: used.get(s.id) ?? s.heading,
    }))
  }, [turn, used, project.scenes, paged])
  const placed = useMemo(() => scenes.find((s) => s.id === sceneId), [scenes, sceneId])
  const spot = picked?.id === sceneId ? picked : paged?.locations.get(sceneId)
  const relationships = project.relationships ?? []
  const stale =
    !!paged?.stale ||
    project.id !== original.projectId ||
    (!!linkId && (!link || relationships.find((r) => r.id === linkId) !== link)) ||
    (!!edit.id && !row)
  const length = Array.from(label).length
  const invalid = !label.trim() || length > 240 || /\p{Cc}/u.test(label)
  const validPair = from !== to && cast.has(from) && cast.has(to)
  const issue =
    stale || (sceneId && !placed && !spot)
      ? "staleEdit"
      : !validPair
        ? "castRelationHint"
        : used.has(sceneId)
          ? "relOccupied"
          : invalid && label
            ? "relLabelLimit"
            : undefined
  function leave() {
    if (confirm || sending.current || paged?.busy) return
    if (changed) ask("discard")
    else close()
  }
  async function persist(next: Project, link?: Relationship, item?: RelationshipTurn) {
    if (sending.current || stale || paged?.busy) return
    sending.current = true
    fail(undefined)
    try {
      await save(next, link, item)
    } catch (e) {
      ask(undefined)
      fail(e)
    } finally {
      sending.current = false
    }
  }
  function commit(next: Relationship, item?: RelationshipTurn) {
    return persist(
      {
        ...project,
        relationships: link ? relationships.map((r) => (r === link ? next : r)) : [...relationships, next],
      },
      next,
      item,
    )
  }
  function submit() {
    if (issue || invalid || confirm) return
    const fields = { id: row?.id ?? uid(), label: label.trim(), description, tone }
    if (!turn) return commit({ ...link, ...fields, from, to })
    if (!link) return
    const next = { ...row, ...fields, sceneId: sceneId || undefined }
    const turns = link.turns ?? []
    commit(
      { ...link, turns: row ? turns.map((item) => (item === row ? next : item)) : [...turns, next] },
      next,
    )
  }
  function erase() {
    if (stale || !link || !row) return
    if (turn) return commit({ ...link, turns: link.turns?.filter((item) => item !== row) })
    return persist({ ...project, relationships: relationships.filter((r) => r !== link) })
  }
  function person(side: "from" | "to") {
    const label = t(side === "from" ? "relFrom" : "relTo")
    const id = draft[side]
    if (peers)
      return (
        <Lookup
          label={label}
          items={peers[side]}
          selected={id}
          change={(value) => patch({ [side]: value })}
        />
      )
    const c = cast.get(id)
    return (
      c && (
        <div className="re-person">
          <Portrait character={c} assets={assets} />
          <div>
            <small>{label}</small>
            <bdi title={c.name} className="ellipsis">
              {c.name}
            </bdi>
          </div>
        </div>
      )
    )
  }
  if (picking && paged)
    return (
      <Popup title={t("relPlacement")} close={() => choose(false)}>
        <SceneLookup
          id={project.id}
          revision={project.revision}
          start={sceneId || paged.current.id}
          selected={sceneId}
          occupied={used}
          label={t("relChooseScene")}
          fail={fail}
          pick={(scene) => {
            pick(scene)
            patch({ sceneId: scene.id })
            choose(false)
          }}
        />
        {!!error && <p role="alert">{failure(t, error)}</p>}
      </Popup>
    )
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={!!confirm || paged?.busy}
      onOpenChange={(v) => {
        if (!v) leave()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="re-editor" aria-label={title}>
          <div className="re-head" inert={paged?.busy}>
            {turn ? <GitBranch size={16} /> : <Link2 size={16} />}
            <Modal.Heading>{title}</Modal.Heading>
            <Icon label={t("close")} run={leave}>
              <X />
            </Icon>
          </div>
          <div className="re-scroll" inert={paged?.busy}>
            <section className="re-context">
              <div className="re-pair" data-fixed={!!link || !!paged}>
                {person("from")}
                {turn ? (
                  <ArrowRight size={17} aria-hidden />
                ) : (
                  <Icon label={t("castReverse")} run={() => patch({ from: to, to: from })}>
                    <ArrowLeftRight />
                  </Icon>
                )}
                {person("to")}
              </div>
              {turn && link && (
                <div className="re-base">
                  <small>{t("relBase")}</small>
                  {link.tone && (
                    <i
                      className="re-dot"
                      title={t(toneKeys[link.tone])}
                      style={{ background: toneColors[link.tone] }}
                    />
                  )}
                  <bdi className="ellipsis" title={link.label}>
                    {link.label}
                  </bdi>
                </div>
              )}
            </section>
            <div className="re-fields">
              {turn && (
                <section className="re-scene">
                  {paged ? (
                    <>
                      <div className="re-title">{t("scene")}</div>
                      <div className="row sk-placement">
                        <Button
                          variant="secondary"
                          isDisabled={stale}
                          onPress={() => {
                            fail(undefined)
                            choose(true)
                          }}
                        >
                          <Link2 size={15} />
                          <span className="ellipsis">
                            {spot
                              ? (spot.number || spot.position + 1) + " · " + spot.title
                              : t("relUnplaced")}
                          </span>
                        </Button>
                        {sceneId && (
                          <Icon label={t("clear") + " · " + t("scene")} run={() => patch({ sceneId: "" })}>
                            <Unlink />
                          </Icon>
                        )}
                      </div>
                    </>
                  ) : (
                    <Lookup
                      scene
                      label={t("scene")}
                      selected={sceneId}
                      items={scenes}
                      change={(sceneId) => patch({ sceneId })}
                    />
                  )}
                  <small>{t("relOnePerScene")}</small>
                </section>
              )}
              <TextField
                fullWidth
                autoFocus
                value={label}
                onChange={(label) => patch({ label })}
                isInvalid={invalid && !!label}
              >
                <div className="re-caption">
                  <Label>{t(turn ? "relTurn" : "castRelation")}</Label>
                  <small>{length} / 240</small>
                </div>
                <Input
                  dir="auto"
                  aria-required
                  autoComplete="off"
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) submit()
                  }}
                />
              </TextField>
              <Tone tone={tone} change={(tone) => patch({ tone })} />
              <TextField fullWidth value={description} onChange={(description) => patch({ description })}>
                <Label>{t("description")}</Label>
                <TextArea rows={3} dir="auto" />
              </TextField>
              {issue && <p role="alert">{t(issue)}</p>}
              {!!error && !stale && <p role="alert">{failure(t, error)}</p>}
            </div>
          </div>
          <div className="re-foot" inert={paged?.busy}>
            {paged && stale && changed ? (
              <Button
                size="sm"
                variant="secondary"
                onPress={() =>
                  void download(title, "txt", JSON.stringify(paged.backup.current, null, 2)).catch(fail)
                }
              >
                <Download size={14} />
                {t("export")}
              </Button>
            ) : (
              row && (
                <Button
                  size="sm"
                  aria-label={remove}
                  variant="ghost"
                  className="re-delete"
                  onPress={() => ask("delete")}
                  isDisabled={stale}
                >
                  <Trash2 />
                  <span>{t("delete")}</span>
                </Button>
              )
            )}
            <Button size="sm" variant="tertiary" onPress={leave}>
              {t("cancel")}
            </Button>
            <Button size="sm" onPress={submit} isDisabled={!!issue || invalid || paged?.busy}>
              {t(paged?.busy ? "saving" : "save")}
            </Button>
          </div>
          {confirm === "delete" && row && (
            <Popup
              title={remove}
              close={() => ask(undefined)}
              button={t("delete")}
              danger
              disabled={stale}
              submit={erase}
            >
              <bdi className="re-removal">{row.label}</bdi>
              <p>{t(turn ? "relRemoveTurnHint" : "relRemoveHint")}</p>
              {stale && <p role="alert">{t("staleEdit")}</p>}
            </Popup>
          )}
          {confirm === "discard" && (
            <Popup
              title={t("unsaved")}
              close={() => ask(undefined)}
              button={t("recDrop")}
              danger
              submit={close}
            >
              <p>{t("relDiscard")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
