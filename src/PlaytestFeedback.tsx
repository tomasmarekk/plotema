import { useState } from "react"
import { Button } from "@heroui/react"
import { ArrowUpRight, ChevronDown, MessageSquare, MessageSquarePlus, RotateCcw } from "lucide-react"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"
import { Menu } from "./ui"
import { useT } from "./i18n"
import type { ReviewTarget } from "./reviewModel"
import { reactions, type Context, type Note } from "./reader/offline"

export type ReturnedPlaytest = {
  sha256: string
  path: string[]
  locale: string
  notes: Note[]
  contexts: Context[]
}
export type StartDiscussion = (target: ReviewTarget, body: string) => void

export function PlaytestFeedback({
  report,
  revision,
  active,
  replay,
  draft,
}: {
  report: ReturnedPlaytest
  revision: number
  active?: Note
  replay: (visit: Pick<Note, "path" | "locale">) => void
  draft?: StartDiscussion
}) {
  const t = useT()
  const [search, find] = useState("")
  const [filter, select] = useState("all")
  const query = search.trim().toLocaleLowerCase()
  const items = report.notes
    .map((note, i) => ({ note, context: report.contexts[i], i }))
    .filter(
      ({ note, context }) =>
        (filter === "all" || note.tag === filter) &&
        (!query ||
          [context.title, context.excerpt, note.body, note.locale].some((s) =>
            s.toLocaleLowerCase().includes(query),
          )),
    )
  const tags = [
    { id: "all", label: t("all") },
    ...Object.entries(reactions).map(([id, key]) => ({ id, label: t(key) })),
  ]
  return (
    <section className="dl-feedback">
      <div className="dl-row">
        <h3>
          <MessageSquare /> {t("rdFeedback")} · {items.length}
        </h3>
        <span className="spacer" />
        <Menu label={t("filter")} select={select} items={tags}>
          {tags.find((item) => item.id === filter)?.label}
          <ChevronDown />
        </Menu>
      </div>
      <WorldSearch label={t("rdFind")} value={search} update={find} />
      <Button size="sm" variant="ghost" onPress={() => replay(report)}>
        <RotateCcw />
        {t("rdReturn")}
      </Button>
      <Windowed key={JSON.stringify([filter, query])} label={t("rdFeedback")} items={items} size={6}>
        {({ note, context, i }) => {
          const tag = t(reactions[note.tag])
          const badge = [tag, note.path.length + 1, note.locale || t("revSource")].join(" · ")
          const quote = context.excerpt || (note.kind === "choice" ? t("continue") : "")
          return (
            <div className="dl-feedback-item" key={i} data-current={note === active || undefined}>
              <small>{badge}</small>
              <strong dir="auto">{context.title}</strong>
              {!!quote && (
                <blockquote dir="auto">
                  {quote}
                  {context.fallback && <small> · {t("revSource")}</small>}
                </blockquote>
              )}
              <p dir="auto">{note.body}</p>
              <div className="dl-row">
                <Button size="sm" variant="secondary" onPress={() => replay(note)}>
                  <ArrowUpRight />
                  {t("rdVisit")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={!draft}
                  onPress={() =>
                    draft?.(
                      {
                        sceneId: context.sceneId,
                        kind: note.kind === "line" ? "block" : note.kind,
                        targetId: note.target,
                      },
                      [
                        t("rdReview") + " · " + t("revision") + " " + revision + " · " + badge,
                        ...(quote ? ["“" + quote + "”"] : []),
                        "",
                        note.body,
                      ].join("\n"),
                    )
                  }
                >
                  <MessageSquarePlus />
                  {t("rdDraft")}
                </Button>
              </div>
            </div>
          )
        }}
      </Windowed>
    </section>
  )
}
