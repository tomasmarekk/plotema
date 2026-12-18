import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react"
import { caretBox } from "./caretBox"
import type { Scene } from "./model"

export type Cursor = { revision: number; line: string; offset?: number }
export type Person = { username: string; displayName: string; sceneId: string; cursor?: Cursor }
export type CursorSource = {
  prefix: "b-" | "scene-write-"
  revision: number
  scene?: Scene
  current: Scene["blocks"]
}

export function useSavedLines({ scene, revision, prefix }: CursorSource, enabled: boolean) {
  return useMemo(() => {
    if (!enabled || !scene || scene.omitted || !revision) return
    const lines = new Map(scene.blocks.map((block, index) => [block.id, { text: block.text, index }]))
    return { revision, prefix, lines }
  }, [enabled, scene, revision, prefix])
}
type SavedLines = ReturnType<typeof useSavedLines>

export function readCursor(saved: SavedLines): Cursor | undefined {
  const el = document.activeElement
  if (
    !saved ||
    !(el instanceof HTMLTextAreaElement) ||
    !el.id.startsWith(saved.prefix) ||
    !el.matches(".paragraph textarea.writing")
  )
    return
  const line = el.id.slice(saved.prefix.length)
  const block = saved.lines.get(line)
  if (!block) return
  const point: Cursor = { revision: saved.revision, line }
  if (block.text === el.value) {
    point.offset = el.selectionDirection === "backward" ? el.selectionStart : el.selectionEnd
  }
  return point
}

type Mark = { username: string; text: string; offset?: number }
const none: Mark[] = []

// Keep cursor traffic out of the editor's undo state and render only the
// affected paragraphs. A virtual row can mount after an update arrived.
class CursorStore {
  rows = new Map<string, Mark[]>()
  listeners = new Map<string, Set<() => void>>()

  listen(id: string, fn: () => void) {
    const listeners = this.listeners.get(id) ?? new Set()
    this.listeners.set(id, listeners)
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
      if (!listeners.size) this.listeners.delete(id)
    }
  }

  replace(next: Map<string, Mark[]>) {
    const previous = this.rows
    this.rows = next
    for (const id of new Set([...previous.keys(), ...next.keys()])) {
      const a = previous.get(id)
      const b = next.get(id)
      if (
        a &&
        b &&
        a.length === b.length &&
        a.every((m, i) => m.username === b[i].username && m.offset === b[i].offset && m.text === b[i].text)
      ) {
        next.set(id, a)
        continue
      }
      this.listeners.get(id)?.forEach((fn) => fn())
    }
  }
}

const Context = createContext<CursorStore | undefined>(undefined)

export function CursorScope({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [store] = useState(() => new CursorStore())
  return <Context.Provider value={enabled ? store : undefined}>{children}</Context.Provider>
}

export function usePeerCursors(saved: SavedLines, people: Person[], scene: string) {
  const store = useContext(Context)
  useLayoutEffect(() => () => store?.replace(new Map()), [store])
  useLayoutEffect(() => {
    if (!store) return
    const next = new Map<string, Mark[]>()
    if (saved) {
      for (const { username, sceneId, cursor } of people) {
        if (sceneId !== scene || !cursor || cursor.revision !== saved.revision) continue
        const block = saved.lines.get(cursor.line)
        if (!block) continue
        const id = saved.prefix + cursor.line
        const marks = next.get(id) ?? []
        const { offset } = cursor
        if (offset !== undefined && offset > block.text.length) continue
        marks.push({ username, offset, text: block.text })
        next.set(id, marks)
      }
    }
    store.replace(next)
  }, [store, saved, people, scene])
}

function tone(username: string) {
  let hash = 0
  for (const c of username) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  return hash % 6
}

type Field = { input: RefObject<HTMLTextAreaElement | null>; id: string; value: string }

export function SharedCursors(props: Field) {
  const store = useContext(Context)
  return store ? <CursorRow {...props} store={store} /> : null
}

function CursorRow({ store, id, input, value }: Field & { store: CursorStore }) {
  const subscribe = useCallback((fn: () => void) => store.listen(id, fn), [store, id])
  const marks = useSyncExternalStore(subscribe, () => store.rows.get(id) ?? none)
  if (!marks.length) return null
  return (
    <div className="sa-cursors" aria-hidden="true">
      <div className="sa-tags">
        {marks.slice(0, 2).map(({ username }) => (
          <span key={username} dir="ltr" data-tone={tone(username)}>
            @{username}
          </span>
        ))}
        {marks.length > 2 && <span>+{marks.length - 2}</span>}
      </div>
      {marks.map(
        ({ username, text, offset }) =>
          offset !== undefined &&
          text === value && (
            <PeerCaret key={username} input={input} offset={offset} name={username} value={value} />
          ),
      )}
    </div>
  )
}

export function PeerCaret({
  input,
  offset,
  name,
  value,
}: Pick<Field, "input" | "value"> & { offset: number; name: string }) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const area = input.current
    const mark = ref.current
    if (!area || !mark) return
    const layer = mark.parentElement!
    function position() {
      if (!area || !mark) return
      const bounds = layer.getBoundingClientRect()
      const point = caretBox(area, offset)
      mark.style.left = point.x - bounds.left + "px"
      mark.style.top = point.y - bounds.top + "px"
      mark.style.height = point.height + "px"
    }
    const observer = new ResizeObserver(position)
    observer.observe(area)
    observer.observe(layer)
    area.addEventListener("scroll", position)
    document.fonts.addEventListener("loadingdone", position)
    position()
    return () => {
      observer.disconnect()
      area.removeEventListener("scroll", position)
      document.fonts.removeEventListener("loadingdone", position)
    }
  }, [offset, value, input])
  return <i ref={ref} className="sa-caret" data-tone={tone(name)} />
}
