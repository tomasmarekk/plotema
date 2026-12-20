import { useState } from "react"
import { Checkbox, ComboBox, Input, Label, ListBox, NumberField } from "@heroui/react"
import { ChevronDown, ChevronUp, Folder } from "lucide-react"
import {
  type OutlineItem,
  type OutlineGroup,
  type Project,
  groupKinds,
  uid,
  type GroupKind,
  makeScene,
} from "./model"
import { useT } from "./i18n"
import { Field, Picker, Popup } from "./ui"
import {
  validTitle,
  destinations,
  groupHeight,
  groupIndex,
  groupLimit,
  identify,
  insertScene,
  locate,
  maxGroupDepth,
  outlineTree,
  putGroup,
  relocate,
  sceneCapacity,
  siblings,
  ungroup,
  type GroupEntry,
} from "./outline"

export type OutlineDialog =
  | { mode: "newGroup" | "newScene"; parent: string }
  | { mode: "editGroup" | "ungroup"; group: OutlineGroup }
  | { mode: "moveTo"; item: OutlineItem }

export function GroupField({
  label,
  root,
  choices,
  value,
  select,
}: {
  root?: string | false
  label?: string
  choices: GroupEntry[]
  value: string
  select: (id: string) => void
}) {
  const t = useT()
  const items = [
    ...(root === false ? [] : [{ id: "+", name: root ?? t("groupRoot") }]),
    ...choices.map(({ group, path }) => ({ id: group.id, name: path.join(" / ") })),
  ]
  return (
    <ComboBox
      fullWidth
      defaultItems={items}
      value={value || "+"}
      onChange={(v) => {
        if (v !== null) select(root !== false && v === "+" ? "" : String(v))
      }}
    >
      <Label>{label ?? t("parentGroup")}</Label>
      <ComboBox.InputGroup>
        <Input />
        <ComboBox.Trigger>
          <ChevronDown size={16} />
        </ComboBox.Trigger>
      </ComboBox.InputGroup>
      <ComboBox.Popover>
        <ListBox<{ id: string; name: string }>>
          {(item) => (
            <ListBox.Item id={item.id} textValue={item.name}>
              <Folder size={14} />
              <span className="ellipsis" title={item.name}>
                {item.name}
              </span>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  )
}
function CheckField({
  label,
  checked,
  select,
}: {
  label: string
  checked: boolean
  select: (v: boolean) => void
}) {
  return (
    <Checkbox isSelected={checked} onChange={select}>
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        <Label>{label}</Label>
      </Checkbox.Content>
    </Checkbox>
  )
}

export function GroupDialog({
  project,
  dialog,
  save,
  close,
}: {
  project: Project
  dialog: OutlineDialog
  save: (project: Project, item?: OutlineItem) => void
  close: () => void
}) {
  const t = useT(),
    tree = outlineTree(project)
  const groups = groupIndex(tree)
  const group = "group" in dialog ? dialog.group : undefined
  const editing = "item" in dialog ? dialog.item : group
  const current = editing ? locate(tree, editing) : undefined
  const [parent, choose] = useState("parent" in dialog ? dialog.parent : (current?.parent ?? ""))
  const [title, name] = useState(group?.title ?? "")
  const [kind, pick] = useState<GroupKind>(group?.kind ?? (parent ? "sequence" : "chapter"))
  const [summary, describe] = useState(group?.summary ?? "")
  const [wrap, include] = useState(false)
  const [link, connect] = useState(false)
  const [first, from] = useState(0),
    [last, to] = useState(0)
  const [position, place] = useState((current?.index ?? 0) + 1)
  const list = siblings(tree, parent) ?? []
  const titles = new Map(project.scenes.map((s) => [s.id, s.title]))
  const itemName = (node: OutlineItem) => (node.type === "group" ? node.title : (titles.get(node.id) ?? ""))
  const path = groups.find((e) => e.group.id === parent)
  if (dialog.mode === "ungroup")
    return (
      <Popup
        title={t("ungroup") + " · " + dialog.group.title}
        button={t("ungroup")}
        close={close}
        submit={() => save(ungroup(project, dialog.group.id))}
      >
        {t("ungroupHelp")}
      </Popup>
    )
  if (dialog.mode === "moveTo" && current) {
    const moving = dialog.item
    const peers = list.filter((n) => identify(n) !== identify(moving))
    const invalid = !Number.isInteger(position) || position < 1 || position > peers.length + 1
    const index = position - 1 + (parent === current.parent && position - 1 > current.index ? 1 : 0)
    return (
      <Popup
        title={t("moveTo") + " · " + itemName(moving)}
        close={close}
        button={t("moveItem")}
        disabled={invalid || (parent === current.parent && position === current.index + 1)}
        submit={() => save(relocate(project, moving, { parent, index }), moving)}
      >
        <GroupField
          choices={destinations(tree, moving)}
          value={parent}
          select={(id) => {
            choose(id)
            place(id === current.parent ? current.index + 1 : (siblings(tree, id)?.length ?? 0) + 1)
          }}
        />
        <NumberField fullWidth minValue={1} maxValue={peers.length + 1} value={position} onChange={place}>
          <Label>
            {t("position")} · {peers.length + 1}
          </Label>
          <NumberField.Group>
            <NumberField.DecrementButton />
            <NumberField.Input />
            <NumberField.IncrementButton />
          </NumberField.Group>
        </NumberField>
        {!invalid && (
          <div className="outline-placement">
            {position > 1 && (
              <small className="row">
                <ChevronUp size={14} />
                {itemName(peers[position - 2])}
              </small>
            )}
            <strong>
              {position} · {itemName(moving)}
            </strong>
            {position <= peers.length && (
              <small className="row">
                <ChevronDown size={14} />
                {itemName(peers[position - 1])}
              </small>
            )}
          </div>
        )}
        <small>{t("moveHint")}</small>
      </Popup>
    )
  }
  if (dialog.mode === "newScene") {
    if (project.scenes.length >= sceneCapacity(project))
      return (
        <Popup title={t("newScene")} close={close}>
          <p role="alert">{t("sceneLimitReached")}</p>
        </Popup>
      )
    const previous = project.scenes[path ? path.start + path.count - 1 : project.scenes.length - 1]
    const canLink = !!previous && !previous.choices.length && (!parent || !!path?.count)
    return (
      <Popup
        title={t("newScene")}
        button={t("create")}
        close={close}
        disabled={!validTitle(title) || (!!parent && !path)}
        submit={() => {
          const s = makeScene(title.trim())
          const next = insertScene(project, s, { parent, index: list.length }, canLink && link)
          if (next !== project) save(next, { type: "scene", id: s.id })
        }}
      >
        <Field label={t("title")} required focus value={title} change={name} />
        <GroupField
          choices={groups}
          value={parent}
          select={(id) => {
            choose(id)
            connect(false)
          }}
        />
        {canLink && <CheckField label={t("link") + " · " + previous.title} checked={link} select={connect} />}
      </Popup>
    )
  }
  const includeRange = !group && wrap && list.length > 0
  const depth = path?.path.length ?? 0
  const tooDeep =
    depth >= maxGroupDepth ||
    (includeRange && list.slice(first, last + 1).some((n) => depth + 1 + groupHeight(n) > maxGroupDepth))
  const tooMany = !group && groups.length >= groupLimit
  const option = (start: number) =>
    Object.fromEntries(
      list.slice(start).map((n, i) => [String(start + i), start + i + 1 + " · " + itemName(n)]),
    )
  return (
    <Popup
      title={t(group ? "editGroup" : "newGroup")}
      close={close}
      button={t(group ? "save" : "create")}
      disabled={!validTitle(title) || tooDeep || tooMany}
      submit={() => {
        const node: OutlineGroup = {
          type: "group",
          kind,
          title: title.trim(),
          id: group?.id ?? uid(),
          summary,
          children: group?.children ?? [],
        }
        save(putGroup(project, node, parent, includeRange ? [first, last] : undefined), node)
      }}
    >
      <Field label={t("title")} required focus value={title} change={name} />
      <Picker
        label={t("type")}
        value={kind}
        change={(v) => pick(v as GroupKind)}
        options={Object.fromEntries(groupKinds.map((k) => [k, t(k)]))}
      />
      {!group && (
        <GroupField
          choices={groups.filter((e) => e.path.length < maxGroupDepth)}
          value={parent}
          select={(id) => {
            choose(id)
            from(0)
            to(0)
            include(false)
          }}
        />
      )}
      <Field label={t("synopsis")} value={summary} change={describe} multi />
      {!group && !!list.length && <CheckField label={t("includeRange")} checked={wrap} select={include} />}
      {includeRange && (
        <div className="pair">
          <Picker
            label={t("firstItem")}
            value={String(first)}
            change={(id) => {
              from(Number(id))
              to(Math.max(last, Number(id)))
            }}
            options={option(0)}
          />
          <Picker
            label={t("lastItem")}
            value={String(last)}
            change={(id) => to(Number(id))}
            options={option(first)}
          />
        </div>
      )}
      {(tooDeep || tooMany) && <p role="alert">{t(tooMany ? "outlineLimit" : "maxDepth")}</p>}
    </Popup>
  )
}
