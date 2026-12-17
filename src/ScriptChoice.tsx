import { useEffect, useLayoutEffect, useState } from "react"
import { Button, Label, ListBox, Modal, Spinner, Tabs, TextArea, TextField } from "@heroui/react"
import { ArrowDown, ArrowUp, ChevronRight, Download, GitBranch, Plus, Search, Trash2, X } from "lucide-react"
import { call, download, prepareScriptEdit, type Failure } from "./api"
import type { SceneContent } from "./draftJournal"
import { failure, useT } from "./i18n"
import type { Choice, Variable } from "./model"
import { RuleEditor, RuleSelect } from "./RuleEditor"
import { SceneLookup, type SceneRow } from "./SceneLookup"
import { choiceEdits, type ChoiceFields as Fields, type UnsentEdits } from "./sceneDraft"
import { validLogic } from "./stateModel"
import { Field, Icon, Popup, SelectionMark } from "./ui"
import "./script-choice.css"

type Link = { id: string; label: string; scene: SceneRow }
type Usage = { dependents: number; examples: Link[]; beat?: string; stage?: string }
type Context = { target?: SceneRow; variables: Variable[]; prior?: Link[]; usage?: Usage }
type Receipt = SceneContent & { id: string; choiceId: string; reconciledFrom?: number }
type Props = {
  id: string
  position: number
  current: SceneContent
  choice?: Choice
  close: (reload: boolean) => void
  saved: (saved: Receipt) => void
  unsentEdits?: UnsentEdits
}
type Picker = "target" | "previous"
type Prior = NonNullable<Choice["prior"]>

function PickScene({
  id,
  revision,
  start,
  selected,
  mode,
  exclude,
  choose,
  close,
}: {
  id: string
  revision: number
  start: string
  selected?: string
  mode: Picker
  exclude: Set<string>
  choose: (target: SceneRow, link?: Link) => void
  close: () => void
}) {
  const t = useT()
  const [scene, show] = useState<SceneRow>()
  const [options, set] = useState<Choice[]>()
  const [issue, fail] = useState<unknown>()
  useEffect(() => {
    if (!scene) return
    let active = true
    void call<SceneContent>("scriptScene", { id, revision, position: scene.position, sceneId: scene.id })
      .then((content) => {
        if (active) set(content.scene.choices.filter((c) => !exclude.has(c.id)))
      })
      .catch((error) => {
        if (active) fail(error)
      })
    return () => {
      active = false
    }
  }, [id, revision, scene, exclude])
  return (
    <Popup title={t(mode === "target" ? "pgTo" : "hcAdd")} close={close}>
      <div className="pg-order pc-picker">
        {issue ? (
          <p role="alert">{failure(t, issue)}</p>
        ) : scene ? (
          <>
            <div className="row">
              <strong className="ellipsis">{scene.title}</strong>
              <span className="spacer" />
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  set(undefined)
                  show(undefined)
                }}
              >
                {t("back")}
              </Button>
            </div>
            {!options ? (
              <Spinner aria-label={t("loading")} />
            ) : !options.length ? (
              <small>{t("pgNoPrior")}</small>
            ) : (
              <ListBox
                className="pg-destinations"
                aria-label={t("choices")}
                onAction={(key) => {
                  const c = options.find((c) => c.id === key)
                  if (c) choose(scene, { id: c.id, label: c.label, scene })
                }}
              >
                {options.map((c) => (
                  <ListBox.Item key={c.id} id={c.id} textValue={c.label || t("continue")}>
                    <span className="ellipsis">{c.label || t("continue")}</span>
                    <ChevronRight size={14} />
                  </ListBox.Item>
                ))}
              </ListBox>
            )}
          </>
        ) : (
          <SceneLookup
            id={id}
            revision={revision}
            start={start}
            selected={selected}
            fail={fail}
            label={mode === "previous" ? t("hcSource") : undefined}
            pick={(row) => (mode === "target" ? choose(row) : show(row))}
          />
        )}
      </div>
    </Popup>
  )
}

function fields(c?: Choice): Fields {
  return {
    label: c?.label ?? "",
    target: c?.target ?? "",
    condition: c?.condition ?? "",
    effect: c?.effect ?? "",
    once: c?.once || undefined,
    logic: c?.logic,
    prior: c?.prior,
  }
}
const flag = (text: string) => !text.trim() || /^!?[\p{L}\p{N}_.-]+$/u.test(text.trim())
const tabs = ["objChoice", "wtRules", "hcPrior"] as const

export default function ScriptChoice({ id, position, current, choice, close, saved, unsentEdits }: Props) {
  const t = useT()
  const { scene, revision } = current
  const sceneId = scene.id
  const choiceId = choice?.id
  const at = choice ? scene.choices.indexOf(choice) : scene.choices.length
  const count = scene.choices.length + Number(!choice)
  const [index, move] = useState(at)
  const [draft, set] = useState(() => fields(choice))
  const [context, receive] = useState<Context>()
  const [target, select] = useState<SceneRow>()
  const [links, describe] = useState<Link[]>([])
  const [tab, open] = useState<(typeof tabs)[number]>("objChoice")
  const [issue, fail] = useState<unknown>()
  const [picker, pick] = useState<Picker>()
  const [confirm, ask] = useState<"remove" | "discard">()
  const [busy, wait] = useState(false)
  const [attempt, retry] = useState(0)
  const patch = (next: Partial<Fields>) => set((old) => ({ ...old, ...next }))
  const dirty = at !== index || JSON.stringify(fields(choice)) !== JSON.stringify(draft)
  const stale = (issue as Failure)?.code === "conflict"
  const usage = context?.usage
  const blocked = !!(usage?.beat || usage?.stage || usage?.dependents)
  const approved = Object.values(choice?.translations ?? {}).filter((v) => v.status === "final").length
  const review = approved > 0 && choice && (draft.label !== choice.label || draft.target !== choice.target)
  const invalid = !flag(draft.condition) || !flag(draft.effect)
  const canSave =
    context && target && dirty && !invalid && validLogic(context.variables, draft.logic) && !stale && !busy
  const location = { id, sceneId, position, revision }
  const change = choice
    ? { kind: "update", id: choiceId, index, fields: draft }
    : { kind: "add", index, fields: draft }
  const serialize = () =>
    JSON.stringify({ ...location, change: choiceEdits(choice, draft, at, index) }, null, 2)
  useLayoutEffect(() => {
    if (!unsentEdits || !dirty) return
    unsentEdits.current = serialize
    return () => {
      unsentEdits.current = undefined
    }
  })
  useEffect(() => {
    let active = true
    let timer: number | undefined
    // Adding a choice needs only the variables. Existing links can require
    // a cold dependency check. Release the workspace between batches.
    if (!choiceId) prepareScriptEdit(id, revision)
    async function load(attempt: number) {
      try {
        const value = await call<Context | { pending: true }>("scriptChoiceContext", {
          id,
          revision,
          sceneId,
          position,
          choiceId,
          background: !!choiceId && attempt < 20,
        })
        if (!active) return
        if ("pending" in value) {
          timer = window.setTimeout(() => void load(attempt + 1), Math.min(250, 80 + 40 * attempt))
          return
        }
        receive(value)
        select(value.target)
        describe(value.prior ?? [])
      } catch (e) {
        if (active) fail(e)
      }
    }
    void load(0)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [id, revision, sceneId, position, choiceId, attempt])

  useLayoutEffect(() => {
    if (!dirty && !busy) return
    function guard(event: Event) {
      event.preventDefault()
      if (event.type === "plotema:before-close" && !busy && !confirm) {
        pick(undefined)
        ask("discard")
      }
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [dirty, busy, confirm])

  const dismiss = () => {
    if (busy || picker || confirm) return
    if (dirty) ask("discard")
    else close(stale)
  }
  async function submit(remove = false) {
    if (busy || (!remove && !canSave) || (remove && (!choice || blocked || stale))) return
    ask(undefined)
    wait(true)
    fail(undefined)
    try {
      const receipt = await call<Receipt>("saveScriptChoice", {
        ...location,
        reconcile: true,
        change: remove ? { kind: "remove", id: choiceId } : change,
      })
      saved(receipt)
    } catch (error) {
      fail(error)
    } finally {
      wait(false)
    }
  }
  const prior = draft.prior ?? { mode: "all", tests: [] }
  const updateTests = (tests: Prior["tests"]) =>
    patch({ prior: tests.length ? { mode: prior.mode, tests } : undefined })
  const title = t(choice ? "editChoice" : "newChoice")
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!picker || !!confirm}
      onOpenChange={(value) => {
        if (!value) dismiss()
      }}
    >
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog className="pc-dialog" aria-label={title}>
          <Modal.Header>
            <div className="row">
              <GitBranch size={18} />
              <Modal.Heading>{title}</Modal.Heading>
              <span className="spacer" />
              <Icon label={t("close")} run={dismiss} disabled={busy}>
                <X />
              </Icon>
            </div>
            <div className="pc-source ellipsis">
              {position + 1} · {scene.title}
            </div>
            <Tabs selectedKey={tab} onSelectionChange={(key) => open(key as typeof tab)} isDisabled={busy}>
              <Tabs.ListContainer>
                <Tabs.List aria-label={t("editChoice")}>
                  {tabs.map((key) => (
                    <Tabs.Tab id={key} key={key}>
                      {t(key)}
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  ))}
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
          </Modal.Header>
          <Modal.Body className="fields">
            <div
              className="pc-body"
              inert={busy}
              onKeyDownCapture={(event) => {
                if (
                  !picker &&
                  !confirm &&
                  !event.nativeEvent.isComposing &&
                  (event.ctrlKey || event.metaKey) &&
                  ["s", "enter"].includes(event.key.toLowerCase())
                ) {
                  event.preventDefault()
                  event.stopPropagation()
                  if (!event.repeat) void submit()
                }
              }}
            >
              {tab === "objChoice" && (
                <>
                  <TextField fullWidth autoFocus value={draft.label} onChange={(label) => patch({ label })}>
                    <Label>{t("choiceLabel")}</Label>
                    <TextArea rows={2} placeholder={t("continue")} />
                  </TextField>
                  <div className="pc-target">
                    <strong>{t("target")}</strong>
                    <Button
                      variant="secondary"
                      aria-label={t("pgTo")}
                      isDisabled={!context}
                      onPress={() => pick("target")}
                    >
                      <Search size={15} />
                      <span className="ellipsis">
                        {target ? target.position + 1 + " · " + target.title : t("relChooseScene")}
                      </span>
                      <ChevronRight size={15} />
                    </Button>
                  </div>
                  {count > 1 && (
                    <div className="row pc-order">
                      <strong>{t("position")}</strong>
                      <span className="spacer" />
                      <Icon label={t("up")} run={() => move(index - 1)} disabled={!index}>
                        <ArrowUp />
                      </Icon>
                      <span>
                        {index + 1} / {count}
                      </span>
                      <Icon label={t("down")} run={() => move(index + 1)} disabled={index === count - 1}>
                        <ArrowDown />
                      </Icon>
                    </div>
                  )}
                  <SelectionMark
                    caption
                    label={t("hcOnce")}
                    checked={!!draft.once}
                    set={(once) => patch({ once: once || undefined })}
                  />
                  {blocked && usage && (
                    <div className="pc-impact">
                      <strong>{t("hcUsedBy")}</strong>
                      {usage.beat && (
                        <p>
                          {t("ipBeat")} · {usage.beat}
                        </p>
                      )}
                      {usage.stage && (
                        <p>
                          {t("objStage")} · {usage.stage}
                        </p>
                      )}
                      {!!usage.dependents && (
                        <p>
                          {t("hcPrior")} · {usage.dependents}
                        </p>
                      )}
                      {usage.examples.map((link) => (
                        <p key={link.id}>
                          {link.scene.position + 1} · {link.scene.title} / {link.label || t("continue")}
                        </p>
                      ))}
                      <small>{t("pgChoiceGuard")}</small>
                    </div>
                  )}
                </>
              )}
              {tab === "wtRules" && (
                <>
                  <div className="pc-flags">
                    <Field
                      label={t("condition")}
                      value={draft.condition}
                      change={(condition) => patch({ condition })}
                    />
                    <Field label={t("effect")} value={draft.effect} change={(effect) => patch({ effect })} />
                  </div>
                  <small>{t("logicHint")}</small>
                  {context && (
                    <RuleEditor
                      variables={context.variables}
                      logic={draft.logic}
                      hasFlag={!!draft.condition.trim()}
                      change={(logic) => patch({ logic })}
                    />
                  )}
                </>
              )}
              {tab === "hcPrior" && (
                <>
                  <div className="row pc-previous">
                    <strong>
                      {t("hcPrior")} · {prior.tests.length}
                    </strong>
                    <span className="spacer" />
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={!context || prior.tests.length >= 32}
                      onPress={() => pick("previous")}
                    >
                      <Plus size={14} />
                      {t("hcAdd")}
                    </Button>
                  </div>
                  {prior.tests.length > 1 && (
                    <RuleSelect
                      label={t("ruleMatch")}
                      value={prior.mode}
                      style="rule-mode"
                      options={[
                        { id: "all", label: t("hcAll") },
                        { id: "any", label: t("hcAny") },
                      ]}
                      change={(mode) => patch({ prior: { ...prior, mode: mode as Prior["mode"] } })}
                    />
                  )}
                  {prior.tests.map((test, i) => {
                    const ref = links.find((l) => l.id === test.choice)
                    const name = ref?.label || t("continue")
                    return (
                      <div className="pc-test" key={test.choice}>
                        <div>
                          <strong>{name}</strong>
                          <small>{ref && ref.scene.position + 1 + " · " + ref.scene.title}</small>
                        </div>
                        <RuleSelect
                          style="hc-taken"
                          label={t("hcPrior") + " · " + name}
                          options={[
                            { id: "yes", label: t("hcTaken") },
                            { id: "no", label: t("hcUntaken") },
                          ]}
                          value={test.taken ? "yes" : "no"}
                          change={(v) =>
                            updateTests(
                              prior.tests.map((item, j) =>
                                j === i ? { ...item, taken: v === "yes" } : item,
                              ),
                            )
                          }
                        />
                        <Icon
                          label={t("delete") + " · " + name}
                          run={() => updateTests(prior.tests.filter((_, j) => j !== i))}
                        >
                          <X />
                        </Icon>
                      </div>
                    )
                  })}
                  <small>{t("hcTip")}</small>
                </>
              )}
            </div>
            {!context && !issue && <Spinner size="sm" aria-label={t("loading")} />}
            {review && (
              <small role="status">
                {t("pgChoiceReview")} ({approved})
              </small>
            )}
            {invalid && <p role="alert">{t("invalidFlag")}</p>}
            {!!issue && (
              <div className="pc-problem">
                <p role="alert">{stale ? t(dirty ? "pgKeepChoice" : "pgChanged") : failure(t, issue)}</p>
                {!context && !stale && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      fail(undefined)
                      retry(attempt + 1)
                    }}
                  >
                    {t("retry")}
                  </Button>
                )}
                {dirty && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => void download(scene.title + " - " + title, "txt", serialize()).catch(fail)}
                  >
                    <Download size={14} />
                    {t("export")}
                  </Button>
                )}
              </div>
            )}
          </Modal.Body>
          <Modal.Footer>
            {choice && (
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                aria-label={t("delete")}
                isDisabled={!context || blocked || busy || stale}
                onPress={() => ask("remove")}
              >
                <Trash2 size={16} />
              </Button>
            )}
            <span className="spacer" />
            <Button variant="tertiary" isDisabled={busy} onPress={dismiss}>
              {t(stale ? "latest" : "cancel")}
            </Button>
            <Button
              ref={(button) => {
                button?.setAttribute("aria-keyshortcuts", "Control+S Meta+S Control+Enter Meta+Enter")
              }}
              isDisabled={!canSave}
              onPress={() => void submit()}
            >
              {busy && <Spinner size="sm" />}
              {t("save")}
            </Button>
          </Modal.Footer>
          {picker && (
            <PickScene
              id={id}
              revision={revision}
              mode={picker}
              start={picker === "target" ? (target?.id ?? sceneId) : sceneId}
              selected={picker === "target" ? target?.id : undefined}
              exclude={new Set([choiceId ?? "", ...prior.tests.map((t) => t.choice)])}
              close={() => pick(undefined)}
              choose={(row, link) => {
                if (link) {
                  describe([...links.filter((l) => l.id !== link.id), link])
                  updateTests([...prior.tests, { choice: link.id, taken: true }])
                } else {
                  select(row)
                  patch({ target: row.id })
                }
                pick(undefined)
              }}
            />
          )}
          {confirm && (
            <Popup
              title={t(confirm === "remove" ? "delete" : "unsaved")}
              danger
              button={t(confirm === "remove" ? "delete" : "recDrop")}
              close={() => ask(undefined)}
              submit={() => (confirm === "remove" ? submit(true) : close(stale))}
            >
              <strong>{choice?.label || draft.label || t("continue")}</strong>
              {confirm === "remove" && <p>{t("pgChoiceCut")}</p>}
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
