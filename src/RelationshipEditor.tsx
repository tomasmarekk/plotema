import { useMemo, useState } from "react"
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
import { ArrowLeftRight, ArrowRight, Check, ChevronDown, GitBranch, Link2, Trash2, X } from "lucide-react"
import { useT } from "./i18n"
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
  save: (next: Project, link?: Relationship, turn?: RelationshipTurn) => void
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
}: {
  label: string
  items: Option[]
  selected: string
  change: (id: string) => void
  scene?: boolean
}) {
  const t = useT()
  const [query, search] = useState("")
  const [count, show] = useState(batch)
  const { visible, current } = useMemo(() => {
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
  }, [items, selected, query, count])
  return (
    <div className="re-lookup">
      <ComboBox
        fullWidth
        allowsEmptyCollection
        items={visible}
        value={selected || null}
        isDisabled={!items.length}
        isInvalid={current?.occupied}
        onOpenChange={(open) => {
          if (!open) {
            search("")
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
            placeholder={t(scene ? "relUnplaced" : "castSearch")}
            autoComplete="off"
            onFocus={(event) => event.target.select()}
            onInput={(event) => {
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
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 60)
              show((n) => Math.min(items.length, n + batch))
          }}
        >
          <ListBox<Option> renderEmptyState={() => t("noResults")}>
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

function Editor({ project, edit, save, close }: Props) {
  const t = useT()
  const [original] = useState(() => initialData(project, edit))
  const { link, linkId, row } = original
  const [draft, setDraft] = useState(original.draft)
  const [confirm, ask] = useState<"delete" | "discard">()
  const patch = (change: Partial<typeof draft>) => setDraft((prev) => ({ ...prev, ...change }))
  const turn = edit.kind === "turn"
  const title = t(turn ? (edit.id ? "relEditTurn" : "relAddTurn") : edit.id ? "relEdit" : "relNew")
  const remove = t(turn ? "relDeleteTurn" : "relDelete")
  const { from, to, label, description, tone, sceneId } = draft
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c])), [project.characters])
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const peers = useMemo(() => {
    if (link) return
    const people = project.characters.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      detail: c.profile?.role,
    }))
    return { from: people.filter((c) => c.id !== to), to: people.filter((c) => c.id !== from) }
  }, [project.characters, link, from, to])
  const scenes = useMemo(() => {
    if (!turn) return []
    const used = new Map(
      link?.turns
        ?.filter((item) => item.sceneId && item.id !== edit.id)
        .map((item) => [item.sceneId, item.label]),
    )
    return project.scenes.map((s, i) => ({
      id: s.id,
      name: sceneLabel(s, i) + " · " + s.title,
      occupied: used.has(s.id),
      detail: used.get(s.id) ?? s.heading,
    }))
  }, [turn, edit.id, link, project.scenes])
  const placed = useMemo(() => scenes.find((s) => s.id === sceneId), [scenes, sceneId])
  const relationships = project.relationships ?? []
  const stale =
    project.id !== original.projectId ||
    (!!linkId && (!link || relationships.find((r) => r.id === linkId) !== link)) ||
    (!!edit.id && !row)
  const length = Array.from(label).length
  const invalid = !label.trim() || length > 240 || /\p{Cc}/u.test(label)
  const validPair = from !== to && cast.has(from) && cast.has(to)
  const issue =
    stale || (sceneId && !placed)
      ? "staleEdit"
      : !validPair
        ? "castRelationHint"
        : placed?.occupied
          ? "relOccupied"
          : invalid && label
            ? "relLabelLimit"
            : undefined
  function leave() {
    if (confirm) return
    if (JSON.stringify(draft) !== JSON.stringify(original.draft)) ask("discard")
    else close()
  }
  function commit(next: Relationship, item?: RelationshipTurn) {
    save(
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
    if (turn) commit({ ...link, turns: link.turns?.filter((item) => item !== row) })
    else save({ ...project, relationships: relationships.filter((r) => r !== link) })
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
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={!!confirm}
      onOpenChange={(v) => {
        if (!v) leave()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="re-editor" aria-label={title}>
          <div className="re-head">
            {turn ? <GitBranch size={16} /> : <Link2 size={16} />}
            <Modal.Heading>{title}</Modal.Heading>
            <Icon label={t("close")} run={leave}>
              <X />
            </Icon>
          </div>
          <div className="re-scroll">
            <section className="re-context">
              <div className="re-pair" data-fixed={!!link}>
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
                  <Lookup
                    scene
                    label={t("scene")}
                    selected={sceneId}
                    items={scenes}
                    change={(sceneId) => patch({ sceneId })}
                  />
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
            </div>
          </div>
          <div className="re-foot">
            {row && (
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
            )}
            <Button size="sm" variant="tertiary" onPress={leave}>
              {t("cancel")}
            </Button>
            <Button size="sm" onPress={submit} isDisabled={!!issue || invalid}>
              {t("save")}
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
