import { useState, useMemo, useEffect, useRef, useContext } from "react"
import { Button, Disclosure, Modal, Spinner } from "@heroui/react"
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  GitMerge,
  RefreshCw,
  Save,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, Language, useT } from "./i18n"
import { Icon, Popup } from "./ui"
import { type Project } from "./model"
import {
  carryDecisions,
  nextUnresolved,
  sameComparison,
  type MergeDecision,
  type MergePreview,
  type MergeReview,
  type Decisions,
} from "./mergeModel"
import { mergeContext } from "./mergeContext"
import { MergeComparison } from "./MergeComparison"
import { MergeSummary } from "./MergeSummary"
import "./merge.css"

type Props = {
  project: Project
  rememberText: (key: string, text: string) => void
  apply: (local: Project, latest: Project, resolutions: MergeDecision[]) => Promise<void>
  close: () => void
}

function compare(local: Project, latest: Project, picked: Decisions) {
  return call<MergePreview>("mergePreview", {
    project: local,
    latestRevision: latest.revision,
    resolutions: [...picked.values()],
  })
}

export function MergeEditor({ project, apply, close, rememberText }: Props) {
  const t = useT()
  const language = useContext(Language)
  const [review, load] = useState<MergeReview>()
  const [picked, set] = useState<Decisions>(new Map())
  const [custom, write] = useState<Map<string, string>>(new Map())
  const [recovery, remember] = useState<string[]>([])
  const [current, select] = useState("")
  const [summary, show] = useState(false)
  const [error, fail] = useState<unknown>()
  const [leaving, confirm] = useState(false)
  const [busy, wait] = useState(true)
  const request = useRef(0)
  const { base, local, latest, preview } = review ?? {}
  const stale = (error as Failure)?.code === "conflict"
  const outdated = !!local && project !== local

  // Keep the draft frozen for this comparison. All reads and the final write
  // are pinned to explicit revisions, including after a further concurrent save.
  async function begin() {
    const seq = ++request.current
    wait(true)
    fail(undefined)
    try {
      const [ancestor, head] = await Promise.all([
        call<Project>("get", { id: project.id, revision: project.revision }),
        call<Project>("get", { id: project.id }),
      ])
      const first = await compare(project, head, new Map())
      if (seq !== request.current) return
      const prior = preview?.conflicts ?? []
      const keep = carryDecisions(prior, first.conflicts, picked)
      const previousText: Decisions = new Map(
        [...custom].map(([id, text]) => [id, { id, side: "custom", text }]),
      )
      const nextCustom = new Map<string, string>()
      for (const [id, decision] of carryDecisions(prior, first.conflicts, previousText))
        if (decision.side === "custom") nextCustom.set(id, decision.text)
      const retained = new Set(nextCustom.values())
      const lost = [...custom.values()].filter((text) => text && !retained.has(text))
      if (lost.length) remember((all) => [...new Set([...all, ...lost])])
      load({ base: ancestor, local: project, latest: head, preview: first })
      set(keep)
      write(nextCustom)
      select("")
      show(!first.conflicts.length)
    } catch (e) {
      if (seq === request.current) fail(e)
    } finally {
      if (seq === request.current) wait(false)
    }
  }
  useEffect(() => {
    void begin()
    return () => {
      request.current++
    }
  }, [])

  const contexts = useMemo(() => {
    if (!base || !local || !latest || !preview) return []
    const describe = mergeContext(base, local, latest, t)
    return preview.conflicts
      .map((item) => ({ item, info: describe(item) }))
      .sort((a, b) => (a.info.order ?? Infinity) - (b.info.order ?? Infinity))
  }, [base, local, latest, preview?.conflicts, language])
  const rows = useMemo(() => contexts.map((v) => v.item), [contexts])
  const count = rows.length
  const remaining = count - picked.size
  const active = current || nextUnresolved(rows, picked) || rows[0]?.id || ""
  const blocked = busy || stale || outdated
  const showingResult = summary && !!review
  function decide(decision: MergeDecision, typed = false) {
    if (busy) return
    select(decision.id)
    if (decision.side === "custom") write((before) => new Map(before).set(decision.id, decision.text))
    if (typed && decision.side === "custom")
      rememberText(JSON.stringify([latest?.revision, decision.id]), decision.text)
    set((before) => new Map(before).set(decision.id, decision))
  }
  function returnToEditor() {
    if (busy) return
    if (picked.size || custom.size || recovery.length) confirm(true)
    else close()
  }
  async function reviewResult() {
    if (!review || blocked || remaining) return
    wait(true)
    fail(undefined)
    try {
      const result = await compare(review.local, review.latest, picked)
      if (!sameComparison(review.preview, result)) {
        const keep = carryDecisions(review.preview.conflicts, result.conflicts, picked)
        load({ ...review, preview: result })
        set(keep)
        select("")
        if (keep.size !== result.conflicts.length) return
      } else {
        load({ ...review, preview: { ...result, conflicts: review.preview.conflicts } })
      }
      show(true)
    } catch (e) {
      fail(e)
    } finally {
      wait(false)
    }
  }
  async function finish() {
    if (blocked || !review?.preview.result || review.preview.problem || remaining || !summary) return
    wait(true)
    fail(undefined)
    try {
      await apply(review.local, review.latest, [...picked.values()])
    } catch (e) {
      fail(e)
    } finally {
      wait(false)
    }
  }

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || leaving}
      onOpenChange={(v) => {
        if (!v) returnToEditor()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog aria-label={t("mergeHeading")} className="merge-editor">
          <div className="merge-bar row">
            <Icon label={t("close")} run={returnToEditor} disabled={busy}>
              <ArrowLeft />
            </Icon>
            <GitMerge className="merge-brand" size={17} />
            <strong>{t("mergeHeading")}</strong>
            <span className="ellipsis merge-project">{project.title}</span>
            {base && latest && (
              <span className="merge-revisions row">
                {t("revision")} {base.revision} <ChevronRight size={13} /> {latest.revision}
              </span>
            )}
            <span className="spacer" />
            {busy && <Spinner size="sm" aria-label={t("loading")} />}
            {showingResult && count > 0 && (
              <Button size="sm" variant="tertiary" isDisabled={busy} onPress={() => show(false)}>
                <ArrowLeft />
                {t("mergeConflicts")}
              </Button>
            )}
            {review &&
              (showingResult ? (
                <Button
                  size="sm"
                  isDisabled={blocked || !!preview?.problem || !preview?.result || !!remaining}
                  onPress={() => void finish()}
                >
                  <Save />
                  {t("mergeApply")}
                </Button>
              ) : (
                <Button size="sm" isDisabled={blocked || !!remaining} onPress={() => void reviewResult()}>
                  {t("mergeCompare")}
                  <ArrowRight />
                </Button>
              ))}
          </div>
          {(!!error || outdated) && (
            <div className="merge-alert row" role="alert">
              <AlertCircle size={16} />
              <span>{outdated ? t("staleEdit") : stale ? t("mergeStale") : failure(t, error)}</span>
              <Button variant="tertiary" size="sm" isDisabled={busy} onPress={() => void begin()}>
                <RefreshCw />
                {stale || outdated ? t("mergeUpdate") : t("retry")}
              </Button>
            </div>
          )}
          {!!recovery.length && (
            <Disclosure className="merge-recovery">
              <Disclosure.Heading>
                <Disclosure.Trigger>
                  <Disclosure.Indicator />
                  {t("mergeDrafts")} · {recovery.length}
                </Disclosure.Trigger>
              </Disclosure.Heading>
              <Disclosure.Content>
                <Disclosure.Body>
                  {recovery.map((text, i) => (
                    <p key={i} dir="auto">
                      {text}
                    </p>
                  ))}
                </Disclosure.Body>
              </Disclosure.Content>
            </Disclosure>
          )}
          {review && (
            <div inert={busy} className="merge-body">
              {showingResult ? (
                <MergeSummary review={review} />
              ) : (
                contexts.length > 0 && (
                  <MergeComparison
                    rows={contexts}
                    selected={active}
                    pick={select}
                    decide={decide}
                    batch={(ids, side) =>
                      set((before) => {
                        const next = new Map(before)
                        for (const id of ids) if (!next.has(id)) next.set(id, { id, side })
                        return next
                      })
                    }
                    custom={custom}
                    picked={picked}
                    base={review.base}
                    latest={review.latest}
                  />
                )
              )}
            </div>
          )}
          {!showingResult && review && (
            <div className="merge-bottom row">
              <span className="row" role="status">
                {remaining ? <AlertCircle size={14} /> : <Check size={14} />}
                {t(remaining ? "mergeLeft" : "noteResolved")} · {remaining || count} / {count}
              </span>
              <span className="merge-hint">{t("mergeChoose")}</span>
              <span className="spacer" />
              {!!remaining && (
                <Button
                  size="sm"
                  variant="tertiary"
                  isDisabled={busy || (remaining === 1 && !picked.has(active))}
                  onPress={() => select(nextUnresolved(rows, picked, active) ?? "")}
                >
                  {t("mergeNextOpen")}
                  <ArrowRight />
                </Button>
              )}
            </div>
          )}
          {leaving && (
            <Popup
              title={t("mergeCancel")}
              close={() => confirm(false)}
              danger
              button={t("mergeCancel")}
              submit={close}
            >
              <p>{t("mergeDrop")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
