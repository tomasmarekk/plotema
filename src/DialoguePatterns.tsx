import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Search, X } from "lucide-react"
import { useT, failure, type Key } from "./i18n"
import { call, type Failure } from "./api"
import { Icon, Menu, Popup } from "./ui"
import { modes, sorts, type Pattern, type Report } from "./dialoguePassModel"

type Request = Pattern & {
  id: string
  revision: number
  characterId: string
  compareId: string
  listenerId: string
  sceneIds: string[]
}
type Answer = { request: Request; data?: Report; error?: unknown }

export function usePatterns(payload: Request | undefined) {
  const [answer, receive] = useState<Answer>()
  useEffect(() => {
    if (!payload) return
    let current = true
    const handle = window.setTimeout(
      () => {
        void call<Report>("dialoguePatterns", payload).then(
          (data) => {
            if (current) receive({ request: payload, data })
          },
          (error) => {
            if (current) receive({ request: payload, error })
          },
        )
      },
      payload.query && !payload.phrase ? 230 : 0,
    )
    return () => {
      current = false
      window.clearTimeout(handle)
    }
  }, [payload])
  // A click on a phrase invalidates the example lines but not the counts.
  const data = payload && answer?.request === payload ? answer.data : undefined
  const hits = useMemo(
    () => (payload?.phrase ? new Map(data?.hits.map((h) => [h.lineId, h.ranges])) : undefined),
    [payload?.phrase, data],
  )
  const prev = answer?.request
  const same =
    !data &&
    payload &&
    prev &&
    prev.id === payload.id &&
    prev.revision === payload.revision &&
    prev.characterId === payload.characterId &&
    prev.listenerId === payload.listenerId &&
    prev.compareId === payload.compareId &&
    prev.mode === payload.mode &&
    prev.sort === payload.sort &&
    prev.offset === payload.offset &&
    prev.width === payload.width &&
    prev.query === payload.query &&
    prev.sceneIds.length === payload.sceneIds.length &&
    prev.sceneIds.every((id, i) => id === payload.sceneIds[i])
  return {
    data,
    counts: data ?? (same ? answer?.data : undefined),
    hits,
    error: answer?.request === payload ? answer?.error : undefined,
  }
}
type Props = {
  pattern: Pattern
  change: (value: Partial<Pattern>) => void
  result?: Report
  error?: unknown
  select: (phrase?: string) => void
  peer: string
  speaker: string
}
export function Phrases({ pattern: p, change, result, error, select, peer, speaker }: Props) {
  const t = useT(),
    [help, explain] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [p.offset, p.query, p.mode, p.sort, p.width])
  const text = (k: Key) => t(k)
  const caption = (k: keyof typeof sorts) => t(sorts[k])
  const issue = (error as Failure | undefined)?.message?.includes("Too many dialogue patterns")
    ? t("vpNarrow")
    : error
      ? failure(t, error)
      : ""
  const max = result?.total ?? 0
  const peak = Math.max(1, ...(result?.rows.map((r) => Math.max(r.count, r.otherCount)) ?? []))
  return (
    <section className="vp-patterns vp-pane" aria-label={t("vpPatterns")}>
      <div className="vp-strip">
        <h3>{t("vpPatterns")}</h3>
        <span className="spacer" />
        <Icon label={t("vpCounts")} run={() => explain(true)}>
          <CircleHelp />
        </Icon>
      </div>
      <div className="vp-pattern-controls">
        <div className="vp-menu-row">
          <Menu
            label={t("vpPattern")}
            items={Object.entries(modes).map(([id, k]) => ({ id, label: text(k) }))}
            style="vp-option"
            select={(mode) => change({ mode: mode as Pattern["mode"] })}
          >
            <span className="ellipsis">{t(modes[p.mode])}</span>
            <ChevronDown />
          </Menu>
          {p.mode !== "line" && (
            <Menu
              label={t("vpLength")}
              style="vp-size"
              items={[1, 2, 3, 4, 5].map((n) => ({ id: String(n), label: String(n) }))}
              select={(n) => change({ width: Number(n) })}
            >
              <span>{p.width}</span>
              <ChevronDown />
            </Menu>
          )}
        </div>
        <Menu
          label={caption(p.sort)}
          items={Object.entries(sorts).map(([id, k]) => ({ id, label: text(k) }))}
          style="vp-option"
          select={(sort) => change({ sort: sort as Pattern["sort"] })}
        >
          <span className="ellipsis">{caption(p.sort)}</span>
          <ChevronDown />
        </Menu>
        <div className="vp-search">
          <Search />
          <Input
            aria-label={t("vpFilter")}
            value={p.query}
            maxLength={120}
            placeholder={t("vpFilter")}
            onChange={(e) => change({ query: e.target.value })}
          />
          {p.query && (
            <Icon label={t("clear")} run={() => change({ query: "" })}>
              <X />
            </Icon>
          )}
        </div>
        <div className="vp-counts">
          <small>{t("vpTimes")}</small>
          <b className="ellipsis" title={t("vpMine") + " · " + speaker}>
            {speaker}
          </b>
          <b className="ellipsis" title={peer}>
            {peer}
          </b>
        </div>
      </div>
      <div className="vp-phrases" ref={list}>
        {issue ? (
          <p className="vp-message" role="alert">
            {issue}
          </p>
        ) : !result ? (
          <Spinner size="sm" aria-label={t("loading")} />
        ) : !max ? (
          <p className="vp-message">{t(p.query ? "noResults" : "vpEmpty")}</p>
        ) : (
          result.rows.map((row) => {
            const active = p.phrase === row.phrase
            return (
              <Button
                key={row.phrase}
                size="sm"
                variant="ghost"
                className="vp-phrase"
                aria-label={row.phrase}
                aria-pressed={active}
                onPress={() => select(active ? undefined : row.phrase)}
              >
                <span dir="auto" title={row.phrase}>
                  {row.phrase}
                </span>
                <b title={t("lines") + " · " + row.lines}>
                  <i style={{ width: (row.count / peak) * 100 + "%" }} />
                  {row.count}
                </b>
                <b title={t("lines") + " · " + row.otherLines}>
                  <i style={{ width: (row.otherCount / peak) * 100 + "%" }} />
                  {row.otherCount || "–"}
                </b>
              </Button>
            )
          })
        )}
      </div>
      {result && (
        <div className="vp-sample">
          <small title={t("vpFocus")} className="ellipsis">
            {speaker}
          </small>
          <small>{result.main.lines}</small>
          <small>{result.main.words}</small>
          <small className="ellipsis" title={peer}>
            {peer}
          </small>
          <small>{result.other.lines}</small>
          <small>{result.other.words}</small>
          <span />
          <small>{t("lines")}</small>
          <small>{t("words")}</small>
        </div>
      )}
      {max > 50 && (
        <div className="vp-bottom">
          <small>
            {p.offset + 1}–{Math.min(max, p.offset + 50)} / {max}
          </small>
          <span className="spacer" />
          <Icon label={t("findPrevPage")} disabled={!p.offset} run={() => change({ offset: p.offset - 50 })}>
            <ChevronLeft />
          </Icon>
          <Icon
            label={t("findNextPage")}
            disabled={p.offset + 50 >= max}
            run={() => change({ offset: p.offset + 50 })}
          >
            <ChevronRight />
          </Icon>
        </div>
      )}
      {help && (
        <Popup title={t("vpPatterns")} close={() => explain(false)}>
          <p>{t("vpCounts")}</p>
          <p>{t("vpHint")}</p>
          <p>
            {t("vpLength")} · {p.mode === "line" ? t("vpLine") : p.width}
          </p>
          {result && (
            <div className="vp-help">
              {(
                [
                  [speaker, result.main],
                  [peer, result.other],
                ] as const
              ).map(([role, stats], i) => (
                <p key={i}>
                  {role} · {stats.lines} {t("lines")} · {stats.words} {t("words")}
                </p>
              ))}
            </div>
          )}
        </Popup>
      )}
    </section>
  )
}
