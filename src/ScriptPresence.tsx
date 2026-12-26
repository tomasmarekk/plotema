import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { Redo2, Undo2, X } from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Asset, type Character, type Project } from "./model"
import type { SceneRow } from "./SceneLookup"
import type { Roster } from "./ScriptRoster"
import type { TestPlay } from "./storyTests"
import type { Exchanges } from "./presenceModel"
import { PresenceDesk } from "./PresenceDesk"
import { readCast } from "./scriptCastData"
import { collectPresence, presenceEdit, type CatalogPage } from "./scriptPresenceModel"
import { Icon } from "./ui"

const ScriptPlayback = lazy(() => import("./ScriptPlayback"))
type Receipt = Pick<Project, "id" | "revision" | "updatedAt">
type Props = {
  book: Roster
  selected: string
  current: SceneRow
  saved: (receipt: Receipt, character: Character) => void
  visit: (target: { scene: SceneRow; first?: string }) => void
  close: (reload: boolean, personId?: string) => void
  sides: (personId: string) => void
}

export default function ScriptPresence({ book, selected, current, saved, visit, close, sides }: Props) {
  const t = useT()
  const [initial] = useState(book)
  const [project, show] = useState<Project>()
  const [assets, link] = useState(new Map<string, Asset>())
  const [exchanges, pairs] = useState<Exchanges>()
  const [progress, report] = useState("")
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [busy, wait] = useState(false)
  const pending = useRef(false)
  const request = useRef<{ key: string; requestId: string } | undefined>(undefined)
  const [step, remember] = useState<{ target: Project; redo: boolean }>()
  const [run, play] = useState<TestPlay>()
  const stale = (issue as Failure)?.code === "conflict" || (issue as Failure)?.code === "forbidden"
  const flush = useCallback(async () => project!, [project])

  useEffect(() => {
    const task = new AbortController()
    const { id, revision, title, updatedAt } = initial
    fail(undefined)
    report("")
    async function load() {
      const { characters, assets } = await readCast(initial, task.signal)
      const { scenes, outline, storylines, exchanges } = await collectPresence(
        id,
        revision,
        (offset) => call<CatalogPage>("scriptPresenceCatalog", { id, revision, offset }, task.signal),
        (n, total) => {
          if (!task.signal.aborted) report(n + " / " + total)
        },
      )
      if (task.signal.aborted) return
      if (!characters.some((c) => c.id === selected) || scenes[current.position]?.id !== current.id)
        throw { code: "conflict" }
      link(assets)
      pairs(exchanges)
      show({ id, revision, title, updatedAt, paged: true, characters, scenes, outline, storylines })
    }
    void load().catch((e) => {
      if (!task.signal.aborted) fail(e)
    })
    return () => task.abort()
  }, [initial, attempt, selected, current.id, current.position])

  useEffect(() => {
    function guard(e: Event) {
      if (pending.current) e.preventDefault()
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [])

  async function change(next: Project, restore = false) {
    if (!project || pending.current || stale) throw { code: "conflict" }
    const { id, revision } = project
    const patch = restore ? { fromRevision: revision - 1 } : presenceEdit(project, next)
    const action =
      "fromRevision" in patch
        ? "restoreScriptRevision"
        : "cells" in patch
          ? "applyScriptCast"
          : "saveScriptPresence"
    const key = JSON.stringify([revision, patch])
    if (request.current?.key !== key) request.current = { key, requestId: uid() }
    pending.current = true
    wait(true)
    fail(undefined)
    try {
      const receipt = await commitScriptRevision<Receipt>(action, {
        id,
        revision,
        requestId: request.current.requestId,
        ...patch,
      })
      if (receipt.id !== id || receipt.revision !== revision + 1) throw { code: "conflict" }
      const updated = { ...next, ...receipt }
      request.current = undefined
      remember({ target: project, redo: restore && !step?.redo })
      show(updated)
      saved(
        receipt,
        updated.characters.find((c) => c.id === selected)!,
      )
    } catch (e) {
      fail(e)
      throw e
    } finally {
      pending.current = false
      wait(false)
    }
  }
  function travel(redo: boolean) {
    if (!step || step.redo !== redo || pending.current || stale) return
    void change(step.target, true).catch(() => {})
  }
  function leave(person?: string) {
    if (!pending.current) close(stale || !!request.current, person)
  }
  function go(id: string, first?: string) {
    if (!project || pending.current) return
    const position = project.scenes.findIndex((s) => s.id === id)
    if (position < 0) return
    const scene = project.scenes[position]
    visit({
      scene: {
        id,
        title: scene.title,
        position,
        number: scene.productionNumber ?? null,
        omitted: scene.omitted,
      },
      first,
    })
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!run}
      onOpenChange={(open) => {
        if (!open) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="sk-table" aria-label={t("cpTitle")}>
          <div
            className="sk-table-body"
            aria-busy={busy}
            inert={busy}
            onKeyDownCapture={(e) => {
              const key = e.key.toLowerCase()
              if (
                !(e.ctrlKey || e.metaKey) || e.altKey ||
                e.defaultPrevented || e.nativeEvent.isComposing ||
                (key !== "z" && !(key === "y" && e.ctrlKey && !e.shiftKey))
              ) return
              const node = e.target as HTMLElement
              if (
                node.closest("input,textarea,[contenteditable=true]") ||
                node.closest('[role="dialog"]') !== e.currentTarget.closest('[role="dialog"]')
              ) return
              e.preventDefault()
              e.stopPropagation()
              travel(key === "y" || e.shiftKey)
            }}
          >
            {!!issue && (
              <div role="alert" className="sk-alert row">
                <span>{failure(t, issue)}</span>
                {!stale && !project && (
                  <Button size="sm" onPress={() => retry(attempt + 1)}>
                    {t("retry")}
                  </Button>
                )}
                <Icon label={t("close")} run={() => leave()}>
                  <X />
                </Icon>
              </div>
            )}
            {project ? (
              <PresenceDesk
                project={project}
                assets={assets}
                exchanges={exchanges}
                selected={selected}
                sides={busy || stale || request.current ? undefined : sides}
                sceneId={current.id}
                flush={flush}
                change={change}
                close={() => leave()}
                open={leave}
                go={go}
                launch={play}
                actions={
                  <>
                    {busy && <Spinner size="sm" aria-label={t("saving")} />}
                    <Icon
                      label={t("undo")}
                      disabled={busy || stale || !step || step.redo}
                      run={() => travel(false)}
                    >
                      <Undo2 />
                    </Icon>
                    <Icon label={t("redo")} disabled={busy || stale || !step?.redo} run={() => travel(true)}>
                      <Redo2 />
                    </Icon>
                  </>
                }
              />
            ) : (
              !issue && (
                <div className="sk-wait">
                  <Spinner size="sm" aria-label={t("loading")} />
                  {progress}
                  <Icon label={t("close")} run={() => leave()}>
                    <X />
                  </Icon>
                </div>
              )
            )}
          </div>
          {run && project && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ScriptPlayback
                id={project.id}
                projectTitle={project.title}
                revision={project.revision}
                start={run.route.start}
                initialRoute={run.route}
                close={() => play(undefined)}
                denied={() => close(true)}
                locate={(target, latest, block) => {
                  if (latest) close(true)
                  else go(target, block)
                }}
              />
            </Suspense>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
