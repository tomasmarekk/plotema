import { useEffect, useLayoutEffect, useMemo, useState } from "react"
import {
  Button,
  ColorSwatchPicker,
  Input,
  Label,
  ListBox,
  Modal,
  SearchField,
  Spinner,
  Tabs,
  TextArea,
  TextField,
} from "@heroui/react"
import {
  ArrowUpRight,
  BookOpen,
  ChartSpline,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Images,
  Link2,
  ListTree,
  Mic,
  PanelLeft,
  Plus,
  Save,
  UserRound,
  UsersRound,
  X,
} from "lucide-react"
import { call, download, prepareScriptEdit, type Failure } from "./api"
import { AssetPicker } from "./Assets"
import { Portrait } from "./CastPortrait"
import { failure, useT, type Key } from "./i18n"
import { palette, type Character, type CharacterProfile, type Asset, type Project } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import type { SceneRow } from "./SceneLookup"
import ScriptArcs from "./ScriptArcs"
import ScriptRelationships from "./ScriptRelationships"
import { Icon, Popup } from "./ui"
import "./script-cast.css"

type Roster = Pick<Project, "id" | "title" | "revision" | "updatedAt" | "characters"> & { assets: Asset[] }
type Receipt = Pick<Project, "id" | "revision" | "updatedAt"> & { character: Character }
type Destination = { scene: SceneRow; first?: string; lines: number; listening: number; listed: boolean }
type Target = Pick<Destination, "scene" | "first">
type Appearances = { rows: Destination[]; total: number; lines: number; listening: number; pageSize: number }
type Props = {
  id: string
  revision: number
  initial?: string
  current?: SceneRow
  create?: string
  unsentEdits?: UnsentEdits
  saved: (r: Receipt) => void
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
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim()
const empty = (name: string, n: number): Character => ({
  id: "",
  name,
  description: "",
  color: palette[n % palette.length],
})

function Pager({
  roster,
  offset,
  step,
  count,
  move,
}: {
  roster?: boolean
  offset: number
  step: number
  count: number
  move: (offset: number) => void
}) {
  const t = useT()
  if (!count) return null
  return (
    <div className="row sk-page">
      <small>
        {offset + 1}–{Math.min(count, offset + step)} / {count}
      </small>
      {count > step && (
        <>
          <span className="spacer" />
          <Icon
            label={t(roster ? "findPrevPage" : "readerPrevPage")}
            disabled={!offset}
            run={() => move(offset - step)}
          >
            <ChevronLeft />
          </Icon>
          <Icon
            label={t(roster ? "findNextPage" : "readerNextPage")}
            disabled={offset + step >= count}
            run={() => move(offset + step)}
          >
            <ChevronRight />
          </Icon>
        </>
      )}
    </div>
  )
}

function AppearancesList({
  id,
  revision,
  characterId,
  peerId,
  visit,
  fail,
}: {
  id: string
  revision: number
  characterId: string
  peerId?: string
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

function RosterList({
  book,
  selected,
  choose,
}: {
  book: Roster
  selected: string
  choose: (person: Character) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [start, move] = useState(
    () =>
      Math.floor(
        Math.max(
          0,
          book.characters.findIndex((c) => c.id === selected),
        ) / 40,
      ) * 40,
  )
  const matches = useMemo(() => {
    const terms = fold(query).split(/\s+/).filter(Boolean)
    if (!terms.length) return book.characters
    return book.characters.filter((c) => {
      const p = c.profile
      const text = fold([c.name, p?.aliases, p?.role, p?.actor, p?.occupation, c.id].join(" "))
      return terms.every((s) => text.includes(s))
    })
  }, [query, book.characters])
  const offset = Math.min(start, Math.max(0, Math.ceil(matches.length / 40) - 1) * 40)
  const rows = matches.slice(offset, offset + 40)
  return (
    <>
      <SearchField
        autoFocus
        aria-label={t("castSearch")}
        value={query}
        onChange={(q) => {
          search(q)
          move(0)
        }}
      >
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder={t("castSearch")} />
          <SearchField.ClearButton aria-label={t("clear")} />
        </SearchField.Group>
      </SearchField>
      {rows.length ? (
        <ListBox
          key={offset}
          className="sk-list"
          aria-label={t("characters")}
          onAction={(key) => {
            const row = rows.find((r) => r.id === key)
            if (row) choose(row)
          }}
        >
          {rows.map((c) => (
            <ListBox.Item
              key={c.id}
              id={c.id}
              textValue={c.name}
              aria-current={c.id === selected || undefined}
              data-current={c.id === selected}
            >
              <i aria-hidden style={{ backgroundColor: c.color }} />
              <div className="sk-name">
                <strong className="ellipsis">{c.name}</strong>
                <small className="ellipsis">
                  {c.profile?.role ||
                    c.profile?.occupation ||
                    c.profile?.aliases ||
                    c.profile?.actor ||
                    t("character")}
                </small>
              </div>
              {c.id === selected && <Check size={14} />}
            </ListBox.Item>
          ))}
        </ListBox>
      ) : (
        <p className="sk-empty">{t("noResults")}</p>
      )}
      <Pager roster offset={offset} count={matches.length} step={40} move={move} />
    </>
  )
}

type Intent = { kind: "close" } | { kind: "choose"; person: Character } | { kind: "visit"; target: Target }

export default function ScriptCast({
  id,
  revision,
  current,
  initial,
  create,
  unsentEdits,
  saved,
  close,
}: Props) {
  const t = useT()
  const assigning = create !== undefined
  const [book, receive] = useState<Roster>()
  const [draft, set] = useState<Character>()
  const [assets, link] = useState<Asset[]>([])
  const [tab, open] = useState<Tab>("castProfile")
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [busy, wait] = useState(false)
  const [intent, ask] = useState<Intent>()
  const [listOnly, list] = useState(false)
  const [stored, mark] = useState(false)
  const [detailBackup] = useState<{ current?: object }>({})
  const [defaultNew, origin] = useState<Character>()
  const base = draft?.id ? book?.characters.find((c) => c.id === draft.id) : defaultNew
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
  const repeated =
    draft &&
    draft.name.trim() &&
    book?.characters.some((c) => c.id !== draft.id && fold(c.name) === fold(draft.name))
  const patch = (fields: Partial<Character>) => {
    mark(false)
    set((c) => (c ? { ...c, ...fields } : c))
  }
  const update = (fields: Partial<CharacterProfile>) => patch({ profile: { ...profile, ...fields } })

  useEffect(() => {
    let live = true
    void call<Roster>("scriptCharacters", { id, revision })
      .then((data) => {
        if (!live) return
        const first = assigning
          ? empty(create, data.characters.length)
          : (data.characters.find((c) => c.id === initial) ?? data.characters[0] ?? empty("", 0))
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

  function perform(next: Intent) {
    ask(undefined)
    if (next.kind === "visit") return close(true, next.target)
    if (next.kind === "close") return close(stale || (!!book && book.revision !== revision))
    if (!book) return
    set(next.person)
    origin(next.person)
    link(book.assets)
    if (!stale) fail(undefined)
    mark(false)
    open("castProfile")
    list(false)
  }
  function request(next: Intent) {
    if (busy || intent) return
    if (dirty) ask(next)
    else perform(next)
  }

  useLayoutEffect(() => {
    function guard(e: Event) {
      if (!dirty && !busy && !detailBackup.current) return
      e.preventDefault()
      if (!busy && !detailBackup.current && e.type === "plotema:before-close") ask({ kind: "close" })
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [dirty, busy, detailBackup])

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
    if (!unsentEdits || (!profileChanged && tab !== "caTitle" && tab !== "castRelationships")) return
    const scene = unsentEdits.current
    unsentEdits.current = () => {
      if (!profileChanged && !detailBackup.current) return scene?.() ?? ""
      return JSON.stringify(
        {
          ...(scene ? { scene: JSON.parse(scene()) } : {}),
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
      const linked = new Set([profile.portrait, ...(profile.assetIds ?? [])])
      const added = assets.slice(book.assets.length).filter((a) => linked.has(a.id))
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
        assets: book.assets.concat(added),
        characters: characterId
          ? book.characters.map((c) => (c.id === characterId ? r.character : c))
          : book.characters.concat(r.character),
      }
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
  const title = t(assigning ? "newCharacter" : "characters")

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!intent}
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
            <Icon label={t("close")} disabled={busy} run={() => request({ kind: "close" })}>
              <X />
            </Icon>
          </header>
          {book && draft ? (
            <div className="sk-content" inert={busy}>
              {!assigning && (
                <aside>
                  <Button
                    className="sk-add"
                    size="sm"
                    variant="secondary"
                    isDisabled={stale}
                    onPress={() => request({ kind: "choose", person: empty("", book.characters.length) })}
                  >
                    <Plus size={15} />
                    {t("newCharacter")}
                  </Button>
                  <RosterList
                    key={book.characters.length}
                    book={book}
                    selected={draft.id}
                    choose={(person) => {
                      if (person.id === draft.id) list(false)
                      else request({ kind: "choose", person })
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
                          <Tabs.Tab key={key} id={key}>
                            <Symbol size={14} aria-hidden />
                            {t(key)}
                            <Tabs.Indicator />
                          </Tabs.Tab>
                        ))}
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>
                <div className="sk-details" key={tab + "-" + draft.id}>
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
                      {field("arc", "castArc", 3)}
                      <div className="sk-grid">
                        {field("goals", "castGoals", 4)}
                        {field("conflict", "castConflict", 4)}
                        {field("personality", "castPersonality", 4)}
                        {field("backstory", "castBackstory", 4)}
                      </div>
                      {field("notes", "notes", 3)}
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
                  {tab === "assets" && (
                    <>
                      <strong>{t("castMedia")}</strong>
                      <AssetPicker
                        project={{ ...book, scenes: [], assets, paged: true }}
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
                      shared={(peerId) => (
                        <AppearancesList
                          key={peerId}
                          id={id}
                          revision={book.revision}
                          characterId={base.id}
                          peerId={peerId}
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
                    {busy ? t("saving") : dirty ? t("unsaved") : stored ? t("saved") : ""}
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
