import { CastMerge } from "./CastMerge"
import type { ApplyCopy } from "./castCopyModel"
import type { ApplyCast } from "./castMergeModel"
import { useVisibleRecord } from "./useNavigation"
import type { RelationshipEdit } from "./RelationshipEditor"
import { Portrait } from "./CastPortrait"
import { ArcDesk } from "./ArcDesk"
import { PresenceDesk } from "./PresenceDesk"
import type { TestPlay } from "./storyTests"
import { RelationshipDesk } from "./RelationshipDesk"
import { RelationshipEditor } from "./RelationshipEditor"
import { WorldReferences } from "./WorldLinks"
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react"
import { Button, ColorSwatchPicker, Input, Label, Pagination, Tabs, TextArea, TextField } from "@heroui/react"
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  LibraryBig,
  Combine,
  CopyPlus,
  ChartNoAxesGantt,
  ChartSpline,
  Brain,
  Download,
  Files,
  Sheet,
  ListTree,
  Mic,
  Network,
  PanelLeft,
  Plus,
  Table2,
  Trash2,
  UserRound,
  UserRoundPen,
  MessageSquareQuote,
  X,
} from "lucide-react"
import { AssetPicker } from "./Assets"
import {
  appearancePage,
  connections,
  findAppearances,
  findCast,
  indexCast,
  patchCharacter,
  patchProfile,
  setRelationship,
  type Appearance,
  type Credits,
} from "./castModel"
import { useGridLabels, useT, type Key } from "./i18n"
import {
  number,
  sceneLabel,
  palette,
  uid,
  type Asset,
  type Character,
  type CharacterProfile,
  type Project,
  type Relationship,
} from "./model"
import { Icon, Picker } from "./ui"
import { ActorBrief } from "./ActorBrief"
import { CastBreakdown, SearchBox } from "./CastBreakdown"
import "./cast.css"

const CastCopy = lazy(() => import("./CastCopy"))
const CastSheet = lazy(() => import("./CastSheet").then((m) => ({ default: m.CastSheet<Project> })))

interface Props {
  flush: () => Promise<Project>
  renameCharacter: (id: string) => void
  dialoguePass: (id: string) => void
  collections: (character: string) => void
  applyCast: ApplyCast
  applyCopy: ApplyCopy
  applySheet: import("./castSheetModel").ApplySheet
  session: import("react").RefObject<import("./castSheetModel").CastView | undefined>
  undo: () => void
  panel?: string
  initialArc?: string
  viewTest: (id: string) => void
  showStory: (id: string) => void
  initialNetwork?: { peer: string; edit: RelationshipEdit }
  sceneId: string
  writeArc: (path: import("./scriptPathModel").ScriptPath, person: string, visit: number) => void
  launch: (path: string[], name: string) => void
  replay: (test: TestPlay) => void
  sides: (character: string) => void
  record: (speaker: string) => void
  knowledge: (id: string) => void
  project: Project
  change: (project: Project, key?: string) => void
  selected: string
  select: (id: string) => void
  go: (sceneId: string, blockId?: string) => void
  remove: (character: Character) => void
}

const pages = [
  ["castProfile", UserRound],
  ["castBiography", BookOpen],
  ["castVoice", Mic],
  ["castRelationships", Network],
  ["castAppearances", ListTree],
] as const
const emptyCredits: Credits = { appearances: [], spoken: 0 }
const rosterPageSize = 60

// Keep a temporary blank local while the writer replaces a required name.
// The workspace only receives valid values, including during autosave.
function Name({
  label,
  value,
  set,
  input,
}: {
  label: string
  value: string
  set: (v: string) => void
  input?: Ref<HTMLInputElement>
}) {
  const [blank, hold] = useState<string>()
  return (
    <Input
      aria-label={label}
      ref={input}
      dir="auto"
      maxLength={240}
      className="cast-name"
      value={blank ?? value}
      aria-invalid={blank !== undefined}
      placeholder={label}
      onChange={(e) => {
        const text = e.target.value
        hold(text.trim() ? undefined : text)
        if (text.trim()) set(text)
      }}
      onBlur={() => hold(undefined)}
    />
  )
}

export function Cast(props: Props) {
  const { project, change, selected, select } = props
  const t = useT(),
    l = useGridLabels()
  const [query, search] = useState("")
  const [rosterPage, turn] = useState(0)
  const [list, show] = useState(() => innerWidth >= 740)
  const [tab, page] = useState<string>(props.panel ?? "castProfile")
  const [network, map] = useState<{ peer?: string; edit?: RelationshipEdit } | undefined>(
    props.initialNetwork,
  )
  const [breakdown, compare] = useState(false)
  const [table, showTable] = useState(false)
  const [presence, trace] = useState(false)
  const [arcs, journey] = useState<string | undefined>(props.initialArc)
  const [merging, merge] = useState(false)
  const [copying, copy] = useState(false)
  const [merged, report] = useState<{ id: string; saved: Project; copied?: boolean }>()
  const newId = useRef("")
  const input = useRef<HTMLInputElement>(null)
  const roster = useRef<HTMLElement>(null)
  const credits = useMemo(
    () => indexCast(project.scenes, project.storylines),
    [project.scenes, project.storylines],
  )
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const active = project.characters.find((c) => c.id === selected) ?? project.characters[0]
  useVisibleRecord("characters", "character", active?.id)
  const matches = findCast(project.characters, query)
  const last = Math.max(0, Math.ceil(matches.length / rosterPageSize) - 1)
  const start = Math.min(rosterPage, last) * rosterPageSize
  const visible = matches.slice(start, start + rosterPageSize)
  useLayoutEffect(() => {
    const index = matches.indexOf(active)
    if (index >= 0) turn(Math.floor(index / rosterPageSize))
    if (newId.current === active?.id) {
      input.current?.focus()
      input.current?.select()
      newId.current = ""
    }
  }, [active?.id, list, breakdown, network, presence])
  useLayoutEffect(() => {
    if (roster.current) roster.current.scrollTop = 0
  }, [start, query])
  useLayoutEffect(() => {
    if (!query) roster.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" })
  }, [start, query, active?.id, list, breakdown, network, presence])

  function choose(id: string) {
    if (innerWidth < 740) show(false)
    select(id)
  }
  function add() {
    const names = new Set(project.characters.map((c) => c.name))
    let i = names.size + 1
    while (names.has(t("character") + " " + i)) i++
    const character: Character = {
      id: uid(),
      name: t("character") + " " + i,
      color: palette[project.characters.length % palette.length],
      description: "",
    }
    newId.current = character.id
    change({ ...project, characters: [...project.characters, character] })
    search("")
    page("castProfile")
    choose(character.id)
  }

  if (active && table)
    return (
      <Suspense>
        <CastSheet
          {...props}
          selected={active.id}
          assets={assets}
          credits={credits}
          apply={props.applySheet}
          close={() => showTable(false)}
          open={(id) => {
            search("")
            page("castProfile")
            choose(id)
            showTable(false)
          }}
        />
      </Suspense>
    )
  if (active && arcs !== undefined)
    return (
      <ArcDesk
        {...props}
        initialArc={arcs}
        selected={active.id}
        assets={assets}
        close={() => journey(undefined)}
        open={(id) => {
          search("")
          page("castProfile")
          choose(id)
          journey(undefined)
        }}
      />
    )
  if (active && presence)
    return (
      <PresenceDesk
        {...props}
        selected={active.id}
        assets={assets}
        launch={props.replay}
        close={() => trace(false)}
        open={(id) => {
          search("")
          page("castProfile")
          choose(id)
          trace(false)
          compare(false)
        }}
      />
    )
  if (active && network)
    return (
      <RelationshipDesk
        {...props}
        focus={active}
        credits={credits}
        assets={assets}
        initialPeer={network.peer}
        initialEdit={network.edit}
        close={() => map(undefined)}
        open={(id) => {
          search("")
          page("castProfile")
          choose(id)
          map(undefined)
        }}
      />
    )
  const mergeDialog = merging && active && (
    <CastMerge
      project={project}
      active={active}
      scan={breakdown}
      assets={assets}
      credits={credits}
      flush={props.flush}
      apply={props.applyCast}
      close={() => merge(false)}
      done={(id, saved) => {
        merge(false)
        compare(false)
        search("")
        page("castProfile")
        choose(id)
        report({ id, saved })
      }}
    />
  )
  if (breakdown)
    return (
      <>
        {mergeDialog}
        <CastBreakdown
          book={{ id: project.id, revision: project.revision, total: project.characters.length }}
          merge={() => merge(true)}
          presence={() => trace(true)}
          cast={project.characters}
          credits={credits}
          close={() => compare(false)}
          open={(id) => {
            search("")
            page("castProfile")
            choose(id)
            compare(false)
          }}
        />
      </>
    )
  return (
    <section className="cast-database" aria-label={t("characters")}>
      {mergeDialog}
      {copying && (
        <Suspense>
          <CastCopy
            project={project}
            flush={props.flush}
            apply={props.applyCopy}
            close={() => copy(false)}
            done={(id, saved) => {
              copy(false)
              search("")
              page("castProfile")
              choose(id)
              report({ id, saved, copied: true })
            }}
          />
        </Suspense>
      )}
      {list && (
        <aside className="cast-roster">
          <div className="cast-roster-head">
            <div className="row">
              <h2>{t("characters")}</h2>
              <span className="ordinal">{project.characters.length}</span>
              <span className="spacer" />
              <Icon label={t("castBreakdown")} run={() => compare(true)}>
                <Table2 />
              </Icon>
              {active && (
                <Icon label={t("newCharacter")} run={add}>
                  <Plus />
                </Icon>
              )}
              <Icon className="cast-mobile-close" label={t("close")} run={() => show(false)}>
                <X />
              </Icon>
            </div>
            <SearchBox
              label={t("castSearch")}
              value={query}
              set={(q) => {
                search(q)
                turn(0)
              }}
            />
            {active && (
              <Button variant="ghost" size="sm" className="cp-entry" onPress={() => showTable(true)}>
                <Sheet />
                <span className="ellipsis">{t("cwTable")}</span>
              </Button>
            )}
            {active && (
              <Button variant="ghost" size="sm" className="cp-entry" onPress={() => journey("")}>
                <ChartSpline />
                <span className="ellipsis">{t("caTitle")}</span>
              </Button>
            )}
            {active && (
              <Button variant="ghost" size="sm" className="cp-entry" onPress={() => trace(true)}>
                <ChartNoAxesGantt />
                <span className="ellipsis">{t("cpTitle")}</span>
              </Button>
            )}
          </div>
          <nav ref={roster} aria-label={t("characters")}>
            {visible.map((c) => (
              <Button
                key={c.id}
                variant="ghost"
                className="cast-option"
                aria-current={c === active || undefined}
                aria-label={c.name}
                onPress={() => choose(c.id)}
              >
                <Portrait character={c} assets={assets} />
                <span className="cast-identity">
                  <strong className="ellipsis">{c.name}</strong>
                  <small className="ellipsis">
                    {c.profile?.role || c.profile?.occupation || c.profile?.aliases || t("character")}
                  </small>
                </span>
                <span className="cast-line-count" title={t("lines")}>
                  {credits.get(c.id)?.spoken ?? 0}
                </span>
              </Button>
            ))}
            {!matches.length && <small className="cast-empty">{t(query ? "noResults" : "noCast")}</small>}
          </nav>
          {last > 0 && (
            <Pagination className="cast-roster-pages" size="sm" aria-label={t("characters")}>
              <Pagination.Summary>
                {start + 1}–{start + visible.length} / {matches.length}
              </Pagination.Summary>
              <Pagination.Content>
                <Pagination.Item>
                  <Pagination.Previous
                    isDisabled={!start}
                    aria-label={l("previous")}
                    onPress={() => turn(start / rosterPageSize - 1)}
                  >
                    <Pagination.PreviousIcon />
                  </Pagination.Previous>
                </Pagination.Item>
                <Pagination.Item>
                  <Pagination.Next
                    isDisabled={rosterPage >= last}
                    aria-label={l("next")}
                    onPress={() => turn(rosterPage + 1)}
                  >
                    <Pagination.NextIcon />
                  </Pagination.Next>
                </Pagination.Item>
              </Pagination.Content>
            </Pagination>
          )}
          <Button size="sm" variant="ghost" className="cc-open" onPress={() => copy(true)}>
            <CopyPlus />
            {t("ccOpen")}
          </Button>
          {project.characters.length > 1 && (
            <Button size="sm" variant="ghost" className="cm-open" onPress={() => merge(true)}>
              <Combine />
              {t("cmMerge")}
            </Button>
          )}
        </aside>
      )}
      <div className="cast-sheet">
        <div className="cast-tools row">
          <Icon label={t("castToggle")} className={list ? "chosen" : ""} run={() => show(!list)}>
            <PanelLeft />
          </Icon>
          {!list && (
            <Icon label={t("ccOpen")} run={() => copy(true)}>
              <CopyPlus />
            </Icon>
          )}
          {!list && project.characters.length > 1 && (
            <Icon className="cm-open" label={t("cmMerge")} run={() => merge(true)}>
              <Combine />
            </Icon>
          )}
          {!list && active && (
            <Icon label={t("newCharacter")} run={add}>
              <Plus />
            </Icon>
          )}
          {!list && active && (
            <Icon label={t("caTitle")} run={() => journey("")}>
              <ChartSpline />
            </Icon>
          )}
          {!list && active && (
            <Icon label={t("cpTitle")} run={() => trace(true)}>
              <ChartNoAxesGantt />
            </Icon>
          )}
        </div>
        {merged?.id === active?.id && merged?.saved === project && (
          <div role="status" className="cm-done">
            <span>
              {t(merged.copied ? "ccSaved" : "cmDone")} · {active?.name}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onPress={() => {
                report(undefined)
                props.undo()
              }}
            >
              {t("undo")}
            </Button>
            <Icon label={t("close")} run={() => report(undefined)}>
              <X />
            </Icon>
          </div>
        )}
        {active ? (
          <CharacterSheet
            {...props}
            key={active.id}
            network={(peer) => map({ peer })}
            c={active}
            credits={credits.get(active.id) ?? emptyCredits}
            select={(id) => {
              search("")
              choose(id)
            }}
            assets={assets}
            tab={tab}
            page={page}
            input={input}
          />
        ) : (
          <div className="cast-blank">
            <UserRound size={36} />
            <h2>{t("noCast")}</h2>
            <Button size="sm" variant="secondary" onPress={() => props.sides("")}>
              <Files />
              {t("sdTitle")}
            </Button>
            <Button size="sm" onPress={add}>
              <Plus />
              {t("newCharacter")}
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

function CharacterSheet({
  renameCharacter,
  collections,
  dialoguePass,
  sides,
  network,
  record,
  knowledge,
  project,
  change,
  go,
  select,
  remove,
  c,
  credits,
  assets,
  tab,
  page,
  input,
}: Props & {
  network: (peer?: string) => void
  c: Character
  credits: Credits
  assets: Map<string, Asset>
  tab: string
  page: (key: string) => void
  input: Ref<HTMLInputElement>
}) {
  const t = useT()
  const [brief, preview] = useState(false)
  const profile = c.profile ?? {}
  const prefix = "cast/" + c.id + "/"
  const update = (patch: Partial<CharacterProfile>, key?: string) =>
    change(patchProfile(project, c.id, patch), key ? prefix + key : undefined)
  const fields = profile.fields ?? []
  const audio = (profile.assetIds ?? [])
    .map((id) => assets.get(id))
    .filter((a) => a?.mime.startsWith("audio/"))
  function field(key: keyof Omit<CharacterProfile, "fields" | "assetIds">, label: Key, rows = 0) {
    return (
      <TextField
        fullWidth
        className="cast-field"
        value={profile[key] ?? ""}
        onChange={(text) => update({ [key]: text }, key)}
      >
        <Label>{t(label)}</Label>
        {rows ? <TextArea rows={rows} dir="auto" /> : <Input dir="auto" />}
      </TextField>
    )
  }
  function editField(index: number, prop: "name" | "value", text: string) {
    update(
      { fields: fields.map((f, i) => (i === index ? { ...f, [prop]: text } : f)) },
      "fields/" + index + "/" + prop,
    )
  }
  const picker = (
    <AssetPicker
      project={project}
      change={change}
      ids={profile.assetIds ?? []}
      portrait={profile.portrait ?? ""}
      apply={(next: Project, assetIds: string[], portrait: string) =>
        change(patchProfile(next, c.id, { assetIds, portrait }))
      }
    />
  )
  const links = connections(project, c.id)
  return (
    <>
      <div className="cast-header row">
        <Portrait character={c} assets={assets} />
        <div className="cast-title">
          <Name
            label={t("name")}
            input={input}
            value={c.name}
            set={(name) => change(patchCharacter(project, c.id, { name }), prefix + "name")}
          />
          <div className="cast-summary row">
            <span>
              {t("scenes")} {credits.appearances.length}
            </span>
            <span>
              {t("lines")} {credits.spoken}
            </span>
            {profile.role && <span className="ellipsis">{profile.role}</span>}
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="cast-brief-button cast-network-open"
          aria-label={t("relMap")}
          onPress={() => network()}
        >
          <Network />
          <span>{t("relMap")}</span>
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="cast-brief-button"
          aria-label={t("castBrief")}
          onPress={() => preview(true)}
        >
          <Download />
          <span>{t("castBrief")}</span>
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="cast-brief-button sd-open"
          aria-label={t("sdTitle")}
          onPress={() => sides(c.id)}
        >
          <Files />
          <span>{t("sdTitle")}</span>
        </Button>
        <Icon label={t("clTitle")} run={() => collections(c.id)}>
          <LibraryBig />
        </Icon>
        <Icon label={t("vpTitle")} run={() => dialoguePass(c.id)} disabled={!credits.spoken}>
          <MessageSquareQuote />
        </Icon>
        <Icon label={t("recOpen")} run={() => record(c.id)} disabled={!credits.spoken}>
          <Mic />
        </Icon>
        <Icon label={t("knView")} run={() => knowledge(c.id)}>
          <Brain />
        </Icon>
        <Icon label={t("cnTitle")} run={() => renameCharacter(c.id)}>
          <UserRoundPen />
        </Icon>
        <Icon label={t("delete") + " · " + c.name} run={() => remove(c)}>
          <Trash2 />
        </Icon>
      </div>
      <Tabs className="cast-tabs" selectedKey={tab} onSelectionChange={(v) => page(String(v))}>
        <Tabs.ListContainer>
          <Tabs.List aria-label={t("editCharacter")}>
            {pages.map(([key, Mark]) => (
              <Tabs.Tab key={key} id={key} aria-label={t(key)}>
                <Mark size={14} />
                <span>{t(key)}</span>
                {key === "castRelationships" && links.length > 0 && <small>{links.length}</small>}
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id="castProfile" className="cast-panel">
          <div className="cast-columns">
            <div className="cast-fields">
              <div className="cast-pair">
                {field("role", "castRole")}
                {field("occupation", "castOccupation")}
              </div>
              <div className="cast-three">
                {field("aliases", "castAliases")}
                {field("age", "castAge")}
                {field("gender", "castGender")}
              </div>
              <TextField
                fullWidth
                className="cast-field"
                value={c.description}
                onChange={(description) =>
                  change(patchCharacter(project, c.id, { description }), prefix + "description")
                }
              >
                <Label>{t("description")}</Label>
                <TextArea rows={4} dir="auto" placeholder={t("characterHint")} />
              </TextField>
              {field("arc", "castArc", 4)}
              <WorldReferences kind="character" id={c.id} key={c.id} />
            </div>
            <div className="cast-fields cast-extras">
              <div className="row spread cast-color">
                <h3>{t("color")}</h3>
                <ColorSwatchPicker
                  size="xs"
                  value={c.color}
                  aria-label={t("color")}
                  onChange={(v) => change(patchCharacter(project, c.id, { color: v.toString("hex") }))}
                >
                  {[...new Set([...palette, c.color.toLowerCase()])].map((color) => (
                    <ColorSwatchPicker.Item color={color} key={color}>
                      <ColorSwatchPicker.Swatch />
                      <ColorSwatchPicker.Indicator />
                    </ColorSwatchPicker.Item>
                  ))}
                </ColorSwatchPicker>
              </div>
              <div className="cast-assets">
                <h3>{t("castMedia")}</h3>
                {picker}
              </div>
              <div className="cast-custom">
                <div className="row spread">
                  <h3>{t("castFields")}</h3>
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => update({ fields: [...fields, { name: "", value: "" }] })}
                  >
                    <Plus />
                    {t("add")}
                  </Button>
                </div>
                {fields.map((f, i) => (
                  <div key={i} className="cast-pair-extra">
                    <Input
                      aria-label={t("name") + " " + (i + 1)}
                      placeholder={t("name")}
                      value={f.name}
                      onChange={(e) => editField(i, "name", e.target.value)}
                    />
                    <Input
                      aria-label={t("castValue") + " " + (i + 1)}
                      placeholder={t("castValue")}
                      value={f.value}
                      onChange={(e) => editField(i, "value", e.target.value)}
                    />
                    <Icon
                      label={t("delete") + " · " + (f.name || i + 1)}
                      run={() => update({ fields: fields.filter((_, j) => j !== i) })}
                    >
                      <X />
                    </Icon>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Tabs.Panel>
        <Tabs.Panel id="castBiography" className="cast-panel">
          <div className="cast-fields">
            <div className="cast-pair">
              {field("personality", "castPersonality", 5)}
              {field("backstory", "castBackstory", 5)}
            </div>
            <div className="cast-pair">
              {field("goals", "castGoals", 5)}
              {field("conflict", "castConflict", 5)}
            </div>
            {field("notes", "castPrivateNotes", 4)}
          </div>
        </Tabs.Panel>
        <Tabs.Panel id="castVoice" className="cast-panel">
          <div className="cast-fields">
            <div className="cast-pair">
              {field("actor", "castActor")}
              {field("pronunciation", "castPronunciation")}
            </div>
            {field("voice", "castVoiceDirection", 5)}
            <div className="cast-assets">
              <h3>
                {t("castAudio")} · {audio.length}
              </h3>
              {picker}
            </div>
          </div>
        </Tabs.Panel>
        <Tabs.Panel id="castRelationships" className="cast-panel">
          <Relations {...{ c, project, select, change, links, assets, network }} />
        </Tabs.Panel>
        <Tabs.Panel id="castAppearances" className="cast-panel">
          <Appearances items={credits.appearances} go={go} cast={project.characters} />
        </Tabs.Panel>
      </Tabs>
      {brief && <ActorBrief character={c} credits={credits} close={() => preview(false)} />}
    </>
  )
}

function Relations({
  network,
  c,
  project,
  change,
  select,
  links,
  assets,
}: Pick<Props, "project" | "select" | "change"> & {
  c: Character
  network: (peer?: string) => void
  links: Relationship[]
  assets: Map<string, Asset>
}) {
  const t = useT()
  const [manage, inspect] = useState<Relationship>()
  const [partner, choose] = useState("")
  const [label, describe] = useState("")
  const others = project.characters.filter((v) => v.id !== c.id)
  const target = others.find((v) => v.id === partner) ?? others[0]
  if (!target) return <p className="cast-empty">{t("castRelationHint")}</p>
  function add() {
    if (!label.trim()) return
    const id = uid()
    change(
      setRelationship(project, id, { id, from: c.id, to: target.id, label: label.trim(), description: "" }),
    )
    describe("")
  }
  return (
    <div className="cast-relations">
      {manage && (
        <RelationshipEditor
          project={project}
          edit={{ kind: "relationship", from: manage.from, to: manage.to, id: manage.id }}
          save={(next) => {
            change(next)
            inspect(undefined)
          }}
          close={() => inspect(undefined)}
        />
      )}
      <div className="cast-add-relation">
        <Picker
          label={t("character")}
          value={target.id}
          change={choose}
          options={Object.fromEntries(others.map((v) => [v.id, v.name]))}
        />
        <TextField fullWidth className="cast-field" value={label} onChange={describe}>
          <Label>{t("castRelation")}</Label>
          <Input
            dir="auto"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.ctrlKey && !e.metaKey) add()
            }}
          />
        </TextField>
        <Button size="sm" isDisabled={!label.trim()} onPress={add}>
          <Plus />
          {t("castAddRelation")}
        </Button>
      </div>
      {links.map((link) => {
        const { id, from, to } = link
        const outgoing = from === c.id
        const peer = others.find((v) => v.id === (outgoing ? to : from))
        if (!peer) return null
        const update = (patch: Partial<Relationship>, key?: string) =>
          change(
            setRelationship(project, id, { ...link, ...patch }),
            key ? "relationship/" + id + "/" + key : undefined,
          )
        const name = <span className="ellipsis">{c.name}</span>
        const other = (
          <Button size="sm" variant="ghost" className="cast-peer" onPress={() => select(peer.id)}>
            <Portrait character={peer} assets={assets} />
            <span className="ellipsis">{peer.name}</span>
            <ArrowUpRight />
          </Button>
        )
        return (
          <section className="cast-relation" key={link.id}>
            <div className="row cast-ends">
              {outgoing ? name : other}
              <ArrowRight size={14} aria-label={t(outgoing ? "outgoing" : "incoming")} />
              {outgoing ? other : name}
              <span className="spacer" />
              <Icon label={t("castReverse")} run={() => update({ from: to, to: from })}>
                <ArrowLeftRight />
              </Icon>
              <Icon label={t("relShow") + " · " + peer.name} run={() => network(peer.id)}>
                <Network />
              </Icon>
              <Icon
                label={t("delete") + " · " + link.label}
                run={() => (link.turns?.length ? inspect(link) : change(setRelationship(project, id)))}
              >
                <Trash2 />
              </Icon>
            </div>
            <div className="cast-relation-text">
              <Name
                label={t("castRelation") + " · " + peer.name}
                value={link.label}
                set={(v) => update({ label: v }, "label")}
              />
              <TextArea
                rows={2}
                dir="auto"
                value={link.description}
                placeholder={t("description")}
                aria-label={t("description") + " · " + peer.name}
                onChange={(e) => update({ description: e.target.value }, "description")}
              />
            </div>
            <Button size="sm" variant="ghost" onPress={() => network(peer.id)}>
              <Network />
              {t("relHistory")} · {link.turns?.length ?? 0}
              <ArrowUpRight />
            </Button>
          </section>
        )
      })}
    </div>
  )
}

function Appearances({ items, go, cast }: { items: Appearance[]; go: Props["go"]; cast: Character[] }) {
  const t = useT(),
    l = useGridLabels()
  const [query, search] = useState("")
  const [page, turn] = useState(0)
  const top = useRef<HTMLDivElement>(null)
  const names = new Map(cast.map((c) => [c.id, c.name]))
  const matches = useMemo(() => findAppearances(items, query), [items, query])
  const { visible, start, end, last, total } = appearancePage(matches, page)
  useLayoutEffect(() => {
    top.current?.scrollIntoView({ block: "start" })
  }, [start])
  if (!items.length) return <p className="cast-empty">{t("castNoAppearances")}</p>
  return (
    <div ref={top} className="cast-appearances">
      <div className="row spread cast-filter">
        <SearchBox
          label={t("castLineFilter")}
          value={query}
          set={(v) => {
            search(v)
            turn(0)
          }}
        />
        {last > 0 && (
          <Pagination size="sm" aria-label={t("castAppearances")}>
            <Pagination.Summary>
              {start + 1}–{end} / {total}
            </Pagination.Summary>
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  isDisabled={!start}
                  aria-label={l("previous")}
                  onPress={() => turn(page - 1)}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  isDisabled={page >= last}
                  aria-label={l("next")}
                  onPress={() => turn(page + 1)}
                >
                  <Pagination.NextIcon />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination>
        )}
      </div>
      {!matches.length && <p className="cast-empty">{t("noResults")}</p>}
      {visible.map(({ scene, index, stories, lines }) => (
        <section key={scene.id} className="cast-visit">
          <div className="cast-scene row">
            <Button size="sm" variant="ghost" onPress={() => go(scene.id)}>
              <span className="ordinal">{sceneLabel(scene, index)}</span>
              <strong className="ellipsis">{scene.title}</strong>
              <ArrowUpRight />
            </Button>
            {stories.length > 0 && (
              <span className="cast-stories row wrap" aria-label={t("castStorylines")}>
                {stories.map((s) => (
                  <span key={s.id}>
                    <i style={{ background: s.color }} />
                    {s.title}
                  </span>
                ))}
              </span>
            )}
            {!lines.length && <small>{t("castPresent")}</small>}
          </div>
          {lines.map(({ block, index: i, spoken }) => (
            <Button
              key={block.id}
              variant="ghost"
              className="cast-line"
              onPress={() => go(scene.id, block.id)}
            >
              <span className="ordinal">{number(i)}</span>
              <span className="cast-speaker ellipsis">
                {names.get(block.speaker) || t("missingSpeaker")}
                {!spoken && <small>{t("listener") + " · " + names.get(block.meta?.listener ?? "")}</small>}
              </span>
              <span>{block.text || t("emptyBlock")}</span>
              <ArrowUpRight />
            </Button>
          ))}
        </section>
      ))}
    </div>
  )
}
