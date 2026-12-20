import { useState, useRef, useMemo, useEffect, type RefObject } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowRight,
  ArrowUpRight,
  Bookmark,
  ChevronDown,
  Download,
  FileStack,
  Globe2,
  GripVertical,
  Lock,
  Move,
  Redo2,
  Save,
  Trash2,
  Undo2,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { number, type Project } from "./model"
import { sceneStart } from "./outline"
import { Field, Icon, Menu, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { CardWall, type WallState } from "./CardWall"
import { CardDestination, CardExport } from "./CardForms"
import {
  compatibleOrder,
  orderIndex,
  differences,
  moveCards,
  sameOrder,
  visibleCards,
  type Order,
  type Plan,
  type PlanInfo,
  type CardData,
  type Stat,
} from "./cardModel"

export type ApplyOrder = (revision: number, order: Order) => Promise<Project>
export type CardGuard = RefObject<((finish: () => void) => boolean) | null>
export function PlanLibrary({
  project,
  close,
  choose,
  data,
}: {
  project: Project
  close: () => void
  choose: (p: Plan) => void
  data: CardData
}) {
  const t = useT(),
    [list, set] = useState<PlanInfo[]>(),
    [issue, fail] = useState<string>(),
    [removing, remove] = useState<PlanInfo>()
  const [busy, wait] = useState(false)
  const { id } = project
  useEffect(() => {
    let live = true
    call<PlanInfo[]>("cardPlanList", { id })
      .then((r) => {
        if (live) set(r)
      })
      .catch((e) => {
        if (live) fail(failure(t, e))
      })
    return () => {
      live = false
    }
  }, [id])
  async function open(info: PlanInfo) {
    wait(true)
    fail(undefined)
    try {
      const plan = await call<Plan>("cardPlanGet", { id, planId: info.planId })
      if (!compatibleOrder(data.index, plan.order)) fail(t("cbObsolete"))
      else choose(plan)
    } catch (e) {
      fail(failure(t, e))
    } finally {
      wait(false)
    }
  }
  return (
    <Popup title={t("cbPlans")} close={busy ? undefined : close} wide>
      {issue && <p role="alert">{issue}</p>}
      {!list && !issue && <Spinner />}
      {list?.length === 0 && (
        <div className="cb-plan-empty">
          <Bookmark />
          <strong>{t("cbNoPlans")}</strong>
          <p>{t("cbBlankPlans")}</p>
        </div>
      )}
      {list && (
        <Windowed items={list} label={t("cbPlans")} size={12}>
          {(p) => (
            <div className="cb-plan-row row" key={p.planId}>
              <Button
                variant="ghost"
                aria-label={t("cbLoad") + " · " + p.name}
                isDisabled={busy}
                onPress={() => void open(p)}
              >
                {p.shared ? <Globe2 /> : <Lock />}
                <span>
                  <b>{p.name}</b>
                  <small>
                    {p.author} · {t("revision")} {p.revision} · {t(p.shared ? "cbShare" : "cbMine")}
                  </small>
                </span>
                <ArrowUpRight />
              </Button>
              {p.owned && (
                <Icon label={t("cbDelete") + " · " + p.name} disabled={busy} run={() => remove(p)}>
                  <Trash2 />
                </Icon>
              )}
            </div>
          )}
        </Windowed>
      )}
      {removing && (
        <Popup
          title={t("cbDelete")}
          danger
          button={t("delete")}
          close={() => remove(undefined)}
          submit={async () => {
            const { planId, version } = removing
            await call("cardPlanDelete", { id, planId, version })
            set(list?.filter((p) => p.planId !== planId))
            remove(undefined)
            fail(undefined)
          }}
        >
          <strong>{removing.name}</strong>
          <p>{t("cbDeleted")}</p>
        </Popup>
      )}
    </Popup>
  )
}
function SavePlan({
  project,
  order,
  current,
  close,
  saved,
}: {
  project: Project
  order: Order
  current?: Plan
  close: () => void
  saved: (p: Plan) => void
}) {
  const t = useT(),
    [name, title] = useState(current?.name ?? ""),
    [shared, share] = useState(!!current?.shared)
  const invalid = !name.trim() || [...name.trim()].length > 64 || /\p{Cc}/u.test(name.trim())
  return (
    <Popup
      title={t("cbSave")}
      close={close}
      disabled={invalid}
      submit={async () => {
        try {
          const plan = await call<Plan>("cardPlanSave", {
            id: project.id,
            revision: project.revision,
            name: name.trim(),
            shared,
            order,
            planId: current?.planId,
            version: current?.version,
          })
          saved(plan)
        } catch (error) {
          if (current && (error as Failure).code === "conflict") throw { code: "cbNewer" }
          if ((error as Failure).code === "invalid") throw { code: "cbNameHelp" }
          throw error
        }
      }}
    >
      <Field label={t("name")} required focus value={name} change={title} />
      <small>{t("cbNameHelp")}</small>
      <SelectionMark caption label={t("cbShare")} checked={shared} set={share} />
      <p>{t("cbMoveHint")}</p>
    </Popup>
  )
}
type TrialProps = {
  project: Project
  data: CardData
  order: Order
  plan?: Plan
  initial: WallState
  stats: Map<string, Stat>
  moving: boolean
  close: () => void
  guard: CardGuard
  apply: ApplyOrder
  flush: () => Promise<Project>
  done: (id: string) => void
}
type Dialog = "move" | "save" | "copy" | "review" | "discard" | "export"
export function CardTrial({
  project,
  data,
  order,
  plan,
  initial,
  stats,
  moving,
  close,
  guard,
  apply,
  flush,
  done,
}: TrialProps) {
  const t = useT()
  const [value, set] = useState(initial)
  const [past, push] = useState<Order[]>(() => (sameOrder(order, data.order) ? [] : [data.order])),
    [future, ahead] = useState<Order[]>([])
  const [current, update] = useState(order),
    [source, store] = useState(plan)
  const [dialog, open] = useState<Dialog>()
  // Mount the parent overlay first so the destination picker is the topmost dialog.
  useEffect(() => {
    if (!moving) return
    const frame = requestAnimationFrame(() => open("move"))
    return () => cancelAnimationFrame(frame)
  }, [moving])
  const [busy, wait] = useState(false)
  const discard = useRef(close)
  const index = useMemo(() => orderIndex(current), [current])
  const delta = useMemo(() => differences(data.index, index), [index, data])
  const dirty = !sameOrder(source?.order ?? data.order, current)
  const rows = useMemo(
    () => visibleCards(data, index, value.filters, value.marked),
    [data, index, value.filters, value.marked],
  )
  const closeForm = () => open(undefined)
  const bundle = value.marked.size ? value.marked : new Set([value.current])
  function commit(next: Order, ids = bundle) {
    if (current === next) return
    push([...past.slice(-39), current])
    ahead([])
    update(next)
    set({ ...value, current: [...ids][0], marked: ids, filters: { ...value.filters, group: "" } })
  }
  function undo(redo = false) {
    if (redo) {
      if (!future.length) return
      push([...past, current])
      update(future[0])
      ahead(future.slice(1))
    } else if (past.length) {
      ahead([current, ...future])
      update(past.at(-1)!)
      push(past.slice(0, -1))
    }
  }
  function leave() {
    if (!dirty) close()
    else {
      discard.current = close
      open("discard")
    }
  }
  useEffect(() => {
    guard.current = (finish) => {
      if (busy) return true
      if (!dirty) return false
      discard.current = finish
      open("discard")
      return true
    }
    const protect = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener("beforeunload", protect)
    return () => {
      guard.current = null
      window.removeEventListener("beforeunload", protect)
    }
  }, [dirty, busy, guard])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        dialog ||
        e.isComposing ||
        e.defaultPrevented ||
        !(e.target instanceof Element) ||
        e.target.closest('[role="menu"],[role="listbox"],[aria-expanded="true"]') ||
        !e.target.closest('[role="dialog"]')?.classList.contains("cb-trial")
      )
        return
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        leave()
        return
      }
      if (!(e.ctrlKey || e.metaKey)) return
      const k = e.key.toLowerCase()
      if (k === "s") {
        e.preventDefault()
        open(source?.owned ? "save" : "copy")
      }
      if ((k === "z" || k === "y") && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault()
        undo(k === "y" || e.shiftKey)
      }
    }
    window.addEventListener("keydown", key, true)
    return () => window.removeEventListener("keydown", key, true)
  })
  const start = data.cards.get(sceneStart(project))!.scene
  const changes = delta.filter((r) => r.prior.parent !== r.next.parent).length
  const planName = source?.name || t("cbNew")
  const currentRow = index.byId.get(value.current)!
  return (
    <Modal.Backdrop isOpen isDismissable={false} isKeyboardDismissDisabled>
      <Modal.Container size="full" className="cb-trial-shell">
        <Modal.Dialog aria-label={t("cbTrial")} className="cb-trial cb-base">
          <div className="cb-toolbar row">
            <Icon label={t("close")} run={leave}>
              <X />
            </Icon>
            <div className="cb-heading">
              <b>{t("cbTrial")}</b>
              <small className="ellipsis">
                {planName}
                {dirty ? " *" : ""}
              </small>
            </div>
            <span className="spacer" />
            <Icon label={t("cbUndo")} run={() => undo()} disabled={!past.length}>
              <Undo2 />
            </Icon>
            <Icon label={t("cbRedo")} run={() => undo(true)} disabled={!future.length}>
              <Redo2 />
            </Icon>
            <Button variant="tertiary" size="sm" onPress={() => open("move")}>
              <Move />
              {t("cbMove")} · {bundle.size}
            </Button>
            <Icon label={t("cbReport")} run={() => open("export")}>
              <Download />
            </Icon>
            {source?.owned ? (
              <Menu
                label={t("cbSave")}
                style="cb-save"
                select={(id) => open(id === "save" ? "save" : "copy")}
                items={[
                  { id: "save", label: t("cbSave"), icon: <Save /> },
                  { id: "copy", label: t("cbSaveAs"), icon: <FileStack /> },
                ]}
              >
                <Save />
                {t("cbSave")}
                <ChevronDown />
              </Menu>
            ) : (
              <Button size="sm" variant="tertiary" onPress={() => open("copy")}>
                <Save />
                {t(source ? "cbSaveAs" : "cbSave")}
              </Button>
            )}
            <Button size="sm" isDisabled={!delta.length} onPress={() => open("review")}>
              {t("cbInspect")} · {delta.length}
              <ArrowRight />
            </Button>
          </div>
          <div className="cb-trial-note row">
            <GripVertical />
            <span>{t("cbMoveHint")}</span>
            <span className="spacer" />
            <b>
              {number(currentRow.index)} · {data.cards.get(value.current)!.scene.title}
            </b>
            {value.marked.size > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onPress={() =>
                  set({ ...value, marked: new Set(), filters: { ...value.filters, only: false } })
                }
              >
                {t("cbClear")} · {value.marked.size}
              </Button>
            )}
          </div>
          <CardWall
            {...{ data, project, stats, rows, value }}
            trial
            update={set}
            move={(ids, to) => commit(moveCards(current, ids, to), ids)}
          />
          {dialog === "move" && (
            <CardDestination
              {...{ data, order: current, rows: index.positions, selected: bundle }}
              commit={commit}
              close={closeForm}
            />
          )}
          {dialog === "discard" && (
            <Popup
              title={t("cbDiscard")}
              close={closeForm}
              submit={() => discard.current()}
              button={t("confirm")}
              danger
            >
              <p>{t("cbDiscardText")}</p>
            </Popup>
          )}
          {(dialog === "save" || dialog === "copy") && (
            <SavePlan
              {...{ project, order: current }}
              current={dialog === "save" ? source : undefined}
              close={closeForm}
              saved={(p) => {
                store(p)
                closeForm()
              }}
            />
          )}
          {dialog === "export" && (
            <CardExport
              {...{ project, rows, order: current, marked: value.marked, flush }}
              close={closeForm}
            />
          )}
          {dialog === "review" && (
            <Popup
              title={t("cbInspect")}
              close={closeForm}
              wide
              button={t("cbApply")}
              submit={async () => {
                wait(true)
                try {
                  await apply(project.revision, current)
                  done(value.current)
                } finally {
                  wait(false)
                }
              }}
            >
              <div className="cb-delta">
                <div className="row">
                  <b>
                    {delta.length} {t("cbChanges")}
                  </b>
                  <span>
                    {t("cbRegrouped")} · {changes}
                  </span>
                </div>
                <strong>
                  {t("start")} · {start.title}
                </strong>
                <p>{t("cbSafe")}</p>
                <div className="cb-change">
                  <small>{t("scene")}</small>
                  <small>{t("cbFrom")}</small>
                  <small>{t("cbTo")}</small>
                </div>
                <Windowed items={delta} size={16} label={t("cbChanges")}>
                  {({ prior, next }) => (
                    <div className="cb-change" key={next.id}>
                      <b>{data.cards.get(next.id)!.scene.title}</b>
                      {[prior, next].map((r, i) => (
                        <span key={i}>
                          {number(r.index)} · {data.paths.get(r.parent) || t("cbRoot")}
                          {prior.index === next.index && prior.parent === next.parent && (
                            <small>
                              {" "}
                              · {t("cbGap")} {r.position + 1}
                            </small>
                          )}
                        </span>
                      ))}
                    </div>
                  )}
                </Windowed>
              </div>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
