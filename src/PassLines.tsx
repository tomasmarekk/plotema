import { Fragment, useLayoutEffect, useRef, useState } from "react"
import { Button, Input, TextArea, Spinner } from "@heroui/react"
import {
  AudioLines,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  ListFilter,
  RotateCcw,
  Search,
  X,
} from "lucide-react"
import { useT, failure } from "./i18n"
import { Icon, StatusIcon, Popup } from "./ui"
import { sceneLabel, type Asset, type Character } from "./model"
import { Emphasized } from "./Emphasized"
import { call, download } from "./api"
import { AssetMedia } from "./Assets"
import { formatClock } from "./timing"
import { Windowed } from "./Windowed"
import { excerpt, type PassLine, type RangePair, type Drafts } from "./dialoguePassModel"

type ListProps = {
  rows: PassLine[]
  drafts: Drafts
  phrase?: string
  hits?: Map<string, RangePair[]>
  loading: boolean
  mine: string
  clear: () => void
  position: number
  select: (line: PassLine, open: boolean) => void
  search: (query: string) => void
  query: string
  edited: boolean
  edits: () => void
}
export function LineHeading({ row }: { row: PassLine }) {
  const t = useT()
  return (
    <div className="vp-row-head">
      <strong className="ellipsis" dir="auto" title={row.speaker.name}>
        {row.speaker.name}
      </strong>
      <small className="ellipsis" dir="auto" title={row.scene.title}>
        {sceneLabel(row.scene, row.position)} · {row.scene.title}
      </small>
      {row.visits > 1 && <span title={t("vpRoute")}>×{row.visits}</span>}
    </div>
  )
}
export function Snippet({ text, ranges }: { text: string; ranges: RangePair[] }) {
  const { leading, parts, trailing } = excerpt(text, ranges)
  return (
    <span className="vp-snippet" dir="auto">
      {leading && "…"}
      {parts.map((p, i) => (p.mark ? <mark key={i}>{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>))}
      {trailing && "…"}
    </span>
  )
}
export function PassLines({
  rows,
  drafts,
  phrase,
  hits,
  loading,
  mine,
  clear,
  position,
  select,
  query,
  search,
  edited,
  edits,
}: ListProps) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const id = rows[position]?.block.id
  useLayoutEffect(() => {
    const list = ref.current
    if (!list) return
    // A compact layout can hide the list while the exchange advances.
    const align = () => {
      if (!list.clientHeight) return
      const active = list.querySelector<HTMLElement>("[aria-current=true]")
      if (!active) return
      const a = active.getBoundingClientRect(),
        b = list.getBoundingClientRect()
      const top = b.top + (list.querySelector(".play-pages")?.clientHeight ?? 0)
      if (a.top < top || a.bottom > b.bottom) list.scrollTop += a.top - top
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(list)
    return () => observer.disconnect()
  }, [id, position])
  return (
    <section className="vp-pane vp-list" aria-label={t("vpMatch")}>
      <div className="vp-strip">
        <h3 className="ellipsis">{t(edited ? "vpChanges" : phrase ? "vpMatch" : "vpAll")}</h3>
        <b className="vp-count">{rows.length}</b>
        <span className="spacer" />
        {(drafts.size > 0 || edited) && (
          <Button
            variant={edited ? "secondary" : "ghost"}
            size="sm"
            isIconOnly
            aria-pressed={edited}
            aria-label={t("vpOnly")}
            onPress={edits}
          >
            <ListFilter />
          </Button>
        )}
      </div>
      {!edited && (
        <div className="vp-search">
          <Search />
          <Input
            value={query}
            aria-label={t("vpFind")}
            placeholder={t("vpFind")}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <Icon label={t("clear")} run={() => search("")}>
              <X />
            </Icon>
          )}
        </div>
      )}
      {phrase && !edited && (
        <div className="vp-match">
          <mark className="ellipsis" title={phrase} dir="auto">
            {phrase}
          </mark>
          <Icon label={t("vpClear")} run={clear}>
            <X />
          </Icon>
        </div>
      )}
      <div className="vp-rows" ref={ref}>
        {loading ? (
          <Spinner size="sm" aria-label={t("loading")} />
        ) : !rows.length ? (
          <p className="vp-message">{t(query || phrase || edited ? "noResults" : "vpNoLines")}</p>
        ) : (
          <Windowed
            items={rows}
            size={25}
            label={t("vpMatch")}
            cursor={{ index: position, select: (row) => select(row, false) }}
          >
            {(row, i) => {
              const b = row.block
              const changed = drafts.get(b.id)
              return (
                <Button
                  className="vp-row"
                  key={b.id}
                  variant="ghost"
                  data-other={b.speaker !== mine}
                  aria-current={position === i}
                  aria-label={row.speaker.name + " · " + (i + 1)}
                  onPress={() => select(row, true)}
                >
                  <LineHeading row={row} />
                  <Snippet text={changed?.text ?? b.text} ranges={changed ? [] : (hits?.get(b.id) ?? [])} />
                  {changed && (
                    <span className="vp-edited">
                      <Check />
                      {t("unsaved")}
                    </span>
                  )}
                </Button>
              )
            }}
          </Windowed>
        )}
      </div>
    </section>
  )
}
function OriginalWave({ clip }: { clip: Asset }) {
  const t = useT(),
    button = useRef<HTMLButtonElement>(null)
  const [busy, working] = useState(false),
    [error, warn] = useState<unknown>()
  async function save() {
    if (busy) return
    // WebKit can leave the document body focused after clicking a download.
    // Keep a live target inside this dialog so Escape still reaches the modal.
    button.current?.focus({ preventScroll: true })
    working(true)
    warn(undefined)
    try {
      const media = await call<{ mime: string; base64: string }>("getAsset", { hash: clip.hash })
      if (media.mime !== "audio/wav") throw { code: "mediaMissing" }
      await download(clip.name.replace(/\.wav$/i, ""), "wav", media.base64)
    } catch (e) {
      warn(e)
    } finally {
      working(false)
      if (document.activeElement === document.body) button.current?.focus({ preventScroll: true })
    }
  }
  return (
    <>
      <small>{t("waSource")}</small>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      <Button ref={button} isPending={busy} onPress={save}>
        {t("waOriginal")}
      </Button>
    </>
  )
}

type ContextProps = {
  pairs?: boolean
  selection?: { id: string; text: string; range: RangePair }
  row: PassLine
  position: number
  total: number
  mine: boolean
  drafts: Drafts
  update: (line: PassLine, value: string) => void
  cast: Map<string, Character>
  assets: Map<string, Asset>
  next: (i: number) => void
  go: () => void
}

export function Exchange({
  pairs,
  selection,
  row,
  position,
  total,
  mine,
  drafts,
  update,
  cast,
  assets,
  next,
  go,
}: ContextProps) {
  const t = useT(),
    { scene, block, index } = row
  const [audio, showAudio] = useState(false)
  const timing = block.timing
  const offset = timing?.offsetMs ?? 0
  const clip = timing?.audioId ? assets.get(timing.audioId) : undefined
  const [radius, expand] = useState(2)
  const element = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const view = scroll.current,
      target = field.current
    if (!view || !target) return
    const align = () => {
      if (!view.clientHeight) return
      const y = target.getBoundingClientRect().top - view.getBoundingClientRect().top
      view.scrollTop += y - Math.min(104, Math.max(0, (view.clientHeight - target.clientHeight) / 2))
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(view)
    return () => observer.disconnect()
  }, [block.id, radius])
  useLayoutEffect(() => {
    const input = element.current
    if (!input || !selection || selection.id !== block.id) return
    input.focus()
    // Textareas collapse CRLF to one code unit. Never apply old offsets to
    // a line the writer has changed since the last check.
    const normal = (text: string) => text.replace(/\r\n?/g, "\n")
    if (normal(selection.text) !== input.value) return
    const offset = (n: number) => normal(selection.text.slice(0, n)).length
    input.setSelectionRange(offset(selection.range[0]), offset(selection.range[1]))
  }, [selection, block.id])
  const meta = block.meta
  const recipient = meta?.listener && cast.get(meta.listener)?.name
  const changed = drafts.get(block.id)
  function show(from: number, to: number) {
    return scene.blocks.slice(Math.max(0, from), to).map((b) => (
      <div key={b.id} className="vp-context-line" data-kind={b.kind}>
        <small dir="auto">{(b.speaker && cast.get(b.speaker)?.name) || t(b.kind)}</small>
        <p dir="auto">{drafts.get(b.id)?.text ?? b.text}</p>
      </div>
    ))
  }
  return (
    <section className="vp-pane vp-exchange" aria-label={t("vpContext")}>
      <div className="vp-strip">
        <h3 className="ellipsis">{t("vpContext")}</h3>
        <span className="spacer" />
        <small>
          {position + 1} / {total}
        </small>
        <Icon
          label={t(pairs ? "findPrev" : "vpPrevious")}
          disabled={position < 1}
          run={() => next(position - 1)}
        >
          <ArrowUp />
        </Icon>
        <Icon
          label={t(pairs ? "findNext" : "vpNext")}
          disabled={position + 1 >= total}
          run={() => next(position + 1)}
        >
          <ArrowDown />
        </Icon>
        <Icon label={t("noteGo")} run={go}>
          <ArrowUpRight />
        </Icon>
      </div>
      <div className="vp-scene">
        <strong dir="auto">
          {sceneLabel(scene, row.position)} · {scene.title}
        </strong>
        {scene.heading && <small dir="auto">{scene.heading}</small>}
      </div>
      <div className="vp-near" ref={scroll}>
        {show(index - radius, index)}
        <div className="vp-edit" ref={field} role="group" aria-label={t(mine ? "vpEdit" : "vpPeer")}>
          <div className="vp-label">
            <StatusIcon status={meta?.status ?? scene.status} />
            <b dir="auto">{row.speaker.name}</b>
            {recipient && <small dir="auto">→ {recipient}</small>}
            <span className="spacer" />
            {meta?.voice && <small>{t(meta.voice)}</small>}
            {timing?.audioId && (
              <Icon label={t("lcClip")} run={() => showAudio(true)}>
                <AudioLines />
              </Icon>
            )}
          </div>
          {meta?.direction && (
            <p className="vp-direction" dir="auto">
              {meta.direction}
            </p>
          )}
          {mine ? (
            <TextArea
              key={block.id}
              ref={element}
              rows={4}
              dir="auto"
              value={changed?.text ?? block.text}
              aria-label={t("vpNew")}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || !(e.ctrlKey || e.metaKey) || e.key !== "Enter") return
                const n = position + (e.shiftKey ? -1 : 1)
                if (n >= 0 && n < total) {
                  e.preventDefault()
                  next(n)
                  requestAnimationFrame(() => element.current?.focus())
                }
              }}
              onChange={(e) => update(row, e.target.value)}
            />
          ) : (
            <>
              <p dir="auto">
                <Emphasized text={block.text} emphasis={block.emphasis} />
              </p>
              <small>{t("vpPeerHelp")}</small>
            </>
          )}
          {changed && (
            <div className="vp-former">
              <small>{t("vpOriginal")}</small>
              <p dir="auto">
                <Emphasized text={block.text} emphasis={block.emphasis} />
              </p>
            </div>
          )}
          <div className="vp-label">
            <small className="ellipsis" title={block.id}>
              {mine ? t("line") + " " + (index + 1) : t("vpPeer")}
            </small>
            {changed && (
              <>
                <span className="spacer" />
                <Button size="sm" variant="ghost" onPress={() => update(row, block.text)}>
                  <RotateCcw />
                  {t("vpRevert")}
                </Button>
              </>
            )}
          </div>
        </div>
        {show(index + 1, index + 1 + radius)}
      </div>
      {audio && timing?.audioId && (
        <Popup title={t("lcClip") + " · " + row.speaker.name} close={() => showAudio(false)}>
          <p dir="auto">{block.text}</p>
          <div
            onLoadedMetadataCapture={(e) => {
              const player = e.target
              if (player instanceof HTMLAudioElement && offset < player.duration * 1000)
                player.currentTime = offset / 1000
            }}
          >
            <small>
              {clip?.name}
              {offset > 0 && " · " + formatClock(offset)}
            </small>
            <AssetMedia asset={clip} className="vp-audio" />
          </div>
          {clip?.mime === "audio/wav" && <OriginalWave clip={clip} />}
        </Popup>
      )}
      {(index > 2 || index + 3 < scene.blocks.length) && (
        <div className="vp-bottom">
          <Button size="sm" variant="ghost" onPress={() => expand(radius === 2 ? 10 : 2)}>
            {radius === 2 ? <ChevronDown /> : <ChevronUp />}
            {t(radius === 2 ? "vpExpand" : "vpLess")}
          </Button>
        </div>
      )}
    </section>
  )
}
