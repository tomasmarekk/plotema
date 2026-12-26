import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Checkbox, Chip, Input, Label, Modal, Spinner, TextField } from "@heroui/react"
import { ArrowRight, ChevronDown, Download, FileUp, FileText, LockKeyhole, X } from "lucide-react"
import { call, commitScriptRevision, download, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { unitKey, type Unit } from "./localization"
import { uid, type Project } from "./model"
import type { SavedRevision } from "./ScriptRewrite"
import { validRuntimeLocale } from "./runtimeText"
import { Icon, Menu, Picker, SelectionMark } from "./ui"
import { TranslationVoice } from "./TranslationVoice"
import { Windowed } from "./Windowed"
import "./xliff.css"

export type ScriptExchange = {
  saved: (base: number, receipt: SavedRevision, count: number) => void
  denied: () => void
  refresh: () => void
}
type Paged = ScriptExchange & { id: string; revision: number; position: number }
type Counts = { revision: number; counts: number[]; objectives: number; restricted: number }
type Props = {
  mode: "import" | "export"
  locale: string
  units: Unit[]
  close: () => void
} & (
  | { paged: Paged; project?: never; apply?: never }
  | { paged?: never; project: Project; apply: (edits: (Unit & { text: string })[]) => Promise<void> }
)

const kinds = { block: "line", choice: "choiceLabel", objective: "objTitle", stage: "objLog" } as const
const labels = {
  ready: "csvReady",
  conflict: "csvConflict",
  stale: "xlStale",
  unknown: "xlUnknown",
  empty: "csvEmpty",
  unchanged: "csvUnchanged",
} as const
type Result = keyof typeof labels
type Row = Unit & { source: string; before: string; after: string; status: Result; pickup?: true }
type Preview = { source: string; locale: string; rows: Row[] }

function Toggle({
  title,
  checked,
  change,
  disabled,
}: {
  title: string
  checked: boolean
  change: (v: boolean) => void
  disabled: boolean
}) {
  return (
    <Checkbox aria-label={title} isSelected={checked} onChange={change} isDisabled={disabled}>
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        <Label>{title}</Label>
      </Checkbox.Content>
    </Checkbox>
  )
}

function Incoming({
  preview,
  selected,
  mark,
  locked,
}: {
  preview: Preview
  locked: boolean
  selected: Set<string>
  mark: (next: Set<string>) => void
}) {
  const t = useT()
  const [filter, show] = useState<Result | "all">("all")
  const counts = useMemo(() => {
    const counts = new Map<Result, number>()
    for (const row of preview.rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
    return counts
  }, [preview])
  const rows = useMemo(
    () => (filter === "all" ? preview.rows : preview.rows.filter((r) => r.status === filter)),
    [preview, filter],
  )
  const ready = useMemo(() => preview.rows.filter((r) => r.status === "ready").map(unitKey), [preview])
  return (
    <section className="xlf-incoming" aria-label={t("xlUnits")} inert={locked}>
      <p>{t("xlReview")}</p>
      <div className="xlf-tools">
        <Menu
          label={t("filter")}
          select={(id) => show(id as Result | "all")}
          items={[
            { id: "all", label: t("all") + " · " + preview.rows.length },
            ...Array.from(counts, ([key, count]) => ({ id: key, label: t(labels[key]) + " · " + count })),
          ]}
        >
          {filter === "all" ? t("all") : t(labels[filter])} · {rows.length}
          <ChevronDown />
        </Menu>
        <Button
          size="sm"
          variant="tertiary"
          isDisabled={ready.every((key) => selected.has(key))}
          onPress={() => mark(new Set([...selected, ...ready]))}
        >
          {t("xlReady")}
        </Button>
        <Button size="sm" variant="ghost" isDisabled={!selected.size} onPress={() => mark(new Set())}>
          {t("clear")}
        </Button>
      </div>
      <Windowed key={filter} items={rows} label={t("xlUnits")} size={10}>
        {(row) => {
          const key = unitKey(row)
          const ready = row.status === "ready",
            conflict = row.status === "conflict"
          const kind = t(kinds[row.kind])
          return (
            <article key={key} className="xlf-item" data-selected={selected.has(key)}>
              <div className="xlf-row">
                {(ready || conflict) && (
                  <SelectionMark
                    label={kind + " · " + row.id + (row.pickup ? " · " + t("locDubPreview") : "")}
                    checked={selected.has(key)}
                    set={(on) => {
                      const next = new Set(selected)
                      if (on) next.add(key)
                      else next.delete(key)
                      mark(next)
                    }}
                  />
                )}
                <Chip
                  size="sm"
                  variant="soft"
                  color={
                    ready ? "success" : conflict ? "warning" : row.status === "stale" ? "danger" : "default"
                  }
                >
                  {t(labels[row.status])}
                </Chip>
                <span>{kind}</span>
                <code className="ellipsis" title={row.id}>
                  {row.id}
                </code>
              </div>
              <dl className="xlf-text">
                <dt>{t("revSource")}</dt>
                <dd lang={preview.source} dir="auto">
                  {row.source}
                </dd>
                {row.before && row.before !== row.after && (
                  <>
                    <dt>{t("xlExisting")}</dt>
                    <dd lang={preview.locale} dir="auto">
                      {row.before}
                    </dd>
                  </>
                )}
                {row.after && (
                  <>
                    <dt>{t("xlIncoming")}</dt>
                    <dd lang={preview.locale} dir="auto" className="xlf-new">
                      {row.after}
                    </dd>
                  </>
                )}
              </dl>
              {row.pickup && <TranslationVoice state={{ voice: "pickup", preview: true }} />}
            </article>
          )
        }}
      </Windowed>
    </section>
  )
}

export function Xliff({ mode, project, locale, units, apply, close: dismiss, paged }: Props) {
  const t = useT()
  const exporting = mode === "export"
  const title = t(exporting ? "locExport" : "locImport")
  const [snapshot] = useState({ project, locale })
  const [source, language] = useState(locale.toLowerCase() === "en" ? "" : "en")
  const [context, notes] = useState(false)
  const [includePrivate, share] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState("")
  const [file, name] = useState("")
  const [preview, set] = useState<Preview>()
  const [selected, mark] = useState(new Set<string>())
  const input = useRef<HTMLInputElement>(null)
  const [revision, version] = useState(paged?.revision)
  const [conflict, outdated] = useState(false)
  const [counts, summarize] = useState<Counts>()
  const [scope, choose] = useState("project")
  const [first, from] = useState(String((paged?.position ?? 0) + 1))
  const [last, to] = useState(first)
  const xml = useRef("")
  const attempt = useRef<{ key: string; requestId: string } | null>(null)
  const stale =
    conflict ||
    locale !== snapshot.locale ||
    project?.id !== snapshot.project?.id ||
    project?.scenes !== snapshot.project?.scenes ||
    project?.objectives !== snapshot.project?.objectives ||
    project?.characters !== snapshot.project?.characters
  const id = paged?.id
  const close = () => {
    dismiss()
    if (paged && (revision !== paged.revision || conflict)) paged.refresh()
  }
  function report(e: unknown) {
    const code = (e as Failure)?.code
    if (paged && code === "forbidden") return paged.denied()
    if (paged && code === "conflict") outdated(true)
    fail(failure(t, e))
  }
  useEffect(() => {
    if (!id || !exporting) return
    const task = new AbortController()
    call<Counts>("scriptXliffScope", { id, revision }, task.signal)
      .then((result) => {
        if (task.signal.aborted) return
        if (result.revision !== revision) throw { code: "conflict" }
        summarize(result)
      })
      .catch((e) => {
        if (!task.signal.aborted) report(e)
      })
    return () => task.abort()
  }, [id, revision, exporting])

  const restricted = useMemo(() => {
    if (!project) return scope === "project" || scope === "objectives" ? (counts?.restricted ?? 0) : 0
    const hidden = new Set<string>()
    for (const o of project.objectives ?? [])
      if (!o.published) {
        hidden.add(unitKey({ kind: "objective", id: o.id }))
        for (const stage of o.stages) hidden.add(unitKey({ kind: "stage", id: stage.id }))
      }
    return units.filter((row) => hidden.has(unitKey(row))).length
  }, [units, project?.objectives, counts, scope])
  const rangeValid =
    /^[1-9]\d*$/.test(first) &&
    /^[1-9]\d*$/.test(last) &&
    +first <= +last &&
    +last <= (counts?.counts.length ?? 0)
  const total = useMemo(() => {
    if (!paged || scope === "selection") return units.length
    if (!counts) return 0
    if (scope === "objectives") return counts.objectives
    if (scope === "range")
      return rangeValid ? counts.counts.slice(+first - 1, +last).reduce((a, b) => a + b, 0) : 0
    return counts.counts.reduce((a, b) => a + b, counts.objectives)
  }, [!!paged, scope, units.length, counts, first, last, rangeValid])
  const count = total - (includePrivate ? 0 : restricted)
  const tag = source.trim()
  const issue = !validRuntimeLocale(tag)
    ? "rsInvalid"
    : tag.toLowerCase() === locale.toLowerCase()
      ? "xlPair"
      : undefined
  const pickups = useMemo(() => preview?.rows.filter((row) => row.pickup).map(unitKey) ?? [], [preview])
  const pickupCount = pickups.reduce((sum, key) => sum + Number(selected.has(key)), 0)
  const enabled = !stale && !busy && (exporting ? count > 0 && !issue : !!preview && !!selected.size)

  async function compare(text: string, base: number | undefined) {
    const next = await call<Preview>(paged ? "scriptXliffPreview" : "xliffPreview", {
      ...(paged ? { id, revision: base } : { project }),
      locale,
      text,
    })
    attempt.current = null
    mark(new Set(next.rows.filter((r) => r.status === "ready").map(unitKey)))
    set(next)
  }

  async function reload() {
    if (!paged || busy) return
    if (exporting) return close()
    wait(true)
    fail("")
    set(undefined)
    mark(new Set())
    try {
      const latest = await call<{ revision: number }>("scriptPage", { id })
      version(latest.revision)
      outdated(false)
      await compare(xml.current, latest.revision)
    } catch (e) {
      report(e)
    } finally {
      wait(false)
    }
  }

  async function load(file: File) {
    if (busy) return
    set(undefined)
    mark(new Set())
    fail("")
    name(file.name)
    if (!/\.(xlf|xliff)$/i.test(file.name) || file.size > 8 * 1024 * 1024) return fail(t("importError"))
    wait(true)
    try {
      const data = await file.arrayBuffer()
      const text = new TextDecoder("utf-8", { fatal: true }).decode(data)
      xml.current = text
      await compare(text, revision)
    } catch (error) {
      if (error instanceof TypeError) fail(t("xlImportHint"))
      else report(error)
    } finally {
      wait(false)
    }
  }

  async function submit() {
    if (!enabled) return
    wait(true)
    fail("")
    try {
      if (exporting) {
        const selection = units.map(({ kind, id }) => ({ kind, id }))
        const text = await call<string>(paged ? "scriptXliffExport" : "xliffExport", {
          ...(paged
            ? {
                id,
                revision,
                scope:
                  scope === "selection"
                    ? { selection }
                    : scope === "range"
                      ? { range: [+first, +last] }
                      : scope,
              }
            : { project, units: selection }),
          locale,
          source: tag,
          context,
          includePrivate,
        })
        if (!(await download(["Plotema", tag, locale].join(" - "), "xlf", text))) return
      } else if (preview) {
        const edits = preview.rows
          .filter((r) => selected.has(unitKey(r)) && (r.status === "ready" || r.status === "conflict"))
          .map(({ kind, id, after }) => ({ kind, id, text: after }))
        if (!edits.length) return
        if (paged) {
          if (!revision) throw { code: "invalid" }
          const keys = edits.map(({ kind, id }) => ({ kind, id }))
          const overrides = preview.rows
            .filter((row) => row.status === "conflict" && selected.has(unitKey(row)))
            .map(({ kind, id }) => ({ kind, id }))
          const key = JSON.stringify([revision, keys, overrides])
          if (attempt.current?.key !== key) attempt.current = { key, requestId: uid() }
          const result = await commitScriptRevision<SavedRevision>("applyScriptXliff", {
            id: paged.id,
            revision,
            locale,
            text: xml.current,
            selected: keys,
            overrides,
            requestId: attempt.current.requestId,
          })
          if (result.id !== id || result.revision !== revision + 1) throw { code: "conflict" }
          paged.saved(revision, result, keys.length)
          return
        }
        await apply(edits)
      }
      close()
    } catch (error) {
      report(error)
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
        if (!v && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="xlf-shell">
        <Modal.Dialog className="xlf-editor" data-import={!exporting} aria-busy={busy}>
          <Modal.Header className="xlf-head">
            <FileText size={17} />
            <Modal.Heading>{title}</Modal.Heading>
            <span className="ellipsis" title={locale}>
              {preview && preview.source + " → "}
              {locale}
            </span>
            {paged && (
              <small>
                {t("revision")} {revision}
              </small>
            )}
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body className="xlf-body">
            {exporting ? (
              <>
                <p>{t("xlExportHint")}</p>
                {paged &&
                  (!counts ? (
                    !error && <Spinner size="sm" aria-label={t("loading")} />
                  ) : (
                    <div className="xlf-selection" inert={busy || stale}>
                      <Picker
                        label={t("rsScope")}
                        value={scope}
                        change={(key) => {
                          choose(key)
                          share(false)
                        }}
                        options={{
                          project: t("findAll"),
                          selection: t("findHere") + " · " + t("locMatching") + " " + units.length,
                          range: t("wrRange"),
                          objectives: t("objectives"),
                        }}
                      />
                      {scope === "range" && (
                        <div className="xlf-pair">
                          <TextField fullWidth value={first} onChange={from} isInvalid={!rangeValid}>
                            <Label>{t("wrFirst")}</Label>
                            <Input inputMode="numeric" maxLength={5} />
                          </TextField>
                          <ArrowRight size={16} />
                          <TextField fullWidth value={last} onChange={to} isInvalid={!rangeValid}>
                            <Label>
                              {t("wrLast")} · {counts.counts.length}
                            </Label>
                            <Input inputMode="numeric" maxLength={5} />
                          </TextField>
                        </div>
                      )}
                    </div>
                  ))}
                <div className="xlf-pair">
                  <TextField
                    autoFocus
                    fullWidth
                    value={source}
                    onChange={language}
                    isDisabled={busy}
                    isInvalid={!!tag && !!issue}
                  >
                    <Label>{t("xlSourceTag")}</Label>
                    <Input
                      maxLength={64}
                      autoComplete="off"
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          void submit()
                        }
                      }}
                    />
                  </TextField>
                  <ArrowRight size={16} />
                  <TextField fullWidth value={locale} isReadOnly>
                    <Label>{t("xlTargetTag")}</Label>
                    <Input />
                  </TextField>
                </div>
                {tag && issue && <p role="alert">{t(issue)}</p>}
                <div className="xlf-option">
                  <Toggle title={t("xlContext")} checked={context} change={notes} disabled={busy} />
                  <p>{t("xlContextHint")}</p>
                </div>
                {!!restricted && (
                  <div className="xlf-option">
                    <Toggle title={t("xlPrivate")} checked={includePrivate} change={share} disabled={busy} />
                    <p className="xlf-notice" data-sharing={includePrivate}>
                      <LockKeyhole size={13} />
                      {t(includePrivate ? "xlIncluded" : "xlExcluded")} · {restricted}
                    </p>
                  </div>
                )}
              </>
            ) : (
              <>
                {!preview && <p>{t("xlImportHint")}</p>}
                <div className="xlf-file">
                  <Input
                    ref={input}
                    hidden
                    type="file"
                    accept=".xlf,.xliff"
                    aria-label={t("chooseFile")}
                    onChange={(e) => {
                      const file = e.currentTarget.files?.[0]
                      e.currentTarget.value = ""
                      if (file) void load(file)
                    }}
                  />
                  <Button
                    size="sm"
                    variant="tertiary"
                    onPress={() => input.current?.click()}
                    isDisabled={busy || stale}
                  >
                    <FileUp />
                    {t("chooseFile")}
                  </Button>
                  <span className="ellipsis" title={file}>
                    {file}
                  </span>
                </div>
                {preview && <Incoming preview={preview} selected={selected} mark={mark} locked={busy || stale} />}
              </>
            )}
          </Modal.Body>
          {(stale || error) && (
            <p className="xlf-error" role="alert">
              {conflict ? t("readerNewer") : stale ? t("staleEdit") : error}
              {conflict && (
                <Button size="sm" variant="tertiary" isDisabled={busy} onPress={() => void reload()}>
                  {t("latest")}
                </Button>
              )}
            </p>
          )}
          <Modal.Footer className="xlf-foot">
            <span aria-live="polite" aria-atomic="true">
              {t("xlUnits")} · {exporting ? count : selected.size + " / " + (preview?.rows.length ?? 0)}
              {pickupCount > 0 && <strong className="xlf-pickups">{t("findPickups")} · {pickupCount}</strong>}
            </span>
            <Button size="sm" variant="ghost" onPress={close} isDisabled={busy}>
              {t("cancel")}
            </Button>
            <Button size="sm" variant="primary" isDisabled={!enabled} onPress={() => void submit()}>
              {busy ? <Spinner size="sm" /> : exporting ? <Download /> : <FileUp />}
              {exporting ? t("export") : t("xlApply")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
