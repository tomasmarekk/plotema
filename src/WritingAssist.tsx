import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react"
import type { KeyboardEvent, FormEvent, FocusEvent } from "react"
import { Spinner } from "@heroui/react"
import { BookA, BookPlus, ListFilter, NotebookPen } from "lucide-react"
import { matchesShortcut } from "./shortcuts"
import { useT } from "./i18n"
import { Menu } from "./ui"
import { writingWords, type WritingWord } from "./writingWords"
import { suggestionCache } from "./writingSuggestions"
import { SuggestionList } from "./SuggestionList"
import type { Project, Block, Scene, WritingKind } from "./model"

const WritingVocabulary = lazy(() =>
  import("./WritingVocabulary").then((m) => ({ default: m.WritingVocabulary })),
)
type Props = {
  project: Project
  scene: Scene
  mode: string
  active: Block | undefined
  change: (p: Project) => void
  update: (s: Partial<Scene>) => void
  complete: (b: Block, start: number, end: number, insert: string) => void
  disabled: boolean
}
type Request = { input: HTMLTextAreaElement; value: string; caret: number; manual: boolean; cursor: number }
type Seed = Pick<WritingWord, "kind" | "text">
function valid(q: Request) {
  const { input, caret, value } = q
  return (
    input.isConnected &&
    document.activeElement === input &&
    input.selectionStart === caret &&
    input.selectionEnd === caret &&
    input.value === value &&
    !input.closest("[data-composing]")
  )
}

export function useWritingAssist({
  project,
  scene,
  mode,
  active,
  change,
  update,
  complete,
  disabled,
}: Props) {
  const t = useT()
  const [suggest] = useState(suggestionCache)
  const [request, open] = useState<Request>()
  const [manager, manage] = useState<{ learned: WritingWord[]; seed?: Seed }>()
  const [selection, select] = useState<Seed>()
  const timer = useRef<number>(0)
  const recent = useRef<HTMLTextAreaElement | null>(null)
  const composing = useRef(false)
  const restoring = useRef<{ input: HTMLTextAreaElement; offset: number; value: string } | undefined>(
    undefined,
  )
  const line = request?.input.classList.contains("slug") ? undefined : active
  const live =
    request &&
    !disabled &&
    !manager &&
    request.value === (line?.text ?? scene.heading) &&
    (line ? request.input.id === "b-" + line.id : request.input.classList.contains("slug"))
      ? request
      : undefined
  const matches = live ? suggest(project, scene, line, live.caret, live.manual) : []
  const cursor = live ? Math.min(live.cursor, matches.length - 1) : -1

  function close() {
    clearTimeout(timer.current)
    open(undefined)
  }
  useLayoutEffect(() => () => clearTimeout(timer.current), [])
  useLayoutEffect(() => {
    // A neighbouring field can receive focus while the previous scene is
    // still active. Its new writing menu must never point to the old scene.
    const input = document.activeElement
    close()
    composing.current = false
    recent.current = null
    if (input instanceof HTMLTextAreaElement && input.closest(".manuscript .screenplay")) remember(input)
    else select(undefined)
  }, [scene.id])
  useLayoutEffect(() => {
    const next = restoring.current
    if (next) {
      restoring.current = undefined
      if (document.activeElement === next.input && next.value === next.input.value)
        next.input.setSelectionRange(next.offset, next.offset)
    }
    if (!request) return
    if (!live || !valid(request)) {
      close()
      return
    }
    function check() {
      if (!valid(request!)) close()
    }
    document.addEventListener("selectionchange", check)
    window.addEventListener("blur", close)
    return () => {
      document.removeEventListener("selectionchange", check)
      window.removeEventListener("blur", close)
    }
  })
  function remember(input: HTMLTextAreaElement) {
    recent.current = input
    const text = input.value.slice(input.selectionStart, input.selectionEnd).trim()
    const kind: WritingKind = input.classList.contains("slug")
      ? "heading"
      : input.closest(".transition")
        ? "transition"
        : input.closest(".parenthetical")
          ? "parenthetical"
          : "phrase"
    select(text && !/[\r\n]/u.test(text) ? { text, kind } : undefined)
  }
  function show(input: HTMLTextAreaElement, manual: boolean) {
    clearTimeout(timer.current)
    if (disabled || manager || composing.current || input.selectionStart !== input.selectionEnd) {
      close()
      return
    }
    const next = { input, value: input.value, caret: input.selectionEnd, manual, cursor: manual ? 0 : -1 }
    if (manual) open(next)
    else {
      open(undefined)
      timer.current = window.setTimeout(() => {
        if (valid(next)) open(next)
      }, 125)
    }
  }
  function typed(e: FormEvent<HTMLDivElement>) {
    const input = e.target
    const source = e.nativeEvent as InputEvent
    if (!(input instanceof HTMLTextAreaElement)) return
    if (
      composing.current ||
      source.isComposing ||
      !["insertText", "deleteContentBackward"].includes(source.inputType)
    ) {
      close()
      return
    }
    if (
      !live?.manual &&
      (mode === "manual" || (mode === "headings" && !input.matches(".slug,.transition textarea")))
    ) {
      close()
      return
    }
    show(input, !!live?.manual)
  }
  function accept(index: number) {
    const hit = matches[index]
    close()
    if (!live || !hit || !valid(live)) return
    const { start, end, insert } = hit
    if (line) complete(line, start, end, insert)
    else {
      const value = scene.heading.slice(0, start) + insert + scene.heading.slice(end)
      restoring.current = { input: live.input, offset: start + insert.length, value }
      update({ heading: value })
    }
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const input = e.target
    if (!(input instanceof HTMLTextAreaElement)) return
    if (disabled || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || composing.current) {
      close()
      return
    }
    const ctrl = e.ctrlKey || e.metaKey
    const invoke = matchesShortcut(e, "wcPrompt")
    const act = live && valid(live)
    if (invoke) show(input, true)
    else if (e.key === "Escape" && act && (matches.length || live.manual)) close()
    else if (
      !ctrl &&
      !e.altKey &&
      !e.shiftKey &&
      act &&
      matches.length &&
      (e.key === "ArrowDown" || e.key === "ArrowUp")
    ) {
      const delta = e.key === "ArrowDown" ? 1 : -1
      const next =
        cursor < 0
          ? delta === 1
            ? 0
            : matches.length - 1
          : (cursor + delta + matches.length) % matches.length
      open({ ...live, cursor: next })
    } else if (
      !ctrl &&
      !e.altKey &&
      !e.shiftKey &&
      act &&
      cursor >= 0 &&
      (e.key === "Enter" || e.key === "Tab")
    )
      accept(cursor)
    else {
      if ((e.key.length !== 1 && !["Backspace", "Shift"].includes(e.key)) || ctrl || e.altKey) close()
      return
    }
    e.preventDefault()
    e.stopPropagation()
  }
  function focus(e: FocusEvent<HTMLDivElement>) {
    if (e.target instanceof HTMLTextAreaElement) remember(e.target)
  }
  function menuCommand(id: string) {
    close()
    if (id === "suggest") {
      const last = recent.current
      const input =
        last?.isConnected && (last.classList.contains("slug") || last.id === "b-" + active?.id)
          ? last
          : document.getElementById("b-" + active?.id)
      if (input instanceof HTMLTextAreaElement)
        requestAnimationFrame(() => {
          if (!input.isConnected || document.querySelector('[aria-modal="true"]')) return
          input.focus()
          show(input, true)
        })
    } else {
      const input = recent.current
      const current =
        input?.isConnected &&
        (input.classList.contains("slug")
          ? input.value === scene.heading
          : input.id === "b-" + active?.id && input.value === active?.text)
      const seed =
        id === "selection" &&
        current &&
        input.value.slice(input.selectionStart, input.selectionEnd).trim() === selection?.text
          ? selection
          : undefined
      manage({ learned: writingWords(project), seed })
    }
  }
  const hide = () => {
    manage(undefined)
    const input = recent.current
    if (input)
      requestAnimationFrame(() => {
        if (
          input.isConnected &&
          input.closest(".manuscript .screenplay") &&
          !document.querySelector('[aria-modal="true"]')
        )
          input.focus({ preventScroll: true })
      })
  }
  return {
    events: {
      onFocusCapture: focus,
      onBlurCapture: (e: FocusEvent<HTMLDivElement>) => {
        focus(e)
        composing.current = false
        close()
      },
      onCompositionStartCapture: () => {
        composing.current = true
        close()
      },
      onCompositionEndCapture: () => {
        composing.current = false
      },
      onPointerDownCapture: close,
      onKeyDownCapture: keys,
      // Batch suggestion changes with the field's onChange. Closing the
      // list during capture can restore the old controlled value before
      // the new text reaches the editor.
      onInput: typed,
    },
    menu: (
      <Menu
        style="tool wc-trigger"
        label={t("wcSuggest")}
        items={[
          { id: "suggest", label: t("wcPrompt"), icon: <ListFilter />, disabled: !!selection },
          { id: "vocabulary", label: t("wcTitle"), icon: <NotebookPen /> },
          { id: "selection", label: t("wcAction"), icon: <BookPlus />, disabled: !selection },
        ]}
        select={menuCommand}
      >
        <BookA />
      </Menu>
    ),
    overlay: (
      <>
        {live && (matches.length > 0 || live.manual) && (
          <SuggestionList
            input={live.input}
            caret={live.caret}
            rows={matches}
            cursor={cursor}
            accept={accept}
            dismiss={close}
          />
        )}
        {manager && (
          <Suspense fallback={<Spinner aria-label={t("loading")} />}>
            <WritingVocabulary
              project={project}
              {...manager}
              close={hide}
              save={(terms) => {
                change({ ...project, writingTerms: terms.length ? terms : undefined })
                hide()
              }}
            />
          </Suspense>
        )}
      </>
    ),
  }
}
