import { Button, Spinner } from "@heroui/react"
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { FieldSchema, FieldValues } from "./LineFields.tsx"
import { namedFields, type FieldUse } from "./lineFields.ts"
import { uid, type LineField, type LineValue } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import { saveProduction, type Preview } from "./ScriptDialogueActions"
import type { SavedRevision } from "./ScriptRewrite"
import { Popup } from "./ui"

export type FieldTarget = { lineIds?: string[]; initial?: string }
type Summary = {
  revision: number
  fields: LineField[]
  counts: Record<string, Omit<FieldUse, "options"> & { options: Record<string, number> }>
  total: number
  omitted: number
}

export default function ScriptLineFields({
  id,
  revision,
  target,
  unsentEdits,
  saved,
  denied,
  close,
  refresh,
}: {
  id: string
  revision: number
  target: FieldTarget
  unsentEdits?: UnsentEdits
  saved: (receipt: SavedRevision, schema?: { previous: LineField[]; next: LineField[] }) => void
  denied: () => void
  close: () => void
  refresh: () => void
}) {
  const t = useT()
  const { lineIds, initial } = target
  const [attempt, retry] = useState(0)
  const [error, fail] = useState<unknown>()
  const [data, receive] = useState<{
    total: number
    fields: LineField[]
    counts: Map<string, FieldUse>
    omitted: number
  }>()
  const [busy, wait] = useState(false)
  const saving = useRef(false)
  const deny = useEffectEvent(denied)
  const large = lineIds && lineIds.reduce((n, key) => n + key.length + 3, 0) > 16 * 1024 * 1024 - 8192
  useEffect(() => {
    if (large) return
    const controller = new AbortController()
    const { signal } = controller
    void call<Summary>("scriptLineFields", { id, revision, lineIds }, signal)
      .then((row) => {
        if (signal.aborted) return
        if (row.revision !== revision || (lineIds && row.total !== lineIds.length)) throw { code: "conflict" }
        const counts = new Map<string, FieldUse>()
        for (const [key, usage] of Object.entries(row.counts)) {
          counts.set(key, { ...usage, options: new Map(Object.entries(usage.options)) })
        }
        receive({ total: row.total, fields: row.fields, omitted: row.omitted, counts })
      })
      .catch((reason) => {
        if (signal.aborted) return
        if ((reason as Failure)?.code === "forbidden") deny()
        else fail(reason)
      })
    return () => controller.abort()
  }, [id, revision, lineIds, attempt, large])

  const keep = useCallback(
    (draft: unknown) => {
      const exportDraft = () => JSON.stringify({ id, revision, lineIds, draft }, null, 2)
      if (unsentEdits) unsentEdits.current = exportDraft
      return () => {
        if (unsentEdits?.current === exportDraft) unsentEdits.current = undefined
      }
    },
    [id, revision, lineIds, unsentEdits],
  )

  const stale = (error as Failure)?.code === "conflict"
  const title = t(lineIds ? "lfEdit" : "lfManage")
  const notice =
    (error as Failure)?.code === "pdLimit"
      ? t("pdLimit")
      : error
        ? stale
          ? t("pgChanged")
          : failure(t, error)
        : undefined
  if (!data || data.omitted) {
    return (
      <Popup title={title} close={close}>
        {large ? (
          <p role="alert">{t("pdLimit")}</p>
        ) : data?.omitted ? (
          <p role="alert">
            {t("spOmitted")} · {data.omitted} · {t("pdBlocked")}
          </p>
        ) : notice ? (
          <>
            <p role="alert">{notice}</p>
            <Button
              size="sm"
              onPress={
                stale
                  ? refresh
                  : () => {
                      fail(undefined)
                      retry(attempt + 1)
                    }
              }
            >
              {t(stale ? "latest" : "retry")}
            </Button>
          </>
        ) : (
          <Spinner aria-label={t("loading")} />
        )}
      </Popup>
    )
  }
  async function submit(write: () => Promise<SavedRevision>, next?: LineField[]) {
    if (!data || saving.current) return
    saving.current = true
    wait(true)
    fail(undefined)
    try {
      const receipt = await write()
      if (receipt.revision === revision) close()
      else saved(receipt, next ? { previous: data.fields, next } : undefined)
    } catch (reason) {
      saving.current = false
      wait(false)
      if ((reason as Failure)?.code === "forbidden") denied()
      else fail(reason)
    }
  }
  const remote = { busy, error: notice, keep, stale }
  // An empty project needs a first column before its selected rows can take values.
  if (!lineIds || !data.fields.length)
    return (
      <FieldSchema
        source={data.fields}
        counts={data.counts}
        close={stale ? refresh : close}
        remote={remote}
        save={(draft) => {
          const fields = namedFields(draft)
          void submit(
            () =>
              commitScriptRevision<SavedRevision>("saveScriptLineFields", {
                id,
                revision,
                fields,
                requestId: uid(),
              }),
            fields,
          )
        }}
      />
    )
  const save = (edits: Map<string, LineValue | null>) => {
    const change = { values: Object.fromEntries(edits) }
    const payload = { id, revision, lineIds, change }
    if (new TextEncoder().encode(JSON.stringify(payload)).length > 16 * 1024 * 1024 - 8192) {
      fail({ code: "pdLimit" })
      return
    }
    void submit(async () => {
      const check = await call<Preview>("previewScriptDialogue", payload)
      if (check.limited) throw { code: "pdLimit" }
      if (
        check.selected !== lineIds.length ||
        !check.changed ||
        check.omitted ||
        check.empty ||
        check.missing ||
        check.placeholders
      )
        throw { code: "conflict" }
      return saveProduction(id, revision, lineIds, change)
    })
  }
  return (
    <FieldValues
      fields={data.fields}
      total={data.total}
      counts={data.counts}
      initial={initial}
      close={stale ? refresh : close}
      save={save}
      remote={remote}
    />
  )
}
