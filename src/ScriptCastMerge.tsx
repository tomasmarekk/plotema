import { useEffect, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { call, commitScriptRevision, type Failure } from "./api"
import { CastMerge } from "./CastMerge"
import { failure, useT } from "./i18n"
import { uid, type Asset, type Project } from "./model"
import type { Roster } from "./ScriptRoster"
import { readCast } from "./scriptCastData"

type Props = {
  book: Roster
  close: (reload?: boolean) => void
  done: (saved: Roster) => void
}
type Counts = { scenes: number; lines: number }
type Catalog = { project: Project; assets: Map<string, Asset>; credits: Map<string, Counts> }

export default function ScriptCastMerge({ book, close, done }: Props) {
  const t = useT()
  const [catalog, show] = useState<Catalog>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [loaded, progress] = useState(0)
  const pending = useRef<{ key: string; requestId: string } | undefined>(undefined)
  const stale = (error as Failure)?.code === "conflict"

  useEffect(() => {
    const task = new AbortController()
    const { id, revision, title, updatedAt } = book
    async function read() {
      const { characters, assets } = await readCast(book, task.signal, progress)
      // Consolidation also changes omitted scenes. Show those credits here
      // even though they are excluded from active production totals.
      const counts = await call<Record<string, Counts>>(
        "scriptCastCounts",
        { id, revision, story: "", includeOmitted: true },
        task.signal,
      )
      if (!task.signal.aborted)
        show({
          project: { id, revision, title, updatedAt, paged: true, scenes: [], characters },
          assets,
          credits: new Map(Object.entries(counts)),
        })
    }
    void read().catch((e) => {
      if (!task.signal.aborted) fail(e)
    })
    return () => task.abort()
  }, [book, attempt])

  if (!catalog)
    return (
      <Modal.Backdrop
        isOpen
        onOpenChange={(open) => {
          if (!open) close(stale)
        }}
      >
        <Modal.Container size="sm" placement="center">
          <Modal.Dialog>
            <Modal.Header>
              <Modal.Heading>{t("cmMerge")}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              {error ? (
                <p role="alert">{stale ? t("cmStale") : failure(t, error)}</p>
              ) : (
                <div className="row" role="status">
                  <Spinner size="sm" aria-label={t("loading")} />
                  {t("characters")} · {loaded} / {book.total}
                </div>
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button size="sm" variant="ghost" onPress={() => close(stale)}>
                {t(stale ? "latest" : "cancel")}
              </Button>
              {!!error && !stale && (
                <Button
                  size="sm"
                  onPress={() => {
                    fail(undefined)
                    progress(0)
                    retry(attempt + 1)
                  }}
                >
                  {t("retry")}
                </Button>
              )}
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    )
  return (
    <CastMerge<Roster>
      {...catalog}
      active={book.character!}
      scan={false}
      flush={async () => book}
      apply={async (revision, plan) => {
        const key = JSON.stringify(plan)
        if (pending.current?.key !== key) pending.current = { key, requestId: uid() }
        const receipt = await commitScriptRevision<Roster>("applyScriptMerge", {
          id: book.id,
          revision,
          ...plan,
          requestId: pending.current.requestId,
        })
        if (
          receipt.id !== book.id ||
          receipt.revision !== revision + 1 ||
          receipt.character?.id !== plan.keepId
        )
          throw { code: "conflict" }
        return receipt
      }}
      close={close}
      done={(_, saved) => done(saved)}
    />
  )
}
