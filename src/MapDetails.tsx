import { Button } from "@heroui/react"
import { ArrowRight, CornerDownRight, PencilLine, X } from "lucide-react"
import { useMemo, useState } from "react"
import { closeBranch, groupMap, readExpanded, revealScenes } from "./groupMap"
import { useT } from "./i18n"
import { type Choice, type Project, type Scene, sceneLabel } from "./model"
import type { GroupEntry } from "./outline"
import type { graphSlice } from "./layout"
import { Icon } from "./ui"

type Route = { source: Scene; choice: Choice; target: Scene }
export type MapFocus = { scope: string; first: string; second?: string; tile?: string }
type Slice = ReturnType<typeof graphSlice>
const preference = (project: Project, scope: string) =>
  "plotema.graph.open/" + JSON.stringify([project.id, scope])

function stored(project: Project, scope: string) {
  try {
    return readExpanded(localStorage.getItem(preference(project, scope)))
  } catch {
    return new Set<string>()
  }
}

export function useMapDetails(
  project: Project,
  scope: string,
  groups: GroupEntry[],
  slice: Slice,
  enabled: boolean,
  selected: string,
  select: (id: string) => void,
) {
  const [session, store] = useState(new Map<string, Set<string>>())
  const [warning, warn] = useState(false)
  const [focus, request] = useState<MapFocus>()
  const [pin, highlight] = useState<{ scope: string; source: string; target: string; choice: string }>()
  const map = useMemo(
    () => (enabled ? groupMap(project, scope, session.get(scope) ?? stored(project, scope)) : undefined),
    [project, scope, enabled, session],
  )
  function setOpen(at: string, next: Set<string>) {
    store((old) => new Map(old).set(at, next))
    try {
      const key = preference(project, at)
      if (next.size) localStorage.setItem(key, JSON.stringify([...next]))
      else localStorage.removeItem(key)
      warn(false)
    } catch {
      warn(true)
    }
  }
  function toggle(entry: GroupEntry) {
    if (!map) return
    const id = entry.group.id
    const closing = map.opened.has(id)
    const next = closing ? closeBranch(map.opened, id) : new Set([...map.opened.keys(), id])
    const index = slice.lookup.get(selected)?.index ?? -1
    const inside = index >= entry.start && index < entry.start + entry.count
    const goal = inside ? selected : project.scenes[entry.start]?.id
    const child = entry.group.children[0]
    const first = entry.count && goal ? goal : selected
    const tile = closing ? "group/" + id : entry.count ? undefined : child.type + "/" + child.id
    if (!inside && entry.count && goal) select(goal)
    setOpen(scope, next)
    request({ scope, first, tile })
    highlight(undefined)
  }
  function collapse() {
    setOpen(scope, new Set())
    request({ scope, first: selected })
    highlight(undefined)
  }
  function locate(scene: Scene, route?: Route) {
    // Following an external link must reveal both endpoints in the root.
    const at = (route && !slice.contains(route.target.id)) || !slice.contains(scene.id) ? "" : scope
    const current = at === scope && map ? map.opened.keys() : (session.get(at) ?? stored(project, at))
    const indices = [slice.lookup.get(scene.id)!.index]
    if (route) indices.push(slice.lookup.get(route.target.id)!.index)
    setOpen(at, revealScenes(groups, at, current, indices))
    select(scene.id)
    highlight(
      route ? { scope: at, source: scene.id, choice: route.choice.id, target: route.target.id } : undefined,
    )
    request({ scope: at, first: scene.id, second: route?.target.id })
    return at
  }

  function endpoint(id: string) {
    select(id)
    request({ scope, first: id })
  }
  let route: Route | undefined
  if (map && pin?.scope === scope) {
    const source = slice.lookup.get(pin.source)?.scene
    const target = slice.lookup.get(pin.target)?.scene
    const choice = source?.choices.find((c) => c.id === pin.choice && c.target === pin.target)
    if (
      source &&
      target &&
      choice &&
      map.owner.get(source.id) === "scene/" + source.id &&
      map.owner.get(target.id) === "scene/" + target.id
    )
      route = { source, choice, target }
  }
  return {
    map,
    warning,
    focus: focus?.scope === scope ? focus : undefined,
    route,
    endpoint,
    toggle,
    collapse,
    locate,
    clear: () => {
      highlight(undefined)
      request(undefined)
    },
  }
}

export function RouteBar({
  route,
  selected,
  describe,
  edit,
  move,
  close,
}: {
  route: Route
  selected: string
  describe: (s: Scene) => string
  edit: (source: string, choice: Choice) => void
  move: (id: string) => void
  close: () => void
}) {
  const t = useT()
  const { source, target, choice } = route
  const label = choice.label || t("continue")
  const end = (s: Scene, destination = false) => (
    <Button
      size="sm"
      variant="ghost"
      className="graph-stop"
      aria-label={t(destination ? "gmTarget" : "gmHome") + " · " + describe(s)}
      aria-pressed={selected === s.id}
      onPress={() => move(s.id)}
    >
      <span className="ellipsis" title={describe(s)}>
        {describe(s)}
      </span>
    </Button>
  )
  return (
    <div className="graph-trace" role="group" aria-label={t("mapConnections")}>
      {end(source)}
      <div className="graph-traced-prompt">
        <CornerDownRight />
        <span className="ellipsis" title={label}>
          {label}
        </span>
        <ArrowRight />
      </div>
      {end(target, true)}
      <Icon label={t("editChoice") + " · " + label} run={() => edit(source.id, choice)}>
        <PencilLine />
      </Icon>
      <Icon label={t("gmStop")} run={close}>
        <X />
      </Icon>
    </div>
  )
}

export function sceneResults(project: Project, slice: Slice, groups: GroupEntry[]) {
  const parents = new Array<GroupEntry | undefined>(project.scenes.length)
  for (const entry of groups) parents.fill(entry, entry.start, entry.start + entry.count)
  return slice.scenes.map((scene, i) => {
    const index = slice.offset + i
    return {
      scene,
      title: sceneLabel(scene, index) + " · " + scene.title,
      path: parents[index]?.path.join(" / ") ?? "",
    }
  })
}
