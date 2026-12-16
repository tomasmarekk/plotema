import { useState, useRef, useMemo, useLayoutEffect } from "react"
import { Button, Input, Label, ListBox, TextArea, TextField } from "@heroui/react"
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CheckCheck,
  Circle,
  GitMerge,
  PenLine,
  Search,
  X,
} from "lucide-react"
import { CombineWording } from "./CombineWording"
import { wordingInput } from "./combinedWording"
import { AssetMedia } from "./Assets"
import { Icon, Menu, Popup } from "./ui"
import { type Key, useT } from "./i18n"
import { type MergeDescription } from "./mergeContext"
import { type Asset, type Emphasis, type Project } from "./model"
import { Emphasized } from "./Emphasized"
import { clip } from "./emphasis"
import { type MergeDecision, type MergeConflict, type Decisions, wordChanges } from "./mergeModel"

const kinds: Record<MergeConflict["kind"], Key> = {
  value: "mergeValue",
  order: "mergeOrder",
  delete: "mergeDelete",
  add: "mergeAdd",
  dependency: "mergeDependency",
}
type Row = { item: MergeConflict; info: MergeDescription }
type Props = {
  rows: Row[]
  selected: string
  pick: (id: string) => void
  decide: (decision: MergeDecision, typed?: boolean) => void
  batch: (ids: string[], side: "local" | "latest") => void
  custom: Map<string, string>
  picked: Decisions
  base: Project
  latest: Project
}

export function Wording({
  text,
  emphasis,
  from,
  asset,
  missing,
}: {
  text: string
  emphasis?: Emphasis[]
  from?: string
  asset?: Asset
  missing: boolean
}) {
  const t = useT()
  const parts = useMemo(() => wordChanges(from ?? text, text), [from, text])
  let end = 0
  return (
    <>
      {asset && <AssetMedia className="merge-asset" asset={asset} />}
      <div dir="auto" className="merge-text">
        {text ? (
          parts.map((p, i) => {
            const start = end
            end += p.text.length
            const wording = emphasis?.length ? (
              <Emphasized key={i} text={p.text} emphasis={clip(emphasis, start, end)} />
            ) : (
              p.text
            )
            return p.changed ? <mark key={i}>{wording}</mark> : wording
          })
        ) : (
          <em>{t(missing ? "removed" : "mergeNone")}</em>
        )}
      </div>
    </>
  )
}

const perPage = 30

export function MergeComparison({
  rows,
  selected,
  pick,
  decide,
  batch,
  custom,
  picked,
  base,
  latest,
}: Props) {
  const t = useT()
  const [query, search] = useState("")
  const [only, restrict] = useState(false)
  const [multi, confirm] = useState<"local" | "latest">()
  const q = query.trim().toLowerCase()
  const matches = useMemo(
    () =>
      rows.filter(
        ({ item, info }) =>
          (!only || !picked.has(item.id) || item.id === selected) &&
          (!q ||
            [info.title, info.subtitle, info.field, info.base, info.local, info.latest].some((text) =>
              text.toLowerCase().includes(q),
            )),
      ),
    [rows, picked, q, only, selected],
  )
  const position = Math.max(
    0,
    matches.findIndex((r) => r.item.id === selected),
  )
  const row = matches[position]
  const eligible = matches.filter(({ item }) => item.editable && !picked.has(item.id))
  const start = Math.floor(position / perPage) * perPage
  const queue = useRef<HTMLDivElement>(null)
  const focus = useRef<HTMLDivElement>(null)
  const [prior, remember] = useState(selected)
  // The footer can jump to an unresolved conflict outside the search results.
  if (selected !== prior) {
    remember(selected)
    if (q && !matches.some((r) => r.item.id === selected)) search("")
  }
  useLayoutEffect(() => {
    const option = queue.current?.querySelector('[aria-selected="true"]')
    option?.scrollIntoView({ block: "nearest" })
    if (focus.current) focus.current.scrollTop = 0
  }, [row?.item.id])
  function move(delta: number) {
    const next = matches[position + delta]
    if (next) pick(next.item.id)
  }
  const choose = (id: string) => pick(id)
  return (
    <div className="merge-split">
      <aside className="merge-queue">
        <div className="row spread">
          <h2>
            {t("mergeConflicts")} <small>{rows.length}</small>
          </h2>
          <Button
            size="sm"
            variant={only ? "tertiary" : "ghost"}
            aria-pressed={only}
            onPress={() => restrict(!only)}
          >
            {t("mergeLeft")} · {rows.length - picked.size}
          </Button>
        </div>
        <div className="search row">
          <Search size={14} />
          <Input
            aria-label={t("filter")}
            placeholder={t("filter")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <Icon label={t("close")} run={() => search("")}>
              <X />
            </Icon>
          )}
          {eligible.length > 1 && (
            <Menu
              label={t("mergeBatch")}
              style="merge-batch"
              items={[
                { id: "local", label: t("mergePickMine") + " · " + eligible.length },
                { id: "latest", label: t("mergePickLatest") + " · " + eligible.length },
              ]}
              select={(side) => confirm(side === "local" ? "local" : "latest")}
            >
              <CheckCheck />
            </Menu>
          )}
        </div>
        {multi && (
          <Popup
            title={t("mergeBatch")}
            close={() => confirm(undefined)}
            button={t(multi === "local" ? "mergePickMine" : "mergePickLatest") + " · " + eligible.length}
            submit={() => {
              batch(
                eligible.map(({ item }) => item.id),
                multi,
              )
              restrict(false)
              confirm(undefined)
            }}
          >
            <p>{t("mergeBatchHint")}</p>
            {q && (
              <strong>
                {t("filter")} · {query}
              </strong>
            )}
            <p>
              {t("mergeLeft")} · {eligible.length}
            </p>
          </Popup>
        )}
        <div ref={queue} className="merge-list">
          {row ? (
            <ListBox
              aria-label={t("mergeConflicts")}
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[row.item.id]}
              onSelectionChange={(keys) => {
                if (keys !== "all" && keys.size) choose(String([...keys][0]))
              }}
            >
              {matches.slice(start, start + perPage).map(({ item, info }) => {
                const choice = picked.get(item.id)
                return (
                  <ListBox.Item textValue={info.title + " · " + info.field} key={item.id} id={item.id}>
                    {choice ? (
                      <Check aria-label={t("noteResolved")} className="merge-resolved" size={15} />
                    ) : (
                      <Circle aria-label={t("mergeLeft")} size={12} />
                    )}
                    <span>
                      <strong className="ellipsis">{info.title}</strong>
                      <small className="ellipsis">
                        {info.field} ·{" "}
                        {choice
                          ? t(
                              choice.side === "local"
                                ? "mergeMine"
                                : choice.side === "latest"
                                  ? "mergeSaved"
                                  : "mergeCustom",
                            )
                          : t(kinds[item.kind])}
                      </small>
                      {info.subtitle && <small className="ellipsis">{info.subtitle}</small>}
                    </span>
                  </ListBox.Item>
                )
              })}
            </ListBox>
          ) : (
            <p>{t("noResults")}</p>
          )}
        </div>
      </aside>
      {row && (
        <div className="merge-detail">
          <header className="row">
            <strong className="ellipsis">{row.info.field}</strong>
            <span className="merge-tag">{t(kinds[row.item.kind])}</span>
            <span className="spacer" />
            <Icon label={t("mergePrevious")} disabled={!position} run={() => move(-1)}>
              <ChevronLeft />
            </Icon>
            <small>
              {position + 1} / {matches.length}
            </small>
            <Icon label={t("mergeNext")} disabled={position + 1 >= matches.length} run={() => move(1)}>
              <ChevronRight />
            </Icon>
          </header>
          <div ref={focus} className="merge-scroll">
            <div className="merge-page">
              <h1>{row.info.title}</h1>
              {row.info.subtitle && <p className="merge-meta">{row.info.subtitle}</p>}
              <ResolutionView
                key={row.item.id}
                projectId={base.id}
                row={row}
                base={base.revision}
                latest={latest.revision}
                choose={decide}
                choice={picked.get(row.item.id)}
                draft={custom.get(row.item.id)}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function ResolutionView({
  projectId,
  row,
  base,
  latest,
  choose,
  choice,
  draft,
}: {
  projectId: string
  row: Row
  base: number
  latest: number
  choose: (d: MergeDecision, typed?: boolean) => void
  choice?: MergeDecision
  draft?: string
}) {
  const t = useT()
  const { item, info } = row
  const { id } = item
  const manual = choice?.side === "custom"
  const [combining, combine] = useState(false)
  const versions = wordingInput(item)
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (manual) input.current?.focus()
  }, [manual])
  return (
    <section className="merge-resolution">
      {info.previous && (
        <p className="merge-context" dir="auto">
          {info.previous}
        </p>
      )}
      <div className="merge-original">
        <small>
          {t("mergeBase")} · {t("revision")} {base}
        </small>
        <Wording text={info.base} emphasis={info.emphasis?.base} asset={info.baseAsset} missing={false} />
      </div>
      <div className="merge-versions">
        {(["local", "latest"] as const).map((side) => {
          const mine = side === "local"
          const active = choice?.side === side
          return (
            <article key={side} data-choice={active}>
              <div className="row spread">
                <strong>{t(mine ? "mergeMine" : "mergeSaved")}</strong>
                <small>{mine ? t("unsaved") : t("revision") + " " + latest}</small>
              </div>
              <Wording
                text={info[side]}
                emphasis={info.emphasis?.[side]}
                from={info.base}
                asset={mine ? info.localAsset : info.latestAsset}
                missing={item[side] == null}
              />
              <Button
                size="sm"
                variant={active ? "primary" : "tertiary"}
                aria-pressed={active}
                onPress={() => choose({ id, side })}
              >
                {active && <Check />}
                {t(mine ? "mergePickMine" : "mergePickLatest")}
              </Button>
            </article>
          )
        })}
      </div>
      {item.editable && (
        <div className="mw-actions">
          {versions && (
            <Button variant="tertiary" size="sm" onPress={() => combine(true)}>
              <GitMerge />
              {t("mwCombine")}
            </Button>
          )}
          {!manual && (
            <Button
              variant="ghost"
              size="sm"
              onPress={() =>
                choose({
                  id,
                  side: "custom",
                  text: draft ?? (choice?.side === "latest" ? info.latest : info.local),
                })
              }
            >
              <PenLine />
              {t("mergeWrite")}
            </Button>
          )}
        </div>
      )}
      {combining && versions && (
        <CombineWording
          projectId={projectId}
          input={versions}
          replace={draft !== undefined}
          close={() => combine(false)}
          apply={(text) => {
            choose({ id, side: "custom", text }, true)
            combine(false)
          }}
        />
      )}
      {item.editable && manual && (
        <TextField
          className="merge-manual"
          value={choice.text}
          onChange={(text) => choose({ id, side: "custom", text }, true)}
        >
          <Label>{t("mergeCustom")}</Label>
          <TextArea ref={input} rows={4} dir="auto" />
        </TextField>
      )}
      {info.next && (
        <p className="merge-context" dir="auto">
          {info.next}
        </p>
      )}
    </section>
  )
}
