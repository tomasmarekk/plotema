import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { Button, Dropdown } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  BookOpenText,
  Check,
  ChevronDown,
  Download,
  Ellipsis,
  FileCode2,
  Languages,
  LockKeyhole,
  MessageSquare,
  MessageSquarePlus,
  Moon,
  RotateCcw,
  Sun,
  Type,
  Upload,
  X,
} from "lucide-react"
import { readRoute, type Payload, type Route } from "./offline"
import { FeedbackList, FeedbackForm, ConfirmFeedback, type Feedback, type Draft } from "./Feedback"
import "./reader.css"

type Row = { id: string; text: string; fallback: boolean }
type Entry = { title: string; text: string; step: number; outcome: "active" | "completed" | "failed" }
type View = {
  title: string
  depth: number
  locale: string
  status: "playing" | "ending" | "blocked"
  limit: boolean
  lines: (Row & { kind: string; speaker: string })[]
  choices: Row[]
  notes: Feedback[]
  sceneId: string
  journal: Entry[]
}
type Story = {
  title: string
  revision: number
  sha256: string
  locales: string[]
  characters: { id: string; name: string }[]
  view: View
}
type Program = {
  memory: WebAssembly.Memory
  plotema_input: (size: number) => number
  plotema_output: () => number
  plotema_run: () => number
}
function bytes(id: string) {
  const s = atob(document.getElementById(id)!.textContent!)
  return Uint8Array.from(s, (ch) => ch.charCodeAt(0))
}
async function start(data: Payload) {
  const { instance } = await WebAssembly.instantiate(bytes("wasm"))
  const program = instance.exports as unknown as Program
  const encoder = new TextEncoder(),
    decoder = new TextDecoder()
  function call<T>(request: string): T {
    const input = encoder.encode(request)
    const start = program.plotema_input(input.length)
    if (!start) throw Error("invalid")
    new Uint8Array(program.memory.buffer, start, input.length).set(input)
    const size = program.plotema_run()
    const reply = JSON.parse(
      decoder.decode(new Uint8Array(program.memory.buffer, program.plotema_output(), size)),
    )
    if (reply.error) throw Error(reply.error)
    return reply
  }
  const info = call<Story>(data.story)
  if (info.sha256 !== data.sha256) throw Error("mismatch")
  document.title = info.title
  return { info, cast: new Map(info.characters.map((c) => [c.id, c.name])), call }
}
type Runtime = Awaited<ReturnType<typeof start>>
const data: Payload = JSON.parse(document.getElementById("story")!.textContent!)
const t = data.words
document.documentElement.lang = data.language
const outcomes = { active: t.objActive, completed: t.objCompleted, failed: t.objFailed }

function download(name: string, blob: Blob) {
  const a = document.createElement("a")
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}
function formatLanguage(tag: string) {
  try {
    return new Intl.DisplayNames([tag], { type: "language" }).of(tag) || tag
  } catch {
    return tag
  }
}

function Tools({
  label,
  children,
  items,
  action,
}: {
  label: string
  children: ReactNode
  items: [string, string, ReactNode][]
  action: (key: string) => void
}) {
  return (
    <Dropdown>
      <Button size="sm" variant="ghost" aria-label={label}>
        {children}
      </Button>
      <Dropdown.Popover>
        <Dropdown.Menu aria-label={label} onAction={(id) => action(String(id))}>
          {items.map(([key, name, icon]) => (
            <Dropdown.Item key={key} id={key} textValue={name}>
              {icon}
              {name}
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

function Reader({ runtime }: { runtime: Runtime }) {
  const { info, cast, call } = runtime
  const [view, render] = useState(info.view)
  const [dark, theme] = useState(true)
  const [large, enlarge] = useState(false)
  const [panel, show] = useState<"journal" | "feedback">()
  const journal = panel === "journal"
  const feedback = panel === "feedback"
  const [draft, compose] = useState<Draft>()
  const [remove, confirmRemoval] = useState<number>()
  const [replace, confirmLoad] = useState<File>()
  const [dirty, mark] = useState(false)
  const [focus, highlight] = useState<string>()
  const [error, warn] = useState("")
  const [busy, wait] = useState(false)
  const [limit, more] = useState(160)
  const file = useRef<HTMLInputElement>(null)
  const scrollBeforePanel = useRef(0)
  function togglePanel(next: typeof panel) {
    if (matchMedia("(max-width:890px)").matches) {
      if (next !== panel) {
        if (!panel) scrollBeforePanel.current = window.scrollY
        window.scrollTo(0, 0)
      } else {
        const y = scrollBeforePanel.current
        requestAnimationFrame(() => window.scrollTo(0, y))
      }
    }
    show(next === panel ? undefined : next)
  }
  const title = useRef<HTMLHeadingElement>(null)
  const size = view.lines.length
  const toggleJournal = () => togglePanel("journal")
  const toggleFeedback = () => togglePanel("feedback")
  useEffect(() => {
    if (!dirty && !draft) return
    const confirm = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", confirm)
    return () => window.removeEventListener("beforeunload", confirm)
  }, [dirty, draft])
  const moved = useRef(false)
  const choices = view.choices
  const canChoose = !busy && size <= limit && !view.limit
  useEffect(() => {
    if (error) window.scrollTo(0, 0)
  }, [error])
  useLayoutEffect(() => {
    if (!moved.current) return
    moved.current = false
    window.scrollTo(0, 0)
    title.current?.focus({ preventScroll: true })
    if (focus) document.querySelector("[data-feedback-focus]")?.scrollIntoView({ block: "center" })
  }, [view, focus])
  function action(request: object, move = true) {
    const next = call<View>(JSON.stringify(request))
    moved.current = move
    if (move) {
      show(undefined)
      highlight(undefined)
      more(160)
    }
    warn("")
    render(next)
  }
  function change(request: object, move = true) {
    if (busy) return
    try {
      action(request, move)
    } catch {
      warn(t.rdInvalid)
    }
  }
  function add(kind: Draft["kind"], row?: Row) {
    compose({
      kind,
      target: row?.id ?? view.sceneId,
      tag: "comment",
      body: "",
      step: view.depth,
      locale: view.locale,
      context: {
        title: view.title,
        sceneId: view.sceneId,
        excerpt: row ? row.text || t.continue : "",
        fallback: !!row?.fallback,
      },
    })
  }
  function bubble(kind: "line" | "choice", row: Row, i: number) {
    if (!feedback) return null
    return (
      <Button
        size="sm"
        isIconOnly
        variant="ghost"
        className="rd-bubble"
        isDisabled={busy}
        aria-label={t.noteAdd + " · " + (kind === "line" ? t.line : t.objChoice) + " " + (i + 1)}
        onPress={() => add(kind, row)}
      >
        <MessageSquarePlus />
      </Button>
    )
  }
  function jump(visit: number) {
    const note = view.notes[visit]
    try {
      const next = call<View>(JSON.stringify({ visit }))
      moved.current = true
      highlight(note.kind === "scene" ? undefined : note.target)
      more(
        note.kind === "line"
          ? Math.max(160, next.lines.findIndex((row) => row.id === note.target) + 1)
          : note.kind === "choice"
            ? next.lines.length
            : 160,
      )
      if (matchMedia("(max-width:890px)").matches) show(undefined)
      warn("")
      render(next)
    } catch {
      warn(t.rdInvalid)
    }
  }
  async function load(f: File) {
    wait(true)
    try {
      const route = await readRoute(f, info.sha256, info.locales)
      action({ load: route })
      mark(false)
      if (route.notes) show("feedback")
    } catch (e) {
      warn(e instanceof Error && e.message === "mismatch" ? t.rdWrong : t.rdInvalid)
    } finally {
      wait(false)
    }
  }
  function save() {
    const route = call<Route>(JSON.stringify("save"))
    mark(false)
    download(
      "playtest-r" + info.revision + "-" + view.depth + ".json",
      new Blob([JSON.stringify(route)], { type: "application/json" }),
    )
  }
  useLayoutEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        !canChoose ||
        draft ||
        replace ||
        remove !== undefined ||
        e.target instanceof HTMLTextAreaElement ||
        e.defaultPrevented ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        e.repeat ||
        document.querySelector('[role="menu"]')
      )
        return
      if (!/^[1-9]$/.test(e.key)) return
      const target = choices[Number(e.key) - 1]
      if (target) {
        e.preventDefault()
        change({ choose: target.id })
      }
    }
    document.addEventListener("keydown", key)
    return () => document.removeEventListener("keydown", key)
  })
  const rewind = (rewind: number) => change({ rewind })
  const source = (fallback: boolean) => (fallback ? <small className="original">{t.revSource}</small> : null)
  const locales = ["", ...info.locales]
  return (
    <>
      <header>
        <div className="reader-actions">
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            isDisabled={!view.depth || busy}
            onPress={() => rewind(view.depth - 1)}
            aria-label={t.back}
          >
            <ArrowLeft />
          </Button>
          <strong dir="auto">{info.title}</strong>
          {info.locales.length > 0 && (
            <Tools
              label={t.language}
              items={locales.map((tag) => [
                tag || "-",
                tag ? formatLanguage(tag) : t.revSource,
                view.locale === tag ? <Check /> : null,
              ])}
              action={(tag) => change({ locale: tag === "-" ? "" : tag }, false)}
            >
              <Languages />
              <span className="wide">{view.locale || t.revSource}</span>
              <ChevronDown />
            </Tools>
          )}
          {!!view.journal.length && (
            <Button
              size="sm"
              variant={journal ? "secondary" : "ghost"}
              onPress={toggleJournal}
              aria-label={t.objJournal}
              aria-expanded={journal}
            >
              <BookOpen />
              <span className="wide">{t.objJournal}</span>
              {view.journal.length}
            </Button>
          )}
          <Button
            size="sm"
            variant={feedback ? "secondary" : "ghost"}
            aria-label={t.rdFeedback}
            aria-expanded={feedback}
            onPress={toggleFeedback}
          >
            <MessageSquare />
            <span className="wide">{t.rdFeedback}</span>
            {view.notes.length || null}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-label={t.rdSave}
            isDisabled={busy}
            onPress={save}
            data-dirty={dirty || undefined}
          >
            <Download />
            <span className="wide">{t.rdSave}</span>
          </Button>
          <Tools
            label={t.settings}
            items={[
              ["load", t.rdLoad, <Upload />],
              ["restart", t.rtRestart, <RotateCcw />],
              ["size", t.rdSize, large ? <Check /> : <Type />],
              ["theme", dark ? t.light : t.dark, dark ? <Sun /> : <Moon />],
              ["source", t.source + " · AGPL-3.0", <FileCode2 />],
            ]}
            action={(id) => {
              if (id === "load") file.current?.click()
              if (id === "restart") rewind(0)
              if (id === "size") enlarge(!large)
              if (id === "theme") {
                document.documentElement.className = dark ? "light" : "dark"
                theme(!dark)
              }
              if (id === "source")
                download(
                  "plotema-reader-source.tar.gz",
                  new Blob([bytes("source")], { type: "application/gzip" }),
                )
            }}
          >
            <Ellipsis />
          </Tools>
        </div>
        <input
          type="file"
          hidden
          ref={file}
          accept="application/json,.json"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ""
            if (f) dirty ? confirmLoad(f) : void load(f)
          }}
        />
      </header>
      {error && (
        <div role="alert">
          {error}
          <Button isIconOnly size="sm" variant="ghost" aria-label={t.close} onPress={() => warn("")}>
            <X />
          </Button>
        </div>
      )}
      {draft && (
        <FeedbackForm
          t={t}
          draft={draft}
          close={() => compose(undefined)}
          save={(annotate) => {
            try {
              action({ annotate }, false)
              mark(true)
              compose(undefined)
              return true
            } catch {
              return false
            }
          }}
        />
      )}
      {remove !== undefined && (
        <ConfirmFeedback
          t={t}
          text={t.rdRemove}
          label={t.delete}
          close={() => confirmRemoval(undefined)}
          confirm={() => {
            change({ remove }, false)
            mark(true)
            confirmRemoval(undefined)
          }}
        />
      )}
      {replace && (
        <ConfirmFeedback
          t={t}
          text={t.rdReplace}
          label={t.rdLoad}
          close={() => confirmLoad(undefined)}
          confirm={() => {
            void load(replace)
            confirmLoad(undefined)
          }}
        />
      )}
      <div className="page" data-panel={panel}>
        {feedback && (
          <FeedbackList
            t={t}
            notes={view.notes}
            busy={busy}
            add={() => add("scene")}
            close={toggleFeedback}
            jump={jump}
            remove={confirmRemoval}
            edit={(index) => compose({ ...view.notes[index], index })}
          />
        )}
        {journal && (
          <aside>
            <h2>
              <BookOpen />
              {t.objJournal}
              <Button size="sm" variant="ghost" isIconOnly aria-label={t.close} onPress={toggleJournal}>
                <X />
              </Button>
            </h2>
            {view.journal
              .slice()
              .reverse()
              .map((item, i) => (
                <section key={i}>
                  <small>{outcomes[item.outcome]}</small>
                  <h3 dir="auto">{item.title}</h3>
                  <p dir="auto">{item.text}</p>
                  {item.step < view.depth && (
                    <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => rewind(item.step)}>
                      <ArrowUpRight />
                      {t.back} · {item.step + 1}
                    </Button>
                  )}
                </section>
              ))}
          </aside>
        )}
        <article data-large={large || undefined} lang={view.locale || undefined}>
          <div className="eyebrow">
            <BookOpenText />
            {t.rtTrace} · {String(view.depth + 1).padStart(2, "0")}
          </div>
          <h1 dir="auto" tabIndex={-1} ref={title}>
            {view.title || info.title}
          </h1>
          <div className="script">
            {view.lines.slice(0, limit).map((row, i) => {
              const previous = view.lines[i - 1]
              const speaker = cast.get(row.speaker)
              const cue = speaker && previous?.speaker !== row.speaker
              const direction = row.kind === "parenthetical" && !row.text.trim().startsWith("(")
              return (
                <div key={row.id} className={row.kind} data-feedback-focus={row.id === focus || undefined}>
                  {bubble("line", row, i)}
                  {cue && <b dir="auto">{speaker}</b>}
                  <p dir="auto">
                    {direction ? "(" + row.text + ")" : row.text}
                    {source(row.fallback)}
                  </p>
                </div>
              )
            })}
          </div>
          {limit < size ? (
            <Button variant="secondary" onPress={() => more(limit + 160)}>
              {t.continue} · {limit} / {size}
            </Button>
          ) : view.status === "playing" && !view.limit ? (
            <section className="choices" aria-label={t.choices}>
              <h2>{t.choices}</h2>
              {choices.map((choice, i) => (
                <div
                  className="rd-choice"
                  key={choice.id}
                  data-feedback-focus={choice.id === focus || undefined}
                >
                  <Button
                    variant="secondary"
                    className="option"
                    isDisabled={busy}
                    onPress={() => change({ choose: choice.id })}
                  >
                    <kbd aria-hidden>{i + 1}</kbd>
                    <span dir="auto">
                      {choice.text || t.continue}
                      {source(choice.fallback)}
                    </span>
                    <ArrowRight aria-hidden />
                  </Button>
                  {bubble("choice", choice, i)}
                </div>
              ))}
            </section>
          ) : (
            <section className="end">
              <h2>
                {view.status === "ending" ? <Check /> : <LockKeyhole />}
                {view.status === "ending" ? t.ending : view.limit ? t.rdLimit : t.rtNoMore}
              </h2>
              <div>
                {view.depth > 0 && (
                  <Button isDisabled={busy} variant="secondary" onPress={() => rewind(0)}>
                    <RotateCcw />
                    {t.rtRestart}
                  </Button>
                )}
                <Button isDisabled={busy} onPress={save}>
                  <Download />
                  {t.rdSave}
                </Button>
              </div>
            </section>
          )}
          <footer>
            <span>{t.rdHelp}</span>
            <span>
              Plotema · {t.revision} {info.revision}
            </span>
          </footer>
        </article>
      </div>
    </>
  )
}
start(data)
  .then((runtime) => createRoot(document.getElementById("reader")!).render(<Reader runtime={runtime} />))
  .catch(() => {
    document.getElementById("loading")!.textContent = t.rdInvalid
  })
