import { useMemo, useRef, useState } from "react"
import { Button, Checkbox, Chip, Input, Label, Modal, Spinner, TextField } from "@heroui/react"
import { ArrowRight, ChevronDown, Download, FileUp, FileText, LockKeyhole, X } from "lucide-react"
import { call, download } from "./api"
import { failure, useT } from "./i18n"
import { unitKey, type Unit } from "./localization"
import type { Project } from "./model"
import { validRuntimeLocale } from "./runtimeText"
import { Icon, Menu, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import "./xliff.css"

type Props = {
  mode: "import" | "export"
  project: Project
  locale: string
  units: Unit[]
  apply: (edits: (Unit & { text: string })[]) => Promise<void>
  close: () => void
}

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
type Row = Unit & { source: string; before: string; after: string; status: Result }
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
}: {
  preview: Preview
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
    <section className="xlf-incoming" aria-label={t("xlUnits")}>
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
                    label={kind + " · " + row.id}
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
            </article>
          )
        }}
      </Windowed>
    </section>
  )
}

export function Xliff({ mode, project, locale, units, apply, close }: Props) {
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
  const stale =
    locale !== snapshot.locale ||
    project.id !== snapshot.project.id ||
    project.scenes !== snapshot.project.scenes ||
    project.objectives !== snapshot.project.objectives ||
    project.characters !== snapshot.project.characters
  const restricted = useMemo(() => {
    const hidden = new Set<string>()
    for (const o of project.objectives ?? [])
      if (!o.published) {
        hidden.add(unitKey({ kind: "objective", id: o.id }))
        for (const stage of o.stages) hidden.add(unitKey({ kind: "stage", id: stage.id }))
      }
    return units.filter((row) => hidden.has(unitKey(row))).length
  }, [units, project.objectives])
  const count = units.length - (includePrivate ? 0 : restricted)
  const tag = source.trim()
  const issue = !validRuntimeLocale(tag)
    ? "rsInvalid"
    : tag.toLowerCase() === locale.toLowerCase()
      ? "xlPair"
      : undefined
  const enabled = !stale && !busy && (exporting ? count > 0 && !issue : !!preview && !!selected.size)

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
      const next = await call<Preview>("xliffPreview", { project, locale, text })
      mark(new Set(next.rows.filter((r) => r.status === "ready").map(unitKey)))
      set(next)
    } catch (error) {
      fail(error instanceof TypeError ? t("xlImportHint") : failure(t, error))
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
        const text = await call<string>("xliffExport", {
          project,
          locale,
          source: tag,
          context,
          includePrivate,
          units: units.map(({ kind, id }) => ({ kind, id })),
        })
        if (!(await download(["Plotema", tag, locale].join(" - "), "xlf", text))) return
      } else if (preview) {
        const edits = preview.rows
          .filter((r) => selected.has(unitKey(r)) && (r.status === "ready" || r.status === "conflict"))
          .map(({ kind, id, after }) => ({ kind, id, text: after }))
        if (!edits.length) return
        await apply(edits)
      }
      close()
    } catch (error) {
      fail(failure(t, error))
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
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body className="xlf-body">
            {exporting ? (
              <>
                <p>{t("xlExportHint")}</p>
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
                {preview && <Incoming preview={preview} selected={selected} mark={mark} />}
              </>
            )}
          </Modal.Body>
          {(stale || error) && (
            <p className="xlf-error" role="alert">
              {stale ? t("staleEdit") : error}
            </p>
          )}
          <Modal.Footer className="xlf-foot">
            <span aria-live="polite">
              {t("xlUnits")} · {exporting ? count : selected.size + " / " + (preview?.rows.length ?? 0)}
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
