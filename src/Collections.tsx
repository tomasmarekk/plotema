import { useState, useEffect, useMemo, useRef } from "react"
import { Button, ComboBox, Input, Label, ListBox, Modal, Spinner, Tabs } from "@heroui/react"
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  LibraryBig,
  ListFilter,
  MapPin,
  Plus,
  Save,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { sceneLabel, uid, type Project, type Scene } from "./model"
import { Field, Icon, Menu, Picker, Popup, SelectionMark, StatusIcon } from "./ui"
import {
  emptyCriteria,
  previewText,
  missingFields,
  updateCriteria,
  type Criteria,
  type Reading,
  type Recipe,
  type SavedCollection,
  type Summary,
  type Seed,
} from "./collectionModel"
import "./collection.css"

type Item = { id: string; name: string }
function Lookup({
  label,
  items,
  value,
  all,
  choose,
}: {
  label: string
  items: Item[]
  value: string
  all: string
  choose: (id: string) => void
}) {
  const t = useT()
  const options = useMemo(() => {
    const choices = [{ id: "+", name: all }, ...items]
    if (value && !items.some((o) => o.id === value))
      choices.push({ id: value, name: t("locMissing") + " · " + value })
    return choices
  }, [items, all, value, t])
  return (
    <ComboBox
      key={value}
      fullWidth
      defaultItems={options}
      value={value || "+"}
      onChange={(v) => {
        if (v !== null) choose(v === "+" ? "" : String(v))
      }}
    >
      <Label>{label}</Label>
      <ComboBox.InputGroup>
        <Input />
        <ComboBox.Trigger>
          <ChevronDown size={14} />
        </ComboBox.Trigger>
      </ComboBox.InputGroup>
      <ComboBox.Popover>
        <ListBox<Item>>
          {(item) => (
            <ListBox.Item id={item.id} textValue={item.name}>
              {item.name}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  )
}
function SearchBox({ value, label, change }: { value: string; label: string; change: (v: string) => void }) {
  const t = useT()
  return (
    <div className="cl-find">
      <label>
        <Search />
        <Input
          value={value}
          maxLength={256}
          aria-label={label}
          placeholder={label}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {value && (
        <Icon label={t("clear")} run={() => change("")}>
          <X />
        </Icon>
      )}
    </div>
  )
}
function Rules({
  project,
  criteria: f,
  change,
}: {
  project: Project
  criteria: Criteria
  change: (next: Criteria) => void
}) {
  const t = useT()
  const patch = (changes: Partial<Criteria>) => change(updateCriteria(f, changes))
  const stories = useMemo(
    () => (project.storylines ?? []).map((s) => ({ id: s.id, name: s.title })),
    [project.storylines],
  )
  const cast = useMemo(
    () => project.characters.filter((c) => c.id !== f.character),
    [project.characters, f.character],
  )
  return (
    <>
      <SearchBox value={f.query} label={t("clFind")} change={(query) => patch({ query })} />
      <Lookup
        label={t("arcOne")}
        value={f.storyline}
        items={stories}
        all={t("ctAllStories")}
        choose={(storyline) => patch({ storyline })}
      />
      <Lookup
        label={t("character")}
        value={f.character}
        items={project.characters}
        all={t("knAll")}
        choose={(character) => patch({ character })}
      />
      {f.character && (
        <>
          <Lookup
            label={t("clPartner")}
            value={f.partner}
            items={cast}
            all={t("none")}
            choose={(partner) => patch({ partner })}
          />
          <Picker
            label={t("clRole")}
            value={f.role}
            options={{
              present: t("clAny"),
              speaks: t("cpSpoken"),
              listens: t("cpHeard"),
              silent: t("cpSilent"),
              ...(f.partner ? { exchange: t("clDirect") } : {}),
            }}
            change={(r) => patch({ role: r as Criteria["role"] })}
          />
          {f.role === "exchange" && <p>{t("clBoth")}</p>}
        </>
      )}
      <Lookup
        label={t("location")}
        value={f.location}
        items={project.locations ?? []}
        all={t("clPlaces")}
        choose={(location) => patch({ location })}
      />
      <Picker
        label={t("status")}
        value={f.status ?? "any"}
        options={{ any: t("bdAllStates"), draft: t("draft"), review: t("review"), final: t("final") }}
        change={(status) => patch({ status: status === "any" ? null : (status as Scene["status"]) })}
      />
      <SelectionMark
        caption
        label={t("cbOmitted")}
        checked={f.omitted}
        set={(omitted) => patch({ omitted })}
      />
      <p>{t("clRules")}</p>
    </>
  )
}

type Edit = "new" | "update" | "delete"
function SaveForm({
  projectId,
  edit,
  saved,
  settings,
  items,
  done,
  close,
}: {
  projectId: string
  edit: Edit
  saved?: SavedCollection
  settings: Recipe
  items: Summary[]
  done: (next?: SavedCollection) => void
  close: () => void
}) {
  const t = useT()
  const previous = edit === "new" ? undefined : saved
  const [name, rename] = useState(previous?.name ?? "")
  const [shared, share] = useState(previous?.shared ?? false)
  const invalid =
    !name.trim() ||
    [...name.trim()].length > 64 ||
    items.some(
      (s) => s.canEdit && s.viewId !== previous?.viewId && s.name.toLowerCase() === name.trim().toLowerCase(),
    )
  const remove = edit === "delete"
  async function submit() {
    const identity = { id: projectId, viewId: previous?.viewId ?? uid(), version: previous?.version ?? 0 }
    try {
      if (remove) {
        await call("collectionDelete", identity)
        done()
      } else
        done(
          await call<SavedCollection>("collectionSave", { ...identity, name: name.trim(), settings, shared }),
        )
    } catch (e) {
      if ((e as Failure)?.code === "conflict") throw { code: "dvVersion" }
      throw e
    }
  }
  return (
    <Popup
      title={t(remove ? "clDelete" : edit === "new" ? "clSave" : "accessSave")}
      close={close}
      submit={submit}
      disabled={!remove && invalid}
      danger={remove}
      button={t(remove ? "delete" : "save")}
    >
      {remove ? (
        <>
          <strong>{previous?.name}</strong>
          <p>{t("dvDeleteHint")}</p>
        </>
      ) : (
        <>
          <Field label={t("name")} focus required value={name} change={rename} />
          <small className={invalid && name ? "danger" : ""}>{t("dvViewName")}</small>
          <SelectionMark caption label={t("dvShared")} checked={shared} set={share} />
          <small>{t("dvIdentity")}</small>
          <p>{settings.mode === "filter" ? t("clRules") : t("clManual")}</p>
        </>
      )}
    </Popup>
  )
}
const size = 30
type Props = {
  project: Project
  index: number
  seed?: Seed
  reading?: Reading
  close: () => void
  start: (session: Reading, target: string) => void
}
type Row = {
  scene: Scene
  index: number
  count: number
  place: string
  stories: { id: string; name: string; color: string }[]
}

function sceneRows(project: Project): Row[] {
  const tracks = new Map(
    (project.storylines ?? []).map((s) => [s.id, { id: s.id, name: s.title, color: s.color }]),
  )
  const beats = new Map<string, Set<string>>()
  for (const story of project.storylines ?? []) {
    for (const beat of story.beats) {
      if (!beat.sceneId) continue
      const linked = beats.get(beat.sceneId) ?? new Set<string>()
      linked.add(story.id)
      beats.set(beat.sceneId, linked)
    }
  }
  const places = new Map(project.locations?.map((l) => [l.id, l.name]))
  return project.scenes.map((scene, index) => {
    const ids = new Set([...(scene.storylineIds ?? []), ...(beats.get(scene.id) ?? [])])
    const stories = Array.from(ids).flatMap((id) => tracks.get(id) ?? [])
    return {
      scene,
      index,
      count: scene.blocks.filter((b) => b.kind === "dialogue" && b.text.trim()).length,
      place: places.get(scene.locationId ?? "") ?? scene.heading,
      stories,
    }
  })
}
function RowItem({
  sample,
  row,
  selected,
  manual,
  toggle,
  open,
}: {
  row: Row
  sample: ReturnType<typeof previewText>
  selected: boolean
  manual: boolean
  toggle: () => void
  open: () => void
}) {
  const t = useT()
  const { scene, index, place, stories, count } = row
  const title = sceneLabel(scene, index) + " · " + scene.title
  return (
    <div className="cl-row" data-id={scene.id} data-selected={(manual && selected) || undefined}>
      {manual && <SelectionMark label={title} checked={selected} set={toggle} />}
      <Button
        variant="ghost"
        className="cl-name"
        aria-label={(manual ? t("sdSelect") : t("cbOpen")) + " · " + title}
        onPress={manual ? toggle : open}
      >
        <span className="cl-no">{sceneLabel(scene, index)}</span>
        <span className="cl-content">
          <span className="cl-line">
            <strong className="ellipsis" dir="auto">
              {scene.title}
            </strong>
            {scene.omitted && <small>{t("spOmitted")}</small>}
            <StatusIcon status={scene.status} />
          </span>
          <span className="cl-tags">
            {stories.slice(0, 2).map((s) => (
              <span key={s.id} title={s.name}>
                <i style={{ background: s.color }} />
                {s.name}
              </span>
            ))}
            {stories.length > 2 && <span>+{stories.length - 2}</span>}
            {place && (
              <span title={place}>
                <MapPin />
                {place}
              </span>
            )}
          </span>
          {sample.text && (
            <span className="cl-synopsis" dir="auto">
              {sample.speaker && <b>{sample.speaker} · </b>}
              {sample.text}
            </span>
          )}
        </span>
        <small>
          {count} {t("lines")}
        </small>
      </Button>
      <Icon label={t("clOpen") + " · " + title} disabled={!selected} run={open}>
        <ArrowRight />
      </Icon>
    </div>
  )
}

export default function Collections({ project, index, seed, reading, start, close }: Props) {
  const t = useT()
  const { id, revision } = project
  const [saved, remember] = useState(reading?.saved)
  const [filter, criteria] = useState<Criteria>(() =>
    reading?.settings.mode === "filter" ? reading.settings : emptyCriteria(seed),
  )
  const [list, pick] = useState<Set<string> | undefined>(() =>
    reading?.settings.mode === "list" ? new Set(reading.settings.ids) : undefined,
  )
  const [items, setItems] = useState<Summary[]>()
  const [error, warn] = useState<unknown>()
  const [busy, working] = useState(false)
  const [edit, show] = useState<Edit>()
  const [query, search] = useState("")
  const [only, limit] = useState(false)
  const [page, move] = useState(0)
  const [preview, setPreview] = useState<{
    rule: Criteria
    revision: number
    ids: Set<string>
    error?: unknown
  }>()
  const rows = useMemo(() => sceneRows(project), [project])
  const people = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project.characters])
  const manualDraft = useRef<Set<string> | undefined>(undefined)
  const existing = useMemo(() => new Set(rows.map((r) => r.scene.id)), [rows])
  const manual = !!list
  useEffect(() => {
    let live = true
    call<Summary[]>("collectionList", { id })
      .then((r) => {
        if (live) setItems(r)
      })
      .catch((e) => {
        if (live) warn(e)
      })
    return () => {
      live = false
    }
  }, [id])
  useEffect(() => {
    if (manual) return
    let live = true
    const handle = setTimeout(() => {
      call<{ ids: string[]; revision: number }>("collectionPreview", { id, revision, settings: filter })
        .then((r) => {
          if (live) setPreview({ rule: filter, revision: r.revision, ids: new Set(r.ids) })
        })
        .catch((e) => {
          if (live) setPreview({ rule: filter, revision, ids: new Set(), error: e })
        })
    }, 130)
    return () => {
      live = false
      clearTimeout(handle)
    }
  }, [id, revision, manual, filter])
  const response = preview?.rule === filter && preview.revision === revision ? preview : undefined
  const pending = busy || (!manual && !response)
  const failureReason = error ?? (!manual ? response?.error : undefined)
  const missing = !manual && missingFields(project, filter)
  const ids = useMemo(
    () => (list ? new Set([...list].filter((i) => existing.has(i))) : (response?.ids ?? new Set<string>())),
    [existing, list, response],
  )
  const count = ids.size
  const rowsHere = useMemo(() => rows.filter((r) => ids.has(r.scene.id)), [rows, ids])
  const visible = useMemo(() => {
    if (!manual) return rowsHere
    const q = query.toLowerCase().trim()
    return (only ? rowsHere : rows).filter(
      ({ scene, index, place }) =>
        !q ||
        [sceneLabel(scene, index), scene.title, scene.heading, place, scene.synopsis, scene.id].some((s) =>
          s.toLowerCase().includes(q),
        ),
    )
  }, [manual, rows, only, query, rowsHere])
  const current = Math.min(page, Math.max(0, Math.ceil(visible.length / size) - 1))
  const offset = current * size
  const summary = useMemo(() => rowsHere.reduce((n, r) => n + r.count, 0), [rowsHere])
  const recipe: Recipe = list ? { mode: "list", ids: [...list] } : filter
  const permitted = !pending && !!count && !missing
  const fallback =
    project.storylines?.find((s) => s.id === filter.storyline)?.title ||
    [people.get(filter.character), people.get(filter.partner)].filter(Boolean).join(" + ") ||
    project.locations?.find((l) => l.id === filter.location)?.name
  const caption = saved?.name || (!manual && fallback) || t("cpSelected")
  const stale = saved && items && items.find((r) => r.viewId === saved.viewId)?.version !== saved.version
  const validSave =
    !!items && !pending && !missing && (!list || list.size > 0) && (!list || list.size <= 10000)
  function reset() {
    move(0)
    search("")
    limit(false)
  }
  async function load(viewId: string) {
    if (busy) return
    manualDraft.current = undefined
    warn(undefined)
    if (viewId === "+") {
      reset()
      remember(undefined)
      criteria(emptyCriteria())
      pick(undefined)
      return
    }
    working(true)
    try {
      const data = await call<SavedCollection>("collectionRead", { id, viewId })
      reset()
      remember(data)
      setItems((old) => old?.map((item) => (item.viewId === viewId ? data : item)))
      criteria(data.settings.mode === "filter" ? data.settings : emptyCriteria())
      pick(data.settings.mode === "list" ? new Set(data.settings.ids) : undefined)
    } catch (e) {
      warn(e)
    } finally {
      working(false)
    }
  }
  function launch(target: string) {
    if (!permitted || !ids.has(target)) return
    start({ settings: recipe, saved, name: caption, ids, context: false }, target)
  }
  function toggle(id: string) {
    if (!list) return
    const next = new Set(list)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    pick(next)
  }
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [current, filter, manual, query, only])
  return (
    <>
      <Modal.Backdrop
        isOpen
        isDismissable={!busy && !edit}
        isKeyboardDismissDisabled={busy || !!edit}
        onOpenChange={(v) => {
          if (!v && !edit && !busy) close()
        }}
      >
        <Modal.Container size="lg" placement="center" scroll="inside" className="cl-shell">
          <Modal.Dialog className="cl-dialog" aria-label={t("clTitle")}>
            <Modal.Header>
              <LibraryBig />
              <Modal.Heading>{t("clTitle")}</Modal.Heading>
              <span className="cl-project ellipsis">{project.title}</span>
              <span className="spacer" />
              <Icon label={t("close")} run={close} disabled={busy}>
                <X />
              </Icon>
            </Modal.Header>
            <div className="cl-tools">
              <Menu
                label={t("clSaved")}
                style="cl-saved"
                select={(v) => void load(v)}
                items={[
                  { id: "+", label: t("clNew"), icon: <Plus /> },
                  ...(items ?? []).map((s) => ({
                    id: s.viewId,
                    label: s.name + (s.shared ? " · " + s.author : ""),
                    icon: s.viewId === saved?.viewId ? <Check /> : s.shared ? <Users /> : <FileText />,
                  })),
                ]}
              >
                <span className="ellipsis">{saved?.name ?? t("clSaved")}</span>
                <ChevronDown />
              </Menu>
              {saved && (
                <span className="cl-owner ellipsis">
                  {saved.shared ? t("dvTeam") + " · " + saved.author : t("objPrivate")}
                </span>
              )}
              <span className="spacer" />
              {saved?.canEdit && (
                <Icon label={t("clDelete")} run={() => show("delete")} disabled={busy || !!stale}>
                  <Trash2 />
                </Icon>
              )}
              {saved?.canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={!validSave || !!stale}
                  onPress={() => show("update")}
                >
                  {t("accessSave")}
                </Button>
              )}
              <Button size="sm" variant="secondary" isDisabled={!validSave} onPress={() => show("new")}>
                <Save />
                {t(saved ? "cbSaveAs" : "clSave")}
              </Button>
            </div>
            {!!failureReason && (
              <p role="alert">
                {(failureReason as Failure)?.code === "conflict" ? t("wrStale") : failure(t, failureReason)}
              </p>
            )}
            {(stale || missing) && <p role="alert">{t(stale ? "dvVersion" : "dvStale")}</p>}
            <Modal.Body>
              <div className="cl-grid" inert={busy || undefined}>
                <aside>
                  <Tabs
                    selectedKey={manual ? "list" : "filter"}
                    isDisabled={pending}
                    onSelectionChange={(key) => {
                      reset()
                      if (key === "list") pick(manualDraft.current ?? new Set(ids))
                      else {
                        manualDraft.current = list
                        pick(undefined)
                      }
                    }}
                  >
                    <Tabs.ListContainer>
                      <Tabs.List aria-label={t("sdSelect")}>
                        <Tabs.Tab id="filter">
                          {t("clFilter")}
                          <Tabs.Indicator />
                        </Tabs.Tab>
                        <Tabs.Tab id="list">
                          {t("clList")}
                          <Tabs.Indicator />
                        </Tabs.Tab>
                      </Tabs.List>
                    </Tabs.ListContainer>
                  </Tabs>
                  {list ? (
                    <>
                      <SearchBox
                        label={t("filterScenes")}
                        value={query}
                        change={(q) => {
                          search(q)
                          move(0)
                        }}
                      />
                      <SelectionMark
                        caption
                        label={t("wlibOnly")}
                        checked={only}
                        set={(v) => {
                          limit(v)
                          move(0)
                        }}
                      />
                      <div className="cl-bulk">
                        <Button
                          size="sm"
                          variant="secondary"
                          isDisabled={!visible.some((r) => !ids.has(r.scene.id))}
                          onPress={() => pick(new Set([...list, ...visible.map((r) => r.scene.id)]))}
                        >
                          {t("cnAll")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          isDisabled={!list.size}
                          onPress={() => {
                            pick(new Set())
                            limit(false)
                            move(0)
                          }}
                        >
                          {t("cbClear")}
                        </Button>
                      </div>
                      {list.size > count && (
                        <div className="cl-missing">
                          <p>
                            {t("clDeleted")} · {list.size - count}
                          </p>
                          <Button size="sm" variant="secondary" onPress={() => pick(new Set(ids))}>
                            {t("clKeep")}
                          </Button>
                        </div>
                      )}
                      <p>{t("clManual")}</p>
                    </>
                  ) : (
                    <Rules
                      project={project}
                      criteria={filter}
                      change={(f) => {
                        manualDraft.current = undefined
                        criteria(f)
                        move(0)
                      }}
                    />
                  )}
                </aside>
                <section className="cl-preview" aria-label={t("dvPreview")}>
                  <div className="cl-stats">
                    <div className="cl-metrics" aria-live="polite">
                      <span>
                        <b>{count}</b> / {rows.length} {t("scenes")}
                      </span>
                      <span>
                        <b>{summary}</b> {t("lines")}
                      </span>
                      {pending && <Spinner size="sm" />}
                    </div>
                    <span className="spacer" />
                    {visible.length > size && (
                      <div className="cl-paging">
                        <Icon label={t("back")} disabled={!current} run={() => move(current - 1)}>
                          <ChevronLeft />
                        </Icon>
                        {offset + 1}–{Math.min(visible.length, offset + size)} / {visible.length}
                        <Icon
                          label={t("continue")}
                          disabled={offset + size >= visible.length}
                          run={() => move(current + 1)}
                        >
                          <ChevronRight />
                        </Icon>
                      </div>
                    )}
                  </div>
                  <div className="cl-track" aria-hidden="true">
                    {Array.from({ length: Math.min(rows.length, 100) }, (_, n) => {
                      const cells = Math.min(rows.length, 100),
                        from = Math.floor((n * rows.length) / cells),
                        to = Math.floor(((n + 1) * rows.length) / cells)
                      let matches = 0
                      for (let i = from; i < to; i++) if (ids.has(rows[i].scene.id)) matches++
                      return (
                        <i
                          key={n}
                          style={{ opacity: matches ? 0.4 + (0.6 * matches) / (to - from) : 0.11 }}
                        />
                      )
                    })}
                  </div>
                  <div className="cl-results" ref={scroll} aria-busy={pending}>
                    {visible.slice(offset, offset + size).map((r) => (
                      <RowItem
                        key={r.scene.id}
                        row={r}
                        sample={previewText(r.scene, manual ? undefined : filter, people)}
                        selected={ids.has(r.scene.id)}
                        manual={manual}
                        toggle={() => toggle(r.scene.id)}
                        open={() => launch(r.scene.id)}
                      />
                    ))}
                    {!pending && !visible.length && (
                      <div className="cl-empty">
                        <ListFilter />
                        <p>{t(manual ? "noResults" : "cpNoVisits")}</p>
                      </div>
                    )}
                  </div>
                </section>
              </div>
            </Modal.Body>
            <Modal.Footer>
              <span className="cl-help">{t("clHint")}</span>
              <span className="spacer" />
              <Button size="sm" variant="ghost" isDisabled={busy} onPress={close}>
                {t("cancel")}
              </Button>
              <Button
                size="sm"
                isDisabled={!permitted}
                onPress={() =>
                  launch(ids.has(project.scenes[index].id) ? project.scenes[index].id : rowsHere[0]?.scene.id)
                }
              >
                <BookOpen />
                {t("clOpen")} · {count}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {edit && (
        <SaveForm
          projectId={id}
          edit={edit}
          saved={saved}
          settings={recipe}
          items={items ?? []}
          close={() => show(undefined)}
          done={(next) => {
            show(undefined)
            warn(undefined)
            setItems((before) =>
              [
                ...(before ?? []).filter((s) => s.viewId !== (next?.viewId ?? saved?.viewId)),
                ...(next ? [next] : []),
              ].sort((a, b) => a.name.localeCompare(b.name)),
            )
            remember(next)
          }}
        />
      )}
    </>
  )
}
