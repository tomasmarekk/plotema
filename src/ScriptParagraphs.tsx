import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Pagination, Spinner, TextField } from "@heroui/react"
import { Check, Search, X } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { number, sceneLabel, type Project } from "./model"
import { Icon } from "./ui"
import { paragraphPage, type Cursor, type Matches, type Paragraph } from "./scriptContinuityModel"

type Page = { start: number; cursor?: Cursor }
const first: Page = { start: 0 }

export function ScriptParagraphs({
  project, scene, selected, choose,
}: {
  project: Project
  scene?: string
  selected?: string
  choose: (row: Paragraph) => void
}) {
  const t = useT()
  const { id, revision } = project
  const [query, search] = useState("")
  const [history, turn] = useState<Page[]>([first])
  const [attempt, retry] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const page = history.at(-1)!
  const request = useMemo(() => ({ id, revision, query, scene: scene || undefined }),
    [id, revision, scene, query, page, attempt])
  const [answer, set] = useState<{ request: typeof request; data?: Matches; error?: unknown }>()
  const data = answer?.request === request ? answer.data : undefined
  const error = answer?.request === request ? answer.error : undefined
  const labels = useMemo(() => new Map(project.scenes.map((s, i) =>
    [s.id, sceneLabel(s, i) + " · " + s.title])), [project.scenes])
  const cast = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  useEffect(() => {
    const task = new AbortController()
    const { signal } = task
    const timer = window.setTimeout(() => {
      void paragraphPage(request, (cursor) => {
        signal.throwIfAborted()
        return call<Matches>("scriptContinuityLines", { ...request, cursor }, signal)
      }, page.cursor).then(
        (data) => { if (!signal.aborted) set({ request, data }) },
        (error) => { if (!signal.aborted) set({ request, error }) },
      )
    }, request.query && !page.cursor ? 180 : 0)
    return () => {
      window.clearTimeout(timer)
      task.abort()
    }
  }, [page, request])
  function filter(value: string) {
    search(value)
    turn([first])
  }
  return (
    <>
      <TextField fullWidth aria-label={t("keSearch")} value={query} onChange={filter} className="ke-search">
        <Search aria-hidden />
        <Input ref={input} placeholder={t("keSearch")} maxLength={512} />
        {query && <Icon label={t("clear")} run={() => { filter(""); input.current?.focus() }}><X /></Icon>}
      </TextField>
      <div className="ke-list" role="group" aria-label={t("psParagraphs")} key={query + ":" + page.start}>
        {error ? (
          <p role="alert">
            {failure(t, error)} <Button size="sm" onPress={() => retry(attempt + 1)}>{t("retry")}</Button>
          </p>
        ) : !data ? <Spinner size="sm" aria-label={t("loading")} /> : (
          <>
            {(history.length > 1 || data.next) && (
              <Pagination aria-label={t("psParagraphs")} size="sm" className="play-pages">
                <Pagination.Summary aria-live="polite">
                  {!!data.rows.length && <>{page.start + 1}–{page.start + data.rows.length}</>}
                </Pagination.Summary>
                <Pagination.Content>
                  <Pagination.Item>
                    <Pagination.Previous type="button" aria-label={t("findPrevPage")} isDisabled={history.length < 2}
                      onPress={() => turn(history.slice(0, -1))}>
                      <Pagination.PreviousIcon />
                    </Pagination.Previous>
                  </Pagination.Item>
                  <Pagination.Item>
                    <Pagination.Next type="button" aria-label={t("findNextPage")} isDisabled={!data.next}
                      onPress={() => turn([...history, { start: page.start + data.rows.length, cursor: data.next }])}>
                      <Pagination.NextIcon />
                    </Pagination.Next>
                  </Pagination.Item>
                </Pagination.Content>
              </Pagination>
            )}
            {!data.rows.length && <p>{t(query ? "noResults" : "emptyScene")}</p>}
            {data.rows.map((row) => {
              const { block } = row
              const label = [labels.get(row.scene), number(block.lineIndex), cast.get(block.speaker) || t(block.kind)].join(" · ")
              return (
                <Button key={block.id} variant="ghost" className="ke-line" aria-pressed={selected === block.id}
                  onPress={() => choose(row)}>
                  <span>
                    <small title={label} dir="auto">{label}</small>
                    <span dir="auto">{block.text.trim().slice(0, 512) || t("emptyBlock")}</span>
                  </span>
                  {selected === block.id && <Check />}
                </Button>
              )
            })}
          </>
        )}
      </div>
    </>
  )
}
