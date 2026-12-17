import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Button, SearchField, Spinner, ToggleButton } from "@heroui/react"
import { ArrowRight, ArrowUpRight, BookOpen, Pencil, Plus } from "lucide-react"
import { call, type Failure } from "./api"
import { Portrait } from "./CastPortrait"
import { useT } from "./i18n"
import type { Character, Project, Relationship, RelationshipTurn } from "./model"
import { Lookup, RelationshipEditor, type RelationshipEdit } from "./RelationshipEditor"
import { currentTurn, toneColors, toneKeys } from "./relationshipModel"
import type { SceneRow } from "./SceneLookup"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./script-relationships.css"

type Sheet = {
  revision: number
  peerId: string | null
  peers: { id: string; links: number; shared: number }[]
  relationships: Relationship[]
  scenes: SceneRow[]
}
type Receipt = Pick<Project, "revision" | "updatedAt"> & { relationshipId: string; turnId?: string }
type Props = {
  book: Pick<Project, "id" | "revision" | "updatedAt" | "title" | "characters" | "assets">
  character: Character
  current: SceneRow
  backup: { current?: object }
  stale: boolean
  busy: boolean
  wait: (busy: boolean) => void
  fail: (e: unknown) => void
  visit: (scene: SceneRow) => void
  shared: (peerId: string) => ReactNode
  saved: (r: Receipt) => void
}

function mutation(edit: RelationshipEdit, person: string, link?: Relationship, turn?: RelationshipTurn) {
  if (edit.kind === "turn") {
    const relationshipId = edit.relationshipId,
      turnId = edit.id
    if (!turn) return { kind: "removeTurn", relationshipId, turnId }
    const { label, description, tone, sceneId } = turn
    return { kind: "turn", relationshipId, turnId, label, description, tone, sceneId }
  }
  if (!link) return { kind: "removeRelationship", relationshipId: edit.id }
  const { label, description, tone } = link
  return {
    kind: "relationship",
    relationshipId: edit.id,
    reverse: link.to === person,
    label,
    description,
    tone,
  }
}

export default function ScriptRelationships({
  book,
  character,
  current,
  backup,
  stale,
  busy,
  wait,
  fail,
  visit,
  shared,
  saved,
}: Props) {
  const t = useT()
  const { id, revision, characters } = book
  const characterId = character.id
  const [data, show] = useState<Sheet>()
  const [peerId, choose] = useState<string>()
  const [selected, select] = useState<string>()
  const [cursor, focus] = useState<string>()
  const [query, search] = useState("")
  const [edit, open] = useState<RelationshipEdit>()
  const [together, toggle] = useState(false)
  useEffect(() => {
    let live = true
    let timer: number | undefined
    async function load(attempt: number) {
      try {
        const response = await call<Sheet | { pending: true }>("scriptRelationships", {
          id,
          revision,
          characterId,
          peerId,
          background: attempt < 20,
        })
        if (!live) return
        if ("pending" in response)
          timer = window.setTimeout(() => void load(attempt + 1), Math.min(250, 80 + 40 * attempt))
        else show(response)
      } catch (e) {
        if (live) fail(e)
      }
    }
    void load(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [id, revision, characterId, peerId, fail])
  const portraits = useMemo(() => new Map(book.assets?.map((a) => [a.id, a])), [book.assets])
  const people = useMemo(() => {
    const index = new Map(characters.map((c) => [c.id, c]))
    const counts = new Map(data?.peers.map((p) => [p.id, p]))
    const items = [
      ...(data?.peers ?? []).map((p) => index.get(p.id)!),
      ...characters.filter((c) => c.id !== characterId && !counts.has(c.id)),
    ].map((c) => {
      const pair = counts.get(c.id)
      const detail = [
        pair?.links ? t("castRelationships") + " " + pair.links : "",
        pair?.shared ? t("relMapShared") + " " + pair.shared : "",
        c.profile?.role,
      ]
        .filter(Boolean)
        .join(" · ")
      return { id: c.id, name: c.name, color: c.color, detail }
    })
    return { items, index, counts }
  }, [data, characters, characterId, t])
  const link = data?.relationships.find((r) => r.id === selected) ?? data?.relationships[0]
  const locations = useMemo(
    () => new Map([...(data?.scenes ?? []), current].map((row) => [row.id, row])),
    [data, current],
  )
  const { turns, now } = useMemo(() => {
    const positions = new Map(Array.from(locations, ([id, s]) => [id, s.position]))
    const at = (p: RelationshipTurn) => positions.get(p.sceneId ?? "") ?? Infinity
    const turns = [...(link?.turns ?? [])].sort((a, b) => at(a) - at(b))
    return { turns, now: link && currentTurn(link, positions, current.position) }
  }, [link, locations, current])
  const filtered = useMemo(() => {
    const term = query.toLocaleLowerCase().trim()
    return term
      ? turns.filter((p) => {
          const scene = locations.get(p.sceneId ?? "")
          return [p.label, p.description, scene?.title, scene?.number].some((s) =>
            s?.toLocaleLowerCase().includes(term),
          )
        })
      : turns
  }, [query, turns, locations])
  if (!data || data.revision !== revision || (peerId && data.peerId !== peerId))
    return <Spinner size="sm" aria-label={t("loading")} />
  const peer = data.peerId ? people.index.get(data.peerId) : undefined
  if (!peer) return <p className="sk-empty">{t("castRelationHint")}</p>
  const count = people.counts.get(peer.id)?.shared ?? 0
  const history = !!link && (!together || !count)
  const active = now ?? link
  const from = link?.from === peer.id ? peer : character,
    to = from === peer ? character : peer
  const fixed = stale || busy
  function changeLink(id?: string) {
    select(id)
    focus(undefined)
    search("")
    toggle(false)
  }
  async function submit(_next: Project, r?: Relationship, turn?: RelationshipTurn) {
    if (!edit || !peer || fixed) return
    wait(true)
    try {
      const receipt = await call<Receipt>("saveScriptRelationship", {
        id,
        revision,
        characterId,
        peerId: peer.id,
        change: mutation(edit, characterId, r, turn),
      })
      open(undefined)
      changeLink(receipt.relationshipId)
      focus(receipt.turnId)
      choose(peer.id)
      if (receipt.revision !== revision) saved(receipt)
    } catch (e) {
      if ((e as Failure)?.code === "conflict") fail(e)
      throw e
    } finally {
      wait(false)
    }
  }
  function person(c: Character) {
    return (
      <div className="sr-person">
        <Portrait character={c} assets={portraits} />
        <bdi className="ellipsis" title={c.name}>
          {c.name}
        </bdi>
      </div>
    )
  }
  function tone(r: Relationship | RelationshipTurn) {
    return (
      r.tone && (
        <span className="sr-tone">
          <i className="re-dot" style={{ background: toneColors[r.tone] }} />
          {t(toneKeys[r.tone])}
        </span>
      )
    )
  }
  const sceneId = !current.omitted && !turns.some((p) => p.sceneId === current.id) ? current.id : undefined
  return (
    <section className="sr-relationships" aria-label={t("castRelationships")}>
      <div className="sr-pick">
        <Lookup
          label={t("relPeers")}
          items={people.items}
          selected={peer.id}
          change={(id) => {
            if (id !== peer.id) {
              choose(id)
              changeLink()
            }
          }}
        />
        <Button
          variant={link ? "secondary" : "primary"}
          size="sm"
          isDisabled={fixed}
          onPress={() => open({ kind: "relationship", from: characterId, to: peer.id })}
        >
          <Plus size={15} />
          {t("relNew")}
        </Button>
      </div>
      {link && data.relationships.length > 1 && (
        <Lookup
          label={t("castRelation")}
          selected={link.id}
          items={data.relationships.map((r) => ({
            id: r.id,
            name: r.label,
            detail: people.index.get(r.from)?.name + " → " + people.index.get(r.to)?.name,
          }))}
          change={changeLink}
        />
      )}
      <div className="sr-pair" data-linked={!!link}>
        {person(from)}
        <div className="sr-state">
          {active ? (
            <>
              <small>
                {now ? t("relAfter") + " " + (current.number || current.position + 1) : t("relBase")}
              </small>
              <strong dir="auto">{active.label}</strong>
              {tone(active)}
            </>
          ) : (
            <small>
              {t("relMapShared")} · {count}
            </small>
          )}
        </div>
        {link && (
          <div
            className="sr-direction"
            aria-label={t("relFrom") + " " + from.name + " → " + t("relTo") + " " + to.name}
            role="img"
          >
            <ArrowRight size={17} aria-hidden />
          </div>
        )}
        {person(to)}
      </div>
      {link && (
        <div className="sr-controls">
          <span>{t("relOrder")}</span>
          <ToggleButton size="sm" isSelected={!history} isDisabled={!count} onChange={toggle}>
            <BookOpen size={14} />
            {t("relMapShared")} · {count}
          </ToggleButton>
        </div>
      )}
      {history && link ? (
        <>
          <div className="sr-timeline">
            <div className="sr-event" data-active={!now}>
              <div>
                <small>{t("relBase")}</small>
                <div className="sr-caption">
                  <strong dir="auto">{link.label}</strong>
                  {tone(link)}
                </div>
                {link.description && <p dir="auto">{link.description}</p>}
              </div>
              <Icon
                label={t("relEdit")}
                disabled={fixed}
                run={() => open({ kind: "relationship", id: link.id, from: link.from, to: link.to })}
              >
                <Pencil />
              </Icon>
            </div>
            <div className="sr-add">
              <strong>
                {t("relTurns")} · {turns.length}
              </strong>
              <Button
                size="sm"
                variant="secondary"
                isDisabled={fixed}
                onPress={() => open({ kind: "turn", relationshipId: link.id, sceneId })}
              >
                <Plus size={14} />
                {t("relAddTurn")}
              </Button>
            </div>
            {turns.length > 8 && (
              <SearchField aria-label={t("relSearch")} value={query} onChange={search}>
                <SearchField.Group>
                  <SearchField.SearchIcon />
                  <SearchField.Input placeholder={t("relSearch")} />
                  <SearchField.ClearButton aria-label={t("clear")} />
                </SearchField.Group>
              </SearchField>
            )}
            {query && !filtered.length && <p>{t("noResults")}</p>}
            <Windowed
              key={JSON.stringify([link.id, revision, query])}
              items={filtered}
              size={12}
              label={t("relTurns")}
              initialIndex={filtered.findIndex((p) => p.id === (cursor ?? now?.id))}
            >
              {(p) => {
                const scene = locations.get(p.sceneId ?? "")
                return (
                  <div className="sr-event" key={p.id} data-active={now?.id === p.id}>
                    <div>
                      {scene ? (
                        <Button className="sr-scene" size="sm" variant="ghost" onPress={() => visit(scene)}>
                          <span className="ellipsis">
                            {scene.number || scene.position + 1} · {scene.title}
                          </span>
                          {scene.omitted && <small>{t("spOmitted")}</small>}
                          <ArrowUpRight size={14} />
                        </Button>
                      ) : (
                        <small>{t("relUnplaced")}</small>
                      )}
                      <div className="sr-caption">
                        <strong dir="auto">{p.label}</strong>
                        {tone(p)}
                      </div>
                      {p.description && <p dir="auto">{p.description}</p>}
                    </div>
                    <Icon
                      label={t("relEditTurn") + " · " + p.label}
                      disabled={fixed}
                      run={() => open({ kind: "turn", relationshipId: link.id, id: p.id })}
                    >
                      <Pencil />
                    </Icon>
                  </div>
                )
              }}
            </Windowed>
          </div>
          <small>{t("relSceneHelp")}</small>
        </>
      ) : count > 0 ? (
        shared(peer.id)
      ) : (
        <p className="sk-empty">{t("relMapEmpty")}</p>
      )}
      {edit && (
        <RelationshipEditor
          project={{ ...book, scenes: [], characters: [character, peer], relationships: data.relationships }}
          edit={edit}
          paged={{ current, locations, backup, stale, busy }}
          close={() => open(undefined)}
          save={submit}
        />
      )}
    </section>
  )
}
