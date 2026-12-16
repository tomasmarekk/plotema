import { useMemo, useState } from "react"
import { Button, Input, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  MessageSquare,
  Search,
} from "lucide-react"
import type { Project } from "./model"
import type { Reviews } from "./useReviews"
import { validReviewText } from "./reviewModel"
import { useT, type Key } from "./i18n"
import { Field, Icon, Menu, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import type { Change } from "./wordReviewModel"
import { WordContext, WordList } from "./WordList"

export type WordNote = {
  id: number
  messages: { author: string; text: string }[]
  done: boolean
  blockId: string
  sceneId: string
  quote: string | null
  selection: [number, number] | null
  returned?: string
  context?: Change["context"]
  state: "ready" | "check" | "changed" | "unsupported" | "unlinked" | "imported"
  threadId: number | null
}

const groups = ["all", "objReady", "qrReview", "wrSkipped", "waSaved", "findChosen"] as const
type Group = (typeof groups)[number]
const group: Record<WordNote["state"], Group> = {
  ready: "objReady",
  check: "qrReview",
  changed: "wrSkipped",
  unsupported: "wrSkipped",
  unlinked: "wrSkipped",
  imported: "waSaved",
}
function describe(n: WordNote): Key | undefined {
  switch (n.state) {
    case "changed":
      return "wnMismatch"
    case "unlinked":
      return "wnMissing"
    case "unsupported":
      return "wnUnsupported"
    case "imported":
      return "wnExisting"
  }
}

function passageIndex(project: Project, rows: WordNote[]) {
  const wanted = new Set(rows.map((n) => n.blockId))
  const names = new Map(project.characters.map((c) => [c.id, c.name]))
  const lines = new Map<string, { title: string; name: string; text: string; position: number }>()
  for (const scene of project.scenes) {
    if (scene.omitted) continue
    for (const [i, b] of scene.blocks.entries())
      if (wanted.has(b.id))
        lines.set(b.id, {
          title: scene.title,
          name: names.get(b.speaker) ?? "",
          text: b.text,
          position: i + 1,
        })
  }
  return lines
}

type Props = {
  project: Project
  rows: WordNote[]
  name: string
  reviews: Reviews
  chosen: Set<number>
  setChosen: (ids: Set<number>) => void
  save: (complete: (count: number) => void) => void
  busy: boolean
  stale: boolean
  documentChanged: boolean
  back: () => void
  closeToThread?: () => void
}

export function WordNotes({
  project,
  rows,
  name,
  reviews,
  chosen,
  setChosen,
  save,
  busy,
  stale,
  documentChanged,
  back,
  closeToThread,
}: Props) {
  const t = useT()
  const [query, search] = useState("")
  const [filter, choose] = useState<Group>("all")
  const [focus, show] = useState<number>()
  const [confirm, review] = useState(false)
  const [saved, report] = useState(0)
  const index = useMemo(() => passageIndex(project, rows), [project, rows])
  const { visible, counts } = useMemo(() => {
    const counts = { all: 0, objReady: 0, qrReview: 0, wrSkipped: 0, waSaved: 0, findChosen: 0 }
    const q = confirm ? "" : query.trim().toLowerCase()
    const match = (s: string | null | undefined) => s?.toLowerCase().includes(q)
    const visible = rows.filter((n) => {
      const loc = index.get(n.blockId)
      if (
        q &&
        !match(n.quote) &&
        !match(loc?.name) &&
        !match(loc?.title) &&
        !n.messages.some((m) => match(m.author) || match(m.text))
      )
        return false
      const type = group[n.state]
      counts.all++
      counts[type]++
      if (chosen.has(n.id)) counts.findChosen++
      return confirm || filter === "findChosen" ? chosen.has(n.id) : filter === "all" || filter === type
    })
    return { visible, counts }
  }, [index, rows, query, confirm, chosen, filter])
  const at = Math.max(
    0,
    visible.findIndex((n) => n.id === focus),
  )
  const row = visible[at]
  const line = row && index.get(row.blockId)
  const range = line && row.selection
  const info = row && describe(row)
  const openThread =
    closeToThread && row?.threadId && !chosen.size ? reviews.importedThread(row.threadId) : undefined
  const ready = visible.filter((n) => n.state === "ready" && !chosen.has(n.id))
  const author = (s: string) => s || t("wnAnonymous")
  const batch = rows.filter((n) => chosen.has(n.id))
  const messages = batch.reduce((sum, n) => sum + n.messages.length, 0)
  const closed = batch.filter((n) => n.done).length
  const busyOrStale = busy || stale
  function toggle(v: boolean) {
    const next = new Set(chosen)
    if (v) next.add(row.id)
    else next.delete(row.id)
    setChosen(next)
    report(0)
  }
  function complete(count: number) {
    report(count)
    review(false)
    search("")
    choose("waSaved")
  }
  const noName = !reviews.user && !validReviewText(reviews.author, true)
  return (
    <>
      <Modal.Body>
        <div className="wr-status">
          <div className="wr-bar">
            <b title={name}>{name}</b>
            {confirm ? (
              <>
                <span>
                  {t("notePanel")} <strong>{messages}</strong>
                </span>
                <span>
                  {t("noteResolved")} <strong>{closed}</strong>
                </span>
              </>
            ) : (
              <>
                <span>
                  {t("objReady")} <strong>{counts.objReady}</strong>
                </span>
                <span>
                  {t("qrReview")} <strong>{counts.qrReview}</strong>
                </span>
                <span>
                  {t("wrSkipped")} <strong>{counts.wrSkipped}</strong>
                </span>
                <span>
                  {t("waSaved")} <strong>{counts.waSaved}</strong>
                </span>
              </>
            )}
          </div>
        </div>
        {confirm ? (
          <div className="wr-summary wn-confirm">
            <div>
              <b>{t("wnShare")}</b>
              <p>{t("wnHint")}</p>
            </div>
            {reviews.user ? (
              <strong>
                {reviews.user.displayName} · @{reviews.user.username}
              </strong>
            ) : (
              <Field required label={t("noteYourName")} value={reviews.author} change={reviews.rename} />
            )}
          </div>
        ) : (
          <div className="wr-bar wr-tools">
            <label className="wr-search">
              <Search />
              <Input
                value={query}
                aria-label={t("wnSearch")}
                placeholder={t("wnSearch")}
                maxLength={256}
                onChange={(e) => {
                  search(e.target.value)
                  show(undefined)
                }}
              />
            </label>
            <Menu
              label={t("filter")}
              style="wr-filter"
              select={(id) => {
                choose(id as Group)
                show(undefined)
              }}
              items={groups.map((id) => ({ id, label: t(id) + " · " + counts[id] }))}
            >
              <span>
                {t(filter)} · {counts[filter]}
              </span>
              <ChevronDown />
            </Menu>
            <span className="spacer" />
            <Button
              size="sm"
              variant="secondary"
              isDisabled={!ready.length || busyOrStale}
              onPress={(e) => {
                e.target
                  .closest(".wr-dialog")
                  ?.querySelector<HTMLElement>('.wr-row[aria-current="true"]')
                  ?.focus({ preventScroll: true })
                setChosen(new Set([...chosen, ...ready.map((n) => n.id)]))
                report(0)
              }}
            >
              {t("wnSelect")}
            </Button>
            <Button size="sm" variant="ghost" isDisabled={!chosen.size} onPress={() => setChosen(new Set())}>
              {t("wrClear")}
            </Button>
          </div>
        )}
        {row ? (
          <div className="wr-work">
            <WordList visible={visible} at={at} confirm={confirm} show={show} label={t("wnTitle")}>
              {(n) => (
                <>
                  <span className="wr-row-title">
                    {chosen.has(n.id) && <Check aria-label={t("findChosen")} />}
                    <b dir="auto">{author(n.messages[0].author)}</b>
                    <span>{index.get(n.blockId)?.title}</span>
                  </span>
                  <span className="wr-excerpt" dir="auto">
                    {n.messages[0].text || "—"}
                  </span>
                  <small className="wr-bar" data-state={n.state === "check" ? "context" : n.state}>
                    {t(group[n.state])}
                    {n.done && " · " + t("noteResolved")}
                    {n.threadId && " #" + n.threadId}
                    <span className="spacer" />
                    <MessageSquare />
                    {n.messages.length}
                  </small>
                </>
              )}
            </WordList>
            <div className="wr-pane">
              <div className="wr-bar wr-pager">
                <b>{line ? line.title + " · " + t("line") + " " + line.position : t("wnTitle")}</b>
                <span className="spacer" />
                <Icon disabled={!at} label={t("previous")} run={() => show(visible[at - 1].id)}>
                  <ChevronLeft />
                </Icon>
                <span>
                  {at + 1} / {visible.length}
                </span>
                <Icon
                  disabled={at === visible.length - 1}
                  label={t("next")}
                  run={() => show(visible[at + 1].id)}
                >
                  <ChevronRight />
                </Icon>
              </div>
              <article className="wr-detail wn-detail" key={row.id}>
                {info && (
                  <p className={row.threadId ? "wr-muted" : "wr-notice"}>
                    {!row.threadId && <CircleAlert />}
                    {row.threadId && "#" + row.threadId + " · "}
                    {t(info)}
                  </p>
                )}
                {row.done && !row.threadId && <p className="wr-notice">{t("wnClosed")}</p>}
                {row.state === "check" && documentChanged && (
                  <p className="wr-notice">{t("wrDocumentContext")}</p>
                )}
                {!!row.context?.length && <WordContext changes={row.context} />}
                {row.returned != null ? (
                  <div className="wr-version">
                    <div className="wr-bar">
                      <b>{t("wrProposed")}</b>
                    </div>
                    <p dir="auto">{row.returned || "—"}</p>
                  </div>
                ) : (
                  !line &&
                  row.quote && (
                    <p dir="auto" className="wn-quote">
                      {row.quote}
                    </p>
                  )
                )}
                {line && (
                  <div className="wr-version wn-current">
                    <div className="wr-bar">
                      <b>{t("wrCurrent")}</b>
                      {line.name && <span>{line.name}</span>}
                      {!row.quote && <span>{t("wnWhole")}</span>}
                    </div>
                    <p dir="auto">
                      {range ? (
                        <>
                          {line.text.slice(0, range[0])}
                          <mark>{line.text.slice(range[0], range[1])}</mark>
                          {line.text.slice(range[1])}
                        </>
                      ) : (
                        line.text
                      )}
                    </p>
                  </div>
                )}
                {row.quote && line && !range && (
                  <p dir="auto" className="wn-quote">
                    {row.quote}
                  </p>
                )}
                <div className="wn-messages">
                  <Windowed items={row.messages} size={20} label={t("notePanel")}>
                    {(m, i) => (
                      <div key={i}>
                        <div className="wr-bar">
                          <b dir="auto">{author(m.author)}</b>
                          <span>{i ? t("noteReply") : t("noteBody")}</span>
                        </div>
                        <p dir="auto">{m.text || "—"}</p>
                      </div>
                    )}
                  </Windowed>
                </div>
                {!confirm && !busyOrStale && (row.state === "ready" || row.state === "check") && (
                  <div className="wr-toggle">
                    <SelectionMark
                      caption
                      checked={chosen.has(row.id)}
                      set={toggle}
                      label={t(row.state === "check" ? "wnCheck" : "wnInclude")}
                    />
                  </div>
                )}
              </article>
            </div>
          </div>
        ) : (
          <p className="wr-empty">{t("noResults")}</p>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button
          size="sm"
          variant="ghost"
          isDisabled={busy}
          onPress={() => (confirm ? review(false) : back())}
        >
          <ArrowLeft />
          {t(confirm ? "back" : "wrRead")}
        </Button>
        <span className="spacer" />
        {saved > 0 && (
          <span role="status" className="wr-success">
            <Check />
            {t("waSaved")} · {saved}
          </span>
        )}
        {openThread && closeToThread ? (
          <Button
            size="sm"
            isDisabled={busyOrStale}
            onPress={() => {
              closeToThread()
              openThread()
            }}
          >
            <MessageSquare />
            {t("notePanel")} · #{row.threadId}
            <ArrowRight />
          </Button>
        ) : (
          (!saved || !!chosen.size) && (
            <Button
              size="sm"
              isDisabled={busyOrStale || !chosen.size || (confirm && noName)}
              isPending={busy}
              onPress={() => {
                if (confirm) return save(complete)
                if (row && chosen.has(row.id)) show(row.id)
                review(true)
              }}
            >
              {busy ? <Spinner size="sm" /> : confirm ? <Check /> : <ArrowRight />}
              {t(confirm ? "wnImport" : "wrConfirm")} · {chosen.size}
            </Button>
          )
        )}
      </Modal.Footer>
    </>
  )
}
