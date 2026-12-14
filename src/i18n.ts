import { createContext, useContext } from "react"
import catalog from "./messages.json"
import type { Failure } from "./api"

export const languages: Record<string, string> = catalog.languages
type Locale = keyof typeof catalog.languages
export type Key = keyof typeof catalog.ui
export type Translate = (key: Key) => string
export const Language = createContext("en")

function useLabels<K extends string>(labels: Record<K, Record<Locale, string>>) {
  const language = useContext(Language)
  const locale = Object.hasOwn(languages, language) ? (language as Locale) : "en"
  return (key: K) => labels[key]?.[locale] || labels[key]?.en
}
export const useT = (): Translate => useLabels(catalog.ui)
export const useGridLabels = () => useLabels(catalog.grid)
export const useGraphLabels = () => useLabels(catalog.graph)

export function failure(t: Translate, error: unknown) {
  const { code, message } = (error || {}) as Failure
  if (code === "invalid" && message) return t("invalid") + " " + message
  return t(Object.hasOwn(catalog.ui, code) ? (code as Key) : "storage")
}
