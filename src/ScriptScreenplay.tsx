import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { number, uid } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedRevision } from "./ScriptRewrite"
import type { SetupBook } from "./screenplaySetup"
import type { SavedVisit } from "./reading"
import { collectSetup, type SetupPage, type SetupWrite } from "./scriptSetupModel"
import { Lookup } from "./KnowledgeEditor"
import { Popup } from "./ui"
import { rangeLabel } from "./ReadingExport"
import { PagePreview } from "./PagePreview"
import { SetupForm } from "./ScreenplaySetup.tsx"

type Props = {
  id: string
  revision: number
  current: string
  mode: "setup" | "proof"
  group?: { start: number; end: number; label: string; path?: SavedVisit[] }
  unsentEdits?: UnsentEdits
  close: (refresh: boolean) => void
  denied: () => void
  saved: (receipt: SavedRevision, count: number) => void
  jump: (scene: string) => void
}

function ScriptProof({
  book,
  group,
  close,
  jump,
  denied,
}: Pick<Props, "close" | "jump" | "denied" | "group"> & { book: SetupBook }) {
  const t = useT()
  const total = book.scenes.length
  const [range, select] = useState({ start: 0, end: total })
  const { start, end } = group ?? range
  const omitted = t("spOmitted")
  const options = useMemo(
    () =>
      group
        ? []
        : book.scenes.map((s, i) => ({
            id: s.id,
            label: (s.productionNumber ?? number(i)) + " · " + (s.omitted ? omitted : s.title),
            detail: s.omitted ? "" : s.heading,
          })),
    [book, omitted, group],
  )
  // Keep the endpoints accessible even if the whole script exceeds the
  // pagination budget. Page numbers are local to the selected proof.
  const controls = group ? (
    <div className="proof-fields">
      <div className="row spread">
        <small>{t("readScope")}</small>
        <strong>{rangeLabel(start, end - start)}</strong>
      </div>
      <bdi className="ellipsis" title={group.label}>{group.label}</bdi>
    </div>
  ) : (
    <div className="proof-fields">
      {(["from", "to"] as const).map((side) => (
        <Lookup
          key={side}
          label={t(side === "from" ? "readFrom" : "readTo")}
          rows={options}
          selected={options[side === "from" ? start : end - 1].id}
          choose={(id) => {
            const index = options.findIndex((item) => item.id === id)
            if (index < 0) return
            select(
              side === "from"
                ? { start: index, end: Math.max(end, index + 1) }
                : { start: Math.min(start, index), end: index + 1 },
            )
          }}
        />
      ))}
      {(start !== 0 || end !== total) && (
        <Button size="sm" variant="tertiary" onPress={() => select({ start: 0, end: total })}>
          {t("readAll")}
        </Button>
      )}
    </div>
  )
  return (
    <PagePreview
      paged
      project={book}
      start={start}
      end={end}
      controls={controls}
      path={group?.path}
      jump={jump}
      close={() => close(false)}
      denied={denied}
      stale={() => close(true)}
    />
  )
}

export default function ScriptScreenplay({
  id,
  revision,
  current,
  mode,
  group,
  close,
  jump,
  denied,
  saved,
  unsentEdits,
}: Props) {
  const t = useT()
  const proof = mode === "proof"
  const [book, setBook] = useState<SetupBook>()
  const [progress, report] = useState("")
  const [attempt, retry] = useState(0)
  const [error, fail] = useState<unknown>()
  const [busy, wait] = useState(false)
  const pending = useRef(false)
  const last = useRef<{ key: string; requestId: string } | undefined>(undefined)
  const conflict = (error as Failure)?.code === "conflict"
  useEffect(() => {
    const task = new AbortController()
    fail(undefined)
    report("")
    collectSetup(
      id,
      revision,
      proof,
      (offset) => call<SetupPage>("scriptSetup", { id, revision, offset, proof }, task.signal),
      (n, total) => {
        if (task.signal.aborted) throw { code: "cancelled" }
        report(n + " / " + total)
      },
    )
      .then((data) => {
        if (task.signal.aborted) return
        if (!data.scenes.some((s) => s.id === current)) throw { code: "conflict" }
        setBook(data)
      })
      .catch((e) => {
        if (task.signal.aborted) return
        if ((e as Failure)?.code === "forbidden") return denied()
        fail(e)
      })
    return () => task.abort()
  }, [id, revision, current, proof, attempt])

  async function save(patch: SetupWrite) {
    if (pending.current || conflict || !book) return
    pending.current = true
    wait(true)
    fail(undefined)
    const key = JSON.stringify(patch)
    if (last.current?.key !== key) last.current = { key, requestId: uid() }
    try {
      const result = await commitScriptRevision<SavedRevision>("saveScriptSetup", {
        id,
        revision: book.revision,
        requestId: last.current.requestId,
        ...patch,
      })
      if (result.id !== id || result.revision !== book.revision + 1) throw { code: "conflict" }
      saved(result, patch.rows.length + Number(!!patch.titlePage))
    } catch (e) {
      if ((e as Failure)?.code === "forbidden") return denied()
      fail(e)
    } finally {
      pending.current = false
      wait(false)
    }
  }

  if (!book)
    return (
      <Popup title={t(proof ? "spPages" : "spSetup")} close={() => close(conflict)}>
        {error ? (
          <>
            <p role="alert">{failure(t, error)}</p>
            {!conflict && <Button onPress={() => retry(attempt + 1)}>{t("retry")}</Button>}
          </>
        ) : (
          <div className="row" role="status">
            <Spinner size="sm" />
            {t("loading")} {progress}
          </div>
        )}
      </Popup>
    )
  if (proof) return <ScriptProof book={book} group={group} close={close} jump={jump} denied={denied} />
  return (
    <SetupForm
      project={book}
      sceneId={current}
      submit={(_, patch) => void save(patch)}
      close={() => {
        if (!pending.current) close(conflict || !!last.current)
      }}
      unsentEdits={unsentEdits}
      busy={busy}
      error={error}
      conflict={conflict}
    />
  )
}
