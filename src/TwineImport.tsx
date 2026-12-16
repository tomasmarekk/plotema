import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, TextArea } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  FileText,
  Flag,
  GitBranch,
  Link2Off,
  Pencil,
  TriangleAlert,
  Users,
  Waypoints,
} from "lucide-react"
import { call, desktop } from "./api"
import { failure, useT } from "./i18n"
import type { Project } from "./model"
import { Lookup } from "./KnowledgeEditor"
import { fold } from "./navigation"
import { Field, Icon, Popup } from "./ui"
import { useLargePaste } from "./useLargePaste"
import { Windowed } from "./Windowed"
import {
  analyze,
  countNames,
  explain,
  reconcile,
  sample,
  validName,
  type Decisions,
  type Preview,
  type Source,
  type Story,
} from "./twineModel"
import { Check, Destination, Edit, Filter, Names, Review } from "./TwineDialogs"
import "./twine-import.css"

type Props = { file?: File; save: (p: Project) => Promise<void>; close: () => void; comparing?: boolean }
const limit = 6 * 1024 * 1024
type Session = { source: Source; story: Story }
type Dialog = "cast" | "threads" | "edit" | "review" | "discard" | { target: string }

export default function TwineImport({ file, save, close, comparing }: Props) {
  const t = useT()
  const [paste, write] = useState("")
  const [error, warn] = useState("")
  const [archive, list] = useState<{ source: Source; titles: string[] }>()
  const [selection, select] = useState("")
  const [session, open] = useState<Session>()
  const field = useLargePaste(write, limit, () => warn(t("twLimit")))
  if (session)
    return (
      <Desk initial={session} file={file} save={save} comparing={comparing} close={() => open(undefined)} />
    )
  return (
    <Popup
      title={t(file ? "twImport" : "twPaste")}
      close={
        archive
          ? () => {
              list(undefined)
              select("")
              warn("")
            }
          : close
      }
      button={t("twPreview")}
      disabled={archive ? !selection : !file && !paste.trim()}
      submit={async () => {
        warn("")
        const blob = file ?? new Blob([paste])
        if (blob.size > limit) return warn(t("twLimit"))
        try {
          const source: Source = archive
            ? { ...archive.source, story: Number(selection) }
            : {
                text: new TextDecoder("utf-8", { fatal: true }).decode(await blob.arrayBuffer()),
                format: file && /\.html?$/i.test(file.name) ? "html" : "twee",
              }
          const { titles, story } = await call<Preview>("twineRead", source)
          if (story) open({ source, story })
          else list({ source, titles })
        } catch (e) {
          warn(e instanceof TypeError ? t("twInvalid") : explain(t, e) || failure(t, e))
        }
      }}
    >
      {file ? (
        <div className="row">
          <FileText size={16} />
          <b className="ellipsis">{file.name}</b>
        </div>
      ) : (
        <>
          <TextArea
            ref={field}
            rows={10}
            className="tw-source"
            spellCheck={false}
            aria-label={t("twPaste")}
            value={paste}
            placeholder={":: Start\n[[Continue->Next]]\n\n:: Next"}
            onChange={(e) => {
              write(e.target.value)
              warn("")
            }}
          />
          <Button
            type="button"
            variant="secondary"
            isDisabled={!!paste}
            onPress={() => {
              write(sample)
              warn("")
            }}
          >
            {t("siSample")}
          </Button>
        </>
      )}
      {archive ? (
        <Lookup
          label={t("twStory")}
          rows={archive.titles.map((name, i) => ({
            id: String(i),
            label: i + 1 + " · " + (name || t("newProject")),
          }))}
          selected={selection}
          choose={(v) => {
            select(v)
            warn("")
          }}
        />
      ) : (
        <>
          <small>{t(comparing ? "cdHint" : "twHint")}</small>
          {!desktop && <small>{t("twServer")}</small>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Popup>
  )
}

function Desk({ file, initial, close, save, comparing }: Props & { initial: Session }) {
  const t = useT()
  const [{ source, story }, replace] = useState(initial)
  const [draft, set] = useState<Decisions>(() => ({
    title: story.title || file?.name.replace(/\.[^.]*$/, "") || t("newProject"),
    entry: story.entry,
    cast: new Map(),
    threads: new Map(Object.keys(story.tags).map((tag) => [tag, tag])),
    fixes: new Map(),
    position: story.passages.some((p) => p.position),
  }))
  const [dirty, mark] = useState(false)
  const [active, show] = useState(story.entry ?? 0)
  const [query, search] = useState("")
  const [issues, filter] = useState(false)
  const [pane, switchTo] = useState("twPreview")
  const [dialog, open] = useState<Dialog>()
  const pages = useRef<HTMLDivElement>(null)
  const report = useMemo(() => analyze(story, draft.entry, draft.fixes), [story, draft.entry, draft.fixes])
  const rows = useMemo(() => story.passages.map((p, i) => ({ id: String(i), label: p.name })), [story])
  const numberWidth = Math.max(3, String(rows.length).length) + "ch"
  const index = useMemo(
    () => story.passages.map((p, i) => ({ i, key: fold([p.name, ...p.tags, p.body].join(" ")) })),
    [story],
  )
  const affected = useMemo(() => new Set([...report.pending, ...report.notes, ...report.detached]), [report])
  const term = fold(query)
  const visible = index.filter(({ i, key }) => (!issues || affected.has(i)) && (!term || key.includes(term)))
  useLayoutEffect(() => {
    const list = pages.current
    if (list && list.clientHeight) {
      const row = list.querySelector("[aria-current]") as HTMLElement | null
      if (!row) list.scrollTop = 0
      else row.scrollIntoView({ block: "nearest" })
    }
  }, [active, query, issues, pane])
  const edited = new Set(source.edits?.map((e) => e.passage))
  const p = story.passages[active]
  const canReview = validName(draft.title) && draft.entry !== null && !report.unresolved.length
  function update(patch: Partial<Decisions>) {
    set({ ...draft, ...patch })
    mark(true)
  }
  function jump(i: number) {
    if (!visible.some((v) => v.i === i)) {
      filter(false)
      search("")
    }
    show(i)
    switchTo("twPreview")
  }
  const back = () => (dirty ? open("discard") : close())
  const dismiss = () => open(undefined)
  return (
    <>
      <Modal.Backdrop
        isOpen
        isKeyboardDismissDisabled={!!dialog}
        isDismissable={false}
        onOpenChange={(v) => {
          if (!v && !dialog) back()
        }}
      >
        <Modal.Container size="full" placement="center">
          <Modal.Dialog aria-label={t("twImport")} className="tw-desk">
            <header className="tw-top">
              <Icon label={t("back")} run={back}>
                <ArrowLeft />
              </Icon>
              <Waypoints size={17} />
              <strong className="ellipsis">{t("twImport")}</strong>
              <span className="ellipsis">
                {[file?.name ?? t("twPaste"), story.format].filter(Boolean).join(" · ")}
              </span>
              <Button size="sm" isDisabled={!canReview} onPress={() => open("review")}>
                {t("twReview")}
                <ArrowRight size={15} />
              </Button>
            </header>
            <nav className="tw-nav">
              {(["twPassages", "twPreview", "settings"] as const).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={key === pane ? "secondary" : "ghost"}
                  aria-pressed={pane === key}
                  onPress={() => switchTo(key)}
                >
                  {key === "settings" && !canReview && <TriangleAlert size={13} className="tw-amber" />}
                  {t(key)}
                </Button>
              ))}
            </nav>
            <div className="tw-columns" data-pane={pane}>
              <aside className="tw-index">
                <div className="tw-section">
                  <strong>{t("twPassages")}</strong>
                  <small>
                    {visible.length} / {rows.length}
                  </small>
                </div>
                <Filter label={t("twSearch")} value={query} change={search} />
                <Button
                  size="sm"
                  variant={issues ? "secondary" : "ghost"}
                  className="tw-issue"
                  aria-pressed={issues}
                  onPress={() => filter(!issues)}
                >
                  <TriangleAlert size={14} />
                  {t("twAttention")}
                  <small>{affected.size}</small>
                </Button>
                <div className="tw-pages" ref={pages}>
                  {!visible.length && <small>{t("noResults")}</small>}
                  <Windowed
                    size={24}
                    label={t("twPassages")}
                    items={visible}
                    cursor={{ index: visible.findIndex((v) => v.i === active), select: (v) => show(v.i) }}
                  >
                    {({ i }) => (
                      <Button
                        key={i}
                        variant="ghost"
                        className="tw-item"
                        aria-current={i === active ? "true" : undefined}
                        aria-label={rows[i].label}
                        onPress={() => jump(i)}
                      >
                        <small style={{ minWidth: numberWidth }}>
                          {draft.entry === i ? <Flag size={13} /> : i + 1}
                        </small>
                        <span dir="auto" className="ellipsis">
                          {rows[i].label}
                        </span>
                        {edited.has(i) && <Pencil aria-label={t("twEdit")} size={12} />}
                        {affected.has(i) ? (
                          <TriangleAlert className="tw-amber" size={13} aria-label={t("twAttention")} />
                        ) : (
                          <small>{story.passages[i].links.length || "–"}</small>
                        )}
                      </Button>
                    )}
                  </Windowed>
                </div>
              </aside>
              <section className="tw-preview" key={active}>
                <div className="tw-page">
                  <div className="tw-section">
                    <small>
                      {t("scene")} {String(active + 1).padStart(2, "0")}{" "}
                      {draft.entry === active && " · " + t("twStart")}
                    </small>
                    <Button variant="secondary" size="sm" onPress={() => open("edit")}>
                      <Pencil size={13} />
                      {t("twEdit")}
                    </Button>
                  </div>
                  <h2 dir="auto">{p.name}</h2>
                  {!!p.tags.length && (
                    <div className="tw-tags">
                      {p.tags.map((tag) => (
                        <span dir="auto" key={tag}>
                          {draft.threads.get(tag) ?? tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {report.detached.has(active) && <p className="tw-amber">{t("unreachable")}</p>}
                  {p.review ? (
                    <>
                      <p className="tw-amber">{t("twNotes")}</p>
                      <pre>{p.body}</pre>
                    </>
                  ) : (
                    <>
                      <div className="tw-script">
                        <Windowed items={p.lines} label={t("scene")} size={100}>
                          {(line, i) => {
                            const cue = line.cue && draft.cast.get(line.cue)
                            return cue ? (
                              <div className="tw-speech" key={i}>
                                <b dir="auto">{cue}</b>
                                <p dir="auto">{line.text.replace(/^[^:：]*[:：]/, "").trim()}</p>
                              </div>
                            ) : (
                              <p key={i} dir="auto">
                                {line.text}
                              </p>
                            )
                          }}
                        </Windowed>
                      </div>
                      {p.inline && <small>{t("twInline")}</small>}
                      {!!p.links.length && (
                        <div className="tw-links">
                          <strong>
                            {t("choices")} · {p.links.length}
                          </strong>
                          <Windowed items={p.links} label={t("choices")} size={32}>
                            {(link, i) => {
                              const dest = link.to ?? draft.fixes.get(link.target)
                              const fix = () => open({ target: link.target })
                              return (
                                <div key={i} className="tw-link">
                                  <Button
                                    variant="secondary"
                                    className="tw-choice"
                                    onPress={() => (dest == null ? fix() : jump(dest))}
                                  >
                                    <span dir="auto">{link.label}</span>
                                    {dest === undefined ? (
                                      <Link2Off className="tw-amber" size={15} />
                                    ) : (
                                      <ArrowRight size={14} />
                                    )}
                                    <small className={dest === undefined ? "tw-amber" : ""} dir="auto">
                                      {dest == null ? link.target : rows[dest].label}
                                      {dest === null ? " · " + t("twBlank") : ""}
                                    </small>
                                  </Button>
                                  {link.to === null && (
                                    <Icon label={t("twResolve") + " · " + link.target} run={fix}>
                                      <Pencil />
                                    </Icon>
                                  )}
                                </div>
                              )
                            }}
                          </Windowed>
                        </div>
                      )}
                      {!p.links.length && !p.lines.length && <small>{t("empty")}</small>}
                    </>
                  )}
                  {report.incoming[active].size > 0 && (
                    <div className="tw-incoming">
                      <small>
                        {t("incoming")} · {report.incoming[active].size}
                      </small>
                      <Windowed items={[...report.incoming[active]]} label={t("incoming")} size={16}>
                        {(i) => (
                          <Button key={i} variant="ghost" size="sm" onPress={() => jump(i)}>
                            <ArrowLeft size={13} />
                            <span className="ellipsis" dir="auto">
                              {rows[i].label}
                            </span>
                          </Button>
                        )}
                      </Windowed>
                    </div>
                  )}
                </div>
              </section>
              <aside className="tw-settings">
                <strong>{t("settings")}</strong>
                <Field label={t("title")} value={draft.title} change={(title) => update({ title })} />
                {!validName(draft.title) && <small className="tw-amber">{t("siBadName")}</small>}
                <Lookup
                  label={t("twStart")}
                  rows={rows}
                  selected={String(draft.entry ?? "")}
                  placeholder={t("twStart")}
                  choose={(v) => update({ entry: Number(v) })}
                />
                {draft.entry === null && (
                  <small className="tw-amber">
                    {t("twStart")} · {t("none")}
                  </small>
                )}
                {!comparing && story.passages.some((p) => p.position) && (
                  <Check value={draft.position} change={(position) => update({ position })}>
                    {t("twMap")}
                  </Check>
                )}
                <div className="tw-maps">
                  {(["cast", "threads"] as const).map((kind) => {
                    const cast = kind === "cast"
                    const total = Object.keys(cast ? story.cues : story.tags).length
                    const label = t(cast ? "characters" : "storylines")
                    return (
                      <Button
                        key={kind}
                        variant="secondary"
                        isDisabled={!total}
                        aria-label={label}
                        onPress={() => open(kind)}
                      >
                        {cast ? <Users size={15} /> : <GitBranch size={15} />}
                        <span className="ellipsis">{label}</span>
                        <small>
                          {countNames(draft[kind])} / {total}
                        </small>
                        <ChevronRight size={14} />
                      </Button>
                    )
                  })}
                  {!!Object.keys(story.cues).length && !draft.cast.size && <small>{t("twCast")}</small>}
                </div>
                {report.missing.size > 0 && (
                  <div className="tw-missing">
                    <div className="tw-section">
                      <strong>{t("twMissing")}</strong>
                      <small>{report.unresolved.length}</small>
                    </div>
                    <Windowed items={[...report.missing.keys()]} label={t("twMissing")} size={8}>
                      {(name) => (
                        <Button key={name} size="sm" variant="ghost" onPress={() => open({ target: name })}>
                          {draft.fixes.has(name) ? (
                            <Pencil size={13} />
                          ) : (
                            <Link2Off className="tw-amber" size={14} />
                          )}
                          <span dir="auto" className="ellipsis">
                            {name}
                          </span>
                          {draft.fixes.has(name) && (
                            <small className="ellipsis">
                              → {rows[draft.fixes.get(name) ?? -1]?.label ?? t("twBlank")}
                            </small>
                          )}
                          <small>×{report.missing.get(name)}</small>
                        </Button>
                      )}
                    </Windowed>
                    {!!report.unresolved.length && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          const fixes = new Map(draft.fixes)
                          for (const name of report.unresolved) fixes.set(name, null)
                          update({ fixes })
                        }}
                      >
                        {t("twBlanks")}
                      </Button>
                    )}
                  </div>
                )}
                <div className="tw-metrics">
                  {(
                    [
                      [t("choices"), report.choices],
                      [t("twDetached"), report.detached.size],
                      [t("twRaw"), report.notes.length],
                      [t("siIgnore"), story.excluded.length],
                      [t("twCode"), story.scripts + story.styles],
                    ] as const
                  ).map(
                    ([label, value], i) =>
                      (i < 2 || value > 0) && (
                        <div key={label} className="tw-section">
                          <span>{label}</span>
                          <b>{value}</b>
                        </div>
                      ),
                  )}
                </div>
              </aside>
            </div>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {dialog === "discard" && (
        <Popup title={t("twDiscard")} button={t("continue")} danger close={dismiss} submit={close}>
          {t("twReset")}
        </Popup>
      )}
      {(dialog === "cast" || dialog === "threads") && (
        <Names
          kind={dialog}
          story={story}
          draft={draft}
          close={dismiss}
          save={(value) => {
            update({ [dialog]: value })
            dismiss()
          }}
        />
      )}
      {dialog === "edit" && (
        <Edit
          index={active}
          source={source}
          story={story}
          close={dismiss}
          save={(next, story) => {
            replace({ source: next, story })
            update(reconcile(draft, story))
            dismiss()
          }}
        />
      )}
      {typeof dialog === "object" && (
        <Destination
          rows={rows}
          draft={draft}
          count={report.missing.get(dialog.target)!}
          target={dialog.target}
          close={dismiss}
          save={(v) => {
            update({ fixes: new Map(draft.fixes).set(dialog.target, v) })
            dismiss()
          }}
        />
      )}
      {dialog === "review" && canReview && (
        <Review
          story={story}
          source={source}
          draft={draft}
          report={report}
          close={dismiss}
          save={save}
          comparing={comparing}
        />
      )}
    </>
  )
}
