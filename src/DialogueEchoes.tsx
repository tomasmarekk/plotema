import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner, Tabs } from "@heroui/react"
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  RefreshCw,
  Repeat2,
  UserRound,
  UsersRound,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Icon, Menu, Popup } from "./ui"
import { Exchange, Snippet } from "./PassLines"
import { editIssue, passRequest, type Drafts, type PassLine, type RangePair } from "./dialoguePassModel"
import { versionOf, type StoryTest } from "./storyTests"
import { sceneLabel } from "./model"
import type { Asset, Character, Project } from "./model"
import "./dialogue-echoes.css"

const pageSize = 30
const kinds = { all: "all", same: "ehSame", shared: "ehShared", revisit: "ehRevisit" } as const
type Category = keyof typeof kinds
type Stop = { lineId: string; step: number; range: RangePair }
type Pair = { category: Exclude<Category, "all">; between: number; earlier: Stop; later: Stop }
type Report = { total: number; spoken: number; pairs: Pair[]; same: number; shared: number; revisit: number }
type Options = { width: number; between: number; category: Category }
export const initialEchoes: Options = { width: 2, between: 5, category: "all" }
type Props = {
  source: Project
  lines: PassLine[]
  sceneIds: string[]
  includeOmitted: boolean
  test?: StoryTest
  mine: string
  peer: string
  listener: string
  options: Options
  configure: (next: Options) => void
  drafts: Drafts
  update: (line: PassLine, text: string) => void
  cast: Map<string, Character>
  assets: Map<string, Asset>
  go: (line: PassLine) => void
  refresh: () => void
}

type Side = "earlier" | "later"
const sides = ["earlier", "later"] as const
function symbol(category: Pair["category"]) {
  if (category === "revisit") return <Repeat2 />
  return category === "same" ? <UserRound /> : <UsersRound />
}

export function DialogueEchoes({
  source,
  lines,
  sceneIds,
  includeOmitted,
  test,
  mine,
  peer,
  listener,
  options,
  configure,
  drafts,
  update,
  cast,
  assets,
  go,
  refresh,
}: Props) {
  const t = useT()
  const lookup = useMemo(() => new Map(lines.map((l) => [l.block.id, l])), [lines])
  // Freeze the report while a line is being rewritten. The live exchange
  // always uses the current drafts, including during paging.
  const [checked, check] = useState<Drafts>(drafts)
  const [page, setPage] = useState(0)
  const [index, pick] = useState(0)
  const [selection, highlight] = useState<{ id: string; text: string; range: RangePair }>()
  const [side, select] = useState<Side>()
  const [panel, tab] = useState("ehTitle")
  const [help, explain] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const invalid = editIssue(drafts)
  const changed =
    checked.size !== drafts.size || [...checked].some(([key, v]) => drafts.get(key)?.text !== v.text)
  const request = useMemo(
    () => ({
      id: source.id,
      revision: source.revision,
      compareId: peer,
      listenerId: listener,
      sceneIds,
      includeOmitted,
      test: test && versionOf(test),
      ...options,
      offset: page * pageSize,
      ...passRequest(mine, checked),
    }),
    [source, peer, listener, sceneIds, includeOmitted, test, options, page, mine, checked],
  )
  const [answer, receive] = useState<{ request: typeof request; data?: Report; error?: unknown }>()
  useEffect(() => {
    let live = true
    void call<Report>("dialogueEchoes", request).then(
      (data) => {
        if (live) receive({ request, data })
      },
      (error) => {
        if (live) receive({ request, error })
      },
    )
    return () => {
      live = false
    }
  }, [request])
  const result = answer?.request === request ? answer : undefined
  const data = result?.data
  const error = result?.error
  const over = /exceeds limits|Too many dialogue patterns/.test((error as Failure | undefined)?.message ?? "")
  const pair = data?.pairs[index]
  const active = side ?? (pair && lookup.get(pair.later.lineId)?.speaker.id === mine ? "later" : "earlier")
  const row = pair && lookup.get(pair[active].lineId)
  const selected = page * pageSize + index
  function move(n: number, which?: Side) {
    highlight(undefined)
    setPage(Math.floor(n / pageSize))
    pick(n % pageSize)
    select(which)
    tab("vpContext")
  }
  function search(next: Partial<Options>) {
    configure({ ...options, ...next })
    if (!invalid) check(drafts)
    move(0)
    tab("ehTitle")
  }
  useLayoutEffect(() => {
    const box = list.current
    if (!box) return
    const reveal = () => {
      const target = box.querySelector('[aria-current="true"]')
      if (!target || !box.clientHeight) return
      const a = target.getBoundingClientRect(),
        b = box.getBoundingClientRect()
      if (a.top < b.top) box.scrollTop += a.top - b.top
      else if (a.bottom > b.bottom) box.scrollTop += a.bottom - b.bottom
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(box)
    return () => observer.disconnect()
  }, [data, index, active, panel])
  return (
    <>
      <div className="eh-options">
        <Menu
          label={t("ehCategory")}
          style="eh-choice eh-category"
          items={Object.entries(kinds).map(([id, key]) => ({ id, label: t(key) }))}
          select={(category) => search({ category: category as Category })}
        >
          <span className="ellipsis">{t(kinds[options.category])}</span>
          <ChevronDown />
        </Menu>
        <Menu
          label={t("ehWords")}
          style="eh-choice"
          items={[1, 2, 3, 4, 5, 0].map((n) => ({ id: String(n), label: n ? String(n) : t("vpLine") }))}
          select={(width) => search({ width: Number(width) })}
        >
          <span className="ellipsis">{options.width ? t("ehWords") : t("vpLine")}</span>
          {!!options.width && <b>{options.width}</b>}
          <ChevronDown />
        </Menu>
        <Menu
          label={t("ehGap")}
          style="eh-choice"
          items={[0, 1, 2, 5, 10, 20, 50, 100].map((n) => ({ id: String(n), label: String(n) }))}
          select={(between) => search({ between: Number(between) })}
        >
          <span className="ellipsis">{t("ehGap")}</span>
          <b>{options.between}</b>
          <ChevronDown />
        </Menu>
        <span className="spacer" />
        <Button
          className="eh-recheck"
          size="sm"
          variant={changed ? "secondary" : "ghost"}
          isDisabled={!!invalid}
          onPress={() => search({})}
        >
          <RefreshCw />
          {t("rtRecheck")}
        </Button>
        <Icon label={t("cbShowInfo")} run={() => explain(true)}>
          <CircleHelp />
        </Icon>
      </div>
      {changed && (
        <div className="vp-warning" role="status">
          {t("ehChanged")}
        </div>
      )}
      {!result ? (
        <div className="eh-empty">
          <Spinner size="sm" aria-label={t("loading")} />
        </div>
      ) : !data ? (
        <div className="eh-empty" role="alert">
          <p>{over ? t("vpNarrow") : failure(t, error)}</p>
          <Button size="sm" variant="tertiary" onPress={refresh}>
            {t("cpRecheck")}
          </Button>
        </div>
      ) : (
        <>
          <Tabs className="vp-tabs eh-tabs" selectedKey={panel} onSelectionChange={(key) => tab(String(key))}>
            <Tabs.ListContainer>
              <Tabs.List aria-label={t("ehTitle")}>
                {(["ehTitle", "vpContext"] as const).map((key) => (
                  <Tabs.Tab key={key} id={key} isDisabled={key === "vpContext" && !row}>
                    <span className="ellipsis">{t(key)}</span>
                    <Tabs.Indicator />
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          <div className="eh-work" data-panel={panel}>
            <section className="eh-list vp-pane" aria-label={t("ehTitle")}>
              <div className="vp-strip">
                <h3 className="ellipsis">
                  {t("ehTitle")} <span className="vp-count">· {data.total}</span>
                </h3>
                <span className="spacer" />
                <small>
                  {t("lines")} · {data.spoken}
                </small>
              </div>
              <div className="eh-kinds">
                {(["same", "shared", "revisit"] as const).map((k) => (
                  <Button
                    key={k}
                    size="sm"
                    variant="ghost"
                    aria-pressed={options.category === k}
                    onPress={() => search({ category: options.category === k ? "all" : k })}
                  >
                    {symbol(k)}
                    <span className="ellipsis">{t(kinds[k])}</span>
                    <b>{data[k]}</b>
                  </Button>
                ))}
              </div>
              <div className="eh-results" ref={list} key={page}>
                {!pair && (
                  <div className="vp-message">
                    <strong>{t("ehEmpty")}</strong>
                    <p>{t(options.category === "revisit" && !test ? "ehRoute" : "ehTip")}</p>
                  </div>
                )}
                {data.pairs.map((p, i) => (
                  <article key={i}>
                    <div className="eh-pair">
                      {symbol(p.category)}
                      <b>{t(kinds[p.category])}</b>
                      <small>
                        {t("ehBetween")} · {p.between}
                      </small>
                    </div>
                    {sides.map((which) => {
                      const stop = p[which]
                      const line = lookup.get(stop.lineId)!
                      const text = checked.get(stop.lineId)?.text ?? line.block.text
                      const actual = drafts.get(stop.lineId)?.text ?? line.block.text
                      const visit = test ? t("cpStep") + " " + stop.step + " · " : ""
                      return (
                        <Button
                          key={which}
                          size="sm"
                          variant="ghost"
                          className="vp-row eh-side"
                          aria-current={(i === index && active === which) || undefined}
                          aria-label={[
                            t(which === "earlier" ? "eventEarlier" : "eventLater"),
                            line.speaker.name,
                            visit + line.scene.title,
                            stop.lineId,
                            text.slice(0, 160),
                          ].join(" · ")}
                          data-other={line.speaker.id !== mine}
                          onPress={() => {
                            move(page * pageSize + i, which)
                            if (line.speaker.id === mine)
                              highlight({ id: stop.lineId, text, range: stop.range })
                          }}
                        >
                          <span className="vp-row-head">
                            <strong className="ellipsis" dir="auto">
                              {line.speaker.name}
                            </strong>
                            {text !== actual && <span>{t("edited")}</span>}
                            <small className="ellipsis">
                              {visit}
                              {sceneLabel(line.scene, line.position)} · {line.scene.title}
                            </small>
                          </span>
                          <Snippet text={text} ranges={[stop.range]} />
                        </Button>
                      )
                    })}
                  </article>
                ))}
              </div>
              {data.total > pageSize && (
                <div className="vp-bottom">
                  <small>
                    {page * pageSize + 1}–{page * pageSize + data.pairs.length} / {data.total}
                  </small>
                  <span className="spacer" />
                  <Icon
                    label={t("findPrevPage")}
                    disabled={page === 0}
                    run={() => {
                      move((page - 1) * pageSize)
                      tab("ehTitle")
                    }}
                  >
                    <ChevronLeft />
                  </Icon>
                  <Icon
                    label={t("findNextPage")}
                    disabled={(page + 1) * pageSize >= data.total}
                    run={() => {
                      move((page + 1) * pageSize)
                      tab("ehTitle")
                    }}
                  >
                    <ChevronRight />
                  </Icon>
                </div>
              )}
            </section>
            {row ? (
              <div className="eh-context">
                {pair.category === "revisit" && (
                  <div className="vp-tags">
                    <Repeat2 />
                    <small>{t("ehSameSource")}</small>
                  </div>
                )}
                <Exchange
                  row={row}
                  mine={row.speaker.id === mine}
                  position={selected}
                  total={data.total}
                  pairs
                  selection={selection}
                  next={(n) => move(n)}
                  go={() => go(row)}
                  assets={assets}
                  cast={cast}
                  drafts={drafts}
                  update={update}
                />
              </div>
            ) : (
              <div className="eh-context eh-empty">
                <Repeat2 />
                <p>{t(test ? "ehHelp" : "ehRoute")}</p>
              </div>
            )}
          </div>
        </>
      )}
      {help && (
        <Popup title={t("ehTitle")} close={() => explain(false)}>
          <p>{t("ehHelp")}</p>
          <p>{t("ehRoute")}</p>
          <p>{t("ehSameSource")}</p>
        </Popup>
      )}
    </>
  )
}
