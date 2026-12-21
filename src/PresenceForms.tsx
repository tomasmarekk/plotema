import { useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { Users, X } from "lucide-react"
import { CardSelect } from "./CardForms"
import { Windowed } from "./Windowed"
import { patchProfile } from "./castModel"
import { download } from "./api"
import { failure, useT } from "./i18n"
import { usePresenceScene } from "./usePresenceScene"
import { sceneLabel, type Project } from "./model"
import type { GroupEntry } from "./outline"
import type { StoryTest } from "./storyTests"
import {
  compareRoles,
  hasText,
  initialRange,
  listCharacter,
  type Presence,
  type Range,
  type Role,
  type Scope,
} from "./presenceModel"
import { presenceCsv } from "./presenceCsv"
import { Field, Picker, Popup, SelectionMark } from "./ui"

type Close = { close: () => void }
export function MissingSpeakers({
  project,
  scope,
  go,
  close,
}: Close & { project: Project; scope: Scope; go: (scene: string, block: string) => void }) {
  const t = useT()
  const affected = scope.distinct.filter((item) => item.data.unassigned)
  const [selected, choose] = useState("")
  const item = affected.find((row) => row.scene.id === selected) ?? affected[0]
  const source = usePresenceScene(project, item?.index ?? -1)
  const available = !project.paged ? affected : item && source.scene ? [{ ...item, scene: source.scene }] : []
  const missing = available.flatMap(({ scene, index, count, data }) =>
    data.unassigned
      ? scene.blocks
          .filter((b) => b.kind === "dialogue" && !b.speaker && hasText(b.text))
          .map((line) => ({ scene, index, count, line }))
      : [],
  )
  return (
    <Popup title={t("cpUnknown")} close={close}>
      {project.paged && item && (
        <CardSelect label={t("scene")} value={item.scene.id} choose={choose}
          rows={affected.map(({ scene, index, data }) => ({
            id: scene.id, name: sceneLabel(scene, index) + " · " + scene.title + " · " + data.unassigned,
          }))} />
      )}
      {!!source.error ? (
        <div role="alert">
          {failure(t, source.error)}
          <Button size="sm" onPress={source.reload}>{t("retry")}</Button>
        </div>
      ) : project.paged && item && !source.scene && <Spinner size="sm" aria-label={t("loading")} />}
      <div key={item?.scene.id} className="cp-lines">
        <Windowed label={t("cpUnknown")} items={missing} size={15}>
          {({ scene, index, count, line }) => (
            <Button key={line.id} size="sm" variant="ghost" onPress={() => go(scene.id, line.id)}>
              <Users />
              <span>
                <small>
                  {sceneLabel(scene, index)} · {scene.title}
                  {count > 1 && " × " + count}
                </small>
                <span dir="auto">{line.text}</span>
              </span>
            </Button>
          )}
        </Windowed>
      </div>
    </Popup>
  )
}
type Edit = Close & { project: Project; role: Role; change: (p: Project) => void | Promise<void> }

export function ScopeDialog({
  project,
  groups,
  range,
  select,
  close,
}: Close & {
  project: Project
  groups: GroupEntry[]
  range: Range
  select: (range: Range) => void
}) {
  const t = useT(),
    [value, set] = useState(range)
  return (
    <Popup title={t("filterScenes")} close={close} button={t("filter")} submit={() => select(value)}>
      <CardSelect
        label={t("arcOne")}
        rows={project.storylines?.map((s) => ({ id: s.id, name: s.title })) ?? []}
        value={value.story}
        choose={(story) => set({ ...value, story })}
        empty={t("ctAllStories")}
      />
      <CardSelect
        label={t("cpGroup")}
        rows={groups.map((g) => ({ id: g.group.id, name: g.path.join(" / ") }))}
        value={value.group}
        choose={(group) => set({ ...value, group })}
        empty={t("all")}
      />
      <SelectionMark
        caption
        label={t("cbOmitted")}
        checked={value.omitted}
        set={(omitted) => set({ ...value, omitted })}
      />
      {value.together && (
        <Button variant="secondary" size="sm" onPress={() => set({ ...value, together: undefined })}>
          <X />
          {t("cpOnly")}
        </Button>
      )}
      <Button size="sm" variant="ghost" onPress={() => set(initialRange)}>
        {t("findReset")}
      </Button>
    </Popup>
  )
}
function choices(scope: Scope, test?: StoryTest) {
  return scope.visits.map(({ step, scene, index }, i) => ({
    id: String(i),
    name: (test ? step + 1 + " · " : "") + sceneLabel(scene, index) + " · " + scene.title,
  }))
}
type ChooseVisit = Close & { scope: Scope; test?: StoryTest; current: number }
export function JumpDialog({
  scope,
  test,
  current,
  select,
  close,
}: ChooseVisit & { select: (index: number) => void }) {
  const t = useT(),
    [value, set] = useState(String(current))
  return (
    <Popup title={t("cpColumns")} close={close} button={t("open")} submit={() => select(Number(value))}>
      <CardSelect label={t("scene")} value={value} choose={set} rows={choices(scope, test)} />
    </Popup>
  )
}

export function ListingDialog({ project, scope, role, current, test, change, close }: ChooseVisit & Edit) {
  const t = useT(),
    person = role.character,
    visits = choices(scope, test)
  const [mode, choose] = useState("one"),
    [from, start] = useState(String(current)),
    [to, end] = useState(String(current))
  const [op, set] = useState(scope.visits[current].cast.get(role.person)?.listed ? "drop" : "add")
  const selection =
    mode === "all"
      ? scope.distinct
      : mode === "one"
        ? [scope.visits[current]]
        : scope.visits.slice(+from, +to + 1)
  const targets = new Set(
    selection
      .filter((item) => !!item.cast.get(role.person)?.listed !== (op === "add"))
      .map((item) => item.scene.id),
  )
  const action = t(op === "add" ? "cpAdd" : "cpDrop")
  return (
    <Popup
      title={t("cpChange")}
      button={action}
      disabled={!targets.size}
      danger={op === "drop"}
      close={close}
      submit={() => change(listCharacter(project, person.id, targets, op === "add"))}
    >
      <h2 dir="auto">{person.name}</h2>
      <Picker
        label={t("sceneCast")}
        value={op}
        options={{ add: t("cpAdd"), drop: t("cpDrop") }}
        change={set}
      />
      <Picker
        label={t("cpTarget")}
        value={mode}
        options={{ one: t("noteHere"), range: t("cpRange"), all: t("cpShown") }}
        change={choose}
      />
      {mode === "one" && <b>{visits[current].name}</b>}
      {mode === "range" && (
        <>
          <CardSelect
            rows={visits}
            value={from}
            choose={(id) => {
              start(id)
              if (+id > +to) end(id)
            }}
            label={t("readFrom")}
          />
          <CardSelect
            rows={visits}
            value={to}
            choose={(id) => {
              end(id)
              if (+id < +from) start(id)
            }}
            label={t("readTo")}
          />
        </>
      )}
      <p>{t("cpEditHint")}</p>
      <strong>
        {t("cpScenes")} · {targets.size}
      </strong>
    </Popup>
  )
}
export function ActorDialog({ project, role, change, close }: Edit) {
  const t = useT(),
    person = role.character
  const [value, set] = useState(person.profile?.actor ?? "")
  return (
    <Popup
      title={t("cpActorEdit")}
      close={close}
      disabled={value.trim() === (person.profile?.actor ?? "")}
      submit={() => change(patchProfile(project, person.id, { actor: value.trim() }))}
    >
      <h2 dir="auto">{person.name}</h2>
      <Field label={t("castActor")} value={value} change={set} focus />
    </Popup>
  )
}

export function CompareDialog({
  scope,
  role,
  initial,
  apply,
  close,
}: Close & {
  scope: Scope
  role: Role
  initial?: string
  apply: (other: string) => void
}) {
  const t = useT(),
    options = scope.roles.filter((r) => r !== role)
  const [peer, set] = useState(initial)
  const other = options.find((r) => r.character.id === peer) ?? options[0]
  const pair = compareRoles(scope, role, other)
  return (
    <Popup
      title={t("cpCompare")}
      close={close}
      button={t("cpOnly")}
      disabled={!pair.shared}
      submit={() => apply(other.character.id)}
    >
      <h2 dir="auto">{role.character.name}</h2>
      <CardSelect
        label={t("cpTogether")}
        choose={set}
        rows={options.map((r) => ({
          id: r.character.id,
          name: r.character.name + (r.character.profile?.actor ? " · " + r.character.profile.actor : ""),
        }))}
        value={other.character.id}
      />
      <div className="cp-pair-stat">
        <span>
          <Users />
          {t("cpPartners")}
        </span>
        <b>{pair.shared}</b>
        <span>{t("cpBoth")}</span>
        <b>{pair.both}</b>
        <span>
          {role.character.name} → {other.character.name}
        </span>
        <b>{pair.outgoing}</b>
        <span>
          {other.character.name} → {role.character.name}
        </span>
        <b>{pair.incoming}</b>
      </div>
      <p>{t("cpPairHint")}</p>
      <div className="cp-joint">
        {scope.visits
          .filter((v) => pair.sceneIds.has(v.scene.id))
          .slice(0, 20)
          .map((v) => (
            <span key={v.step} title={v.scene.title}>
              {sceneLabel(v.scene, v.index)}
            </span>
          ))}
        {pair.shared > 20 && "…"}
      </div>
    </Popup>
  )
}
export function CsvDialog({
  scope,
  rows,
  report,
  test,
  close,
}: Close & { scope: Scope; rows: Role[]; report: Presence; test?: StoryTest }) {
  const t = useT(),
    [mode, set] = useState("roles")
  const empty = mode === "scenes" && !rows.some((r) => r.visits)
  const label = mode === "scenes" ? "cpCsvScenes" : "cpCsv"
  return (
    <Popup
      title={t("export")}
      close={close}
      button={t("pgSave")}
      disabled={empty}
      submit={async () => {
        if (
          await download(
            t("cpTitle") + " - " + t(label),
            "csv",
            presenceCsv(scope, rows, report, mode === "scenes", test),
          )
        )
          close()
      }}
    >
      <strong>
        {test?.name ?? t("scriptOrder")} · {t("revision")} {report.revision}
      </strong>
      <Picker
        label={t("export")}
        value={mode}
        change={set}
        options={{ roles: t("cpCsv"), scenes: t("cpCsvScenes") }}
      />
      <p>
        {t("characters")} · {rows.length} &nbsp; {t("cpScenes")} · {scope.distinct.length} &nbsp;{" "}
        {t("cpVisited")} · {scope.visits.length}
      </p>
      <p>{t("cpExportHint")}</p>
      {empty && <p>{t("castNoAppearances")}</p>}
      {report.result && !report.result.passed && <p className="cp-warn">{t("cpDiverged")}</p>}
    </Popup>
  )
}
