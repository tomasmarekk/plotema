import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Label, Modal, Spinner, TextField } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleAlert,
  FileSearch,
  Plus,
  Undo2,
  UserRoundPen,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import { useT, failure } from "./i18n"
import { Icon, SelectionMark } from "./ui"
import { Portrait } from "./CastPortrait"
import { CardSelect } from "./CardForms"
import { NameMatches, NameProof } from "./NameMatches"
import {
  aliasSeparators,
  editRequest,
  initialFilters,
  makeSettings,
  nameIndex,
  nameIssue,
  normalized,
  suggestions,
  validName,
  type ApplyNames,
  type Edits,
  type NameIndex,
  type Preview,
  type Scan,
  type Settings,
} from "./castNameModel"
import type { Character, Project } from "./model"
import "./cast-names.css"

type Credits = Map<string, { lines: number; scenes: number }>
type Props = {
  project: Project
  initial: string
} & (
  | { paged?: undefined; apply: ApplyNames; undo: () => void; close: () => void; done: (id: string) => void }
  | {
      paged: { credits: Credits; apply: (revision: number, edits: Edits) => Promise<void> }
      close: (reload?: boolean) => void
    }
)
type Page = Scan & { next: number[] | null; scenes: number; bytes: number }

async function readMentions(
  request: Settings & { id: string; revision: number },
  signal: AbortSignal,
  progress: (value: string) => void,
): Promise<Scan> {
  const fields: Scan["fields"] = []
  let cursor: number[] | undefined
  let bytes = 0
  for (;;) {
    const page: Page = await call<Page>("scriptNameScan", { ...request, cursor }, signal)
    signal.throwIfAborted()
    // Never present a truncated selection as all matches. In particular,
    // a common name in every language can span a large part of a 1 GiB script.
    bytes += page.bytes
    if (bytes > 64 * 1024 * 1024) throw new Error("Too many name matches")
    fields.push(...page.fields)
    if (!page.next) return { ...page, fields }
    cursor = page.next
    progress(cursor[0] + " / " + page.scenes)
  }
}
type Selection = { options: Settings; scan: Scan; index: NameIndex }
type Review = { options: Edits; preview: Preview }

function NameSetup({
  project,
  person,
  credits,
  draft,
  edit,
}: {
  project: Project
  person: Character
  credits?: Credits
  draft: Settings
  edit: (draft: Settings) => void
}) {
  const t = useT()
  const roster = useMemo(() => {
    const seen = new Set<string>(),
      duplicates = new Set<string>()
    for (const c of project.characters) {
      if (seen.has(c.name)) duplicates.add(c.name)
      seen.add(c.name)
    }
    return project.characters.map((c) => ({
      id: c.id,
      name: duplicates.has(c.name) ? c.name + " · " + c.id : c.name,
    }))
  }, [project.characters])
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const counts = useMemo(() => {
    if (credits) return credits.get(person.id) ?? { lines: 0, scenes: 0 }
    let lines = 0,
      scenes = 0
    for (const s of project.scenes) {
      let inScene = !!s.castIds?.includes(person.id)
      for (const b of s.blocks) {
        if (b.kind === "dialogue" && b.speaker === person.id) {
          lines++
          inScene = true
        }
        if (b.meta?.listener === person.id) inScene = true
      }
      if (inScene) scenes++
    }
    return { lines, scenes }
  }, [person, project.scenes, credits])
  const issue = nameIssue(draft)
  const choices = suggestions(person, draft.forms)
  const safe = !aliasSeparators.test(person.name)
  const primary = draft.forms[0]?.from === person.name.trim()
  const more = useRef<HTMLInputElement>(null)
  function add(from: string) {
    edit({ ...draft, forms: [...draft.forms, { from, to: "" }] })
    requestAnimationFrame(() => more.current?.focus())
  }
  const without = draft.forms.slice(primary ? 1 : 0)
  return (
    <div className="cn-setup">
      <section className="cn-identity">
        <div className="cn-profile">
          <Portrait character={person} assets={assets} />
          <div>
            <strong dir="auto">{person.name}</strong>
            <small>
              {t("scenes")} {counts.scenes} · {t("lines")} {counts.lines}
            </small>
          </div>
        </div>
        <CardSelect
          label={t("character")}
          rows={roster}
          value={person.id}
          choose={(id) => {
            const selected = project.characters.find((c) => c.id === id)
            if (selected && selected.id !== person.id) edit(makeSettings(selected))
          }}
        />
        <TextField
          fullWidth
          isInvalid={!validName(draft.name)}
          value={draft.name}
          onChange={(name) =>
            edit({
              ...draft,
              name,
              forms: draft.forms.map((f, i) =>
                primary && !i && f.to === draft.name ? { ...f, to: name } : f,
              ),
            })
          }
        >
          <Label>{t("cnNew")}</Label>
          <Input autoFocus dir="auto" onFocus={(e) => e.target.select()} />
        </TextField>
        <div className="cn-toggles">
          {safe ? (
            <SelectionMark
              label={t("cnFormer")}
              caption
              checked={draft.keepAlias}
              set={(keepAlias) => edit({ ...draft, keepAlias })}
            />
          ) : (
            <small>{t("cnSingle")}</small>
          )}
        </div>
        <p>{t("cnLinked")}</p>
        <small>{t("cnAudit")}</small>
      </section>
      <section className="cn-map">
        <div className="cn-bar">
          <h3>{t("cnCopy")}</h3>
          <span className="spacer" />
          <Button size="sm" variant="tertiary" isDisabled={draft.forms.length >= 24} onPress={() => add("")}>
            <Plus />
            {t("cnAdd")}
          </Button>
        </div>
        <p>{t("cnHints")}</p>
        <div className="cn-table">
          <div className="cn-pair">
            <small>{t("cnOld")}</small>
            <span />
            <small>{t("cnNewForm")}</small>
          </div>
          {primary && (
            <div className="cn-pair cn-main">
              <b dir="auto">{person.name}</b>
              <ArrowRight />
              <Input
                aria-label={t("cnNewForm") + " · 1"}
                dir="auto"
                placeholder={t("cnRetain")}
                value={draft.forms[0].to}
                onChange={(e) =>
                  edit({
                    ...draft,
                    forms: [{ ...draft.forms[0], to: e.target.value }, ...draft.forms.slice(1)],
                  })
                }
              />
            </div>
          )}
          {without.map((form, n) => {
            const i = n + (primary ? 1 : 0)
            const patch = (data: Partial<typeof form>) =>
              edit({ ...draft, forms: draft.forms.map((f, j) => (i === j ? { ...f, ...data } : f)) })
            const suffix = " · " + (i + 1)
            const last = i === draft.forms.length - 1
            return (
              <div className="cn-pair" key={i}>
                <Input
                  aria-label={t("cnOld") + suffix}
                  dir="auto"
                  ref={last && !form.from ? more : null}
                  value={form.from}
                  onChange={(e) => patch({ from: e.target.value })}
                />
                <ArrowRight />
                <Input
                  aria-label={t("cnNewForm") + suffix}
                  dir="auto"
                  ref={last && form.from ? more : null}
                  placeholder={t("cnRetain")}
                  value={form.to}
                  onChange={(e) => patch({ to: e.target.value })}
                />
                <Icon
                  label={t("delete") + suffix}
                  run={() => edit({ ...draft, forms: draft.forms.filter((_, k) => k !== i) })}
                >
                  <X />
                </Icon>
              </div>
            )
          })}
        </div>
        {!!choices.length && (
          <div className="cn-options">
            {choices.map((c) => (
              <Button
                key={c}
                size="sm"
                variant="secondary"
                isDisabled={draft.forms.length >= 24}
                onPress={() => add(c)}
              >
                <Plus />
                <span className="ellipsis" dir="auto" title={c}>
                  {c}
                </span>
              </Button>
            ))}
          </div>
        )}
        {issue && (
          <span className="cn-warning" role="alert">
            {t(issue)}
          </span>
        )}
        <div className="cn-toggles">
          <SelectionMark
            label={t("cnAdapt")}
            caption
            checked={draft.adaptCase}
            set={(adaptCase) => edit({ ...draft, adaptCase })}
          />
          <SelectionMark
            label={t("matchCase")}
            caption
            checked={draft.sensitive}
            set={(sensitive) => edit({ ...draft, sensitive })}
          />
          <SelectionMark
            label={t("findWords")}
            caption
            checked={draft.wholeWords}
            set={(wholeWords) => edit({ ...draft, wholeWords })}
          />
          <small>{t("cnWholeHelp")}</small>
        </div>
      </section>
    </div>
  )
}

export default function CastNames(props: Props) {
  const { project, initial, close, paged } = props
  const t = useT()
  const [source] = useState(project)
  const [draft, edit] = useState(() =>
    makeSettings(project.characters.find((c) => c.id === initial) ?? project.characters[0]),
  )
  const person = source.characters.find((c) => c.id === draft.characterId)!
  const [plan, select] = useState<Selection>()
  const lastScan = useRef("")
  const [picks, pick] = useState(() => new Set<number>())
  const [filters, filter] = useState(initialFilters)
  const [cursor, focus] = useState(0)
  const [review, show] = useState<Review>()
  const [saved, finish] = useState<Project>()
  const [busy, working] = useState(false)
  const [error, warn] = useState("")
  const [conflict, invalidate] = useState(false)
  const [progress, report] = useState<string>()
  const reading = useRef<AbortController | undefined>(undefined)
  const pending = useRef(false)
  useLayoutEffect(() => () => reading.current?.abort(), [])
  const area = useRef<HTMLDivElement>(null)
  const stale = conflict || (project !== source && !saved)
  const changed = draft.name.trim() !== person.name
  const canScan = draft.forms.length > 0 && !nameIssue(draft)
  const title = t(saved ? "cnDone" : review ? "cnConfirm" : plan ? "cnMentions" : "cnTitle")
  const field = review?.options ?? plan?.options
  const issue = stale ? t(paged ? "cmStale" : "findChanged") : error
  const envelope = { id: source.id, revision: source.revision }
  useLayoutEffect(() => {
    if (area.current) {
      area.current.scrollTop = 0
      if (plan || review) area.current.focus({ preventScroll: true })
    }
  }, [plan, review, saved])
  async function perform(task: () => Promise<void>) {
    if (pending.current || stale || saved) return
    pending.current = true
    working(true)
    warn("")
    try {
      await task()
    } catch (e) {
      if (reading.current?.signal.aborted) return
      const err = e as Failure
      if (paged && err.code === "conflict") invalidate(true)
      warn(
        err.message?.includes("Too many name matches")
          ? t("cnNarrow")
          : err.message?.includes("single alias")
            ? t("cnSingle")
            : err.message?.includes("No name or wording")
              ? t("findNoChange")
              : failure(t, err),
      )
    } finally {
      reading.current = undefined
      report(undefined)
      pending.current = false
      working(false)
    }
  }
  function scan() {
    const options = normalized(draft, person)
    void perform(async () => {
      const request = { ...envelope, ...options }
      if (paged) {
        reading.current = new AbortController()
        report("")
      }
      const data = reading.current
        ? await readMentions(request, reading.current.signal, report)
        : await call<Scan>("castNameScan", request)
      select({ scan: data, index: nameIndex(source, data), options })
      // Ordinals only carry over within the same revision and search.
      const key = JSON.stringify(options)
      if (lastScan.current !== key) {
        pick(new Set())
        filter(initialFilters)
        focus(0)
        lastScan.current = key
      }
    })
  }
  function preview() {
    const options = plan
      ? editRequest(plan.options, picks)
      : editRequest(normalized(draft, person, true), new Set())
    void perform(async () => {
      const data = await call<Preview>(paged ? "previewScriptName" : "castNamePreview", {
        ...envelope,
        ...options,
      })
      show({ preview: data, options })
    })
  }
  function commit() {
    if (!review) return
    void perform(async () => {
      if (props.paged) await props.paged.apply(source.revision, review.options)
      else finish(await props.apply(source.revision, review.options))
    })
  }
  function back() {
    warn("")
    if (review) show(undefined)
    else select(undefined)
  }
  function exit() {
    if (!pending.current) {
      if (props.paged) props.close(stale)
      else if (saved) props.done(person.id)
      else close()
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v) exit()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="cn-shell">
        <Modal.Dialog aria-label={t("cnTitle")} className={"cn-dialog" + (plan || review ? " cn-wide" : "")}>
          <Modal.Header>
            <UserRoundPen />
            <Modal.Heading>{title}</Modal.Heading>
            {field && (
              <span className="cn-who ellipsis">
                {person.name}
                {field.name !== person.name ? " → " + field.name : ""}
              </span>
            )}
            <span className="spacer" />
            <small>
              {t("revision")} #{saved?.revision ?? source.revision}
            </small>
            <Icon label={t("close")} disabled={busy} run={exit}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body ref={area} tabIndex={-1} aria-busy={busy}>
            {review ? (
              <NameProof
                source={source}
                preview={review.preview}
                options={review.options}
                rows={plan?.index.rows ?? []}
                selected={plan ? picks : new Set()}
                person={person}
              />
            ) : plan ? (
              <NameMatches
                project={source}
                options={plan.options}
                index={plan.index}
                scan={plan.scan}
                selected={picks}
                pick={pick}
                filters={filters}
                filter={(next) => {
                  filter(next)
                  focus(0)
                }}
                cursor={cursor}
                focus={focus}
                disabled={busy}
              />
            ) : (
              <div inert={busy}>
                <NameSetup
                  project={source}
                  credits={paged?.credits}
                  person={person}
                  draft={draft}
                  edit={(next) => {
                    warn("")
                    edit(next)
                  }}
                />
              </div>
            )}
          </Modal.Body>
          {!!issue && (
            <div role="alert" className="cn-error">
              <CircleAlert />
              {issue}
            </div>
          )}
          <Modal.Footer>
            {progress !== undefined ? (
              <>
                <Button variant="ghost" onPress={() => reading.current?.abort()}>
                  {t("cancel")}
                </Button>
                <span className="spacer" />
                <Spinner size="sm" aria-label={t("loading")} />
                <span role="status">
                  {t("scenes")} {progress}
                </span>
              </>
            ) : saved && !props.paged ? (
              <>
                <span role="status" className="cn-complete">
                  <Check />
                  {t("saved")}
                </span>
                <span className="spacer" />
                <Button
                  variant="tertiary"
                  isDisabled={project !== saved}
                  onPress={() => {
                    props.undo()
                    close()
                  }}
                >
                  <Undo2 />
                  {t("undo")}
                </Button>
                <Button onPress={exit}>{t("close")}</Button>
              </>
            ) : (
              <>
                {stale && paged ? (
                  <Button variant="tertiary" isDisabled={busy} onPress={exit}>
                    {t("latest")}
                  </Button>
                ) : plan || review ? (
                  <Button variant="tertiary" isDisabled={busy} onPress={back}>
                    <ArrowLeft />
                    {t("back")}
                  </Button>
                ) : (
                  <Button variant="ghost" isDisabled={busy} onPress={exit}>
                    {t("cancel")}
                  </Button>
                )}
                {plan && !review && (
                  <small>
                    {t("cnTotal")} · {picks.size}
                  </small>
                )}
                {review && <small>{t("findNote")}</small>}
                <span className="spacer" />
                {busy && <Spinner size="sm" aria-label={t("loading")} />}
                {review ? (
                  <Button isDisabled={stale || busy} onPress={commit}>
                    <Check />
                    {t("cnApply")}
                  </Button>
                ) : plan ? (
                  <Button isDisabled={stale || busy || (!changed && !picks.size)} onPress={preview}>
                    {t("cnPreview")}
                    <ArrowRight />
                  </Button>
                ) : (
                  <>
                    {changed && (
                      <Button
                        variant="secondary"
                        isDisabled={!validName(draft.name) || busy || stale}
                        onPress={preview}
                      >
                        {t("cnNameOnly")}
                      </Button>
                    )}
                    <Button isDisabled={!canScan || busy || stale} onPress={scan}>
                      <FileSearch />
                      {t("cnScan")}
                    </Button>
                  </>
                )}
              </>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
