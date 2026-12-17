import { useMemo, useState } from "react"
import { Button, Checkbox, ColorSwatchPicker, Label } from "@heroui/react"
import { MapPin, Pencil, Plus, Trash2, UserRound, Users } from "lucide-react"
import { useT } from "./i18n"
import { number, palette, uid } from "./model"
import { validTitle } from "./outline"
import { Field, Icon, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { assignScenes, type DraftProfile, type DraftScene, type sceneCredits } from "./openingPlan"
import "./openingCast.css"

export type OpeningCastProps = ReturnType<typeof sceneCredits> & {
  profiles: DraftProfile[]
  update: (next: DraftProfile[]) => void
  scenes: DraftScene[]
}

const fold = (s: string) => s.trim().normalize("NFC").toLowerCase()

function ProfileForm({
  item,
  profiles,
  close,
  save,
}: {
  item: DraftProfile
  profiles: DraftProfile[]
  close: () => void
  save: (profile: DraftProfile) => void
}) {
  const t = useT()
  const [draft, change] = useState(item)
  const actor = draft.kind === "character"
  const editing = profiles.some((p) => p.id === item.id)
  const name = draft.name.trim()
  const duplicate = profiles.some(
    (p) => p.kind === draft.kind && p.id !== item.id && fold(p.name) === fold(name),
  )
  return (
    <Popup
      title={t(
        actor ? (editing ? "editCharacter" : "newCharacter") : editing ? "ptPlaceEdit" : "newLocation",
      )}
      button={t(editing ? "save" : "add")}
      close={close}
      disabled={!validTitle(name) || duplicate}
      submit={() => save({ ...draft, name, role: draft.role.trim() })}
    >
      <Field
        label={t("name")}
        value={draft.name}
        focus
        required
        change={(name) => change({ ...draft, name })}
      />
      {duplicate && <p role="alert">{t("ccDuplicate")}</p>}
      {actor && (
        <Field label={t("castRole")} value={draft.role} change={(role) => change({ ...draft, role })} />
      )}
      <Field
        label={t("description")}
        value={draft.description}
        multi
        change={(description) => change({ ...draft, description })}
      />
      {actor && (
        <div className="row spread cast-color">
          <strong>{t("color")}</strong>
          <ColorSwatchPicker
            size="xs"
            aria-label={t("color")}
            value={draft.color}
            onChange={(color) => change({ ...draft, color: color.toString("hex") })}
          >
            {palette.map((color) => (
              <ColorSwatchPicker.Item color={color} key={color}>
                <ColorSwatchPicker.Swatch />
                <ColorSwatchPicker.Indicator />
              </ColorSwatchPicker.Item>
            ))}
          </ColorSwatchPicker>
        </div>
      )}
    </Popup>
  )
}

export function OpeningCast({ profiles, update, scenes, credits, counts }: OpeningCastProps) {
  const t = useT()
  const [id, select] = useState("")
  const [edit, show] = useState<DraftProfile>()
  const [remove, confirm] = useState(false)
  const [query, search] = useState("")
  const [pending, replace] = useState<DraftScene[]>()
  const current = profiles.find((p) => p.id === id) ?? profiles[0]
  const actor = current?.kind === "character"
  const people = profiles.filter((p) => p.kind === "character")
  const places = profiles.filter((p) => p.kind === "location")
  const linked = current && counts.get(current.id)
  const term = fold(query)
  const matches = useMemo(() => {
    if (!term) return scenes
    // Keep a whole group selection precise even in a long season (Episode 2 vs 20).
    const group = scenes.filter(
      (s) => s.groups.some((name) => fold(name) === term) || fold(s.groups.join(" / ")) === term,
    )
    if (group.length) return group
    return scenes.filter((s) =>
      fold([number(s.index), s.groups.join(" / "), s.title].join(" ")).includes(term),
    )
  }, [scenes, term])
  const selected = current ? matches.filter((s) => current.links.has(s.key)).length : 0
  const place = (scene: DraftScene) => credits.get(scene.key)?.find((p) => p.kind === "location")
  const conflict = (row: DraftScene) => !actor && !!place(row) && !current.links.has(row.key)
  function apply(rows: DraftScene[], add: boolean) {
    if (add && rows.some(conflict)) replace(rows)
    else update(assignScenes(profiles, current, rows, add))
  }
  function start(kind: DraftProfile["kind"]) {
    show({
      kind,
      id: uid(),
      name: "",
      role: "",
      description: "",
      color: palette[people.length % palette.length],
      links: new Set(),
    })
  }
  function save(profile: DraftProfile) {
    const existing = profiles.some((p) => p.id === profile.id)
    update(existing ? profiles.map((p) => (p.id === profile.id ? profile : p)) : [...profiles, profile])
    if (!existing) search("")
    select(profile.id)
    show(undefined)
  }
  const profileForm = edit && (
    <ProfileForm item={edit} profiles={profiles} close={() => show(undefined)} save={save} />
  )
  if (!current)
    return (
      <div className="pt-welcome">
        <Users size={26} />
        <strong>{t("ptPeopleStart")}</strong>
        <p>{t("ptPeopleIntro")}</p>
        <div className="pt-row">
          <Button size="sm" variant="secondary" onPress={() => start("character")}>
            <UserRound />
            {t("newCharacter")}
          </Button>
          <Button size="sm" variant="tertiary" onPress={() => start("location")}>
            <MapPin />
            {t("newLocation")}
          </Button>
        </div>
        <small>{t("ptPrivateProfiles")}</small>
        {profileForm}
      </div>
    )
  const list = (kind: DraftProfile["kind"], items: DraftProfile[]) => {
    const cast = kind === "character"
    return (
      <section>
        <div className="pt-row">
          <h3>
            {t(cast ? "characters" : "locations")} · {items.length}
          </h3>
          <span className="spacer" />
          <Icon label={t(cast ? "newCharacter" : "newLocation")} run={() => start(kind)}>
            <Plus />
          </Icon>
        </div>
        {items.map((p) => (
          <Button
            size="sm"
            variant="ghost"
            className="pt-entry"
            key={p.id}
            aria-label={p.name}
            aria-pressed={p === current}
            onPress={() => select(p.id)}
          >
            {cast ? <i style={{ background: p.color }} /> : <MapPin size={14} />}
            <span dir="auto">{p.name}</span>
            <small title={t("connected")}>{counts.get(p.id)}</small>
          </Button>
        ))}
      </section>
    )
  }
  const label = t(actor ? "ptAppear" : "ptSetIn")
  const total = pending?.filter(conflict) ?? []
  return (
    <div className="pt-roster">
      <div className="pt-directory">
        {list("character", people)}
        {list("location", places)}
      </div>
      <div className="pt-presence">
        <div className="pt-bio">
          <div className="pt-row">
            {actor ? <UserRound size={16} style={{ color: current.color }} /> : <MapPin size={16} />}
            <strong dir="auto">{current.name}</strong>
            <span className="spacer" />
            <Icon label={t("edit")} run={() => show(current)}>
              <Pencil />
            </Icon>
            <Icon label={t("delete")} run={() => confirm(true)}>
              <Trash2 />
            </Icon>
          </div>
          {current.role && <bdi>{current.role}</bdi>}
          {current.description && <p dir="auto">{current.description}</p>}
        </div>
        <div className="pt-match">
          <div className="pt-row">
            <h3>
              {label} · {linked} / {scenes.length}
            </h3>
          </div>
          {scenes.length > 1 && (
            <div className="pt-row">
              <WorldSearch label={t("filterScenes")} value={query} update={search} />
              {matches.length > 0 && (
                <SelectionMark
                  caption
                  label={t(selected === matches.length ? "ipClear" : "ipSelect") + " · " + matches.length}
                  checked={selected === matches.length}
                  partial={selected > 0 && selected < matches.length}
                  set={() => apply(matches, selected !== matches.length)}
                />
              )}
            </div>
          )}
        </div>
        <div className="pt-scene-list" role="group" aria-label={label} key={current.id + ":" + term}>
          {!matches.length && <p>{t("noResults")}</p>}
          <Windowed items={matches} label={t("scenes")} size={24}>
            {(scene) => {
              const { key, index, title, groups } = scene
              const group = groups.join(" / ")
              const assigned = !actor && place(scene)
              return (
                <Checkbox
                  key={key}
                  slot={null}
                  isSelected={current.links.has(key)}
                  aria-label={number(index) + " · " + title}
                  onChange={(value) => apply([scene], value)}
                >
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Label>
                      <small>{number(index)}</small>
                      <span>
                        <bdi>{title}</bdi>
                        {group && <small dir="auto">{group}</small>}
                      </span>
                      {assigned && assigned !== current && (
                        <small className="pt-row">
                          <MapPin size={12} />
                          <bdi>{assigned.name}</bdi>
                        </small>
                      )}
                    </Label>
                  </Checkbox.Content>
                </Checkbox>
              )
            }}
          </Windowed>
        </div>
      </div>
      <small className="pt-privacy">{t("ptPrivateProfiles")}</small>
      {profileForm}
      {remove && (
        <Popup
          title={t("delete") + " · " + current.name}
          button={t("delete")}
          danger
          close={() => confirm(false)}
          submit={() => {
            update(profiles.filter((p) => p !== current))
            confirm(false)
            search("")
          }}
        >
          <p>{t("ptPeopleDelete")}</p>
        </Popup>
      )}
      {pending && (
        <Popup
          title={t("ptPlaceChange")}
          button={t("replace")}
          close={() => replace(undefined)}
          submit={() => {
            update(assignScenes(profiles, current, pending, true))
            replace(undefined)
          }}
        >
          <p>
            {t("newLocation")} · <bdi>{current.name}</bdi>
          </p>
          <strong>
            {t("scenes")} · {pending.length} · {t("replace")} · {total.length}
          </strong>
          <Windowed items={total} size={8} label={t("scenes")}>
            {(s) => (
              <div key={s.key}>
                {number(s.index)} · <bdi>{s.title}</bdi> · <bdi>{place(s)?.name}</bdi>
              </div>
            )}
          </Windowed>
        </Popup>
      )}
    </div>
  )
}
