import type { Project } from "./model"
import { delta } from "./scriptAtlasModel.ts"

type Records = Pick<Project, "events" | "calendarOrigin">
type Saved = Project & { chronologyBase?: Records }

export function savedChronology(project: Project): Saved {
  return { ...project, chronologyBase: { events: project.events, calendarOrigin: project.calendarOrigin } }
}

export function chronologyPatch(base: Records, next: Records) {
  const events = delta(base.events, next.events)
  return {
    events: events.changed,
    removeEvents: events.removed,
    calendarOrigin: base.calendarOrigin === next.calendarOrigin ? undefined : (next.calendarOrigin ?? ""),
  }
}

export type EventAction = "chronology" | "eventShift" | "eventReview" | "eventCsv"

export function eventRequest<T extends { project: Saved }>(action: EventAction, request: T) {
  const { project, ...params } = request
  if (!project.paged) return { action, request }
  // A scene projection is not a full project. Never send it to the full validator.
  if (!project.chronologyBase) throw { code: "invalid" }
  return {
    action: "scriptEventCheck",
    request: {
      id: project.id,
      revision: project.revision,
      draft: chronologyPatch(project.chronologyBase, project),
      query: { kind: action, ...params },
    },
  }
}
