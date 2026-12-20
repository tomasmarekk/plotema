import { useEffect, useEffectEvent, useId, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { call, type Failure } from "./api"
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  Ellipsis,
  FileText,
  Images,
  Link2,
  Waypoints,
  Pencil,
  Plus,
  ScanText,
  X,
} from "lucide-react"
import { type WorldEntry, type WorldTemplate, type WorldLink, type Status, sceneLabel } from "./model"
import { useT, type Key, failure } from "./i18n"
import { AssetMedia, AssetPicker } from "./Assets"
import { Bar } from "./Panels"
import { tabPanel, Field, Icon, Menu, StatusIcon } from "./ui"
import { Windowed } from "./Windowed"
import { WorldValues } from "./WorldTemplates"
import { useWorldRecords, WorldEdge, WorldSearch } from "./WorldLinks"
import {
  worldKindKeys, worldTargets, storeEntry, mentions, setWorldLink, collectMentions,
  type Incoming, type Mention, type MentionPage,
} from "./worldModel"

export type WorldForm =
  | { mode: "newTemplate" | "editTemplate" | "removeTemplate"; template?: WorldTemplate }
  | { mode: "create" | "copy" | "rename" | "delete"; entry?: WorldEntry }
  | { mode: "link"; source: WorldEntry; edge?: WorldLink }
type Props = {
  entry: WorldEntry
  template: WorldTemplate
  panel: string
  tab: (id: string) => void
  incoming: Incoming[]
  show: (f: WorldForm) => void
  hide: () => void
}
const statuses = ["draft", "review", "final"] as const

function Mentions({ entry }: { entry: WorldEntry }) {
  const { project, change, open, paged } = useWorldRecords()
  const t = useT()
  const [err, fail] = useState(false)
  const [found, setFound] = useState<Mention[]>()
  const [progress, report] = useState("")
  const [error, warn] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const { id, revision } = project
  const { name, aliases } = entry
  const remote = !!paged
  const failed = useEffectEvent((reason: unknown) => paged?.scanFailed(reason))
  useEffect(() => {
    if (!remote) return
    const task = new AbortController()
    const { signal } = task
    report("")
    warn(undefined)
    setFound(undefined)
    collectMentions(
      project,
      (offset) => {
        signal.throwIfAborted()
        return call<MentionPage>("scriptWorldMentions", { id, revision, name, aliases, offset }, signal)
      },
      (count, total) => {
        if (!signal.aborted) report(count + " / " + total)
      },
    ).then(
      (rows) => {
        if (!signal.aborted) setFound(rows)
      },
      (reason) => {
        if (signal.aborted) return
        warn(reason)
        failed(reason)
      },
    )
    return () => task.abort()
  }, [remote, id, revision, name, aliases, attempt])
  const matches = useMemo(() => {
    if (!remote) return mentions(project.scenes, entry)
    const linked = new Set(entry.links.filter((link) => link.kind === "scene").map((link) => link.target))
    return found?.filter((row) => !linked.has(row.scene.id)) ?? []
  }, [remote, entry, project.scenes, found])
  const loading = remote && !found && !error
  return (
    <div className="world-mentions">
      <h3>
        {t("worldMention")}{!loading && !error && " · " + matches.length}
      </h3>
      <p>{t("worldMentionHint")}</p>
      {err && <small role="alert">{t("worldLimit")}</small>}
      {loading && (
        <div role="status" className="row">
          <Spinner size="sm" aria-label={t("loading")} />
          <small>{progress || t("loading")}</small>
        </div>
      )}
      {!!error && (
        <div role="alert">
          <p>{failure(t, error)}</p>
          {(error as Failure).code !== "conflict" && (
            <Button size="sm" variant="secondary" onPress={() => retry(attempt + 1)}>
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      {!loading && !error && !matches.length && <small>{t("noResults")}</small>}
      <Windowed items={matches} size={8} label={t("worldMention")}>
        {({ scene, position, block, choice, text }) => (
          <div className="world-mention" key={scene.id}>
            <div className="row">
              <Button size="sm" variant="ghost" onPress={() => open("scene", scene.id, block, choice)}>
                <small>{sceneLabel(scene, position)}</small>
                <span className="ellipsis">{scene.title}</span>
                <ArrowUpRight />
              </Button>
              <Icon
                label={t("attach") + " · " + scene.title}
                run={() => {
                  const next = setWorldLink(project, entry, { kind: "scene", target: scene.id, label: "" })
                  fail(project === next)
                  if (next !== project) change(next)
                }}
              >
                <Plus />
              </Icon>
            </div>
            <p dir="auto">{text}</p>
          </div>
        )}
      </Windowed>
    </div>
  )
}

function Relations({ entry, incoming, show }: Pick<Props, "entry" | "incoming" | "show">) {
  const { project } = useWorldRecords()
  const t = useT()
  const targets = useMemo(() => worldTargets(project), [project])
  const [query, search] = useState("")
  const term = query.trim().toLowerCase()
  function match(name: string, edge: WorldLink) {
    return (
      !term ||
      [name, edge.label, t(worldKindKeys[edge.kind]), edge.target].some((s) => s.toLowerCase().includes(term))
    )
  }
  const outbound = entry.links.filter((e) => match(targets.get(e.kind + ":" + e.target)?.name ?? "", e))
  const inbound = incoming.filter(({ source, edge }) => match(source.name, edge))
  return (
    <>
      <div className="row world-rel-bar">
        <Button size="sm" variant="secondary" onPress={() => show({ mode: "link", source: entry })}>
          <Plus />
          {t("worldAddLink")}
        </Button>
      </div>
      {entry.links.length + incoming.length > 6 && (
        <WorldSearch label={t("worldFindLink")} value={query} update={search} />
      )}
      <h3>
        {t("worldOutgoing")} · {outbound.length}
      </h3>
      <Windowed key={"out" + term} label={t("worldOutgoing")} items={outbound} size={12}>
        {(edge) => {
          const key = edge.kind + ":" + edge.target
          const item = targets.get(key)
          return (
            item && (
              <WorldEdge
                key={key}
                name={item.name}
                detail={edge.kind === "entry" ? item.detail : t(worldKindKeys[edge.kind])}
                source={entry}
                edge={edge}
                edit={() => show({ mode: "link", source: entry, edge })}
              />
            )
          )
        }}
      </Windowed>
      {!outbound.length && <small>{t(term ? "noResults" : "worldNoLinks")}</small>}
      <h3>
        {t("worldIncoming")} · {inbound.length}
      </h3>
      <Windowed key={"in" + term} label={t("worldIncoming")} items={inbound} size={12}>
        {({ source, edge }) => (
          <WorldEdge
            key={source.id}
            source={source}
            edge={edge}
            reverse
            name={source.name}
            detail={targets.get("entry:" + source.id)?.detail ?? ""}
            edit={() => show({ mode: "link", source, edge })}
          />
        )}
      </Windowed>
      {!inbound.length && <small>{t(term ? "noResults" : "worldNoLinks")}</small>}
    </>
  )
}

export function WorldInspector({ entry, template, incoming, show, hide, panel, tab }: Props) {
  const t = useT()
  const panelId = useId()
  const { project, change, continuity } = useWorldRecords()
  const [copied, mark] = useState(false)
  const [error, warn] = useState<unknown>()
  const cover = project.assets?.find((a) => a.id === entry.cover)
  const patch = (patch: Partial<WorldEntry>, field?: string) => {
    const next = storeEntry(project, { ...entry, ...patch })
    if (next === project) {
      warn({ code: "invalid" })
      return
    }
    warn(undefined)
    change(next, field ? entry.id + "/world/" + field : undefined)
  }
  const status = (id: Status) => patch({ status: id })
  const field = (id: "aliases" | "tags" | "description", key: Key) => (
    <Field
      label={t(key)}
      multi={id === "description"}
      value={entry[id]}
      change={(value) => patch({ [id]: value }, id)}
    />
  )
  return (
    <aside className="world-panel" aria-label={t("details")}>
      <div className="row world-panel-head">
        <i style={{ background: template.color }} />
        <span className="ellipsis">{template.name}</span>
        <span className="spacer" />
        <Icon label={t("rename")} run={() => show({ mode: "rename", entry })}>
          <Pencil />
        </Icon>
        <Menu
          style="world-extra"
          label={t("more")}
          items={[
            { id: "copy", label: t("duplicate") },
            { id: "wt", label: t("wtEdit") },
            { id: "delete", label: t("delete"), danger: true },
          ]}
          select={(mode) =>
            mode === "wt"
              ? show({ mode: "editTemplate", template })
              : show({ mode: mode as "copy" | "delete", entry })
          }
        >
          <Ellipsis />
        </Menu>
        <Icon label={t("close")} run={hide}>
          <X />
        </Icon>
      </div>
      <div className="row world-entry-title">
        {cover && <AssetMedia key={cover.id} className="world-thumbnail" asset={cover} />}
        <h2 title={entry.name}>{entry.name}</h2>
      </div>
      <div className="row world-panel-status">
        <Menu
          style="world-status"
          valueLabel={t(entry.status)}
          label={t("status")}
          select={(id) => status(id as Status)}
          items={statuses.map((id) => ({ id, label: t(id), icon: <StatusIcon status={id} /> }))}
        >
          <StatusIcon status={entry.status} />
          {t(entry.status)}
          <ChevronDown />
        </Menu>
        <span className="spacer" />
        <code className="ellipsis" title={entry.id}>
          {entry.id.slice(0, 12)}
        </code>
        <Icon
          label={t("copyId")}
          run={() => {
            void navigator.clipboard
              .writeText(entry.id)
              .then(() => {
                mark(true)
                setTimeout(() => mark(false), 1200)
              })
              .catch(warn)
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Icon>
      </div>
      <Bar
        panelId={panelId}
        tabs={[
          ["worldOverview", <FileText />],
          ["worldLinks", <Link2 />],
          ["worldMention", <ScanText />],
          ["assets", <Images />],
        ]}
        label={t("worldEntry")}
        value={panel}
        set={tab}
      />
      <div className="world-panel-body" {...tabPanel(panelId, panel)} key={panel}>
        {!!error && <small role="alert">{failure(t, error)}</small>}
        {panel === "worldOverview" ? (
          <>
            {field("description", "description")}
            {field("aliases", "castAliases")}
            {field("tags", "tags")}
            {template.fields.length > 0 && (
              <>
                <div className="row spread world-fields-title">
                  <h3>
                    {t("wtFields")} · {template.fields.length}
                  </h3>
                  <Icon label={t("wtEdit")} run={() => show({ mode: "editTemplate", template })}>
                    <Pencil />
                  </Icon>
                </div>
                <WorldValues
                  template={template}
                  entry={entry}
                  update={(values) => {
                    const changed = template.fields.find((f) => values[f.id] !== entry.values[f.id])
                    patch({ values }, changed?.id)
                  }}
                />
              </>
            )}
            {continuity && (
              <Button
                className="world-summary"
                variant="tertiary"
                size="sm"
                onPress={() => continuity(entry.id)}
              >
                <Waypoints />
                {t("wctTitle")}
                {!project.paged && " · " + (project.worldTracks?.filter((track) => track.entryId === entry.id).length ?? 0)}
                <ArrowUpRight />
              </Button>
            )}
            <Button className="world-summary" variant="tertiary" size="sm" onPress={() => tab("worldLinks")}>
              <Link2 />
              {t("worldLinks")} · {entry.links.length + incoming.length}
              <ArrowUpRight />
            </Button>
          </>
        ) : panel === "worldLinks" ? (
          <Relations entry={entry} incoming={incoming} show={show} />
        ) : panel === "worldMention" ? (
          <Mentions key={JSON.stringify([project.revision, entry.name, entry.aliases])} entry={entry} />
        ) : (
          <>
            {cover && <AssetMedia asset={cover} key={cover.id} className="world-cover" />}
            <AssetPicker
              project={project}
              change={change}
              ids={entry.assetIds}
              portrait={entry.cover ?? ""}
              apply={(p, assetIds, cover) => {
                const next = storeEntry(p, { ...entry, cover: cover || undefined, assetIds })
                if (next !== p) change(next)
                else warn({ code: "invalid" })
              }}
            />
          </>
        )}
      </div>
    </aside>
  )
}
