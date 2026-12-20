import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  ArrowRightToLine,
  Check,
  History as HistoryIcon,
  LibraryBig,
  X,
} from "lucide-react"
import type { Project, Summary } from "./model"
import type { Entry as Managed } from "./projectAccess"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Icon, Popup } from "./ui"
import { Projects } from "./CastCopyPanels"
import { CheckBox } from "./CastCopyFields"
import { copyMediaLimit } from "./castCopyModel"
import {
  book,
  empty,
  plan,
  totals,
  type ApplyWorld,
  type Source,
  type Receipt,
  type Picks,
} from "./worldCopyModel"
import { historyKey, recent, record, remember, restore, type History } from "./worldCopyHistory"
import { WorldTransfer, WorldReview } from "./WorldTransfer"
import "./castCopy.css"
import "./worldLibrary.css"

type Props = {
  project: Project
  username?: string
  flush: () => Promise<Project>
  apply: ApplyWorld
  close: () => void
  done: (result: Receipt) => void
}

export default function WorldLibrary({ project, username, flush, apply, close, done }: Props) {
  const t = useT()
  const key = historyKey(username, project.id)
  const [history, setHistory] = useState(() => recent(key))
  const [keep, setKeep] = useState(true)
  const [available, setAvailable] = useState<Summary[]>([])
  const [destination, setDestination] = useState<Project>()
  const [source, setSource] = useState<Source>()
  const [previous, setPrevious] = useState<Source>()
  const [lost, setLost] = useState(0)
  const [picks, setPicks] = useState(empty)
  const [preview, setPreview] = useState<Receipt>()
  const [leaving, leave] = useState<"dismiss" | "back">()
  const [busy, wait] = useState(true),
    [error, warn] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const step = preview ? "review" : source ? "select" : "source"
  const books = useMemo(
    () => ({
      source: book(source ?? {}),
      local: book(destination ?? project),
      previous: previous && book(previous),
    }),
    [source, destination, project, previous],
  )
  const stats = useMemo(() => totals(books, picks), [books, picks])
  const count = picks.templates.length + picks.entries.length + picks.locations.length
  const code = (error as Failure)?.code
  const stale =
    code === "conflict" ||
    code === "staleEdit" ||
    (!!destination && destination.revision !== project.revision)
  const problem = stats.over
    ? "wlibLimit"
    : stats.invalid.size
      ? "wlibBad"
      : count && !stats.changed
        ? "ccUnchanged"
        : undefined
  const ready =
    !!count && !busy && !stale && code !== "forbidden" && !problem && stats.bytes <= copyMediaLimit
  const visible = history.flatMap((h) => {
    const item = available.find((s) => s.id === h.sourceId && s.revision >= h.sourceRevision)
    return item && h.revision <= project.revision ? [{ h, item }] : []
  })
  useEffect(() => {
    let live = true
    wait(true)
    warn(undefined)
    Promise.all([flush(), call<(Summary | Managed)[]>("list")])
      .then(([saved, list]) => {
        if (!live) return
        setDestination(saved)
        setAvailable(list.filter((p) => p.id !== saved.id && (!("access" in p) || p.access !== "reviewer")))
      })
      .catch((e) => {
        if (live) warn(e)
      })
      .finally(() => {
        if (live) wait(false)
      })
    return () => {
      live = false
    }
  }, [attempt, flush])
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [step])

  function exit(where: "dismiss" | "back", discard = false) {
    if (busy) return
    if (count && !discard) {
      leave(where)
      return
    }
    if (where === "dismiss") {
      close()
      return
    }
    leave(undefined)
    setSource(undefined)
    setPrevious(undefined)
    setPicks(empty())
    setPreview(undefined)
    retry((n) => n + 1)
  }
  async function pick({ id, revision }: Summary, history?: History) {
    if (busy) return
    warn(undefined)
    wait(true)
    try {
      const [data, old] = await Promise.all([
        call<Source>("worldCopySource", { id, revision }),
        history && history.sourceRevision !== revision
          ? call<Source>("worldCopySource", { id, revision, atRevision: history.sourceRevision })
          : undefined,
      ])
      const match = history && restore({ ...books, source: book(data) }, history)
      setPicks(match?.picks ?? empty())
      setLost(match?.skipped ?? 0)
      setPrevious(history ? (old ?? data) : undefined)
      setSource(data)
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  async function advance() {
    if (!ready || !destination || !source) return
    wait(true)
    warn(undefined)
    try {
      const head = await flush()
      if (head.id !== destination.id || head.revision !== destination.revision) throw { code: "conflict" }
      const data = plan(source, picks)
      if (!preview) {
        const receipt = await call<Receipt>("worldCopyPreview", {
          id: head.id, revision: head.revision, paged: head.paged, ...data,
        })
        // Reuse the local scene and character labels already loaded by
        // the paged World editor. A transfer cannot change those records.
        if (head.paged) receipt.project = { ...head, ...receipt.project }
        setPreview(receipt)
      } else {
        const saved = await apply(head.revision, data)
        if (keep) remember(key, [record(source, data, saved), ...recent(key)])
        done(saved)
      }
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  function change(p: Picks) {
    if (!stale && code !== "forbidden") warn(undefined)
    setPicks(p)
  }
  const counts = (
    <span className="cc-count" aria-live="polite">
      <strong>
        {t("worldEntries")} · {picks.entries.length}
      </strong>
      <span>
        {t("locations")} · {picks.locations.length}
      </span>
      <span>
        {t("worldTemplates")} · {picks.templates.length}
      </span>
      {!!stats.links && (
        <span>
          {t("worldLinks")} · {stats.links}
        </span>
      )}
    </span>
  )
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v) exit("dismiss")
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="cc-shell">
        <Modal.Dialog className="cc-dialog wlib-dialog" aria-busy={busy} data-step={step}>
          <Modal.Header>
            <LibraryBig />
            <Modal.Heading ref={heading} tabIndex={-1}>
              {t("wlibOpen")}
            </Modal.Heading>
            <span className="spacer" />
            {busy && <Spinner size="sm" />}
            <Icon label={t("close")} disabled={busy} run={() => exit("dismiss")}>
              <X />
            </Icon>
          </Modal.Header>
          <div className="cc-path">
            {source && (
              <>
                <span>
                  <small>{t("ccSource")}</small>
                  <strong dir="auto" title={source.title}>
                    {source.title}
                  </strong>
                  <span>
                    {previous && <>#{previous.revision} → </>}#{source.revision}
                  </span>
                </span>
                <ArrowRightToLine />
              </>
            )}
            <span>
              <small>{t("ccLocal")}</small>
              <strong dir="auto" title={project.title}>
                {project.title}
              </strong>
              <span>#{project.revision}</span>
            </span>
          </div>
          {stats.bytes > 0 && (
            <div className="cc-bytes" data-over={stats.bytes > copyMediaLimit} role="status">
              {t("assets")} · {Math.ceil((stats.bytes * 100) / 1048576) / 100} / 128 MiB
            </div>
          )}
          <Modal.Body key={step} inert={busy}>
            {!source ? (
              destination && (
                <>
                  {visible.length > 0 && (
                    <section className="wlib-recent">
                      <h3>
                        <HistoryIcon />
                        {t("wlibHistory")}
                      </h3>
                      {visible.map(({ h, item }) => (
                        <div key={h.revision}>
                          <Button
                            variant="ghost"
                            aria-label={t("wlibAgain") + " · " + item.title}
                            onPress={() => pick(item, h)}
                          >
                            <strong dir="auto">{item.title}</strong>
                            <small>
                              #{h.sourceRevision} → #{h.revision}
                            </small>
                            <span>{t("wlibAgain")}</span>
                          </Button>
                          <Icon
                            label={t("wlibForget") + " · " + item.title + " #" + h.revision}
                            run={() => {
                              const next = history.filter((x) => x !== h)
                              if (remember(key, next)) setHistory(next)
                              else warn({ code: "storage" })
                            }}
                          >
                            <X />
                          </Icon>
                        </div>
                      ))}
                    </section>
                  )}
                  <Projects items={available} pick={pick} title={t("wlibChoose")} />
                </>
              )
            ) : preview ? (
              <>
                <div className="wlib-save">
                  <CheckBox label={t("wlibRemember")} checked={keep} change={setKeep}>
                    {t("wlibRemember")}
                  </CheckBox>
                </div>
                <WorldReview books={books} picks={picks} preview={preview} />
              </>
            ) : (
              <WorldTransfer
                source={source}
                books={books}
                lost={lost}
                invalid={stats.invalid}
                project={destination!}
                picks={picks}
                change={change}
              />
            )}
          </Modal.Body>
          {!!(error || stale) && (
            <p role="alert" className="cc-error">
              {stale ? t("wlibStale") : failure(t, error)}
            </p>
          )}
          <Modal.Footer>
            {source && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  isDisabled={busy}
                  onPress={() => {
                    if (preview) {
                      setPreview(undefined)
                      if (!stale) warn(undefined)
                    } else exit("back")
                  }}
                >
                  <ArrowLeft />
                  {t("back")}
                </Button>
                {counts}
              </>
            )}
            <span className="spacer" />
            {!source ? (
              <>
                {!!error && (
                  <Button size="sm" isDisabled={busy} onPress={() => retry((n) => n + 1)}>
                    {t("retry")}
                  </Button>
                )}
                <Button variant="ghost" size="sm" isDisabled={busy} onPress={close}>
                  {t("cancel")}
                </Button>
              </>
            ) : (
              <>
                {!error && problem && (
                  <span className="cc-notice" role="status">
                    {t(problem)}
                  </span>
                )}
                <Button className="cc-advance" size="sm" isDisabled={!ready} onPress={advance}>
                  {preview ? (
                    <>
                      <Check />
                      {t("ccReview")}
                    </>
                  ) : (
                    <>
                      {t("dvPreview")}
                      <ArrowRight />
                    </>
                  )}
                </Button>
              </>
            )}
          </Modal.Footer>
          {leaving && (
            <Popup
              title={t("ccLeave")}
              button={t("recDrop")}
              close={() => leave(undefined)}
              submit={() => exit(leaving, true)}
              danger
            >
              {counts}
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
