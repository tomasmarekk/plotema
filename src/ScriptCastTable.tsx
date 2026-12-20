import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { Redo2, Save, Undo2, X } from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Asset, type Character } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import type { Roster } from "./ScriptRoster"
import { Icon, Popup } from "./ui"
import { CastSheet } from "./CastSheet"
import {
  acceptedCast,
  castDelta,
  setCell,
  type ApplySheet,
  type CastCell,
  type CastData,
  type CastView,
} from "./castSheetModel"

type Receipt = Pick<CastData, "id" | "revision" | "updatedAt">
type Props = {
  book: Roster
  selected: string
  session: RefObject<CastView | undefined>
  unsentEdits?: UnsentEdits
  saved: (receipt: Receipt, character: Character) => void
  close: (reload: boolean, personId?: string) => void
}
type Page = Pick<CastData, "id" | "revision" | "storylines"> & {
  total: number
  offset: number
  rows: Character[]
  assets?: Asset[]
}

export default function ScriptCastTable({ book, selected, session, unsentEdits, saved, close }: Props) {
  const t = useT()
  const [{ id, revision, title, updatedAt, total }] = useState(book)
  const [assets, link] = useState(new Map<string, Asset>())
  const [draft, render] = useState<CastData>()
  const [writing, editing] = useState<CastCell>()
  const [previous, remember] = useState<CastData[]>([])
  const [future, redo] = useState<CastData[]>([])
  const [busy, wait] = useState(false)
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [leaving, confirm] = useState<{ personId?: string }>()
  const [copy, recover] = useState(false)
  const [progress, update] = useState(0)
  const base = useRef<CastData | undefined>(undefined)
  const current = useRef<CastData | undefined>(undefined)
  const batch = useRef<CastData | undefined>(undefined)
  const request = useRef<{ draft: CastData; requestId: string } | undefined>(undefined)
  const saving = useRef(false)
  const stale = (issue as Failure)?.code === "conflict"
  const dirty = draft !== base.current || !!writing

  function display(next: CastData) {
    // Blur and Ctrl+S can run in a single event before React renders.
    current.current = next
    render(next)
  }
  useEffect(() => {
    const task = new AbortController()
    async function read() {
      const characters: Character[] = []
      let first: Page | undefined
      do {
        const offset = characters.length
        const part = await call<Page>("scriptCastTable", { id, revision, offset }, task.signal)
        if (task.signal.aborted) return
        if (
          part.id !== id ||
          part.revision !== revision ||
          part.offset !== offset ||
          part.total !== total ||
          !part.rows.length ||
          part.rows.length + offset > total
        )
          throw { code: "invalid" }
        first ??= part
        characters.push(...part.rows)
        update(characters.length)
      } while (characters.length < total)
      link(new Map(first.assets?.map((a) => [a.id, a])))
      const loaded = { id, title, revision, updatedAt, characters, storylines: first.storylines }
      base.current = loaded
      display(loaded)
    }
    void read().catch((error) => {
      if (!task.signal.aborted) fail(error)
    })
    return () => task.abort()
  }, [id, revision, title, updatedAt, total, attempt])

  function leave(personId?: string) {
    if (saving.current) return
    if (current.current !== base.current || writing) confirm({ personId })
    else close(stale, personId)
  }
  function exportDraft() {
    const next = writing ? setCell(draft!, writing.id, writing.column, writing.value) : draft!
    return JSON.stringify(
      { id, revision: base.current!.revision, cells: castDelta(base.current!, next) },
      null,
      2,
    )
  }
  useLayoutEffect(() => {
    if (!dirty && !busy) return
    const prior = unsentEdits?.current
    if (dirty && unsentEdits) unsentEdits.current = exportDraft
    function prevent(e: Event) {
      e.preventDefault()
      if (e.type === "plotema:before-close" && !saving.current) confirm({})
    }
    window.addEventListener("plotema:before-close", prevent)
    window.addEventListener("beforeunload", prevent)
    return () => {
      if (dirty && unsentEdits) unsentEdits.current = prior
      window.removeEventListener("plotema:before-close", prevent)
      window.removeEventListener("beforeunload", prevent)
    }
  })

  function change(next: CastData) {
    if (!current.current || saving.current) return
    const prior = current.current
    remember((list) => [...list.slice(-39), prior])
    redo([])
    display(next)
  }
  function travel(forward: boolean) {
    const list = forward ? future : previous
    const next = list.at(-1)
    if (!next || !current.current || saving.current) return
    if (forward) {
      remember([...previous, current.current])
      redo(future.slice(0, -1))
    } else {
      redo([...future, current.current])
      remember(previous.slice(0, -1))
    }
    display(next)
  }

  async function commit(next: CastData, write: () => Promise<Receipt>, reviewed = false): Promise<CastData> {
    if (saving.current || !base.current || stale) throw { code: "conflict" }
    saving.current = true
    wait(true)
    fail(undefined)
    try {
      const receipt = await write()
      const { id, revision, updatedAt } = receipt
      if (id !== next.id || revision !== base.current.revision + 1) throw { code: "conflict" }
      const result = { ...next, revision, updatedAt }
      batch.current = reviewed ? base.current : undefined
      base.current = result
      display(result)
      request.current = undefined
      remember([])
      redo([])
      saved(
        { id, revision, updatedAt },
        result.characters.find((c) => c.id === selected)!,
      )
      return result
    } catch (error) {
      fail(error)
      throw error
    } finally {
      saving.current = false
      wait(false)
    }
  }
  async function flush() {
    const next = current.current!
    if (next === base.current) return next
    const cells = castDelta(base.current!, next)
    if (!cells.length) {
      display(base.current!)
      remember([])
      redo([])
      return base.current!
    }
    if (request.current?.draft !== next) request.current = { draft: next, requestId: uid() }
    const { requestId } = request.current
    return commit(next, () =>
      commitScriptRevision<Receipt>("applyScriptCast", {
        id,
        revision: next.revision,
        requestId,
        cells,
      }),
    )
  }
  const apply: ApplySheet<CastData> = async (revision, data, report) => {
    const prior = base.current
    if (!prior || prior.revision !== revision || prior !== current.current) throw { code: "conflict" }
    const next = acceptedCast(prior, report, data.picks)
    return commit(
      next,
      () =>
        commitScriptRevision<Receipt>("applyScriptCast", {
          id,
          revision,
          requestId: uid(),
          ...data,
        }),
      true,
    )
  }
  function undo() {
    const prior = batch.current
    if (!prior || current.current !== base.current || stale) return
    void commit(prior, () =>
      commitScriptRevision<Receipt>("restoreScriptRevision", {
        id,
        revision: prior.revision + 1,
        fromRevision: prior.revision,
        requestId: uid(),
      }),
    ).catch(() => {})
  }

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!leaving || copy}
      onOpenChange={(open) => {
        if (!open) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="sk-table" aria-label={t("cwTable")}>
          <div
            className="sk-table-body"
            onKeyDown={(e) => {
              if (
                !(e.ctrlKey || e.metaKey) ||
                e.nativeEvent.isComposing ||
                e.defaultPrevented ||
                (e.target as HTMLElement).closest('[role="dialog"]') !== e.currentTarget.parentElement
              )
                return
              if (e.key.toLowerCase() === "s") {
                e.preventDefault()
                if (draft && !busy && !stale) void flush().catch(() => {})
              } else if (
                e.key.toLowerCase() === "z" &&
                !(e.target as HTMLElement).closest("input,textarea")
              ) {
                e.preventDefault()
                travel(e.shiftKey)
              }
            }}
          >
            <div className="sk-table-tools row">
              <strong className="ellipsis">{title}</strong>
              <span className="spacer" />
              <small role="status">
                {dirty ? t("unsaved") : t("revision") + " " + (draft?.revision ?? revision)}
              </small>
              <Icon label={t("undo")} disabled={busy || !previous.length} run={() => travel(false)}>
                <Undo2 />
              </Icon>
              <Icon label={t("redo")} disabled={busy || !future.length} run={() => travel(true)}>
                <Redo2 />
              </Icon>
              <Button
                size="sm"
                isDisabled={busy || !dirty || stale}
                onPress={() => void flush().catch(() => {})}
              >
                {busy ? <Spinner size="sm" /> : <Save />}
                {t("save")}
              </Button>
              <Icon label={t("close")} disabled={busy} run={() => leave()}>
                <X />
              </Icon>
            </div>
            {!!issue && (
              <div className="sk-alert row wrap" role="alert">
                {stale ? t("gpStale") : failure(t, issue)}
                {dirty && (
                  <Button variant="secondary" size="sm" onPress={() => recover(true)}>
                    {t("pgCopyChanges")}
                  </Button>
                )}
                {stale ? (
                  <Button size="sm" variant="secondary" onPress={() => leave()}>
                    {t("latest")}
                  </Button>
                ) : (
                  !draft && (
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
                  )
                )}
              </div>
            )}
            {draft ? (
              <div className="sk-table-grid" inert={busy}>
                <CastSheet
                  project={draft}
                  session={session}
                  selected={selected}
                  assets={assets}
                  flush={flush}
                  change={change}
                  editing={editing}
                  apply={apply}
                  undo={undo}
                  close={() => leave()}
                  open={leave}
                />
              </div>
            ) : (
              !issue && (
                <div className="sk-wait">
                  <Spinner aria-label={t("loading")} />
                  {progress} / {total}
                </div>
              )
            )}
            {leaving && (
              <Popup
                title={t("unsaved")}
                danger
                close={() => confirm(undefined)}
                button={t("recDrop")}
                submit={() => close(stale, leaving.personId)}
              >
                <p>{title}</p>
              </Popup>
            )}
            {copy && (
              <Popup title={t("pgCopyChanges")} close={() => recover(false)} wide>
                <TextArea
                  rows={12}
                  readOnly
                  aria-label={t("changes")}
                  value={exportDraft()}
                  onFocus={(e) => e.target.select()}
                />
              </Popup>
            )}
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
