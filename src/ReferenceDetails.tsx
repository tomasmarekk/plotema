import type { ReactNode } from "react"
import { Button } from "@heroui/react"
import { ArrowUpRight, AudioLines, Image as ImageIcon } from "lucide-react"
import { AssetMedia, AssetPreview } from "./AssetBrowser"
import "./assets.css"
import { Windowed } from "./Windowed"
import { valueOfField, lineValueLabel } from "./lineFields"
import { Portrait } from "./CastPortrait"
import { patchCharacter, patchProfile } from "./castModel"
import { formatStoryTime, span } from "./chronologyModel"
import { knowledgeLabels } from "./knowledgeModel"
import { categoryLabel, statusLabels } from "./breakdownModel"
import { toneKeys } from "./relationshipModel"
import { valueLabel } from "./stateModel"
import { worldValue } from "./worldModel"
import { WritingArea } from "./ui"
import { useT, type Key } from "./i18n"
import type { Asset, Character, Project } from "./model"
import { address, type Target } from "./navigation"
import { referenceNames, type Details, type ReferenceContext } from "./referenceModel"

type Props = {
  details: Details
  context: ReferenceContext
  readOnly: boolean
  open: (target: Target) => void
  project?: Project
  change?: (next: Project, key?: string) => void
}

function ReferenceMedia({ asset }: { asset: Asset }) {
  return asset.mime.startsWith("audio/") ? (
    <div className="media-preview ref-media">
      <AssetPreview asset={asset} />
    </div>
  ) : (
    <AssetMedia asset={asset} className="ref-media" />
  )
}

function Fact({ label, children }: { label: string; children?: ReactNode }) {
  return children !== "" && children != null ? (
    <div className="ref-fact">
      <h3>{label}</h3>
      <div dir="auto">{children}</div>
    </div>
  ) : null
}

function Person({ person: c, context, readOnly, project, change, open }: { person: Character } & Props) {
  const t = useT(),
    p = c.profile ?? {}
  const assets = new Map(context.assets.map((a) => [a.id, a]))
  const portrait = <Portrait character={c} assets={assets} />
  const prefix = "reference/character/" + c.id + "/"
  function field(
    key: "description" | "goals" | "conflict" | "arc" | "backstory" | "personality" | "voice" | "notes",
    label: Key,
    always = false,
  ) {
    const value = key === "description" ? c.description : p[key]
    if (!value && (readOnly || !always)) return null
    return (
      <Fact label={t(label)}>
        {readOnly || !project || !change ? (
          value
        ) : (
          <WritingArea
            label={t("refWording") + " · " + t(label)}
            value={value ?? ""}
            placeholder={t("write")}
            change={(v) =>
              change(
                key === "description"
                  ? patchCharacter(project, c.id, { description: v })
                  : patchProfile(project, c.id, { [key]: v }),
                prefix + key,
              )
            }
          />
        )}
      </Fact>
    )
  }
  return (
    <>
      <div className="ref-person">
        {p.portrait && assets.has(p.portrait) ? (
          <Button
            className="ref-portrait"
            variant="ghost"
            aria-label={t("open") + " · " + assets.get(p.portrait)!.name}
            onPress={() => open({ kind: "asset", targetId: p.portrait! })}
          >
            {portrait}
          </Button>
        ) : (
          portrait
        )}
        <div>
          {p.role && <strong>{p.role}</strong>}
          {p.occupation && <div>{p.occupation}</div>}
          <div>{[p.age, p.gender].filter(Boolean).join(" · ")}</div>
          {p.aliases && (
            <div>
              {t("castAliases")} · {p.aliases}
            </div>
          )}
          {p.actor && (
            <div>
              {t("castActor")} · {p.actor}
            </div>
          )}
        </div>
      </div>
      {field("description", "description", true)}
      {field("voice", "castVoiceDirection", true)}
      <Fact label={t("castPronunciation")}>{p.pronunciation}</Fact>
      {field("goals", "castGoals")}
      {field("conflict", "castConflict")}
      {field("arc", "castArc", true)}
      {field("personality", "castPersonality")}
      {field("backstory", "castBackstory")}
      {p.fields?.map((row, i) => (
        <Fact key={i} label={row.name}>
          {row.value}
        </Fact>
      ))}
      {field("notes", "castPrivateNotes", true)}
    </>
  )
}

export function ReferenceDetails(props: Props) {
  const { details: d, context: ctx, open } = props
  const t = useT()
  const labels = new Map(ctx.labels.map((l) => [address(l), l.title]))
  const name = (kind: Target["kind"], id: string) => labels.get(address({ kind, targetId: id }))
  const cover = d.kind === "location" ? d.record.mapId : d.kind === "entry" ? d.record.cover : undefined
  const image = cover ? ctx.assets.find((a) => a.id === cover) : undefined
  const fact = (key: Key, value?: string | number) => <Fact label={t(key)}>{value}</Fact>
  const button = (target: Target, title: string, info?: string, key = address(target)) => (
    <Button size="sm" key={key} variant="ghost" className="ref-link" onPress={() => open(target)}>
      <span className="ref-link-name">
        <strong>{title}</strong>
        {info && <small>{info}</small>}
      </span>
      <ArrowUpRight />
    </Button>
  )
  const listed = new Set<string>()
  function list<T extends { id: string }>(
    kind: Target["kind"],
    rows: T[],
    title: (row: T) => string,
    info: (row: T) => string,
  ) {
    for (const row of rows.slice(0, 256)) listed.add(address({ kind, targetId: row.id }))
    return (
      <Windowed items={rows} label={t(referenceNames[kind])} size={20}>
        {(row) => button({ kind, targetId: row.id }, title(row), info(row))}
      </Windowed>
    )
  }
  function content() {
    switch (d.kind) {
      case "scene":
        return null
      case "choice":
      case "block": {
        const line = d.kind === "block" ? d.record : undefined
        const audio = line?.timing?.audioId && ctx.assets.find((a) => a.id === line.timing?.audioId)
        const translations =
          line?.meta?.translations ?? (d.kind === "choice" ? d.record.translations : undefined)
        return (
          <>
            {audio && (
              <>
                <h3>{audio.name}</h3>
                <ReferenceMedia asset={audio} />
              </>
            )}
            {line && (
              <>
                {fact("assignee", line.meta?.assignee)}
                {fact("tags", line.meta?.tags)}
                {ctx.lineFields?.map((field) => (
                  <Fact key={field.id} label={field.name}>
                    {lineValueLabel(field, valueOfField(line, field.id), t)}
                  </Fact>
                ))}
              </>
            )}
            {d.kind === "choice" && (
              <>
                {fact("condition", d.record.condition)}
                {fact("effect", d.record.effect)}
              </>
            )}
            {Object.entries(translations ?? {}).map(([locale, entry]) => (
              <Fact key={locale} label={locale + " · " + t(entry.status)}>
                {entry.text}
              </Fact>
            ))}
          </>
        )
      }
      case "character":
        return <Person person={d.record} {...props} />
      case "entry": {
        const e = d.record
        return (
          <>
            {fact("worldTemplate", ctx.template?.name)}
            {fact("description", e.description)}
            {fact("castAliases", e.aliases)}
            {fact("tags", e.tags)}
            {ctx.template?.fields.map((f) => (
              <Fact key={f.id} label={f.name}>
                {worldValue(e, f, t)}
              </Fact>
            ))}
            {e.links.slice(0, 256).map((link) => {
              const target = { kind: link.kind, targetId: link.target }
              listed.add(address(target))
              return button(target, name(link.kind, link.target) ?? t(referenceNames[link.kind]), link.label)
            })}
          </>
        )
      }
      case "asset":
        return (
          <>
            <ReferenceMedia asset={d.record} />
            <small>
              {d.record.mime} · {d.record.bytes.toLocaleString()} B
            </small>
            {fact("description", d.record.description)}
          </>
        )
      case "relationship":
      case "turn": {
        const r = d.record
        return (
          <>
            {"from" in r &&
              fact(
                "castRelationships",
                [name("character", r.from), name("character", r.to)].filter(Boolean).join(" → "),
              )}
            {fact("relTone", r.tone && t(toneKeys[r.tone]))}
            {fact("description", r.description)}
            {"from" in r &&
              list(
                "turn",
                r.turns ?? [],
                (turn) => turn.label,
                (turn) =>
                  [turn.sceneId && name("scene", turn.sceneId), turn.description].filter(Boolean).join(" · "),
              )}
          </>
        )
      }
      case "group":
        return (
          <>
            {fact("type", t(d.record.kind))}
            {fact("synopsis", d.record.summary)}
          </>
        )
      case "location": {
        const floors = ctx.floors ?? []
        for (const floor of floors)
          if (floor.assetId) listed.add(address({ kind: "asset", targetId: floor.assetId }))
        return (
          <>
            {fact("description", d.record.description)}
            {!!floors.length && (
              <section>
                <h3>{t("atFloors")}</h3>
                <Windowed items={floors} size={12} label={t("atFloors")}>
                  {(floor) => {
                    const file = floor.assetId && name("asset", floor.assetId)
                    return floor.assetId && file ? (
                      button({ kind: "asset", targetId: floor.assetId }, floor.name, file, floor.id)
                    ) : (
                      <p dir="auto" key={floor.id}>
                        {floor.name}
                      </p>
                    )
                  }}
                </Windowed>
              </section>
            )}
          </>
        )
      }
      case "beat":
        return fact("description", d.record.description)
      case "storyline":
        return (
          <>
            {fact("synopsis", d.record.summary)}
            {list(
              "beat",
              d.record.beats,
              (b) => b.title,
              (b) => [b.sceneId && name("scene", b.sceneId), b.description].filter(Boolean).join(" · "),
            )}
          </>
        )
      case "variable": {
        const v = d.record
        return (
          <>
            {fact("description", v.description)}
            {fact("initialValue", valueLabel(v, v.initial, t))}
            {fact("varMinimum", v.min)}
            {fact("varMaximum", v.max)}
            {fact("varOptions", v.options?.join(" · "))}
          </>
        )
      }
      case "element": {
        const { category, owner, notes, entryId } = d.record
        const entry = entryId && name("entry", entryId)
        const tags = ctx.tags ?? []
        if (entryId) listed.add(address({ kind: "entry", targetId: entryId }))
        // Historical references carry their own labels. Never substitute a
        // passage from the open draft if an older target is unavailable.
        const targets = tags.map(({ anchor: { blockId, sceneId } }): Target => {
          const target: Target = blockId
            ? { kind: "block", targetId: blockId }
            : { kind: "scene", targetId: sceneId }
          listed.add(address(target))
          return target
        })
        return (
          <>
            {fact("beCategory", categoryLabel(category, t))}
            {fact("beOwner", owner || t("bdOwner"))}
            {fact("beDetails", notes)}
            {entryId && entry && button({ kind: "entry", targetId: entryId }, entry, t("beWorld"))}
            <section>
              <h3>
                {t("bdWhere")}
                {!ctx.truncated && " · " + tags.length}
              </h3>
              {!tags.length && !ctx.truncated && <p>{t("bdUnused")}</p>}
              <Windowed items={tags} size={12} label={t("bdUses")}>
                {(tag, index) => {
                  const target = targets[index]
                  const source = name(target.kind, target.targetId)
                  const title = t(tag.anchor.blockId ? "bdSource" : "bdScene") + " · ×" + tag.quantity
                  return (
                    <div className="ref-fact" key={tag.id}>
                      {source ? (
                        button(
                          target,
                          title,
                          source === target.targetId ? t(referenceNames[target.kind]) : source,
                        )
                      ) : (
                        <strong>
                          {title} · {t(ctx.truncated ? "bdUnchecked" : "bdMissing")}
                        </strong>
                      )}
                      {fact("bdFrom", tag.anchor.quote)}
                      {fact("beTagNotes", tag.notes)}
                    </div>
                  )
                }}
              </Windowed>
            </section>
          </>
        )
      }
      case "fact": {
        const { initial, events, notes } = d.record
        // Use the reference projection, including its historical names. A
        // current project can have different speakers or deleted lines.
        const person = (id: string) => name("character", id) || t("character")
        for (const id of initial) listed.add(address({ kind: "character", targetId: id }))
        const counts = new Map<string, number>()
        const positions = events.map(({ blockId }) => {
          if (!blockId) return 0
          const position = (counts.get(blockId) ?? 0) + 1
          counts.set(blockId, position)
          return position
        })
        for (const id of counts.keys()) listed.add(address({ kind: "block", targetId: id }))
        return (
          <>
            {fact("notes", notes)}
            <section>
              <h3>{t("knAtStart")}</h3>
              {!initial.length && <p>{t("knNoOne")}</p>}
              <Windowed items={initial} size={12} label={t("knAtStart")}>
                {(id) => button({ kind: "character", targetId: id }, person(id))}
              </Windowed>
            </section>
            <section>
              <h3>
                {t("knEvents")} · {events.length}
              </h3>
              {!events.length && <p>{t("none")}</p>}
              <Windowed items={events} size={18} label={t("knEvents")}>
                {(event, index) => {
                  const { characterId, recipientId, blockId } = event
                  const people = [person(characterId), recipientId && person(recipientId)].filter(Boolean)
                  const title = t(knowledgeLabels[event.kind]) + " · " + people.join(" → ")
                  if (!blockId)
                    return (
                      <div className="ref-fact" key={event.id}>
                        <strong dir="auto">{title}</strong>
                        <div>
                          <small>{t("keUnplaced")}</small>
                        </div>
                      </div>
                    )
                  const line = name("block", blockId)
                  const order = counts.get(blockId)! > 1 ? positions[index] + ". " : ""
                  return button(
                    { kind: "block", targetId: blockId },
                    order + title,
                    line && line !== blockId ? line : t("line"),
                    event.id,
                  )
                }}
              </Windowed>
            </section>
          </>
        )
      }
      case "event": {
        const e = d.record
        return (
          <>
            {fact(
              "eventTime",
              e.start === undefined
                ? t("unscheduled")
                : formatStoryTime(e.start, ctx.calendarOrigin, t("storyDay")),
            )}
            {fact("eventDuration", span(e.duration, t("storyDays")))}
            {fact("eventBranch", e.branch)}
            {fact("description", e.description)}
          </>
        )
      }
      case "objective":
        return (
          <>
            {fact("objVisibility", t(d.record.published ? "objPublic" : "objPrivate"))}
            {fact("notes", d.record.notes)}
            {list(
              "stage",
              d.record.stages,
              (s) => s.title,
              (s) => s.text,
            )}
          </>
        )
      case "stage": {
        const s = d.record
        return (
          <>
            {fact(
              "objOutcome",
              t(
                s.outcome === "active"
                  ? "objActive"
                  : s.outcome === "completed"
                    ? "objCompleted"
                    : "objFailed",
              ),
            )}
            {fact("objJournal", s.text)}
            {fact("notes", s.notes)}
            {s.trigger && fact("objTrigger", name(s.trigger.kind, s.trigger.target))}
            {!!s.requires.length &&
              fact(
                "objPrereqs",
                s.requires
                  .map((id) => name("stage", id))
                  .filter(Boolean)
                  .join(s.mode === "all" ? " + " : " / "),
              )}
          </>
        )
      }
    }
  }
  const body = content()
  const links = ctx.labels.filter(
    (l) =>
      !listed.has(address(l)) && l.kind !== "asset" && (!ctx.parent || address(l) !== address(ctx.parent)),
  )
  const media = ctx.assets.filter(
    (a) =>
      a.id !== cover &&
      !listed.has(address({ kind: "asset", targetId: a.id })) &&
      (d.kind !== "asset" || a.id !== d.record.id) &&
      (d.kind !== "character" || a.id !== d.record.profile?.portrait),
  )
  return (
    <div className="ref-details">
      {ctx.parent &&
        (ctx.parent.kind === "group" && !props.readOnly && !props.project?.outline
          ? fact("parentGroup", ctx.parent.title)
          : button(ctx.parent, ctx.parent.title, t(referenceNames[ctx.parent.kind])))}
      {image && (
        <Button
          variant="ghost"
          className="ref-cover"
          aria-label={t("open") + " · " + image.name}
          onPress={() => open({ kind: "asset", targetId: image.id })}
        >
          <AssetMedia asset={image} className="ref-media" />
        </Button>
      )}
      {d.kind !== "scene" && "status" in d.record && (
        <div className="ref-folio">
          {t(d.kind === "element" ? statusLabels[d.record.status] : d.record.status)}
        </div>
      )}
      {body}
      {!!media.length && (
        <section>
          <h3>{t("assets")}</h3>
          <Windowed items={media} size={12} label={t("assets")}>
            {(a) => (
              <Button
                size="sm"
                key={a.id}
                variant="ghost"
                className="ref-link"
                onPress={() => open({ kind: "asset", targetId: a.id })}
              >
                {a.mime.startsWith("image/") ? <ImageIcon /> : <AudioLines />}
                <span className="ref-link-name">{a.name}</span>
                <ArrowUpRight />
              </Button>
            )}
          </Windowed>
        </section>
      )}
      {!!links.length && (
        <section>
          <h3>{t("refBrowse")}</h3>
          <Windowed items={links} size={18} label={t("refBrowse")}>
            {(l) => button(l, l.title, t(referenceNames[l.kind]))}
          </Windowed>
        </section>
      )}
      {ctx.truncated && <p>{t("refLimited")}</p>}
    </div>
  )
}
