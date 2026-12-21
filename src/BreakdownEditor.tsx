import { useMemo, useState, type ReactNode } from "react"
import { Button, Input, Label, Modal, TextArea, TextField } from "@heroui/react"
import { Box, Clapperboard, Library, Plus, TextSelect, X } from "lucide-react"
import { useT, type Translate } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import {
  sceneLabel,
  uid,
  type ProductionElement,
  type ProductionTag,
  type Project,
  type TagAnchor,
} from "./model"
import { validTitle } from "./outline"
import type { Row } from "./breakdownIndex"
import type { Scene } from "./model"
import {
  categoryLabel,
  duplicateElement,
  elementLimit,
  hasTag,
  projectCategories,
  statusLabels,
  tagLimit,
  validBreakdownNotes,
  validOwner,
  validTagAnchor,
} from "./breakdownModel"
import { Icon, Picker, Popup } from "./ui"
import "./breakdown-editor.css"

type Props = { project: Project; close: () => void; remove: () => void }
type Defaults = Partial<Pick<ProductionElement, "name" | "category" | "entryId">>

function Editor({
  title,
  children,
  close,
  save,
  disabled,
  remove,
  warning,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  save: () => void
  disabled: boolean
  remove?: () => void
  warning?: ReactNode
  wide?: boolean
}) {
  const t = useT()
  const [confirm, ask] = useState(false)
  if (confirm && remove)
    return (
      <Popup title={t("delete")} close={() => ask(false)} submit={remove} danger button={t("delete")}>
        <div className="be-warning">{warning}</div>
      </Popup>
    )
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="be-shell">
        <Modal.Dialog className="be-editor" data-wide={wide} aria-label={title}>
          <div className="be-head">
            {wide ? <TextSelect /> : <Box />}
            <Modal.Heading>{title}</Modal.Heading>
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </div>
          <div
            className="be-body"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.defaultPrevented || disabled) return
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                if (e.target instanceof HTMLInputElement && e.target.getAttribute("aria-expanded") === "true")
                  return
                e.preventDefault()
                save()
              }
            }}
          >
            {children}
          </div>
          <div className="be-footer">
            {remove && (
              <Button size="sm" className="be-remove" variant="ghost" onPress={() => ask(true)}>
                {t("delete")}
              </Button>
            )}
            <Button size="sm" variant="secondary" onPress={close}>
              {t("cancel")}
            </Button>
            <Button size="sm" isDisabled={disabled} onPress={save}>
              {t("save")}
            </Button>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Notes({ label, value, change }: { label: string; value: string; change: (text: string) => void }) {
  const t = useT()
  const valid = validBreakdownNotes(value)
  return (
    <div className="be-notes">
      <TextField fullWidth value={value} onChange={change} isInvalid={!valid}>
        <Label>{label}</Label>
        <TextArea rows={3} dir="auto" placeholder={t("notesHint")} />
      </TextField>
      {!valid && <p role="alert">{t("keNotesLimit")}</p>}
    </div>
  )
}

function worldOptions(project: Project) {
  const templates = new Map(project.world?.templates.map((item) => [item.id, item.name]))
  return (project.world?.entries ?? []).map((entry) => ({
    id: entry.id,
    label: entry.name,
    detail: [templates.get(entry.templateId), entry.aliases].filter(Boolean).join(" · "),
  }))
}

function useElement(project: Project, value?: ProductionElement, defaults?: Defaults) {
  const t = useT()
  const entries = useMemo(() => worldOptions(project), [project.world])
  const categories = useMemo(() => projectCategories(project), [project.elements])
  const [draft, write] = useState<ProductionElement>(
    () =>
      value ?? {
        id: uid(),
        name: defaults?.name ?? entries.find((e) => e.id === defaults?.entryId)?.label ?? "",
        category: defaults?.category || "Props",
        owner: "",
        status: "planned",
        notes: "",
        ...(defaults?.entryId && { entryId: defaults.entryId }),
      },
  )
  const [custom, customize] = useState(
    () => !categories.some((c) => c.toLowerCase() === draft.category.trim().toLowerCase()),
  )
  const [customName, specify] = useState(custom ? draft.category : "")
  const update = (patch: Partial<ProductionElement>) => write((d) => ({ ...d, ...patch }))
  const existing = categories.find((c) => c.toLowerCase() === draft.category.trim().toLowerCase())
  const element = {
    ...draft,
    name: draft.name.trim(),
    owner: draft.owner.trim(),
    category: existing ?? draft.category.trim(),
  }
  if (!element.entryId) delete element.entryId
  const duplicate = duplicateElement(project, element)
  const nameOk = validTitle(element.name)
  const categoryOk = validTitle(element.category)
  const ownerOk = validOwner(element.owner)
  const limit = !value && (project.elements?.length ?? 0) >= elementLimit
  const valid =
    !duplicate &&
    !limit &&
    nameOk &&
    categoryOk &&
    ownerOk &&
    validBreakdownNotes(element.notes) &&
    (!element.entryId || entries.some((e) => e.id === element.entryId))
  const options = categories.map((category, i) => ({ id: String(i), label: categoryLabel(category, t) }))
  const customId = "+"
  const fields = (
    <div className="be-fields">
      <TextField
        fullWidth
        autoFocus
        value={draft.name}
        onChange={(name) => update({ name })}
        isInvalid={duplicate || (!!draft.name && !nameOk)}
      >
        <Label>{t("name")}</Label>
        <Input dir="auto" autoComplete="off" />
      </TextField>
      <div className="be-pair">
        <Lookup
          label={t("beCategory")}
          rows={[{ id: customId, label: t("beCustom") }, ...options]}
          selected={custom ? customId : String(categories.indexOf(existing ?? draft.category))}
          choose={(id) => {
            customize(id === customId)
            update({ category: id === customId ? customName : categories[Number(id)] })
          }}
        />
        <Picker
          label={t("status")}
          value={draft.status}
          options={{ planned: t("bePlanned"), active: t("beActive"), ready: t("beReady") }}
          change={(status) => update({ status: status as ProductionElement["status"] })}
        />
      </div>
      {custom && (
        <TextField
          fullWidth
          value={customName}
          onChange={(category) => {
            specify(category)
            update({ category })
          }}
          isInvalid={!!customName && !categoryOk}
        >
          <Label>{t("beCustom")}</Label>
          <Input dir="auto" autoComplete="off" />
        </TextField>
      )}
      <div className="be-pair">
        <TextField fullWidth value={draft.owner} onChange={(owner) => update({ owner })} isInvalid={!ownerOk}>
          <Label>{t("beOwner")}</Label>
          <Input dir="auto" autoComplete="off" />
        </TextField>
        <Lookup
          label={t("beWorld")}
          rows={[{ id: "+", label: t("none") }, ...entries]}
          selected={draft.entryId || "+"}
          choose={(id) => update({ entryId: id === "+" ? undefined : id })}
        />
      </div>
      <Notes label={t("beDetails")} value={draft.notes} change={(notes) => update({ notes })} />
      {limit && <p role="alert">{t("worldLimit")}</p>}
      {duplicate && <p role="alert">{t("beDuplicate")}</p>}
      {((!!draft.name && !nameOk) || (!!draft.category && !categoryOk) || !ownerOk) && (
        <p role="alert">{t("eventNameHint")}</p>
      )}
    </div>
  )
  return { element, valid, fields }
}

export function ElementEditor({
  project,
  value,
  defaults,
  save,
  close,
  remove,
}: Props & {
  value?: ProductionElement
  defaults?: Defaults
  save: (next: ProductionElement) => void
}) {
  const t = useT()
  const { element, valid, fields } = useElement(project, value, defaults)
  const count = useMemo(
    () => project.breakdown?.filter((tag) => tag.elementId === value?.id).length ?? 0,
    [project.breakdown, value],
  )
  return (
    <Editor
      title={t(value ? "beEditElement" : "beNewElement")}
      close={close}
      remove={value && remove}
      warning={
        value && (
          <>
            <p>{t("beDeleteElement")}</p>
            <strong dir="auto">{value.name}</strong>
            <p>
              {t("beAffected")} · {count}
            </p>
          </>
        )
      }
      disabled={!valid}
      save={() => save(element)}
    >
      {fields}
    </Editor>
  )
}

function source(project: Project, anchor?: TagAnchor, sheet?: Scene, resolved?: Row) {
  if (!anchor) return
  if (resolved) {
    if (!resolved.place) return
    return { scene: resolved.place.scene, number: resolved.place.label, line: resolved.line }
  }
  if (anchor.blockId) {
    if (sheet && sheet.id === anchor.sceneId) {
      const i = project.scenes.findIndex((s) => s.id === sheet.id)
      const line = sheet.blocks.findIndex((b) => b.id === anchor.blockId)
      if (line >= 0) return { scene: sheet, number: sceneLabel(sheet, i), line: line + 1 }
    }
    for (const [i, scene] of project.scenes.entries()) {
      const line = scene.blocks.findIndex((b) => b.id === anchor.blockId)
      if (line >= 0) return { scene, number: sceneLabel(scene, i), line: line + 1 }
    }
  }
  const i = project.scenes.findIndex((s) => s.id === anchor.sceneId)
  if (i >= 0) return { scene: project.scenes[i], number: sceneLabel(project.scenes[i], i) }
}

function elementOptions(elements: ProductionElement[] | undefined, t: Translate) {
  return (elements ?? []).map((e) => ({
    id: e.id,
    label: e.name,
    detail: [categoryLabel(e.category, t), e.owner, t(statusLabels[e.status])].filter(Boolean).join(" · "),
  }))
}

export function TagEditor({
  project,
  sheet,
  resolved,
  value,
  anchor: requested,
  elementId,
  save,
  close,
  remove,
}: Props & {
  value?: ProductionTag
  sheet?: Scene
  resolved?: Row
  anchor?: TagAnchor
  elementId?: string
  save: (next: ProductionTag, element?: ProductionElement) => void
}) {
  const t = useT()
  const anchor = requested ?? value?.anchor
  const current = useMemo(() => source(project, anchor, sheet, resolved), [project, anchor, sheet, resolved])
  const [id] = useState(() => value?.id ?? uid())
  const [quantity, amount] = useState(String(value?.quantity ?? 1))
  const [notes, write] = useState(value?.notes ?? "")
  const elements = project.elements
  const [selected, select] = useState(value?.elementId ?? elementId ?? "")
  const [creating, create] = useState(!elements?.length)
  const draft = useElement(project, undefined, { name: anchor?.quote?.trim().replace(/\s+/gu, " ") })
  const existing = elements?.find((e) => e.id === selected)
  const original = value && elements?.find((e) => e.id === value.elementId)
  const attached = creating ? draft.element : existing
  const world = existing?.entryId ? project.world?.entries.find((e) => e.id === existing.entryId) : undefined
  const count = Number(quantity)
  const validCount = /^\d{1,4}$/.test(quantity) && count >= 1 && count <= 9999
  const limit = !value && (project.breakdown?.length ?? 0) >= tagLimit
  const validAnchor = anchor && validTagAnchor(anchor)
  const duplicate = !creating && existing && anchor && hasTag(project, existing.id, anchor, value?.id)
  const valid =
    validAnchor &&
    validCount &&
    validBreakdownNotes(notes) &&
    !duplicate &&
    !limit &&
    (creating ? draft.valid : !!existing)
  const title = t(value ? "beEditTag" : anchor?.blockId ? "beTag" : "beAddScene")
  const commit = () => {
    if (!valid || !attached || !anchor) return
    save({ id, elementId: attached.id, anchor, quantity: count, notes }, creating ? attached : undefined)
  }
  return (
    <Editor
      wide
      title={title}
      close={close}
      save={commit}
      disabled={!valid}
      remove={value && remove}
      warning={
        original && (
          <>
            <p>{t("beDeleteTag")}</p>
            <strong dir="auto">{original.name}</strong>
            <p dir="auto">{value.anchor.quote || t("beWhole")}</p>
          </>
        )
      }
    >
      <div className="be-anchor">
        <div className="be-locator">
          <Clapperboard />
          {current ? t("scene") + " " + current.number : t("beMissing")}
          {current?.line ? " · " + t("line") + " " + current.line : !anchor?.blockId && " · " + t("beWhole")}
        </div>
        {current && <strong dir="auto">{current.scene.title}</strong>}
        {anchor?.blockId && !current?.line && current && <p>{t("beMissing")}</p>}
        {anchor?.quote ? (
          <blockquote dir="auto">{anchor.quote}</blockquote>
        ) : (
          current?.scene.heading && <p dir="auto">{current.scene.heading}</p>
        )}
        {!validAnchor && <p role="alert">{t("beAnchorHint")}</p>}
      </div>
      <div className="be-usage">
        <TextField fullWidth value={quantity} onChange={amount} isInvalid={!validCount}>
          <Label>{t("beQuantity")}</Label>
          <Input autoComplete="off" inputMode="numeric" onFocus={(e) => e.currentTarget.select()} />
        </TextField>
        {!validCount && <p role="alert">{t("beQuantityHint")}</p>}
        <Notes label={t("beTagNotes")} value={notes} change={write} />
        {limit && <p role="alert">{t("worldLimit")}</p>}
      </div>
      <div className="be-element">
        <div className="be-switch" role="group" aria-label={t("beElement")}>
          <Button
            size="sm"
            variant={creating ? "ghost" : "secondary"}
            aria-pressed={!creating}
            isDisabled={!elements?.length}
            onPress={() => create(false)}
          >
            <Library />
            {t("beExisting")}
          </Button>
          <Button
            size="sm"
            variant={creating ? "secondary" : "ghost"}
            aria-pressed={creating}
            isDisabled={(elements?.length ?? 0) >= elementLimit}
            onPress={() => create(true)}
          >
            <Plus />
            {t("beNewElement")}
          </Button>
        </div>
        {creating ? (
          draft.fields
        ) : (
          <div className="be-fields">
            <Lookup
              label={t("beElement")}
              placeholder={t("beFind")}
              rows={elementOptions(elements, t)}
              selected={selected}
              choose={select}
            />
            {duplicate && <p role="alert">{t("beDuplicateTag")}</p>}
            {existing && (
              <div className="be-summary">
                <strong dir="auto">{existing.name}</strong>
                <dl>
                  <dt>{t("beCategory")}</dt>
                  <dd dir="auto">{categoryLabel(existing.category, t)}</dd>
                  <dt>{t("status")}</dt>
                  <dd>{t(statusLabels[existing.status])}</dd>
                  {existing.owner && (
                    <>
                      <dt>{t("beOwner")}</dt>
                      <dd dir="auto">{existing.owner}</dd>
                    </>
                  )}
                  {world && (
                    <>
                      <dt>{t("beWorld")}</dt>
                      <dd dir="auto">{world.name}</dd>
                    </>
                  )}
                </dl>
                {existing.notes && <p dir="auto">{existing.notes}</p>}
              </div>
            )}
          </div>
        )}
      </div>
    </Editor>
  )
}
