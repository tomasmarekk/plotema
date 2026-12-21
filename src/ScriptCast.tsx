import { lazy, Suspense, useId, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  Button,
  ColorSwatchPicker,
  Input,
  Label,
  ListBox,
  Modal,
  Spinner,
  Tabs,
  TextArea,
  TextField,
  Tooltip,
} from "@heroui/react"
import {
  ArrowUpRight,
  BookOpen,
  ChartSpline,
  Combine,
  CopyPlus,
  Download,
  Files,
  Images,
  Link2,
  Grid3X3,
  ListTree,
  Mic,
  PanelLeft,
  Plus,
  Save,
  Sheet,
  Table2,
  UserRound,
  UserRoundPen,
  UsersRound,
  X,
} from "lucide-react"
import { call, download, prepareScriptEdit, type Failure } from "./api"
import { AssetPicker } from "./Assets"
import { Portrait } from "./CastPortrait"
import { failure, useT, type Key } from "./i18n"
import { ScriptCopyNotice, restoreCopy, type CopyUndo } from "./ScriptCopyNotice"
import { palette, uid, type Character, type CharacterProfile, type Asset, type Project } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import type { SceneRow } from "./SceneLookup"
import ScriptArcs from "./ScriptArcs"
import ScriptRelationships from "./ScriptRelationships"
import { Icon, Popup, renderTab, tabPanel } from "./ui"
import { Pager, RosterList, RosterFiles, useDuplicate, type Roster } from "./ScriptRoster"
import { ActorBrief } from "./ActorBrief"
import { CastBreakdown } from "./CastBreakdown"
import { ScriptCastLinks } from "./ScriptCastLinks"
import type { WorldView } from "./ScriptWorld"
import "./script-cast.css"

const ScriptWorld = lazy(() => import("./ScriptWorld"))

type Receipt = Pick<Project, "id" | "revision" | "updatedAt"> & {
  character: Character
}
type Destination = {
  scene: SceneRow
  first?: string
  lines: number
  listening: number
  listed: boolean
}
type Target = { scene: Pick<SceneRow, "id" | "title">; first?: string; choice?: string; editChoice?: boolean }
type Person = Pick<Character, "id" | "name">
type Appearances = { rows: Destination[]; total: number; lines: number; listening: number; pageSize: number }
type Props = {
  id: string
  revision: number
  initial?: string
  current?: SceneRow
  create?: string
  unsentEdits?: UnsentEdits
  saved: (r: Receipt) => void
  denied?: () => void
  dialogue?: (speaker: Person, listener?: Person) => void
  close: (reload: boolean, target?: Target) => void
}
const tabs = [
  ["castProfile", UserRound],
  ["castBiography", BookOpen],
  ["castRelationships", Link2],
  ["caTitle", ChartSpline],
  ["castVoice", Mic],
  ["assets", Images],
  ["castAppearances", ListTree],
] as const
type Tab = (typeof tabs)[number][0]
const empty = (name: string, n: number): Character => ({
  id: "",
  name,
  description: "",
  color: palette[n % palette.length],
})

function AppearancesList({
  id,
  revision,
  characterId,
  peerId,
  dialogue,
  visit,
  fail,
}: {
  id: string
  revision: number
  characterId: string
  peerId?: string
  dialogue?: () => void
  visit: (row: Destination) => void
  fail: (e: unknown) => void
}) {
  const t = useT()
  const [offset, move] = useState(0)
  const [data, show] = useState<Appearances>()
  useEffect(() => {
    let live = true
    let timer: number | undefined
    show(undefined)
    async function load(attempt: number) {
      try {
        const value = await call<Appearances | { pending: true }>("scriptAppearances", {
          id,
          revision,
          characterId,
          peerId,
          offset,
          background: attempt < 20,
        })
        if (!live) return
        if ("pending" in value) {
          timer = window.setTimeout(() => void load(attempt + 1), Math.min(250, 80 + 40 * attempt))
        } else show(value)
      } catch (error) {
        if (live) fail(error)
      }
    }
    void load(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [id, revision, characterId, peerId, offset, fail])
  if (!data) return <Spinner size="sm" aria-label={t("loading")} />
  if (!data.total) return <p className="sk-empty">{t("pgNoAppearances")}</p>
  return (
    <>
      <div className="row sk-counts">
        {t("scenes")} {data.total} · {t("lines")} {data.lines} · {t("listener")} {data.listening}
        {dialogue && (peerId || data.lines > 0) && (
          <Button size="sm" variant="secondary" onPress={dialogue}>
            <Mic size={14} /> {t(peerId ? "pgConversation" : "pgReadLines")}
          </Button>
        )}
      </div>
      <ListBox
        aria-label={t(peerId ? "relMapShared" : "castAppearances")}
        className="sk-credits"
        onAction={(id) => {
          const row = data.rows.find((r) => r.scene.id === id)
          if (row) visit(row)
        }}
      >
        {data.rows.map(({ scene, lines, listening, listed }) => (
          <ListBox.Item id={scene.id} key={scene.id} textValue={scene.title}>
            <small>{scene.position + 1}</small>
            <div className="sk-name">
              <strong className="ellipsis">{scene.title}</strong>
              <small>
                {[
                  lines ? t("lines") + " " + lines : "",
                  listening ? t("listener") + " " + listening : "",
                  listed ? t("cast") : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </div>
            <ArrowUpRight size={15} />
          </ListBox.Item>
        ))}
      </ListBox>
      <Pager offset={offset} move={move} count={data.total} step={data.pageSize} />
    </>
  )
}

const ScriptCastAction = lazy(() => import("./ScriptCastAction"))
const ScriptLibrary = lazy(() => import("./ScriptLibrary"))
const ActorSides = lazy(() => import("./ActorSides").then((m) => ({ default: m.ActorSides })))
const ScriptPresence = lazy(() => import("./ScriptPresence"))
const ScriptCastTable = lazy(() => import("./ScriptCastTable"))

type Intent =
  | { kind: "table" }
  | { kind: "breakdown" }
  | { kind: "presence" }
  | { kind: "sides" }
  | { kind: "copy" }
  | { kind: "merge" }
  | { kind: "rename" }
  | { kind: "close" }
  | { kind: "choose"; personId?: string }
  | { kind: "visit"; target: Target }
  | { kind: "dialogue"; peer?: Person }

export default function ScriptCast({
  id,
  revision,
  current,
  initial,
  create,
  unsentEdits,
  denied,
  saved,
  dialogue,
  close,
}: Props) {
  const t = useT()
  const panelId = useId()
  const assigning = create !== undefined
  const [book, receive] = useState<Roster>()
  const [world, navigate] = useState<WorldView & { revision: number }>()
  const [brief, preview] = useState(false)
  const [sides, prepareSides] = useState<string>()
  const sidesGuard = useRef<((finish: () => void) => boolean) | null>(null)
  useEffect(() => {
    if (!sides) return
    function closing(e: Event) {
      if (sidesGuard.current?.(() => prepareSides(undefined))) e.preventDefault()
    }
    window.addEventListener("plotema:before-close", closing)
    return () => window.removeEventListener("plotema:before-close", closing)
  }, [sides])
  const [presence, matrix] = useState(false)
  const [breakdown, compare] = useState(false)
  const [table, showTable] = useState(false)
  const [copying, copy] = useState(false)
  const [operation, openAction] = useState<"merge" | "rename">()
  const [transfer, remember] = useState<CopyUndo<Roster> & { operation?: "merge" | "rename" }>()
  const session = useRef<import("./castSheetModel").CastView | undefined>(undefined)
  const [draft, set] = useState<Character>()
  const [assets, link] = useState<Asset[]>([])
  const [tab, open] = useState<Tab>("castProfile")
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [saving, wait] = useState(false)
  const [opening, switching] = useState(false)
  const busy = saving || opening
  const uploads = useRef(new Set<string>())
  const [intent, ask] = useState<Intent>()
  const [listOnly, list] = useState(false)
  const [stored, mark] = useState(false)
  const [detailBackup] = useState<{ current?: object }>({})
  // A related editor may be dirty at the same time as the profile. Give
  // it a separate export slot so cleanup in either editor preserves both.
  const [linkedDraft] = useState<UnsentEdits>({ current: undefined })
  const [base, origin] = useState<Character>()
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(base)
  const stale = (issue as Failure)?.code === "conflict"
  const profile = draft?.profile ?? {}
  const extras = profile.fields ?? []
  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets])
  const valid =
    !!draft?.name.trim() &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(draft.name) &&
    new TextEncoder().encode(draft.name).length <= 1024
  const canSave = book && valid && !stale && !busy && (dirty || !draft?.id)
  const repeated = useDuplicate(book, draft, valid, fail)
  const linked = new Set([...(profile.assetIds ?? []), ...(profile.portrait ? [profile.portrait] : [])])
  const local = assets.filter((a) => uploads.current.has(a.id))
  const available = !!book && book.fileCount + local.length > linked.size
  const voiceCount = (profile.assetIds ?? []).filter((id) => byId.get(id)?.mime.startsWith("audio/")).length
  const patch = (fields: Partial<Character>) => {
    mark(false)
    set((c) => (c ? { ...c, ...fields } : c))
  }
  const update = (fields: Partial<CharacterProfile>) => patch({ profile: { ...profile, ...fields } })

  useEffect(() => {
    let live = true
    void call<Roster>("scriptCharacters", {
      id,
      revision,
      view: assigning ? { kind: "create" } : { kind: "profile", characterId: initial },
    })
      .then((data) => {
        if (!live) return
        const first = data.character ?? empty(create ?? "", data.total)
        uploads.current.clear()
        receive(data)
        link(data.assets)
        set(first)
        origin(first)
        prepareScriptEdit(id, revision)
      })
      .catch((e) => {
        if (live) fail(e)
      })
    return () => {
      live = false
    }
  }, [id, revision, initial, create, assigning, attempt])

  async function perform(next: Intent) {
    ask(undefined)
    if (next.kind === "visit") return close(true, next.target)
    if (next.kind === "dialogue") {
      if (base && !stale) dialogue?.({ id: base.id, name: base.name }, next.peer)
      return
    }
    if (next.kind === "close") return close(stale || (!!book && book.revision !== revision))
    if (!book || stale) return
    if (
      next.kind === "breakdown" ||
      next.kind === "presence" ||
      next.kind === "sides" ||
      next.kind === "table" ||
      next.kind === "copy" ||
      next.kind === "merge" ||
      next.kind === "rename"
    ) {
      uploads.current.clear()
      link(book.assets)
      set(base)
      if (next.kind === "merge" || next.kind === "rename") openAction(next.kind)
      else if (next.kind === "copy") copy(true)
      else if (next.kind === "breakdown") compare(true)
      else if (next.kind === "presence") matrix(true)
      else if (next.kind === "sides") prepareSides(base?.id)
      else showTable(true)
      return
    }
    switching(true)
    try {
      const data = next.personId
        ? await call<Roster>("scriptCharacters", {
            id,
            revision: book.revision,
            view: { kind: "profile", characterId: next.personId },
          })
        : { ...book, character: null, duplicate: false, assets: [] }
      const person = data.character ?? empty("", data.total)
      uploads.current.clear()
      receive(data)
      set(person)
      origin(person)
      link(data.assets)
      fail(undefined)
      mark(false)
      open("castProfile")
      list(false)
    } catch (e) {
      fail(e)
    } finally {
      switching(false)
    }
  }
  function request(next: Intent) {
    if (busy || intent) return
    if (dirty) ask(next)
    else void perform(next)
  }

  useLayoutEffect(() => {
    function guard(e: Event) {
      if (linkedDraft.current || (!dirty && !busy && !detailBackup.current)) return
      e.preventDefault()
      if (!busy && !detailBackup.current && e.type === "plotema:before-close") ask({ kind: "close" })
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [dirty, busy, detailBackup, linkedDraft])

  // Do not include unrelated biographies, file contents or the source script
  // in a draft kept by a writer whose access has just been withdrawn.
  function changes() {
    if (!draft || !book) return
    const fields: Record<string, unknown> = {}
    for (const key of ["name", "description", "color"] as const)
      if (!draft.id || draft[key] !== base?.[key]) fields[key] = draft[key]
    const changed = Object.fromEntries(
      Object.entries(profile).filter(
        ([key, v]) => JSON.stringify(v) !== JSON.stringify(base?.profile?.[key as keyof CharacterProfile]),
      ),
    )
    if (Object.keys(changed).length) fields.profile = changed
    return { id, revision: book.revision, characterId: draft.id || undefined, fields }
  }
  useLayoutEffect(() => {
    const profileChanged = dirty || !!(assigning && draft?.name)
    if (!unsentEdits || (!profileChanged && !world && tab !== "caTitle" && tab !== "castRelationships")) return
    const scene = unsentEdits.current
    unsentEdits.current = () => {
      const linked = linkedDraft.current?.()
      const prior = scene?.()
      if (!profileChanged && !detailBackup.current && !linked) return prior ?? ""
      return JSON.stringify(
        {
          scene: prior ? JSON.parse(prior) : undefined,
          world: linked ? JSON.parse(linked) : undefined,
          character: profileChanged ? changes() : undefined,
          [tab === "castRelationships" ? "relationship" : "arc"]: detailBackup.current,
        },
        null,
        2,
      )
    }
    return () => {
      unsentEdits.current = scene
    }
  })
  async function submit() {
    if (!canSave || !book || !draft || intent) return
    wait(true)
    fail(undefined)
    try {
      const { id: characterId, ...fields } = draft
      const added = local.filter((a) => linked.has(a.id))
      const r = await call<Receipt>("saveScriptCharacter", {
        id,
        revision: book.revision,
        characterId: characterId || undefined,
        fields,
        assets: added,
      })
      const next = {
        ...book,
        revision: r.revision,
        updatedAt: r.updatedAt,
        assets: assets.filter((a) => linked.has(a.id)),
        character: r.character,
        duplicate: r.character.name === book.character?.name ? book.duplicate : undefined,
        fileCount: book.fileCount + added.length,
        offset: characterId ? book.offset : Math.floor(book.total / book.pageSize) * book.pageSize,
        total: book.total + (characterId ? 0 : 1),
      }
      uploads.current.clear()
      origin(r.character)
      receive(next)
      link(next.assets)
      set(r.character)
      mark(true)
      saved(r)
    } catch (e) {
      fail(e)
    } finally {
      wait(false)
    }
  }
  function displayTransfer(next: Roster) {
    const character = next.character ?? empty("", next.total)
    receive(next)
    set(character)
    origin(character)
    link(next.assets)
    list(false)
    open("castProfile")
    fail(undefined)
    mark(true)
    saved({ id, revision: next.revision, updatedAt: next.updatedAt, character })
  }
  function copied(personId: string, project: Project) {
    if (!book) return
    const index = project.characters.findIndex((c) => c.id === personId)
    const character = project.characters[index]
    const links = new Set([...(character.profile?.assetIds ?? []), character.profile?.portrait])
    copy(false)
    remember({ previous: book, requestId: uid() })
    displayTransfer({
      ...book,
      revision: project.revision,
      updatedAt: project.updatedAt,
      character,
      assets: project.assets?.filter((a) => links.has(a.id)) ?? [],
      fileCount: project.assets?.length ?? 0,
      total: project.characters.length,
      offset: Math.floor(index / book.pageSize) * book.pageSize,
      duplicate: undefined,
    })
  }
  async function undoCopy() {
    if (!book || !transfer || busy || dirty || stale) return
    wait(true)
    try {
      displayTransfer(await restoreCopy(transfer, book.revision))
      remember(undefined)
    } catch (error) {
      fail(error)
    } finally {
      wait(false)
    }
  }
  function field(
    key: keyof Omit<CharacterProfile, "assetIds" | "portrait" | "fields">,
    label: Key,
    rows = 0,
  ) {
    return (
      <TextField fullWidth value={profile[key] ?? ""} onChange={(value) => update({ [key]: value })}>
        <Label>{t(label)}</Label>
        {rows ? <TextArea rows={rows} dir="auto" /> : <Input dir="auto" />}
      </TextField>
    )
  }
  function extra(i: number, key: "name" | "value", value: string) {
    update({ fields: extras.map((entry, j) => (i === j ? { ...entry, [key]: value } : entry)) })
  }
  const details = {
    backup: detailBackup,
    stale,
    busy,
    wait,
    fail,
    visit: (scene: SceneRow) => request({ kind: "visit", target: { scene } }),
    saved: ({ revision, updatedAt }: Pick<Receipt, "revision" | "updatedAt">) => {
      if (!book || !base) return
      receive({ ...book, revision, updatedAt })
      mark(true)
      saved({ id, revision, updatedAt, character: base })
    },
  }
  function action(kind: "presence" | "breakdown" | "copy" | "rename" | "merge" | "table", key: Key, Glyph: typeof Sheet) {
    const label = t(key)
    return (
      <Tooltip delay={500}>
        <Button
          size="sm"
          variant={kind === "table" ? "secondary" : "ghost"}
          className={kind === "table" ? "sk-table-open" : "sk-copy"}
          aria-label={label}
          isDisabled={busy || stale}
          onPress={() => request({ kind })}
        >
          <Glyph size={15} />
          <span>{label}</span>
        </Button>
        <Tooltip.Content>{label}</Tooltip.Content>
      </Tooltip>
    )
  }
  const title = t(assigning ? "newCharacter" : "characters")

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!intent || copying || !!operation || brief || !!sides || breakdown || presence || !!world}
      onOpenChange={(value) => {
        if (!value) request({ kind: "close" })
      }}
    >
      <Modal.Container placement="center" size="full">
        <Modal.Dialog className="sk-catalog" aria-label={title} data-pick={assigning} data-list={listOnly}>
          <header className="row sk-top">
            {!assigning && (
              <Icon label={t("castToggle")} className="sk-toggle" disabled={busy} run={() => list(!listOnly)}>
                <PanelLeft />
              </Icon>
            )}
            <UsersRound size={17} />
            <Modal.Heading>{title}</Modal.Heading>
            <small className="ellipsis">{book?.title}</small>
            <span className="spacer" />
            {!assigning && book && action("copy", "ccOpen", CopyPlus)}
            {current && book?.character && action("rename", "cnTitle", UserRoundPen)}
            {current && book?.character && book.total > 1 && action("merge", "cmMerge", Combine)}
            {!assigning && current && draft?.id && action("presence", "cpTitle", Grid3X3)}
            {!assigning && !!book?.total && action("breakdown", "castBreakdown", Table2)}
            {!assigning && draft?.id && action("table", "cwTable", Sheet)}
            <Icon label={t("close")} disabled={busy} run={() => request({ kind: "close" })}>
              <X />
            </Icon>
          </header>
          {transfer && book?.revision === transfer.previous.revision + 1 && (
            <ScriptCopyNotice operation={transfer.operation} disabled={busy || dirty || stale} undo={undoCopy} close={() => remember(undefined)} />
          )}
          {book && draft ? (
            <div className="sk-content" inert={busy}>
              {!assigning && (
                <aside>
                  <Button
                    className="sk-add"
                    size="sm"
                    variant="secondary"
                    isDisabled={stale}
                    onPress={() => request({ kind: "choose" })}
                  >
                    <Plus size={15} />
                    {t("newCharacter")}
                  </Button>
                  <RosterList
                    key={book.total}
                    current={current}
                    fail={fail}
                    book={book}
                    selected={draft.id}
                    choose={(personId) => {
                      if (personId === draft.id) list(false)
                      else if (!stale) request({ kind: "choose", personId })
                    }}
                  />
                </aside>
              )}
              <section
                className="sk-sheet"
                onKeyDownCapture={(e) => {
                  if (
                    (e.ctrlKey || e.metaKey) &&
                    e.key.toLowerCase() === "s" &&
                    !e.nativeEvent.isComposing &&
                    e.currentTarget.contains(e.target as Node)
                  ) {
                    e.stopPropagation()
                    e.preventDefault()
                    if (!e.repeat) void submit()
                  }
                }}
              >
                <div className="row sk-identity">
                  <Portrait character={draft} assets={byId} />
                  <div className="sk-name">
                    <strong className="ellipsis">{draft.name || t("newCharacter")}</strong>
                    <small className="ellipsis">
                      {profile.role || profile.occupation || profile.aliases || t("character")}
                    </small>
                  </div>
                  {draft.id && !assigning && (
                    <Tooltip delay={500}>
                      <Button
                        className="sk-brief"
                        size="sm"
                        variant="secondary"
                        aria-label={t("sdTitle")}
                        isDisabled={busy || stale}
                        onPress={() => request({ kind: "sides" })}
                      >
                        <Files size={15} />
                        <span>{t("sdTitle")}</span>
                      </Button>
                      <Tooltip.Content>{t("sdTitle")}</Tooltip.Content>
                    </Tooltip>
                  )}
                  {draft.id && !assigning && (
                    <Tooltip delay={500}>
                      <Button
                        className="sk-brief"
                        size="sm"
                        variant="secondary"
                        aria-label={t("castBrief")}
                        isDisabled={busy || stale || !valid}
                        onPress={() => preview(true)}
                      >
                        <Download size={15} />
                        <span>{t("castBrief")}</span>
                      </Button>
                      <Tooltip.Content>{t("castBrief")}</Tooltip.Content>
                    </Tooltip>
                  )}
                  <small>
                    {t("revision")} {book.revision}
                  </small>
                </div>
                <Tabs
                  key={draft.id}
                  className="sk-tabs"
                  selectedKey={tab}
                  onSelectionChange={(key) => open(key as Tab)}
                >
                  <Tabs.ListContainer>
                    <Tabs.List aria-label={t("character")}>
                      {tabs
                        .filter(([key]) => key !== "castAppearances" || !!draft.id)
                        .filter(
                          ([key]) =>
                            !["caTitle", "castRelationships"].includes(key) ||
                            (!!current && !!draft.id && !assigning),
                        )
                        .map(([key, Symbol]) => (
                          <Tabs.Tab key={key} id={key} render={renderTab(panelId, key)}>
                            <Symbol size={14} aria-hidden />
                            {t(key)}
                            <Tabs.Indicator />
                          </Tabs.Tab>
                        ))}
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>
                <div className="sk-details" key={tab + "-" + draft.id} {...tabPanel(panelId, tab)}>
                  {tab === "castProfile" && (
                    <>
                      <div className="sk-grid">
                        <TextField
                          fullWidth
                          isRequired
                          isInvalid={!!draft.name && !valid}
                          autoFocus={!draft.id}
                          value={draft.name}
                          onChange={(name) => patch({ name })}
                        >
                          <Label>{t("name")}</Label>
                          <Input dir="auto" />
                        </TextField>
                        {field("aliases", "castAliases")}
                        {field("role", "castRole")}
                        {field("occupation", "castOccupation")}
                        {field("age", "castAge")}
                        {field("gender", "castGender")}
                      </div>
                      {!!repeated && <small role="status">{t("pgSameName")}</small>}
                      <TextField
                        fullWidth
                        value={draft.description}
                        onChange={(description) => patch({ description })}
                      >
                        <Label>{t("description")}</Label>
                        <TextArea rows={3} dir="auto" placeholder={t("characterHint")} />
                      </TextField>
                      {field("arc", "castArc", 4)}
                      {!assigning && !!draft.id && !stale && (
                        <ScriptCastLinks
                          key={JSON.stringify([book.revision, draft.id])}
                          id={id}
                          revision={book.revision}
                          characterId={draft.id}
                          open={(view) => navigate({ ...view, revision: book.revision })}
                        />
                      )}
                      <div className="row sk-color">
                        <strong>{t("color")}</strong>
                        <ColorSwatchPicker
                          size="xs"
                          aria-label={t("color")}
                          value={draft.color}
                          onChange={(v) => patch({ color: v.toString("hex") })}
                        >
                          {[...new Set([...palette, draft.color.toLowerCase()])].map((color) => (
                            <ColorSwatchPicker.Item key={color} color={color}>
                              <ColorSwatchPicker.Swatch />
                              <ColorSwatchPicker.Indicator />
                            </ColorSwatchPicker.Item>
                          ))}
                        </ColorSwatchPicker>
                      </div>
                      <div className="row sk-custom">
                        <strong>{t("castFields")}</strong>
                        <span className="spacer" />
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => update({ fields: [...extras, { name: "", value: "" }] })}
                        >
                          <Plus size={14} />
                          {t("add")}
                        </Button>
                      </div>
                      {extras.map((f, i) => (
                        <div key={i} className="sk-extra">
                          <Input
                            aria-label={t("name") + " " + (i + 1)}
                            placeholder={t("name")}
                            value={f.name}
                            onChange={(e) => extra(i, "name", e.target.value)}
                          />
                          <Input
                            aria-label={t("castValue") + " " + (i + 1)}
                            placeholder={t("castValue")}
                            value={f.value}
                            onChange={(e) => extra(i, "value", e.target.value)}
                          />
                          <Icon
                            label={t("delete") + " · " + (f.name || i + 1)}
                            run={() => update({ fields: extras.filter((_, j) => j !== i) })}
                          >
                            <X />
                          </Icon>
                        </div>
                      ))}
                    </>
                  )}
                  {tab === "castBiography" && (
                    <>
                      <div className="sk-grid">
                        {field("goals", "castGoals", 4)}
                        {field("conflict", "castConflict", 4)}
                        {field("personality", "castPersonality", 4)}
                        {field("backstory", "castBackstory", 4)}
                      </div>
                      {field("notes", "castPrivateNotes", 4)}
                    </>
                  )}
                  {tab === "castVoice" && (
                    <>
                      <div className="sk-grid">
                        {field("actor", "castActor")}
                        {field("pronunciation", "castPronunciation")}
                      </div>
                      {field("voice", "castVoiceDirection", 5)}
                    </>
                  )}
                  {(tab === "assets" || tab === "castVoice") && (
                    <>
                      <strong>
                        {tab === "assets" ? t("castMedia") : t("castAudio") + " · " + voiceCount}
                      </strong>
                      <AssetPicker
                        project={{
                          id,
                          revision: book.revision,
                          updatedAt: book.updatedAt,
                          title: book.title,
                          characters: [draft],
                          scenes: [],
                          assets,
                          paged: true,
                        }}
                        uploaded={(ids) => ids.forEach((id) => uploads.current.add(id))}
                        library={
                          available
                            ? (select) => (
                                <RosterFiles
                                  book={book}
                                  select={select}
                                  local={local}
                                  exclude={[...linked]}
                                  fail={fail}
                                />
                              )
                            : undefined
                        }
                        change={(p) => link(p.assets ?? [])}
                        ids={profile.assetIds ?? []}
                        portrait={profile.portrait ?? ""}
                        apply={(next, assetIds, portrait) => {
                          link(next.assets ?? [])
                          update({ assetIds, portrait })
                        }}
                      />
                    </>
                  )}
                  {tab === "castRelationships" && current && base && (!issue || stale) && (
                    <ScriptRelationships
                      book={book}
                      character={base}
                      current={current}
                      {...details}
                      shared={(peer) => (
                        <AppearancesList
                          key={peer.id}
                          id={id}
                          revision={book.revision}
                          characterId={base.id}
                          peerId={peer.id}
                          dialogue={
                            dialogue && !stale
                              ? () => request({ kind: "dialogue", peer: { id: peer.id, name: peer.name } })
                              : undefined
                          }
                          visit={(target) => request({ kind: "visit", target })}
                          fail={fail}
                        />
                      )}
                    />
                  )}
                  {tab === "caTitle" && current && base && (!issue || stale) && (
                    <ScriptArcs
                      id={id}
                      revision={book.revision}
                      character={base}
                      current={current}
                      {...details}
                    />
                  )}
                  {tab === "castAppearances" && !issue && (
                    <AppearancesList
                      id={id}
                      revision={book.revision}
                      characterId={draft.id}
                      dialogue={dialogue ? () => request({ kind: "dialogue" }) : undefined}
                      visit={(target) => request({ kind: "visit", target })}
                      fail={fail}
                    />
                  )}
                </div>
                {assigning && <small className="sk-notice">{t("pgPersonNote")}</small>}
                {!!issue && (
                  <div className="row sk-alert">
                    <span role="alert">
                      {stale ? t(dirty ? "pgPersonLost" : "pgChanged") : failure(t, issue)}
                    </span>
                    {dirty && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() =>
                          void download(
                            draft.name || t("character"),
                            "txt",
                            JSON.stringify(changes(), null, 2),
                          ).catch(fail)
                        }
                      >
                        <Download size={14} />
                        {t("export")}
                      </Button>
                    )}
                    {!stale && !dirty && (
                      <Button variant="secondary" size="sm" onPress={() => fail(undefined)}>
                        {t("retry")}
                      </Button>
                    )}
                  </div>
                )}
                <div className="row sk-footer">
                  <small role="status">
                    {opening
                      ? t("loading")
                      : saving
                        ? t("saving")
                        : dirty
                          ? t("unsaved")
                          : stored
                            ? t("saved")
                            : ""}
                  </small>
                  <span className="spacer" />
                  <Button size="sm" variant="ghost" onPress={() => request({ kind: "close" })}>
                    {t(stale ? "latest" : dirty || assigning ? "cancel" : "close")}
                  </Button>
                  <Button size="sm" isDisabled={!canSave} onPress={() => void submit()}>
                    {busy ? <Spinner size="sm" /> : <Save size={14} />}
                    {t(assigning ? "pgNewSpeaker" : "save")}
                  </Button>
                </div>
              </section>
            </div>
          ) : (
            <div className="sk-wait">
              {issue ? (
                <>
                  <p role="alert">{stale ? t("pgChanged") : failure(t, issue)}</p>
                  <Button
                    variant="secondary"
                    onPress={() => {
                      if (stale) close(true)
                      else {
                        fail(undefined)
                        retry(attempt + 1)
                      }
                    }}
                  >
                    {t(stale ? "latest" : "retry")}
                  </Button>
                </>
              ) : (
                <Spinner aria-label={t("loading")} />
              )}
            </div>
          )}
          {operation && book?.character && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ScriptCastAction
                operation={operation}
                book={book}
                close={(reload) => {
                  openAction(undefined)
                  if (reload) close(true)
                }}
                done={(next) => {
                  openAction(undefined)
                  remember({ previous: book, requestId: uid(), operation })
                  displayTransfer(next)
                }}
              />
            </Suspense>
          )}
          {world && book && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ScriptWorld
                {...world}
                fromCast
                id={id}
                title={book.title}
                sceneId={current?.id ?? ""}
                unsentEdits={linkedDraft}
                saved={details.saved}
                denied={denied ?? (() => fail({ code: "forbidden" }))}
                close={(reload, scene, first, choice, editChoice) => {
                  navigate(undefined)
                  if (reload && book.revision === world.revision) {
                    fail({ code: "conflict" })
                  } else if (scene) {
                    request({ kind: "visit", target: { scene: { id: scene, title: scene }, first, choice, editChoice } })
                  }
                }}
              />
            </Suspense>
          )}
          {copying && book && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ScriptLibrary kind="cast" project={book} done={copied} close={() => copy(false)} />
            </Suspense>
          )}
          {sides && book && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ActorSides
                character={sides}
                guard={sidesGuard}
                script={{ id, revision: book.revision }}
                close={(reload) => {
                  prepareSides(undefined)
                  if (reload) close(true)
                }}
              />
            </Suspense>
          )}
          {brief && draft?.id && book && (
            <ActorBrief
              character={draft}
              script={{ id, revision: book.revision }}
              close={() => preview(false)}
            />
          )}
          {breakdown && book && (
            <Modal.Backdrop
              isOpen
              isDismissable={false}
              onOpenChange={(v) => {
                if (!v) compare(false)
              }}
            >
              <Modal.Container size="full" placement="center">
                <Modal.Dialog className="sk-table" aria-label={t("castBreakdown")}>
                  <CastBreakdown
                    key={book.revision}
                    book={book}
                    close={() => compare(false)}
                    open={(personId) => {
                      compare(false)
                      request({ kind: "choose", personId })
                    }}
                  />
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          )}
          {presence && book && base && current && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ScriptPresence
                book={book}
                sides={(personId) => {
                  matrix(false)
                  prepareSides(personId)
                }}
                selected={base.id}
                current={current}
                saved={(receipt, character) => {
                  remember(undefined)
                  receive({ ...book, ...receipt, character })
                  set(character)
                  origin(character)
                  mark(true)
                  saved({ ...receipt, character })
                }}
                visit={(target) => close(true, target)}
                close={(reload, personId) => {
                  matrix(false)
                  if (reload) close(true)
                  else if (personId) request({ kind: "choose", personId })
                }}
              />
            </Suspense>
          )}
          {table && book && base && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ScriptCastTable
                book={book}
                selected={base.id}
                session={session}
                unsentEdits={unsentEdits}
                saved={(receipt, character) => {
                  receive({ ...book, ...receipt, character })
                  set(character)
                  origin(character)
                  mark(true)
                  saved({ ...receipt, character })
                }}
                close={(reload, personId) => {
                  showTable(false)
                  if (reload) close(true)
                  else if (personId) request({ kind: "choose", personId })
                }}
              />
            </Suspense>
          )}
          {intent && (
            <Popup
              title={t("unsaved")}
              close={() => ask(undefined)}
              danger
              button={t("recDrop")}
              submit={() => perform(intent)}
            >
              <strong>{draft?.name || t("newCharacter")}</strong>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
