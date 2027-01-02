import { isDeepStrictEqual } from "node:util"
import { invalid, PlotemaError } from "./transport.js"
import type { Project } from "../src/project.js"

export type Patch = { op: "test" | "replace" | "add"; path: string; value: unknown } | { op: "remove"; path: string }

function tokens(path: string) {
  if (!path) return []
  if (!path.startsWith("/") || /~(?![01])/.test(path)) invalid("Expected a JSON Pointer")
  return path
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"))
}

function index(token: string, array: unknown[], append: boolean) {
  if (append && token === "-") return array.length
  if (!/^(0|[1-9]\d*)$/.test(token) || Number(token) >= array.length + Number(append)) invalid("Invalid array index")
  return Number(token)
}

function container(value: unknown): asserts value is Record<string, unknown> | unknown[] {
  if (value === null || typeof value !== "object") invalid("Expected an object or array")
}
function at(value: unknown, parts: string[]) {
  for (const token of parts) {
    container(value)
    if (!Object.hasOwn(value, token)) invalid("No value at this path")
    value = Array.isArray(value) ? value[index(token, value, false)] : value[token]
  }
  return value
}

export function select(value: unknown, pointer: string) {
  return at(value, tokens(pointer))
}

/** Apply JSON Patch operations to a private Full draft. Nothing is persisted here. */
export function patchDraft(source: Project, changes: readonly Patch[]) {
  if (!changes.length) invalid("Provide at least one operation")
  const draft = structuredClone(source)
  for (const change of changes) {
    if (!["test", "add", "replace", "remove"].includes(change.op)) invalid("Unknown patch operation")
    const parts = tokens(change.path)
    if (change.op === "test") {
      if (!isDeepStrictEqual(at(draft, parts), change.value))
        throw new PlotemaError("conflict", "A test in the patch did not match")
      continue
    }
    if (
      !parts.length ||
      ["id", "revision", "updatedAt", "paged"].includes(parts[0]) ||
      parts.some((key) => ["__proto__", "prototype", "constructor"].includes(key))
    )
      invalid("Protected path")
    const key = parts.pop()!
    const parent = at(draft, parts)
    container(parent)
    if (change.op !== "add" && !Object.hasOwn(parent, key)) invalid("Missing patch target")
    if (change.op !== "remove" && change.value === undefined) invalid("Missing patch value")
    if (Array.isArray(parent)) {
      const i = index(key, parent, change.op === "add")
      if (change.op === "remove") parent.splice(i, 1)
      else parent.splice(i, change.op === "add" ? 0 : 1, structuredClone(change.value))
    } else if (change.op === "remove") delete parent[key]
    else parent[key] = structuredClone(change.value)
  }
  return draft
}
