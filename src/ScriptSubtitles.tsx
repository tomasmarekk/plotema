import { useEffect, useEffectEvent, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ChevronDown } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { number } from "./model"
import { SceneLookup, type SceneRow } from "./SceneLookup"
import { SubtitleForm } from "./SubtitleExport"
import { Picker, Popup } from "./ui"

type Props = {
  id: string
  title: string
  revision: number
  current?: SceneRow
  trail?: readonly string[]
  group?: { from: string; to: string; label: string }
  denied: () => void
  close: () => void
}

type Cursor = { visit: number; line: number; offsetMs: number; index: number; bytes: number }
type Part = { text: string; next: Cursor | null }

type Summary = {
  scenes: number
  spoken: number
  estimated: number
  languages: { tag: string; translated: number; unapproved: number }[]
}

function selection(data: Summary) {
  const { spoken, estimated } = data
  return {
    count: data.scenes,
    spoken,
    languages: data.languages.map((l) => l.tag).sort((a, b) => a.localeCompare(b)),
    stats(locale: string) {
      const language = data.languages.find((l) => l.tag === locale)
      return {
        spoken,
        estimated,
        missing: locale ? spoken - (language?.translated ?? 0) : 0,
        unapproved: language?.unapproved ?? 0,
      }
    },
  }
}

export default function ScriptSubtitles({ id, title, revision, current, trail, group, denied, close }: Props) {
  const t = useT()
  const [custom, changeScope] = useState(false)
  const [exported, progress] = useState<number>()
  const [range, setRange] = useState({ from: current, to: current })
  const [lookup, choose] = useState<"from" | "to">()
  const [attempt, retry] = useState(0)
  const request = useMemo(() => {
    if (group) return { id, revision, scope: { kind: "range", from: group.from, to: group.to } }
    if (trail) return { id, revision, scope: { kind: "path", sceneIds: trail } }
    if (!custom) return { id, revision, scope: { kind: "all" } }
    if (!range.from || !range.to) return
    return {
      id,
      revision,
      scope: { kind: "range", from: range.from.id, to: range.to.id },
    }
  }, [id, revision, trail, group?.from, group?.to, custom, range])
  const [response, receive] = useState<{
    request: typeof request
    data?: ReturnType<typeof selection>
    error?: unknown
  }>()
  const reject = useEffectEvent(denied)
  useEffect(() => {
    if (!request) return
    let live = true
    call<Summary>("scriptSubtitles", request)
      .then((summary) => {
        if (live) receive({ request, data: selection(summary) })
      })
      .catch((error) => {
        if (!live) return
        if (error?.code === "forbidden") reject()
        else receive({ request, error })
      })
    return () => {
      live = false
    }
  }, [request, attempt])

  const result = response?.request === request ? response : undefined
  function select(row: SceneRow) {
    if (!lookup) return
    const from = lookup === "from" ? row : range.from
    const to = lookup === "to" ? row : range.to
    setRange(!from || !to || from.position > to.position ? { from: row, to: row } : { from, to })
    choose(undefined)
  }
  return (
    <>
      <SubtitleForm
        title={title}
        close={close}
        selection={exported === undefined ? result?.data : undefined}
        save={async (output) => {
          // A stale revision or lost permission must discard the entire file.
          // Only complete responses can reach the system download dialog.
          const parts: string[] = []
          let cursor: Cursor | undefined
          progress(0)
          try {
            for (;;) {
              const part: Part = await call<Part>("scriptSubtitles", { ...request, output, cursor })
              if (!part.text || typeof part.text !== "string") throw { code: "invalid" }
              parts.push(part.text)
              if (part.next === null) return parts.join("")
              if (
                !Number.isSafeInteger(part.next?.index) ||
                part.next.index <= (cursor?.index ?? 0) ||
                part.next.index >= (result?.data?.spoken ?? 0)
              ) {
                throw { code: "invalid" }
              }
              cursor = part.next
              progress(cursor.index)
            }
          } catch (error) {
            if ((error as Failure)?.code === "forbidden") denied()
            throw error
          } finally {
            progress(undefined)
          }
        }}
      >
        {exported !== undefined ? (
          <div className="row" role="status">
            <Spinner size="sm" aria-label={t("export")} />
            {t("lines")} {exported} / {result?.data?.spoken}
          </div>
        ) : group ? (
          <strong className="ellipsis" title={group.label}>{group.label}</strong>
        ) : trail ? (
          <strong>
            {t("trace")} · {trail.length}
          </strong>
        ) : (
          <Picker
            label={t("readScope")}
            value={custom ? "range" : "all"}
            options={{ all: t("readAll"), range: t("readCustom") }}
            change={(value) => changeScope(value === "range")}
          />
        )}
        {exported === undefined &&
          custom &&
          (["from", "to"] as const).map((end) => {
            const row = range[end]
            return (
              <Button key={end} variant="secondary" className="subtitle-endpoint" onPress={() => choose(end)}>
                <span>{t(end === "from" ? "readFrom" : "readTo")}</span>
                <bdi className="ellipsis">
                  {row ? number(row.position) + " · " + row.title : t("bdPickScene")}
                </bdi>
                <ChevronDown size={14} />
              </Button>
            )
          })}
        {!!result?.error && (
          <div role="alert">
            <p>{failure(t, result.error)}</p>
            <Button
              variant="secondary"
              onPress={() => {
                receive(undefined)
                retry(attempt + 1)
              }}
            >
              {t("retry")}
            </Button>
          </div>
        )}
        {request && !result && <Spinner size="sm" aria-label={t("loading")} />}
      </SubtitleForm>
      {lookup && (
        <Popup title={t(lookup === "from" ? "readFrom" : "readTo")} close={() => choose(undefined)}>
          <div className="pg-order pg-timing-lookup">
            <SceneLookup
              id={id}
              revision={revision}
              start={range[lookup]?.id}
              selected={range[lookup]?.id}
              label={t("bdPickScene")}
              skipOmitted
              showCount
              pick={select}
            />
          </div>
        </Popup>
      )}
    </>
  )
}
