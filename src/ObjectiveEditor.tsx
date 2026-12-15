import { useMemo, useRef, useState, type ReactNode } from "react"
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
  BookOpen,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  CircleX,
  Flag,
  GitBranch,
  Link2,
  LockKeyhole,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react"
import { useT, type Key } from "./i18n"
import { number, type Objective, type ObjectiveStage, type ObjectiveTrigger, type Project } from "./model"
import { objectiveIndex, outcomeKeys, triggerInfo, type ObjectiveIndex } from "./objectiveModel"
import {
  deleteObjective,
  dependentStages,
  earlierStages,
  objectiveDraft,
  objectiveProblem,
  saveObjective,
  staleObjective,
  type ObjectiveDraft,
  type ObjectiveEdit,
} from "./objectiveForm"
import { Icon, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import "./objectiveEditor.css"

export type { ObjectiveEdit } from "./objectiveForm"

type Props = {
  project: Project
  edit: ObjectiveEdit
  close: () => void
  save: (next: Project, objective?: Objective, stage?: ObjectiveStage) => void
}
type Option = { id: string; name: string; detail?: string; extra?: string }
const batch = 64

function Lookup({
  label,
  items,
  id,
  choose,
  disabled,
  children,
}: {
  label: string
  items: Option[]
  id?: string
  choose: (id?: string) => void
  disabled?: boolean
  children?: ReactNode
}) {
  const t = useT()
  const [query, search] = useState("")
  const [limit, expand] = useState(batch)
  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    const rows: Option[] = []
    for (const item of items) {
      if (
        !term ||
        [item.name, item.id, item.detail, item.extra].some((s) => s?.toLocaleLowerCase().includes(term))
      )
        rows.push(item)
      if (rows.length === limit) break
    }
    if (!term && id && !rows.some((v) => v.id === id)) {
      const current = items.find((v) => v.id === id)
      if (current) rows.unshift(current)
    }
    return rows
  }, [items, query, limit, id])
  return (
    <section className="oe-picker">
      <div className="oe-lookup">
        <ComboBox
          fullWidth
          items={visible}
          allowsEmptyCollection
          value={id || null}
          onChange={(v) => {
            if (v !== null) choose(String(v))
          }}
          isDisabled={disabled || !items.length}
          onOpenChange={(open) => {
            if (!open) {
              search("")
              expand(batch)
            }
          }}
        >
          <Label>{label}</Label>
          <ComboBox.InputGroup>
            <Input
              placeholder={t("worldFindLink")}
              autoComplete="off"
              onFocus={(e) => e.target.select()}
              onInput={(e) => {
                search(e.currentTarget.value)
                expand(batch)
              }}
            />
            <ComboBox.Trigger>
              <ChevronDown size={14} />
            </ComboBox.Trigger>
          </ComboBox.InputGroup>
          <ComboBox.Popover
            className="oe-options"
            onScrollCapture={(event) => {
              const el = event.target as HTMLElement
              if (el.scrollHeight - el.scrollTop - el.clientHeight < 60)
                expand((n) => Math.min(items.length, n + batch))
            }}
          >
            <ListBox<Option> renderEmptyState={() => t("noResults")}>
              {(o) => (
                <ListBox.Item id={o.id} textValue={o.name}>
                  <div className="oe-option">
                    <bdi className="ellipsis" title={o.name}>
                      {o.name}
                    </bdi>
                    {o.detail && (
                      <small className="ellipsis" title={o.detail}>
                        {o.detail}
                      </small>
                    )}
                    <code className="ellipsis" title={o.id}>
                      {o.id}
                    </code>
                  </div>
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              )}
            </ListBox>
          </ComboBox.Popover>
        </ComboBox>
        {id && (
          <Icon label={t("clear") + " · " + label} run={() => choose()}>
            <X />
          </Icon>
        )}
      </div>
      {children}
    </section>
  )
}

function Options<T extends string>({
  label,
  value,
  options,
  change,
}: {
  label: string
  value: T
  options: [T, Key, ReactNode?][]
  change: (v: T) => void
}) {
  const t = useT()
  return (
    <div className="oe-options-group">
      <span>{label}</span>
      <ToggleButtonGroup
        size="sm"
        isDetached
        selectionMode="single"
        disallowEmptySelection
        aria-label={label}
        selectedKeys={[value]}
        onSelectionChange={(keys) => {
          const [key] = keys
          if (key !== undefined) change(key as T)
        }}
      >
        {options.map(([id, text, icon]) => (
          <ToggleButton key={id} id={id} data-value={id}>
            {icon}
            {t(text)}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </div>
  )
}

function Trigger({
  index,
  value,
  change,
}: {
  index: ObjectiveIndex
  value?: ObjectiveTrigger
  change: (v?: ObjectiveTrigger) => void
}) {
  const t = useT()
  const kind = value?.kind
  const recent = useRef({ scene: "", choice: "" })
  const fallback = t("continue")
  const options = useMemo<Option[]>(() => {
    if (kind === "scene")
      return Array.from(index.scenes, ([id, node]) => ({
        id,
        name: node.number + " · " + node.scene.title,
        detail: node.scene.heading,
      }))
    if (kind !== "choice") return []
    return Array.from(index.choices, ([id, node]) => {
      const target = index.scenes.get(node.choice.target)
      return {
        id,
        name: node.choice.label || fallback,
        detail:
          node.number +
          " · " +
          node.scene.title +
          " → " +
          (target ? target.number + " · " + target.scene.title : node.choice.target),
        extra: node.scene.id + " " + node.choice.target,
      }
    })
  }, [kind, index, fallback])
  const selected = useMemo(() => options.find((o) => o.id === value?.target), [options, value?.target])
  const { node } = triggerInfo(index, value)
  return (
    <>
      <Options<"scene" | "choice" | "none">
        label={t("objTrigger")}
        value={kind ?? "none"}
        options={[
          ["none", "objDraft"],
          ["scene", "objOnScene"],
          ["choice", "objOnChoice"],
        ]}
        change={(next) => {
          if (value) recent.current[value.kind] = value.target
          change(next === "none" ? undefined : { kind: next, target: recent.current[next] })
        }}
      />
      {kind && (
        <Lookup
          key={kind}
          label={t(kind === "choice" ? "objChoice" : "scene")}
          id={value?.target}
          items={options}
          choose={(id) => change({ kind, target: id ?? "" })}
        >
          {selected && (
            <div className="oe-target">
              <bdi>{selected.detail}</bdi>
              <code>{selected.id}</code>
            </div>
          )}
          {node && !node.reachable && <small className="oe-notice">{t("objUnreachable")}</small>}
        </Lookup>
      )}
    </>
  )
}

function Prerequisites({
  objective,
  value,
  patch,
}: {
  objective: Objective
  value: ObjectiveStage
  patch: (v: Partial<ObjectiveStage>) => void
}) {
  const t = useT()
  const { requires, mode } = value
  const earlier = useMemo(() => earlierStages(objective, value.id), [objective, value.id])
  const active = t(outcomeKeys.active),
    completed = t(outcomeKeys.completed),
    failed = t(outcomeKeys.failed)
  const { options, labels, terminal } = useMemo(() => {
    const outcomes = { active, completed, failed }
    const labels = new Map<string, string>()
    const selected = new Set(requires)
    const options: Option[] = []
    let terminal = 0
    earlier.forEach((s, i) => {
      const name = number(i) + " · " + s.title
      labels.set(s.id, name)
      if (!selected.has(s.id)) options.push({ id: s.id, name, detail: outcomes[s.outcome] })
      else if (s.outcome !== "active") terminal++
    })
    return { options, labels, terminal }
  }, [earlier, requires, active, completed, failed])
  const blocked = terminal > 0 && (mode === "all" || terminal === requires.length)
  return (
    <section className="oe-rules">
      {!earlier.length ? (
        <div>
          <strong>{t("objPrereqs")}</strong>
          <small>{t("objFirstHint")}</small>
        </div>
      ) : (
        <>
          <Lookup
            key={requires.length}
            label={t("objPrereqs")}
            items={options}
            disabled={requires.length >= 64}
            choose={(id) => {
              if (id && !requires.includes(id) && requires.length < 64) patch({ requires: [...requires, id] })
            }}
          />
          <small className="oe-count">
            {t("objPrereqHint")} <span>{requires.length} / 64</span>
          </small>
          {!!requires.length && (
            <>
              <Options<"all" | "any">
                label={t("ruleMatch")}
                value={mode}
                options={[
                  ["all", "objAll"],
                  ["any", "objAny"],
                ]}
                change={(mode) => patch({ mode })}
              />
              <Windowed key={requires.length} items={requires} label={t("objPrereqs")} size={5} last>
                {(id) => (
                  <div key={id} className="oe-required">
                    <bdi className="ellipsis" title={labels.get(id)}>
                      {labels.get(id)}
                    </bdi>
                    <Icon
                      label={t("accessRemove") + " · " + labels.get(id)}
                      run={() => patch({ requires: requires.filter((s) => s !== id) })}
                    >
                      <X />
                    </Icon>
                  </div>
                )}
              </Windowed>
            </>
          )}
          {blocked && <small className="oe-notice">{t("objPremature")}</small>}
        </>
      )}
    </section>
  )
}

function Links({
  index,
  value,
  patch,
}: {
  index: ObjectiveIndex
  value: Objective
  patch: (v: Partial<Objective>) => void
}) {
  const t = useT()
  const fields = useMemo(() => {
    const list = (map: Map<string, string>) => Array.from(map, ([id, name]) => ({ id, name }))
    return [
      ["characterId", "character", list(index.characters)],
      ["locationId", "location", list(index.locations)],
      ["storylineId", "arcOne", list(index.stories)],
    ] as const
  }, [index])
  return (
    <>
      <div className="oe-section">
        <Link2 size={15} />
        {t("worldLinks")}
      </div>
      {fields.map(([id, label, items]) => (
        <Lookup key={id} label={t(label)} items={items} id={value[id]} choose={(v) => patch({ [id]: v })} />
      ))}
      <small>{t("objFilesHint")}</small>
    </>
  )
}

function Removal({
  draft,
  stale,
  remove,
  cancel,
}: {
  draft: ObjectiveDraft
  stale: boolean
  remove: (unlink: boolean) => void
  cancel: () => void
}) {
  const t = useT()
  const [unlink, set] = useState(false)
  const dependents = dependentStages(draft)
  const stage = draft.kind === "stage"
  return (
    <Popup
      title={t(stage ? "objStageDelete" : "objDelete")}
      button={t("delete")}
      close={cancel}
      danger
      disabled={stale || (!!dependents.length && !unlink)}
      submit={() => remove(unlink)}
    >
      <div className="oe-removal">
        <strong dir="auto">{draft.original?.title}</strong>
        <p>{t(stage ? "objStageRemoveHint" : "objRemoveHint")}</p>
        {draft.kind === "objective" && (
          <small>
            {t("objStages")} · {draft.value.stages.length}
          </small>
        )}
        {!!dependents.length && (
          <>
            <b>
              {t("objDependents")} · {dependents.length}
            </b>
            <Windowed items={dependents} label={t("objDependents")} size={5}>
              {(s) => <bdi key={s.id}>{s.title}</bdi>}
            </Windowed>
            <SelectionMark label={t("objUnlinkRequired")} checked={unlink} set={set} caption />
          </>
        )}
        {stale && <p role="alert">{t("staleEdit")}</p>}
      </div>
    </Popup>
  )
}

export function ObjectiveEditor(props: Props) {
  return <Editor key={JSON.stringify(props.edit)} {...props} />
}

function Editor({ project, edit, save, close }: Props) {
  const t = useT()
  const [initial] = useState(() => objectiveDraft(project, edit))
  const [draft, set] = useState(initial)
  const [confirm, ask] = useState<"delete" | "discard">()
  const index = useMemo(() => objectiveIndex(project), [project])
  if (!draft || !initial)
    return (
      <Popup title={t("objIssue")} close={close}>
        <p role="alert">{t("staleEdit")}</p>
      </Popup>
    )
  const stage = draft.kind === "stage"
  const title = t(stage ? (edit.id ? "objStageEdit" : "objStageAdd") : edit.id ? "objEdit" : "objNew")
  const value = draft.value
  const patch = (change: Partial<ObjectiveStage> | Partial<Objective>) =>
    set((prev) => prev && ({ ...prev, value: { ...prev.value, ...change } } as ObjectiveDraft))
  const problem = objectiveProblem(project, draft, index)
  const changed = stage
    ? draft.original?.text !== draft.value.text
    : draft.original?.title !== draft.value.title.trim()
  const review = changed && Object.values(value.translations ?? {}).some((v) => v.status === "final")
  const warn = stage
    ? draft.parent.published &&
      (!draft.value.trigger?.target || !/[^\p{White_Space}\p{Cc}]/u.test(draft.value.text))
    : false
  function leave() {
    if (confirm) return
    if (JSON.stringify(initial?.value) !== JSON.stringify(draft?.value)) ask("discard")
    else close()
  }
  function submit() {
    if (!draft || problem || confirm) return
    const next = saveObjective(project, draft, index)
    if (next) save(next.project, next.objective, next.stage)
  }
  function remove(unlink: boolean) {
    if (!draft) return
    const next = deleteObjective(project, draft, unlink)
    if (next) save(next.project, next.objective)
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={!!confirm}
      onOpenChange={(open) => {
        if (!open) leave()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="oe-editor" aria-label={title} data-stage={stage}>
          <div className="oe-head">
            {stage ? <GitBranch size={16} /> : <Flag size={16} />}
            <Modal.Heading>{title}</Modal.Heading>
            {stage && (
              <bdi className="ellipsis" title={draft.parent.title}>
                {draft.parent.title}
              </bdi>
            )}
            <Icon label={t("close")} run={leave}>
              <X />
            </Icon>
          </div>
          <div className="oe-work">
            <div className="oe-main">
              <TextField
                fullWidth
                autoFocus
                value={value.title}
                onChange={(title) => patch({ title })}
                isInvalid={problem === "eventNameHint" && !!value.title}
              >
                <Label>{t(stage ? "objStageTitle" : "objTitle")}</Label>
                <Input aria-required autoComplete="off" dir="auto" />
              </TextField>
              {stage ? (
                <>
                  <Options<ObjectiveStage["outcome"]>
                    label={t("objOutcome")}
                    value={draft.value.outcome}
                    change={(outcome) => patch({ outcome })}
                    options={[
                      ["active", "objActive", <CircleDashed />],
                      ["completed", "objCompleted", <CheckCircle2 />],
                      ["failed", "objFailed", <CircleX />],
                    ]}
                  />
                  {draft.value.outcome !== "active" && <small className="oe-hint">{t("objFinish")}</small>}
                  <TextField
                    fullWidth
                    value={draft.value.text}
                    onChange={(text) => patch({ text })}
                    isInvalid={problem === "objLogLimit"}
                  >
                    <div className="oe-caption">
                      <Label>{t("objLog")}</Label>
                      <small>{t(draft.parent.published ? "objPublic" : "objPrivate")}</small>
                    </div>
                    <TextArea rows={4} dir="auto" />
                  </TextField>
                </>
              ) : (
                <>
                  <Options<"private" | "public">
                    label={t("objVisibility")}
                    value={draft.value.published ? "public" : "private"}
                    options={[
                      ["private", "objPrivate", <LockKeyhole />],
                      ["public", "objPublic", <BookOpen />],
                    ]}
                    change={(v) => patch({ published: v === "public" })}
                  />
                  <small className="oe-hint">
                    {t(draft.value.published ? "objPublicHint" : "objPrivateHint")}
                  </small>
                </>
              )}
              {review && <small className="oe-notice">{t("objResetHint")}</small>}
              <TextField fullWidth value={value.notes} onChange={(notes) => patch({ notes })}>
                <Label>{t("objNote")}</Label>
                <TextArea rows={3} dir="auto" />
              </TextField>
            </div>
            <div className="oe-side">
              {stage ? (
                <>
                  <Trigger
                    index={index}
                    value={draft.value.trigger}
                    change={(trigger) => patch({ trigger })}
                  />
                  <Prerequisites objective={draft.parent} value={draft.value} patch={patch} />
                </>
              ) : (
                <Links index={index} value={draft.value} patch={patch} />
              )}
            </div>
          </div>
          {problem && (problem !== "eventNameHint" || value.title) ? (
            <p role="alert" className="oe-status">
              <TriangleAlert />
              {t(problem)}
            </p>
          ) : (
            warn && (
              <p role="status" className="oe-status">
                <TriangleAlert />
                {t("objBeforeBuild")}
              </p>
            )
          )}
          <div className="oe-foot">
            {draft.original && (
              <Button
                size="sm"
                variant="ghost"
                className="oe-delete"
                aria-label={t(stage ? "objStageDelete" : "objDelete")}
                isDisabled={staleObjective(project, draft)}
                onPress={() => ask("delete")}
              >
                <Trash2 />
                <span>{t("delete")}</span>
              </Button>
            )}
            <Button size="sm" variant="tertiary" onPress={leave}>
              {t("cancel")}
            </Button>
            <Button size="sm" isDisabled={!!problem} onPress={submit}>
              {t("save")}
            </Button>
          </div>
          {confirm === "delete" && (
            <Removal
              draft={draft}
              stale={staleObjective(project, draft)}
              remove={remove}
              cancel={() => ask(undefined)}
            />
          )}
          {confirm === "discard" && (
            <Popup
              title={t("unsaved")}
              close={() => ask(undefined)}
              danger
              button={t("recDrop")}
              submit={close}
            >
              <p>{t("objDrop")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
