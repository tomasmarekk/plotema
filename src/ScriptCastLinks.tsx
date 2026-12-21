import { useEffect, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { ArrowUpRight, CalendarRange, Plus, Target } from "lucide-react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import { Pager } from "./ScriptRoster"
import type { WorldView } from "./ScriptWorld"
import { Icon, Popup } from "./ui"
import { setWorldLink, worldTargets } from "./worldModel"
import { type EventLink, WorldEdgeRow, WorldLinkDialog, useWorldRecords } from "./WorldLinks"

type Links = {
  rows: { id: string; name: string; template: string; label: string }[]
  entries: number
  total: number
  offset: number
  pageSize: number
  chronology: EventLink | null
  objective: { id: string; count: number } | null
}

type Props = {
  id: string
  characterId: string
  revision: number
  open: (view: WorldView) => void
}

// Key the component by character and revision. A late page cannot disclose
// a previous character's links or supply destinations for another revision.
export function ScriptCastLinks({ id, characterId, revision, open }: Props) {
  const t = useT()
  const [offset, move] = useState(0)
  const [page, show] = useState<Links>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const request = new AbortController()
    void call<Links>(
      "scriptCharacters",
      {
        id,
        revision,
        view: { kind: "links", characterId, offset },
      },
      request.signal,
    )
      .then((result) => {
        if (!request.signal.aborted) show(result)
      })
      .catch((e) => {
        if (!request.signal.aborted) fail(e)
      })
    return () => request.abort()
  }, [id, revision, characterId, offset, attempt])
  if (error)
    return (
      <div role="alert" className="row wrap">
        {failure(t, error)}
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            fail(undefined)
            retry(attempt + 1)
          }}
        >
          {t("retry")}
        </Button>
      </div>
    )
  if (!page || page.offset !== offset) return <Spinner size="sm" aria-label={t("loading")} />
  const { chronology, objective } = page
  function link(action: "add" | "edit" | "detach", targetId?: string) {
    open({ initial: "world", targetId, castLink: { action, characterId } })
  }
  return (
    <section className="world-refs" aria-label={t("worldLinks")}>
      <div className="row wrap">
        {objective && (
          <Button
            variant="ghost"
            size="sm"
            onPress={() =>
              open({
                initial: "objectives",
                objective: { link: { kind: "character", id: characterId }, id: objective.id },
              })
            }
          >
            <Target size={15} />
            {t("objectives")} · {objective.count}
          </Button>
        )}
        {chronology && (
          <Button
            variant="ghost"
            size="sm"
            onPress={() => open({ initial: "chronology", link: chronology, targetId: chronology.first })}
          >
            <CalendarRange size={15} />
            {t("chronology")} · {chronology.count}
          </Button>
        )}
      </div>
      <div className="row spread">
        <h3>
          {t("world")} · {page.total}
        </h3>
        {page.entries ? (
          <Icon label={t("worldLink")} run={() => link("add")} disabled={page.entries === page.total}>
            <Plus />
          </Icon>
        ) : (
          <Icon label={t("open") + " · " + t("world")} run={() => open({ initial: "world" })}>
            <ArrowUpRight />
          </Icon>
        )}
      </div>
      {!page.total && <small>{t("worldNoLinks")}</small>}
      {page.total > page.pageSize && (
        <Pager roster offset={offset} count={page.total} step={page.pageSize} move={move} />
      )}
      {page.rows.map((entry) => (
        <WorldEdgeRow
          key={entry.id}
          name={entry.name}
          label={entry.label}
          detail={entry.template}
          visit={() => open({ initial: "world", targetId: entry.id })}
          edit={() => link("edit", entry.id)}
          detach={() => link("detach", entry.id)}
        />
      ))}
    </section>
  )
}

export type CastLink = { action: "add" | "edit" | "detach"; characterId: string }

// Resolve the source and edge against the destination editor's snapshot.
// Never write abbreviated roster records back into the project.
export function CastLinkAction({
  link,
  sourceId,
  close,
}: {
  link: CastLink
  sourceId?: string
  close: () => void
}) {
  const { project, change } = useWorldRecords()
  const t = useT()
  if (link.action === "add")
    return <WorldLinkDialog reverse={{ kind: "character", target: link.characterId }} close={close} />
  const source = project.world?.entries.find((entry) => entry.id === sourceId)
  const edge = source?.links.find((l) => l.kind === "character" && l.target === link.characterId)
  if (!source || !edge)
    return (
      <Popup title={t("worldLinks")} close={close}>
        <p role="alert">{t("gpStale")}</p>
      </Popup>
    )
  if (link.action === "edit") return <WorldLinkDialog source={source} edge={edge} close={close} />
  return (
    <Popup
      title={t("detach")}
      button={t("detach")}
      danger
      close={close}
      submit={() => {
        change(setWorldLink(project, source, edge, true))
        close()
      }}
    >
      <strong dir="auto">{source.name}</strong>
      <p dir="auto">{worldTargets(project).get("character:" + link.characterId)?.name}</p>
      {edge.label && <p dir="auto">{edge.label}</p>}
    </Popup>
  )
}
