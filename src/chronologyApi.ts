import { call } from "./api"
import { eventRequest, type EventAction } from "./scriptChronologyModel"
import type { Project } from "./model"

export async function eventCall<T>(
  action: EventAction,
  payload: { project: Project; [key: string]: unknown },
) {
  const message = eventRequest(action, payload)
  return call<T>(message.action, message.request)
}
