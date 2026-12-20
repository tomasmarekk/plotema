import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { ArrowLeft, ArrowRight, ArrowRightToLine, Check, CopyPlus, X } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Icon, Popup } from "./ui"
import { Projects, Review, Roster } from "./CastCopyPanels"
import {
  catalog,
  conflicts,
  copyLimit,
  copyMediaLimit,
  mediaBytes,
  copyPlan,
  eligibleLinks,
  hasChanges,
  focusAfterCopy,
  type ApplyCopy,
  type CastSource,
  type Choices,
  type CopyResult,
} from "./castCopyModel"
import type { Project, Summary } from "./model"
import type { Entry } from "./projectAccess"
import "./castCopy.css"

type Props = {
  project: Project
  flush: () => Promise<Project>
  apply: ApplyCopy
  close: () => void
  done: (id: string, saved: Project) => void
}

export default function CastCopy({ project, flush, apply, close, done }: Props) {
  const t = useT()
  const [available, setAvailable] = useState<Summary[]>([])
  const [destination, setDestination] = useState<Project>()
  const [source, setSource] = useState<CastSource>()
  const [choices, setChoices] = useState<Choices>(() => new Map())
  const [chosen, mark] = useState<string[]>([])
  const [preview, setPreview] = useState<CopyResult>()
  const [leaving, leave] = useState<"dismiss" | "back">()
  const [busy, wait] = useState(true),
    [error, warn] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const step = preview ? "review" : source ? "select" : "source"
  const local = useMemo(() => catalog(destination ?? project), [destination, project])
  const book = useMemo(() => source && catalog(source), [source])
  const collisions = useMemo(
    () => conflicts(choices, (destination ?? project).characters),
    [choices, destination, project],
  )
  const links = useMemo(
    () => eligibleLinks(source?.relationships ?? [], destination?.relationships ?? [], choices, chosen),
    [source, destination, choices, chosen],
  )
  const bytes = useMemo(() => (book ? mediaBytes(choices, book) : 0), [choices, book])
  const over = bytes > copyMediaLimit
  const changed = !!chosen.length || [...choices.values()].some(hasChanges)
  const code = (error as Failure)?.code
  const stale =
    code === "conflict" ||
    code === "staleEdit" ||
    (!!destination && destination.revision !== project.revision)
  const ready = !over && !busy && !stale && code !== "forbidden" && !collisions.invalid.size && changed
  useEffect(() => {
    let live = true
    wait(true)
    warn(undefined)
    Promise.all([flush(), call<(Summary | Entry)[]>("list")])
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

  function change(next: Choices) {
    warn(undefined)
    // A selected edge must not silently move to a new pair of characters.
    if (chosen.length) {
      const ids = new Set<string>()
      for (const [id, c] of next) if (choices.get(id)?.targetId === c.targetId) ids.add(id)
      const keep = new Set(
        links.filter((r) => ids.has(r.link.from) && ids.has(r.link.to)).map((r) => r.link.id),
      )
      mark(chosen.filter((id) => keep.has(id)))
    }
    setChoices(next)
  }
  function exit(where: "dismiss" | "back", discard = false) {
    if (busy) return
    if (choices.size && !discard) {
      leave(where)
      return
    }
    if (where === "dismiss") {
      close()
      return
    }
    leave(undefined)
    setSource(undefined)
    setPreview(undefined)
    change(new Map())
    retry((n) => n + 1)
  }

  async function pick({ id, revision }: Summary) {
    if (busy) return
    warn(undefined)
    wait(true)
    try {
      const data = await call<CastSource>("castCopySource", { id, revision })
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
      const plan = copyPlan(source, choices, chosen)
      if (!preview) {
        setPreview(
          await call<CopyResult>("castCopyPreview", {
            id: head.id, revision: head.revision, paged: head.paged, ...plan,
          }),
        )
      } else {
        const saved = await apply(head.revision, plan)
        done(focusAfterCopy(plan.characters[0], head, saved), saved)
      }
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }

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
        <Modal.Dialog className="cc-dialog" aria-busy={busy} data-step={step}>
          <Modal.Header>
            <CopyPlus />
            <Modal.Heading ref={heading} tabIndex={-1}>
              {t("ccOpen")}
            </Modal.Heading>
            <span className="spacer" />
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
                  <span>#{source.revision}</span>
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
          {bytes > 0 && !preview && (
            <div className="cc-bytes" data-over={over} role={over ? "alert" : "status"}>
              {t("castMedia")} ·{" "}
              {bytes < 104858
                ? Math.ceil(bytes / 1024) + " KiB"
                : Math.ceil((bytes * 10) / (1024 * 1024)) / 10 + " MiB"}{" "}
              / 128 MiB
            </div>
          )}
          <Modal.Body key={step} inert={busy}>
            {!source ? (
              destination ? (
                <Projects items={available} pick={pick} />
              ) : (
                busy && <Spinner />
              )
            ) : (
              book && (
                <>
                  {preview ? (
                    <Review
                      preview={preview}
                      source={book}
                      local={local}
                      choices={choices}
                      existing={destination?.relationships ?? []}
                    />
                  ) : (
                    <Roster
                      people={source.characters}
                      source={book}
                      local={local}
                      choices={choices}
                      {...collisions}
                      change={change}
                      links={links}
                      chosen={chosen}
                      mark={mark}
                    />
                  )}
                </>
              )
            )}
          </Modal.Body>
          {!!(error || stale) && (
            <p className="cc-error" role="alert">
              {stale ? t("ccStale") : failure(t, error)}
            </p>
          )}
          <Modal.Footer>
            {source && (
              <Button
                size="sm"
                variant="ghost"
                isDisabled={busy}
                onPress={() => {
                  if (preview) {
                    setPreview(undefined)
                    warn(undefined)
                  } else exit("back")
                }}
              >
                <ArrowLeft />
                {t("back")}
              </Button>
            )}
            {source && (
              <span className="cc-count" aria-live="polite">
                <strong>
                  {t("characters")} · {choices.size}
                </strong>
                <span>
                  {t("castRelationships")} · {chosen.length}
                </span>
              </span>
            )}
            <span className="spacer" />
            {busy && <Spinner size="sm" />}
            {!source && !!error && (
              <Button size="sm" isDisabled={busy} onPress={() => retry((n) => n + 1)}>
                {t("retry")}
              </Button>
            )}
            {!source && (
              <Button variant="ghost" size="sm" isDisabled={busy} onPress={close}>
                {t("cancel")}
              </Button>
            )}
            {source && (
              <>
                {!error && (
                  <span className="cc-notice" aria-live="polite">
                    {collisions.invalid.size
                      ? t("ccBad")
                      : chosen.length >= copyLimit
                        ? t("ccLimit")
                        : choices.size && !changed
                          ? t("ccUnchanged")
                          : ""}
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
                      {t("findChange")}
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
              <p>
                {t("characters")} · {choices.size}　{t("castRelationships")} · {chosen.length}
              </p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
