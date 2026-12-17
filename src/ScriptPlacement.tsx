import { useEffect, useState } from "react"
import { Button, Tabs } from "@heroui/react"
import { Search } from "lucide-react"
import { call, prepareScriptEdit, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { validSceneNumber } from "./screenplaySetup"
import { Field, Popup } from "./ui"
import { SceneLookup, type SceneRow as Row, type ScenePage as Page } from "./SceneLookup"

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
  const [issue, fail] = useState<unknown>()
  const [loading, wait] = useState(false)
  const stale = (issue as Failure)?.code === "conflict"

  useEffect(() => prepareScriptEdit(id, base.revision), [id, base.revision])
  async function refresh() {
    wait(true)
    try {
      const next = await call<Page>("scriptPage", { id, locate: row.id })
      const source = next.rows.find((r) => r.id === row.id)
      if (!source) throw { code: "conflict" }
      pin({ revision: next.revision, row: source })
      select(adding ? source : undefined)
      choose(!adding)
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
          <SceneLookup
            id={id}
            revision={base.revision}
            start={anchor?.id ?? row.id}
            selected={anchor?.id}
            exclude={adding ? undefined : row.id}
            fail={fail}
            pick={(next) => {
              select(next)
              choose(false)
            }}
          />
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
              <Button variant="ghost" size="sm" isDisabled={loading || !!issue} onPress={() => choose(true)}>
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
