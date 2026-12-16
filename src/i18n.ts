/// <reference path="./languages.d.ts" />
import { createContext, useCallback, useContext, useLayoutEffect, useState } from "react"
import { english, languages, loaders } from "virtual:plotema-languages"
import type { Failure } from "./api"

export { languages }
export type Key = keyof typeof english.ui
export type Translate = (key: Key) => string
export const Language = createContext("en")
export const Messages = createContext(english)
const fallback = { language: "en", messages: english }

// Keep the editor mounted in its current language during loading. Only the
// latest request can switch both the visible labels and the formatting locale.
export function useLanguage(requested: string) {
  const [active, setActive] = useState(fallback)
  useLayoutEffect(() => {
    if (!Object.hasOwn(loaders, requested)) {
      setActive(fallback)
      return
    }
    let current = true
    void loaders[requested]().then(
      (messages) => {
        if (current) setActive({ language: requested, messages })
      },
      () => {
        if (current) setActive(fallback)
      },
    )
    return () => {
      current = false
    }
  }, [requested])
  return active
}

function useLabels<Group extends keyof typeof english>(group: Group) {
  const labels = useContext(Messages)[group]
  return useCallback((key: keyof typeof labels) => labels[key] || english[group][key], [group, labels])
}
export const useT = (): Translate => useLabels("ui")
export const useGridLabels = () => useLabels("grid")
export const useGraphLabels = () => useLabels("graph")

export function failure(t: Translate, error: unknown) {
  const { code, message } = (error || {}) as Failure
  if (code === "invalid" && message) return t("invalid") + " " + message
  return t(Object.hasOwn(english.ui, code) ? (code as Key) : "storage")
}
