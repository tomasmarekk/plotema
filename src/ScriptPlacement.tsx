import { useEffect, useState } from "react"
import { Button, ListBox, SearchField, Spinner, Tabs } from "@heroui/react"
import { ChevronLeft, ChevronRight, Search } from "lucide-react"
import { call, prepareScriptEdit, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { validSceneNumber } from "./screenplaySetup"
import { Field, Icon, Popup } from "./ui"

type Row = {
  id: string
  title: string
  position: number
  number: string | null
}
type Page = {
  revision: number
  rows: Row[]
  offset: number
  pageSize: number
  matches: number
}
export type Placement = "insert" | "move"
type Receipt = { sceneId: string; revision: number }
type Props = {
  id: string
  revision: number
  row: Row
  mode: Placement
  close: () => void
  done: (receipt: Receipt) => void
}

export function ScriptPlacement({ id, revision, row, mode, close, done }: Props) {
  const t = useT()
  const adding = mode === "insert"
  const [title, name] = useState("")
  const [heading, describe] = useState("")
  const [number, label] = useState("")
  const [duplicate, markDuplicate] = useState<string>()
  const production = number.trim()
  const numberError = !production
    ? undefined
    : !validSceneNumber(production)
      ? "spFormat"
      : duplicate === production.toLowerCase()
        ? "spUnique"
        : undefined
  const [before, place] = useState(!adding && row.position > 0)
  const [base, pin] = useState({ revision, row })
  const [anchor, select] = useState<Row | undefined>(adding ? row : undefined)
  const [choosing, choose] = useState(!adding)
  const [request, search] = useState<{ query: string; offset?: number }>({
    query: "",
  })
  const [page, show] = useState<Page>()
  const [issue, fail] = useState<unknown>()
  const [loading, wait] = useState(false)
  const stale = (issue as Failure)?.code === "conflict"

  useEffect(() => prepareScriptEdit(id, base.revision), [id, base.revision])
  useEffect(() => {
    if (!choosing) return
    let live = true
    const { query, offset } = request
    const timer = window.setTimeout(
      () => {
        void call<Page>("scriptPage", {
          id,
          revision: base.revision,
          query,
          offset,
          locate: !query && offset === undefined ? (anchor?.id ?? row.id) : undefined,
        })
          .then((result) => {
            if (live) show(result)
          })
          .catch((error) => {
            if (live) fail(error)
          })
      },
      query && !offset ? 160 : 0,
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [choosing, request, id, row.id, anchor, base.revision])

  function find(query: string, offset?: number) {
    show(undefined)
    search({ query, offset })
  }

  async function refresh() {
    wait(true)
    try {
      const next = await call<Page>("scriptPage", { id, locate: row.id })
      const source = next.rows.find((r) => r.id === row.id)
      if (!source) throw { code: "conflict" }
      pin({ revision: next.revision, row: source })
      select(adding ? source : undefined)
      choose(!adding)
      find("")
      fail(undefined)
    } catch (error) {
      fail(error)
    } finally {
      wait(false)
    }
  }

  const slot = (anchor?.position ?? 0) + Number(!before)
  const index = slot - Number(!adding && base.row.position < slot)
  const unchanged = !adding && anchor && index === base.row.position
  const action = t(adding ? "ipAction" : "pgMoveScene")
  const preview = {
    title: adding ? title.trim() || t("newScene") : base.row.title,
    number: adding ? number.trim() : base.row.number,
    position: index,
  }
  const target = anchor && { ...anchor, position: index + (before ? 1 : -1) }

  return (
    <Popup
      title={action}
      button={t(adding ? "insert" : "moveItem")}
      close={close}
      disabled={
        loading || !!issue || !anchor || choosing || !!unchanged || !!numberError || (adding && !title.trim())
      }
      submit={async () => {
        if (!anchor) return
        wait(true)
        try {
          const receipt = await call<Receipt>("placeScriptScene", {
            id,
            revision: base.revision,
            anchorId: anchor.id,
            before,
            change: adding
              ? {
                  insert: {
                    title,
                    heading,
                    productionNumber: production || undefined,
                  },
                }
              : { move: row.id },
          })
          done(receipt)
        } catch (error) {
          const problem = error as Failure
          if (problem?.code === "conflict") fail(error)
          else if (problem?.code === "invalid" && problem.message === "Duplicate production number")
            markDuplicate(production.toLowerCase())
          else throw error
        } finally {
          wait(false)
        }
      }}
    >
      {adding ? (
        <div className="pg-insert-fields" inert={loading}>
          <div className="pg-new-scene">
            <Field label={t("siScene")} value={title} change={name} required focus />
            <Field label={t("spNumber")} value={number} change={label} hint={t("spUnassigned")} />
          </div>
          {numberError && <p role="alert">{t(numberError)}</p>}
          <Field label={t("heading")} value={heading} change={describe} />
        </div>
      ) : (
        <strong className="ellipsis">
          {base.row.position + 1} · {base.row.title}
        </strong>
      )}
      <div className="pg-order">
        <div className="row">
          <strong>{t("scriptOrder")}</strong>
          <span className="spacer" />
          <Tabs
            selectedKey={before ? "before" : "after"}
            onSelectionChange={(id) => place(id === "before")}
            isDisabled={loading}
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label={t("position")}>
                <Tabs.Tab id="before">
                  {t("spBefore")}
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="after">
                  {t("spAfter")}
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
        </div>
        {choosing && !issue ? (
          <>
            <SearchField
              aria-label={t("spSearch")}
              value={request.query}
              onChange={(query) => find(query)}
              autoFocus
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input maxLength={160} placeholder={t("spSearch")} />
                <SearchField.ClearButton aria-label={t("clear")} />
              </SearchField.Group>
            </SearchField>
            {page?.rows.length ? (
              <ListBox
                className="pg-destinations"
                aria-label={t("pgTo")}
                selectionMode="single"
                selectedKeys={anchor ? [anchor.id] : []}
                onAction={(key) => {
                  const next = page.rows.find((r) => r.id === key)
                  if (!next || (!adding && next.id === row.id)) return
                  select(next)
                  choose(false)
                }}
              >
                {page.rows.map((item) => (
                  <ListBox.Item
                    key={item.id}
                    id={item.id}
                    textValue={item.title}
                    isDisabled={!adding && item.id === row.id}
                  >
                    <small>{item.position + 1}</small>
                    <span className="ellipsis">{item.title}</span>
                    {item.number && <small>{item.number}</small>}
                  </ListBox.Item>
                ))}
              </ListBox>
            ) : (
              <div className="pg-destination-empty">
                {page ? t("noResults") : <Spinner aria-label={t("loading")} size="sm" />}
              </div>
            )}
            <div className="row">
              <small>{t("pgChoosePlace")}</small>
              <span className="spacer" />
              {page && page.matches > page.pageSize && (
                <>
                  <small>
                    {page.offset + 1}–{page.offset + page.rows.length} / {page.matches}
                  </small>
                  <Icon
                    label={t("readerPrevPage")}
                    disabled={!page.offset}
                    run={() => find(request.query, page.offset - page.pageSize)}
                  >
                    <ChevronLeft />
                  </Icon>
                  <Icon
                    label={t("readerNextPage")}
                    disabled={page.offset + page.pageSize >= page.matches}
                    run={() => find(request.query, page.offset + page.pageSize)}
                  >
                    <ChevronRight />
                  </Icon>
                </>
              )}
            </div>
          </>
        ) : (
          target && (
            <>
              <ol className="pg-sequence" aria-label={t("scriptOrder")} aria-live="polite">
                {(before ? [preview, target] : [target, preview]).map((item) => (
                  <li key={item === preview ? "source" : "anchor"} data-current={item === preview}>
                    <small>{item.position + 1}</small>
                    <span className="ellipsis">{item.title}</span>
                    {item.number && <small className="ellipsis">{item.number}</small>}
                  </li>
                ))}
              </ol>
              <Button
                variant="ghost"
                size="sm"
                isDisabled={loading || !!issue}
                onPress={() => {
                  find("")
                  choose(true)
                }}
              >
                <Search size={14} />
                {t("pgChangePlace")}
              </Button>
            </>
          )
        )}
        {!!issue ? (
          <div role="alert">
            <p>{stale ? t("pgChanged") : failure(t, issue)}</p>
            <Button variant="secondary" size="sm" isDisabled={loading} onPress={() => void refresh()}>
              {t(stale ? "latest" : "retry")}
            </Button>
          </div>
        ) : (
          <small role="status">{t(unchanged ? "pgSamePlace" : "pgKeepPaths")}</small>
        )}
      </div>
    </Popup>
  )
}
