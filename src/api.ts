import { invoke, isTauri } from "@tauri-apps/api/core"
import type { Format } from "./model"

export const desktop = isTauri()
export type Session = { authenticated: boolean; sourceAvailable: boolean }
export type Failure = { code: string; message: string }

async function request<T>(path: string, data?: unknown): Promise<T> {
  const response = await fetch(
    "/api/" + path,
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        },
  )
  const value = await response.json()
  if (!response.ok) {
    if (response.status === 401 && path === "call") window.dispatchEvent(new Event("expired"))
    throw value
  }
  return value
}
export const session = () =>
  desktop ? Promise.resolve({ authenticated: true, sourceAvailable: false }) : request<Session>("session")
export const login = (password: string) => request<Session>("login", { password })
export const logout = () => request<Session>("logout", {})
export function call<T>(action: string, payload: unknown = {}): Promise<T> {
  return desktop ? invoke<T>("call", { action, payload }) : request<T>("call", { action, payload })
}

export async function download(title: string, format: Format | "txt" | "plotema", content: string) {
  const filename = (title.replace(/[<>:"/\\|?*]/g, "_").slice(0, 120) || "Plotema") + "." + format
  if (desktop) return invoke<boolean>("download", { filename, content })
  const link = document.createElement("a")
  link.href = URL.createObjectURL(new Blob([content], { type: "application/octet-stream" }))
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  return true
}
