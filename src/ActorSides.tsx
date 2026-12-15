import { useState, useRef, useMemo, useEffect, useLayoutEffect } from "react"
import type { RefObject } from "react"
import { Button, Modal, Spinner, Input } from "@heroui/react"
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  FilePlus2,
  Files,
  FolderOpen,
  Save,
  Plus,
  Copy,
  Trash2,
  ArrowRight,
  AlertCircle,
  X,
  Search,
  RefreshCcw,
} from "lucide-react"
import { call } from "./api"
import { useT, useGridLabels, failure, type Translate } from "./i18n"
import { Popup, Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import { uid, type Project } from "./model"
import { Emphasized } from "./Emphasized"
import {
  type Excerpt,
  type SideRange,
  type SidesPlan,
  type SidesDraft,
  type SidesListing,
  sideScenes,
  sideSummary,
  validLabels,
  invalidSideField,
  compareSides,
} from "./sidesModel"
import { Builder, SideField } from "./SidesBuilder"
import { SidesProof } from "./SidesProof"
import "./sides.css"

export type SidesGuard = RefObject<((finish: () => void) => boolean) | null>
type Props = { character: string; close: () => void; flush: () => Promise<Project>; guard: SidesGuard }
type Dialog = "save" | "copy" | "delete" | "person" | "list" | "discard" | "review"
type Focus = { index: number; excerpt?: Excerpt }
function blank(project: Project, id: string, t: Translate): SidesPlan {
  const name = project.characters.find((c) => c.id === id)?.name ?? ""
  return {
    characterId: id,
    title: t("sdTitle"),
    role: invalidSideField(name, 64) ? "" : name,
    recipient: "",
    highlight: true,
    includeHeadings: false,
    revealCast: false,
    paper: "a4",
    excerpts: [],
  }
}
function issue(e: unknown) {
  return (e as { code?: string })?.code === "conflict" ? { code: "sdConflict" } : e
}

// Capture one saved revision on entry. The server checks that exact revision
// again for every save, preview and download.
export function ActorSides({ character, close, flush, guard }: Props) {
  const t = useT()
  const [project, load] = useState<Project>()
  const [error, warn] = useState<unknown>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let active = true
    flush().then(
      (p) => {
        if (active) load(p)
      },
      (e) => {
        if (active) warn(e)
      },
    )
    return () => {
      active = false
    }
  }, [flush, attempt])
  if (!project)
    return (
      <Popup title={t("sdTitle")} close={close}>
        {error ? (
          <>
            <p role="alert">{failure(t, error)}</p>
            <Button
              variant="secondary"
              onPress={() => {
                warn(null)
                retry((n) => n + 1)
              }}
            >
              {t("retry")}
            </Button>
          </>
        ) : (
          <Spinner aria-label={t("loading")} />
        )}
      </Popup>
    )
  return <Desk project={project} character={character} guard={guard} close={close} />
}

function Desk({ project: initial, character, guard, close }: Omit<Props, "flush"> & { project: Project }) {
  const [project, refresh] = useState(initial)
  const t = useT(),
    { id, revision } = project
  const [plan, set] = useState(() => blank(project, character, t))
  const [saved, remember] = useState<SidesDraft>()
  const [library, list] = useState<SidesListing[]>([])
  const [name, rename] = useState("")
  const [busy, wait] = useState(false)
  const [error, warn] = useState<unknown>()
  const [dialog, prompt] = useState<Dialog>()
  const [review, compare] = useState<{ draft?: SidesDraft; old: Project; current: Project }>()
  const [proof, preview] = useState(false)
  const [focus, setFocus] = useState<Focus>()
  const [q, query] = useState("")
  const [dirty, mark] = useState(false)
  const [session, reset] = useState(0)
  const lock = useRef(false),
    after = useRef<() => void>(() => {})
  const index = useMemo(() => sideScenes(project, plan.characterId), [project, plan.characterId])
  const summary = useMemo(() => sideSummary(index, plan), [index, plan])
  const ready = summary.valid && project.characters.some((c) => c.id === plan.characterId)
  const canSave = ready && validLabels(plan)
  const hide = () => {
    prompt(undefined)
    compare(undefined)
    query("")
  }
  function change(patch: Partial<SidesPlan>) {
    if (lock.current) return
    mark(true)
    warn(null)
    set((p) => ({ ...p, ...patch }))
  }
  function guardClose(next: () => void) {
    if (lock.current) return true
    if (!dirty) return false
    after.current = next
    prompt("discard")
    return true
  }
  function leave(next: () => void) {
    if (!guardClose(next)) next()
  }
  useLayoutEffect(() => {
    guard.current = guardClose
    const protect = (e: BeforeUnloadEvent) => {
      if (dirty || lock.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener("beforeunload", protect)
    return () => {
      guard.current = null
      window.removeEventListener("beforeunload", protect)
    }
  })
  async function run(operation: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    wait(true)
    warn(null)
    try {
      await operation()
    } catch (e) {
      warn(issue(e))
    } finally {
      lock.current = false
      wait(false)
    }
  }
  function enter(draft?: SidesDraft, current = project) {
    refresh(current)
    set(draft?.plan ?? blank(current, character, t))
    remember(draft)
    mark(!!draft && draft.revision !== current.revision)
    preview(false)
    setFocus(undefined)
    warn(null)
    reset((n) => n + 1)
    hide()
  }
  function drafts() {
    void run(async () => {
      const rows = await call<SidesListing[]>("sidesList", { id })
      list(rows)
      query("")
      prompt("list")
    })
  }
  function open(key: string) {
    hide()
    leave(
      () =>
        void run(async () => {
          const draft = await call<SidesDraft>("sidesGet", { id, key })
          const current = await call<Project>("get", { id })
          if (draft.revision === current.revision) {
            enter(draft, current)
            return
          }
          const old =
            draft.revision === revision
              ? project
              : await call<Project>("get", { id, revision: draft.revision })
          compare({ draft, old, current })
          prompt("review")
        }),
    )
  }
  function reviewCurrent() {
    void run(async () => {
      const current = await call<Project>("get", { id })
      compare({ old: project, current })
      prompt("review")
    })
  }
  function acceptReview() {
    if (!review) return
    if (review.draft) {
      enter(review.draft, review.current)
      return
    }
    // Update only this editor's working snapshot. The draft key and version
    // must still match on save, even after the underlying script advances.
    if (review.current.revision !== revision) {
      refresh(review.current)
      mark(true)
      preview(false)
      setFocus(undefined)
      reset((n) => n + 1)
    }
    hide()
  }
  function startSave(copy = false) {
    if (!canSave || lock.current) return
    rename(copy ? "" : (saved?.name ?? plan.role))
    prompt(copy ? "copy" : "save")
  }
  async function save() {
    const base = dialog === "copy" ? undefined : saved
    try {
      const draft = await call<SidesDraft>("sidesSave", {
        id,
        key: base?.key ?? uid(),
        version: base?.version ?? 0,
        revision,
        name: name.trim(),
        plan,
      })
      remember(draft)
      mark(false)
      warn(null)
      hide()
    } catch (e) {
      throw issue(e)
    }
  }
  function choose(characterId: string) {
    if (characterId !== plan.characterId) {
      // A replacement may be a different performer. Never reuse their
      // address or substitute an internal name for a chosen public alias.
      change({ characterId, role: "", recipient: "" })
      setFocus(undefined)
      reset((n) => n + 1)
    }
    hide()
  }
  function back() {
    if (lock.current || dialog) return
    if (proof) preview(false)
    else leave(close)
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (dialog || e.isComposing || e.defaultPrevented) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault()
        startSave()
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  })
  const lower = q.toLowerCase().trim()
  const people = project.characters.filter((c) =>
    [c.name, c.profile?.actor, c.profile?.aliases].some((s) => s?.toLowerCase().includes(lower)),
  )
  const items = library.filter((row) => row.name.toLowerCase().includes(lower))
  const title = dialog === "list" ? t("recDrafts") : t("character")
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy && !dialog}
      isKeyboardDismissDisabled={!!dialog || busy}
      onOpenChange={(v) => {
        if (!v) back()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="sd-desk" aria-label={t("sdTitle")}>
          <header className="row sd-head">
            <Icon label={t("back")} run={back} disabled={busy}>
              <ArrowLeft />
            </Icon>
            <Files className="sd-symbol" size={18} />
            <strong className="ellipsis">{t("sdTitle")}</strong>
            <small className="sd-meta ellipsis">
              {saved?.name ?? t("sdNew")} · {t("revision")} {revision}
            </small>
            {dirty ? (
              <span className="sd-unsaved" role="status" title={t("unsaved")}>
                {t("unsaved")}
              </span>
            ) : (
              saved && (
                <span className="sd-saved" role="status">
                  <Check size={13} />
                  {t("saved")}
                </span>
              )
            )}
            <span className="spacer" />
            {busy && <Spinner size="sm" aria-label={t("loading")} />}
            <Button variant="ghost" size="sm" aria-label={t("recDrafts")} isDisabled={busy} onPress={drafts}>
              <FolderOpen />
              <span>{t("recDrafts")}</span>
            </Button>
            <Menu
              style="tool"
              label={t("more")}
              select={(key) => {
                if (key === "new") leave(() => enter())
                if (key === "review") reviewCurrent()
                if (key === "delete") prompt("delete")
                if (key === "copy") startSave(true)
              }}
              items={[
                { id: "new", label: t("sdNew"), icon: <FilePlus2 />, disabled: busy },
                {
                  id: "review",
                  label: t("sdReview"),
                  icon: <RefreshCcw />,
                  disabled: busy || !plan.excerpts.length,
                },
                { id: "copy", label: t("sdNewCopy"), icon: <Copy />, disabled: busy || !canSave },
                {
                  id: "delete",
                  label: t("recDelete"),
                  icon: <Trash2 />,
                  disabled: busy || !saved,
                  danger: true,
                },
              ]}
            >
              <Ellipsis />
            </Menu>
            <Button
              size="sm"
              variant="secondary"
              aria-label={t("recSave")}
              isDisabled={busy || !canSave}
              onPress={() => startSave()}
            >
              <Save />
              <span>{t("recSave")}</span>
            </Button>
            <Button
              size="sm"
              variant={proof ? "secondary" : "primary"}
              aria-label={t(proof ? "sdScript" : "recPreview")}
              isDisabled={busy || (!proof && !ready)}
              onPress={() => preview(!proof)}
            >
              {proof ? <ChevronLeft /> : <Files />}
              <span>{t(proof ? "sdScript" : "recPreview")}</span>
            </Button>
          </header>
          {!!error && (
            <div className="row sd-banner" role="alert">
              <AlertCircle size={16} />
              {failure(t, error)}
              <span className="spacer" />
              <Icon label={t("close")} run={() => warn(null)}>
                <X />
              </Icon>
            </div>
          )}
          {proof ? (
            <SidesProof {...{ plan, summary, change, project, busy, run }} />
          ) : (
            <Builder
              key={session}
              {...{ plan, project, index, summary, focus, setFocus, change }}
              choose={() => {
                query("")
                prompt("person")
              }}
            />
          )}
          {(dialog === "save" || dialog === "copy") && (
            <Popup
              key={dialog}
              title={t(dialog === "save" ? "recSave" : "sdNewCopy")}
              button={t(dialog === "save" ? "recSave" : "sdNewCopy")}
              disabled={invalidSideField(name, 96, true) || !canSave}
              close={hide}
              submit={save}
            >
              <SideField label={t("sdName")} value={name} update={rename} required focus limit={96} />
              <div className="sd-stamp">
                <small>{t("sdShared")}</small>
                <b>
                  {plan.title} · {plan.role}
                </b>
                <small>
                  {t("revision")} {revision} · {t("sdExcerpts")} {plan.excerpts.length} · {t("sdLines")}{" "}
                  {summary.lines}
                </small>
              </div>
            </Popup>
          )}
          {dialog === "delete" && saved && (
            <Popup
              danger
              title={t("sdDelete")}
              button={t("recDelete")}
              close={hide}
              submit={async () => {
                try {
                  await call("sidesDelete", { id, key: saved.key, version: saved.version })
                  enter()
                } catch (e) {
                  throw issue(e)
                }
              }}
            >
              <strong>{saved.name}</strong>
              {dirty && <p>{t("sdDiscard")}</p>}
            </Popup>
          )}
          {dialog === "discard" && (
            <Popup
              danger
              title={t("sdDiscard")}
              button={t("recDrop")}
              close={hide}
              submit={() => {
                hide()
                after.current()
              }}
            >
              <p>
                {saved?.name ?? plan.title} · {t("sdExcerpts")} {plan.excerpts.length}
              </p>
            </Popup>
          )}
          {(dialog === "person" || dialog === "list") && (
            <Popup title={title} close={hide}>
              <div className="row search">
                <Search size={14} />
                <Input
                  aria-label={title}
                  placeholder={title}
                  value={q}
                  onChange={(e) => query(e.target.value)}
                />
              </div>
              <div className="sd-drafts">
                {dialog === "person" ? (
                  <>
                    <Windowed items={people} size={35} label={title}>
                      {(c) => (
                        <Button
                          fullWidth
                          size="sm"
                          key={c.id}
                          variant={plan.characterId === c.id ? "secondary" : "ghost"}
                          onPress={() => choose(c.id)}
                        >
                          {c.name}
                          {c.profile?.actor && <small>{c.profile.actor}</small>}
                        </Button>
                      )}
                    </Windowed>
                    {!people.length && <p>{t("noResults")}</p>}
                  </>
                ) : (
                  <>
                    <Windowed items={items} size={24} label={title}>
                      {(row) => (
                        <Button
                          fullWidth
                          size="sm"
                          key={row.key}
                          variant={row.key === saved?.key ? "secondary" : "ghost"}
                          onPress={() => open(row.key)}
                        >
                          <div>
                            <strong>{row.name}</strong>
                            <small>
                              {project.characters.find((c) => c.id === row.characterId)?.name ?? t("removed")}{" "}
                              · {t("sdExcerpts")} {row.count} · {t("revision")} {row.revision}
                            </small>
                          </div>
                          <span className="spacer" />
                          {row.revision !== revision && <AlertCircle />}
                          <ArrowRight />
                        </Button>
                      )}
                    </Windowed>
                    {!items.length && <p>{t("noResults")}</p>}
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => {
                        hide()
                        leave(() => enter())
                      }}
                    >
                      <Plus />
                      {t("sdNew")}
                    </Button>
                  </>
                )}
              </div>
            </Popup>
          )}
          {dialog === "review" && review && (
            <Changes
              old={review.old}
              project={review.current}
              plan={review.draft?.plan ?? plan}
              name={review.draft?.name ?? saved?.name ?? t("sdNew")}
              local={!review.draft}
              close={hide}
              accept={acceptReview}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Reading({ project, range, label }: { project: Project; range?: SideRange; label: string }) {
  const t = useT()
  const names = useMemo(() => new Map(project.characters.map((c) => [c.id, c.name])), [project])
  return (
    <section>
      <strong>
        {label} · {t("revision")} {project.revision}
      </strong>
      {range ? (
        <div className="sd-before">
          <b>
            {range.source.number} · {range.source.scene.title}
          </b>
          <p>{range.source.scene.heading}</p>
          <Windowed
            label={label}
            size={25}
            items={range.source.scene.blocks.slice(range.first, range.last + 1)}
          >
            {(b, i) => (
              <div key={b.id}>
                <small>
                  {range.first + i + 1} · {b.kind === "dialogue" ? names.get(b.speaker) : t(b.kind)}
                </small>
                <p dir="auto">
                  <Emphasized text={b.text} emphasis={b.emphasis} />
                </p>
              </div>
            )}
          </Windowed>
        </div>
      ) : (
        <p className="sd-warn">{t("sdMissing")}</p>
      )}
    </section>
  )
}

function Changes({
  plan,
  name,
  local,
  old,
  project,
  close,
  accept,
}: {
  plan: SidesPlan
  name: string
  local: boolean
  old: Project
  project: Project
  close: () => void
  accept: () => void
}) {
  const t = useT(),
    grid = useGridLabels()
  const rows = useMemo(() => compareSides(old, project, plan), [old, project, plan])
  const changed = rows.map((r, i) => (r.changed ? i : -1)).filter((i) => i >= 0)
  const [index, show] = useState(changed[0] ?? 0)
  const [seen, track] = useState(new Set([index]))
  const select = (i: number) => {
    show(i)
    track((prev) => new Set([...prev, i]))
  }
  const current = rows[index]
  const next = changed.find((i) => !seen.has(i))
  return (
    <Popup
      wide
      title={t("sdReview") + " · " + name}
      button={t("sdApprove")}
      close={close}
      submit={accept}
      disabled={next !== undefined}
    >
      <p>{t(local ? "sdRefresh" : "sdOutdated")}</p>
      <div className="sd-review" key={index}>
        <div className="row">
          <Icon label={grid("previous")} run={() => select(index - 1)} disabled={!index}>
            <ChevronLeft />
          </Icon>
          <strong>
            {t("sdExcerpt")} {index + 1} / {rows.length}
          </strong>
          <Icon label={grid("next")} run={() => select(index + 1)} disabled={index >= rows.length - 1}>
            <ChevronRight />
          </Icon>
          <span className="spacer" />
          {next !== undefined ? (
            <Button size="sm" variant="secondary" onPress={() => select(next)}>
              {t("sdReview")} · {next + 1}
              <ChevronRight />
            </Button>
          ) : (
            <span className={current.changed ? "sd-warn" : ""}>
              {t(current.changed ? "sdChanged" : "sdSame")}
            </span>
          )}
        </div>
        <div className="sd-pair">
          <Reading project={old} range={current.before} label={t(local ? "sdExcerpt" : "sdCompare")} />
          <Reading project={project} range={current.after} label={t("notePresent")} />
        </div>
      </div>
    </Popup>
  )
}
