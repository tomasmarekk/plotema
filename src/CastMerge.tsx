import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Checkbox, Label, Modal, Radio, RadioGroup, Spinner } from "@heroui/react"
import { ArrowLeft, ArrowLeftRight, ArrowRight, Check, Combine, ListFilter, X } from "lucide-react"
import { call, type Failure } from "./api"
import { Portrait } from "./CastPortrait"
import { CastMergeReview } from "./CastMergeReview"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { failure, useT } from "./i18n"
import { Icon, Menu } from "./ui"
import {
  castIndex,
  matchesCast,
  mergeCandidates,
  mergeFields,
  sourcesFor,
  useSourceValues,
  valueOf,
  type CastPlan,
  type CastPreview,
  type Decisions,
  type Field,
} from "./castMergeModel"
import type { Credits } from "./castModel"
import type { Asset, Character, Project } from "./model"
import "./castMerge.css"

type Props<Saved> = {
  project: Project
  active: Character
  scan: boolean
  assets: Map<string, Asset>
  credits: ReadonlyMap<string, Credits | { lines: number; scenes: number }>
  flush: () => Promise<Pick<Project, "id" | "revision">>
  apply: (revision: number, plan: CastPlan) => Promise<Saved>
  close: (reload?: boolean) => void
  done: (id: string, saved: Saved) => void
}

type Directory = ReturnType<typeof castIndex>
type Roster = Pick<Props<unknown>, "assets" | "credits"> & { index: Directory }

function Identity({ c, assets, credits }: { c: Character } & Pick<Roster, "assets" | "credits">) {
  const t = useT(),
    stat = credits.get(c.id)
  const details = [c.profile?.role, c.profile?.actor].filter(Boolean).join(" · ")
  return (
    <span className="cm-identity">
      <Portrait character={c} assets={assets} />
      <span>
        <strong dir="auto">{c.name}</strong>
        {details && <span dir="auto">{details}</span>}
        <small>
          {t("lines")} {stat && "lines" in stat ? stat.lines : (stat?.spoken ?? 0)} · {t("scenes")}{" "}
          {stat && "scenes" in stat ? stat.scenes : (stat?.appearances.length ?? 0)}
        </small>
        <code dir="ltr">{c.id}</code>
      </span>
    </span>
  )
}

function Scan({ index, open, scan, ...rest }: Roster & { scan: boolean; open: (c: Character) => void }) {
  const t = useT()
  const [query, search] = useState("")
  const [only, toggle] = useState(scan && index.duplicates.size > 0)
  const rows = index.rows.filter(
    (row) => (!only || index.duplicates.has(row.person.id)) && matchesCast(row.search, query),
  )
  return (
    <section className="cm-scan cm-part">
      <h3>{t("cmKeep")}</h3>
      <div className="cm-filter">
        <WorldSearch label={t("cmSearch")} value={query} update={search} />
        <Button
          size="sm"
          variant={only ? "secondary" : "ghost"}
          onPress={() => toggle(!only)}
          aria-pressed={only}
        >
          <ListFilter />
          {t("cmCandidates")} · {index.duplicates.size}
        </Button>
      </div>
      {!rows.length && <p>{t(only && !index.duplicates.size ? "cmNoMatches" : "noResults")}</p>}
      <Windowed key={String(only) + query} label={t("characters")} items={rows} size={20}>
        {({ person }) => (
          <Button key={person.id} variant="ghost" className="cm-start" onPress={() => open(person)}>
            <Identity c={person} {...rest} />
            <span>{person.profile?.aliases}</span>
            <ArrowRight />
          </Button>
        )}
      </Windowed>
    </section>
  )
}

function Choose({
  index,
  people,
  pick,
  ...rest
}: Roster & { people: Character[]; pick: (p: Character[]) => void }) {
  const t = useT(),
    [primary, ...others] = people
  const candidates = useMemo(() => mergeCandidates(index, primary.id), [index, primary.id])
  const [query, search] = useState("")
  const [only, toggle] = useState(false)
  const [marked, setMarked] = useState(false)
  const chosen = new Set(others.map((c) => c.id))
  const matches = candidates.filter((r) => r.reason).length
  const shown = candidates.filter(
    (c) => (!only || c.reason) && (!marked || chosen.has(c.person.id)) && matchesCast(c.search, query),
  )
  const remove = (id: string) => pick(people.filter((c) => c.id !== id))
  return (
    <div className="cm-choose cm-columns">
      <section className="cm-primary cm-part">
        <h3>{t("cmKeep")}</h3>
        <Identity c={primary} {...rest} />
        <p>{t("cmKeepHint")}</p>
        <h3>
          {t("cmSelected")} · {others.length}
        </h3>
        {!others.length && <p>{t("cmEmpty")}</p>}
        {others.length >= 100 && <p className="cm-warn">{t("cmLimit")}</p>}
        <Windowed label={t("cmSource")} items={others} size={10}>
          {(c) => (
            <div key={c.id} className="cm-chosen">
              <Identity c={c} {...rest} />
              <Icon
                label={t("cmSwitch") + " · " + c.name}
                run={() => pick([c, ...people.filter((p) => p.id !== c.id)])}
              >
                <ArrowLeftRight />
              </Icon>
              <Icon label={t("cmRemove") + " · " + c.name} run={() => remove(c.id)}>
                <X />
              </Icon>
            </div>
          )}
        </Windowed>
      </section>
      <section className="cm-roster cm-part">
        <WorldSearch label={t("cmSearch")} value={query} update={search} />
        <div className="cm-filter">
          <Button
            size="sm"
            variant={only ? "secondary" : "ghost"}
            isDisabled={!matches}
            aria-pressed={only}
            onPress={() => {
              toggle(!only)
              setMarked(false)
            }}
          >
            <ListFilter />
            {t("cmCandidates")} · {matches}
          </Button>
          <Button
            size="sm"
            variant={marked ? "secondary" : "ghost"}
            aria-pressed={marked}
            onPress={() => {
              setMarked(!marked)
              toggle(false)
            }}
          >
            <Check />
            {t("cmSource")} · {others.length}
          </Button>
        </div>
        {!shown.length && <p>{t("noResults")}</p>}
        <Windowed key={JSON.stringify([only, marked, query])} label={t("characters")} items={shown} size={20}>
          {({ person: c, reason }) => {
            const selected = chosen.has(c.id)
            return (
              <Checkbox
                key={c.id}
                className="cm-option"
                aria-label={c.name + " · " + c.id}
                isSelected={selected}
                isDisabled={!selected && others.length >= 100}
                onChange={(v) => (v ? pick([...people, c]) : remove(c.id))}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label>
                    <Identity c={c} {...rest} />
                    <span className="cm-clue">
                      {reason && <small>{t(reason)}</small>}
                      {c.profile?.aliases && <span dir="auto">{c.profile.aliases}</span>}
                    </span>
                  </Label>
                </Checkbox.Content>
              </Checkbox>
            )
          }}
        </Windowed>
      </section>
    </div>
  )
}

function Resolve({
  people,
  fields,
  answers,
  decide,
  assets,
}: {
  people: Character[]
  fields: Field[]
  answers: Decisions
  decide: (d: Decisions) => void
  assets: Map<string, Asset>
}) {
  const t = useT()
  return (
    <section className="cm-resolve cm-part">
      <div className="cm-resolve-head">
        <p>{t("cmChooseValue")}</p>
        <Menu
          label={t("cmFrom")}
          items={people.map((c, i) => ({
            id: String(i),
            label: c.name + " · " + c.id,
          }))}
          select={(i) => decide(useSourceValues(people, fields, answers, people[Number(i)]))}
        >
          {t("cmFrom")}
          <ArrowRight />
        </Menu>
      </div>
      {fields.map((field) => {
        const options = sourcesFor(people, field)
        return (
          <div key={field} className="cm-field">
            <h3>
              {t(mergeFields[field])}
              {answers[field] && <Check size={14} />}
            </h3>
            <RadioGroup
              aria-label={t(mergeFields[field])}
              value={answers[field] ?? ""}
              onChange={(v) => decide({ ...answers, [field]: v })}
            >
              {options.map((c) => (
                <Radio key={c.id} value={c.id}>
                  <Radio.Content>
                    <Radio.Control>
                      <Radio.Indicator />
                    </Radio.Control>
                    <Label>
                      <span>
                        {c.name} · <code>{c.id}</code>
                      </span>
                      {field === "portrait" ? (
                        <>
                          <Portrait character={c} assets={assets} />
                          {assets.get(valueOf(c, field))?.name}
                        </>
                      ) : (
                        <span dir="auto">{valueOf(c, field)}</span>
                      )}
                    </Label>
                  </Radio.Content>
                </Radio>
              ))}
            </RadioGroup>
          </div>
        )
      })}
    </section>
  )
}

type Step = "cmCast" | "cmChoose" | "cmFields" | "cmReview"

export function CastMerge<Saved>({
  project,
  active,
  scan,
  assets,
  credits,
  flush,
  apply,
  close,
  done,
}: Props<Saved>) {
  const t = useT()
  const [step, move] = useState<Step>(scan ? "cmCast" : "cmChoose")
  const [people, choose] = useState([active])
  const [answers, decide] = useState<Decisions>({})
  const [preview, show] = useState<CastPreview>()
  const [revision, setRevision] = useState<number>()
  const [acknowledged, acknowledge] = useState(false)
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const index = useMemo(() => castIndex(project.characters), [project.characters])
  const roster = { assets, credits, index }
  const fields = preview?.conflicts ?? []
  const needsAck =
    preview && (preview.paged?.cleared || Object.values(preview.losses).some((ids) => ids.length > 0))
  const answered = fields.filter((f) => answers[f]).length
  const stale =
    (error as Failure)?.code === "conflict" || (revision !== undefined && revision !== project.revision)
  const selection = useMemo(
    () => ({
      keepId: people[0].id,
      removeIds: people.slice(1).map((c) => c.id),
    }),
    [people],
  )
  const dismiss = () => close(stale)
  const confirming = step === "cmReview"
  const ready =
    people.length > 1 &&
    !busy &&
    !stale &&
    (step === "cmChoose" || answered === fields.length) &&
    (!confirming || !needsAck || acknowledged)

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [step])

  function pick(next: Character[]) {
    choose(next)
    decide({})
    show(undefined)
    warn(undefined)
    acknowledge(false)
  }
  function back() {
    warn(undefined)
    acknowledge(false)
    if (step === "cmReview" && fields.length) move("cmFields")
    else if (step === "cmFields" || step === "cmReview") move("cmChoose")
    else if (step === "cmChoose") move("cmCast")
  }
  async function advance() {
    if (!ready) return
    wait(true)
    warn(undefined)
    try {
      const head = await flush()
      if (revision !== undefined && revision !== head.revision) throw { code: "conflict" }
      setRevision(head.revision)
      const choices = fields.flatMap((field) =>
        answers[field] ? [{ field, characterId: answers[field]! }] : [],
      )
      if (confirming) {
        const saved = await apply(head.revision, {
          ...selection,
          choices,
          acknowledge: acknowledged,
        })
        done(selection.keepId, saved)
      } else {
        const data = await call<CastPreview>(project.paged ? "previewScriptMerge" : "castMergePreview", {
          id: head.id,
          revision: head.revision,
          ...selection,
          choices,
        })
        show(data)
        move(step === "cmChoose" && data.conflicts.length ? "cmFields" : "cmReview")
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
        if (!v && !busy) dismiss()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="cm-shell">
        <Modal.Dialog className="cm-dialog" aria-busy={busy}>
          <Modal.Header>
            <Combine size={18} />
            <Modal.Heading>{t("cmMerge")}</Modal.Heading>
            <span className="spacer" />
            <Icon label={t("close")} disabled={busy} run={dismiss}>
              <X />
            </Icon>
          </Modal.Header>
          <div className="cm-steps">
            <h2 tabIndex={-1} ref={heading}>
              {t(step)}
            </h2>
            {step !== "cmCast" && (
              <div className="cm-progress" aria-hidden>
                {["cmChoose", "cmFields", "cmReview"].map((id) => (
                  <span key={id} data-active={id === step} />
                ))}
              </div>
            )}
            {step === "cmChoose" && people.length === 1 && (
              <Button variant="ghost" size="sm" onPress={back} isDisabled={busy}>
                {t("cmCast")} · {index.rows.length}
                <ArrowRight />
              </Button>
            )}
            {step === "cmFields" && (
              <span aria-live="polite">
                {answered} / {fields.length}
              </span>
            )}
            {step === "cmReview" && (
              <span>
                {t("revision")} {revision}
              </span>
            )}
          </div>
          <Modal.Body key={step} inert={busy || stale}>
            {step === "cmCast" && (
              <Scan
                scan={scan}
                {...roster}
                open={(c) => {
                  pick([c])
                  move("cmChoose")
                }}
              />
            )}
            {step === "cmChoose" && <Choose key={selection.keepId} {...roster} people={people} pick={pick} />}
            {step === "cmFields" && (
              <Resolve people={people} fields={fields} answers={answers} decide={decide} assets={assets} />
            )}
            {confirming && preview && (
              <CastMergeReview
                project={project}
                selection={selection}
                preview={preview}
                assets={assets}
                acknowledged={acknowledged}
                acknowledge={acknowledge}
                stale={warn}
              />
            )}
          </Modal.Body>
          {!!(error || stale) && (
            <p role="alert" className="cm-error">
              {stale ? t("cmStale") : failure(t, error)}
            </p>
          )}
          <Modal.Footer>
            {(step === "cmFields" || step === "cmReview") && (
              <Button size="sm" variant="ghost" onPress={back} isDisabled={busy || stale}>
                <ArrowLeft />
                {t("back")}
              </Button>
            )}
            {step === "cmChoose" && people.length > 1 && (
              <span>
                {t("characters")} · {people.length} → 1
              </span>
            )}
            <span className="spacer" />
            <Button size="sm" variant="ghost" onPress={dismiss} isDisabled={busy}>
              {t("cancel")}
            </Button>
            {step !== "cmCast" && (
              <Button size="sm" className="cm-next" isDisabled={!ready} onPress={() => void advance()}>
                {busy ? <Spinner size="sm" /> : confirming ? <Combine /> : null}
                {t(confirming ? "cmMerge" : step === "cmChoose" ? "continue" : "cmReview")}
                {!busy && !confirming && <ArrowRight />}
              </Button>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
