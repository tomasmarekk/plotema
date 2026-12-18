import { useEffect, useMemo, useState } from "react"
import { Button, Input, Pagination, Spinner, TextField } from "@heroui/react"
import { ChevronLeft } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { Popup } from "./ui"
import { LineRows } from "./AlternateOptions"
import { lineIndex, lineMatches, type LineRow, type WordingKind } from "./alternateModel"
import { sourceAt } from "./alternateTargets"
import type { LineSource } from "./historyModel"

type Entry = {
  id: string
  title: string
  position: number
  number?: string
  heading: string
  omitted?: boolean
  line?: {
    id: string
    index: number
    name?: string
    kind: WordingKind
    excerpt: { before: string; match: string; after: string }
  }
}
type Page = { rows: Entry[]; offset: number; pageSize: number; matches: number; revision: number }

export function ScriptAlternatePicker({
  project,
  open,
  close,
}: {
  project: LineSource
  open: (row: LineRow) => void
  close: () => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [text, setText] = useState(false)
  const [offset, turn] = useState(0)
  const [page, show] = useState<Page>()
  const [error, fail] = useState<unknown>()
  const [selected, select] = useState<Entry>()
  const [scene, load] = useState<LineSource>()
  const [filter, narrow] = useState("")
  const { id, revision } = project
  useEffect(() => {
    let active = true
    fail(undefined)
    show(undefined)
    const timer = setTimeout(
      () => {
        call<Page>("scriptPage", { id, revision, query, offset, text, lineFilter: text ? {} : undefined })
          .then((result) => {
            if (!active) return
            if (result.revision !== revision) throw { code: "conflict" }
            show(result)
          })
          .catch((e) => {
            if (active) fail(e)
          })
      },
      query ? 180 : 0,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [id, revision, query, offset, text])
  useEffect(() => {
    let active = true
    if (!selected) return
    sourceAt(call, project, selected.position, selected.id)
      .then((source) => {
        if (active) load(source)
      })
      .catch((e) => {
        if (active) fail(e)
      })
    return () => {
      active = false
    }
  }, [selected, project])
  const lines = useMemo(
    () => (scene ? lineIndex(scene, [], t, selected?.position) : undefined),
    [scene, selected, t],
  )
  function choose(entry: Entry) {
    if (!entry.line) {
      select(entry)
      return
    }
    const { line } = entry
    const { before, match, after } = line.excerpt
    open({
      id: line.id,
      position: line.index,
      sceneIndex: entry.position,
      kind: line.kind,
      cue: line.name || t(line.kind),
      text: before + match + after,
      scene: { id: entry.id, title: entry.title, heading: entry.heading, productionNumber: entry.number },
    })
  }
  const label = selected ? "search" : text ? "findQuery" : "spSearch"
  return (
    <Popup title={t("altAdd")} close={close} wide>
      <div className="row">
        {selected ? (
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => {
              select(undefined)
              load(undefined)
              narrow("")
              fail(undefined)
            }}
          >
            <ChevronLeft />
            {t("scenes")}
          </Button>
        ) : (
          [false, true].map((mode) => (
            <Button
              size="sm"
              key={String(mode)}
              variant={text === mode ? "secondary" : "ghost"}
              aria-pressed={text === mode}
              onPress={() => {
                turn(0)
                setText(mode)
              }}
            >
              {t(mode ? "bdScript" : "scenes")}
            </Button>
          ))
        )}
        {selected && (
          <strong dir="auto" className="ellipsis">
            {selected.title}
          </strong>
        )}
      </div>
      <TextField
        fullWidth
        autoFocus
        aria-label={t(label)}
        value={selected ? filter : query}
        onChange={(v) => {
          if (selected) narrow(v)
          else {
            turn(0)
            search(v)
          }
        }}
      >
        <Input placeholder={t(text ? "findQuery" : "search")} title={t(label)} maxLength={240} />
      </TextField>
      {error ? (
        <p role="alert">{failure(t, error)}</p>
      ) : selected ? (
        lines ? (
          <div className="alt-search">
            <LineRows
              key={filter}
              rows={[...lines.values()].filter((l) => lineMatches(l, filter))}
              busy={false}
              open={(id) => open(lines.get(id)!)}
            />
          </div>
        ) : (
          <Spinner aria-label={t("loading")} />
        )
      ) : !page ? (
        <Spinner aria-label={t("loading")} />
      ) : (
        <>
          <div className="alt-search" key={page.offset}>
            {!page.rows.length && <p className="alt-hint">{t("noResults")}</p>}
            {page.rows.map((r) => (
              <Button
                key={r.line?.id ?? r.id}
                variant="ghost"
                size="sm"
                className="alt-line"
                isDisabled={!!r.omitted}
                onPress={() => choose(r)}
              >
                <strong className="alt-location">
                  <small>{r.number ? "#" + r.number : r.position + 1}</small>
                  <span className="ellipsis" dir="auto">
                    {r.title}
                  </span>
                  {r.line && <span className="ellipsis"> · {r.line.name || t(r.line.kind)}</span>}
                  {r.omitted && t("spOmitted")}
                </strong>
                <span className="alt-excerpt" dir="auto">
                  {r.line ? (
                    <>
                      {r.line.excerpt.before}
                      <b>{r.line.excerpt.match}</b>
                      {r.line.excerpt.after}
                    </>
                  ) : (
                    r.heading
                  )}
                </span>
              </Button>
            ))}
          </div>
          {page.matches > page.pageSize && (
            <Pagination aria-label={t("scenes")} size="sm">
              <Pagination.Summary aria-live="polite">
                {page.offset + 1}–{page.offset + page.rows.length} / {page.matches}
              </Pagination.Summary>
              <Pagination.Content>
                <Pagination.Item>
                  <Pagination.Previous
                    aria-label={t("readerPrevPage")}
                    isDisabled={!offset}
                    onPress={() => turn(offset - page.pageSize)}
                  >
                    <Pagination.PreviousIcon />
                  </Pagination.Previous>
                </Pagination.Item>
                <Pagination.Item>
                  <Pagination.Next
                    aria-label={t("readerNextPage")}
                    isDisabled={offset + page.pageSize >= page.matches}
                    onPress={() => turn(offset + page.pageSize)}
                  >
                    <Pagination.NextIcon />
                  </Pagination.Next>
                </Pagination.Item>
              </Pagination.Content>
            </Pagination>
          )}
        </>
      )}
    </Popup>
  )
}
