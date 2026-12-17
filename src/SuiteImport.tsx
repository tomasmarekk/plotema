import { useMemo, useState, useRef } from "react"
import { Button, Checkbox, Input, Label, Modal, Spinner } from "@heroui/react"
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  CopyCheck,
  FileJson2,
  Upload,
  X,
  XCircle,
} from "lucide-react"
import { call } from "./api"
import { failure, useT, type Key } from "./i18n"
import { number, type Project, type Variable } from "./model"
import {
  differenceText,
  reasons,
  scriptTestIndex,
  type ScriptTestLabels,
  type Run,
  type RunResult,
  type StoryTest,
  type TestIndex,
} from "./storyTests"
import { Icon, Menu, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./suiteImport.css"

type Cost = { steps: number; observations: number; bytes: number }
type Row = Cost & {
  testId: string
  name: string
  target: string
  revision: number
  start: string
  end: string
  disconnected: boolean
  duplicate: string | null
  repeat: string | null
  result: RunResult
}
type Plan = {
  script?: ScriptTestLabels
  stamp: string
  sourceId: string
  revision: number
  foreign: boolean
  remaining: Cost & { count: number }
  rows: Row[]
}
type Source = { text: string; name: string }
type Props = {
  project: Pick<Project, "id" | "revision" | "title">
  close: () => void
  complete: (items: StoryTest[], report: Run) => void
} & (
  | { index: TestIndex; definitions?: never; denied?: never }
  | { index?: never; definitions: Variable[]; denied: () => void }
)
const filters = ["all", "qaPassed", "qaFailed", "qsSkip"] as const
const eligible = (r: Row) => !r.disconnected && !r.duplicate && !r.repeat
const category = (r: Row) => (!eligible(r) ? "qsSkip" : r.result.passed ? "qaPassed" : "qaFailed")
const sizeLimit = 16 * 1024 * 1024
function fits({ remaining, rows }: Plan, selected: Set<string>) {
  let { count, steps, observations, bytes } = remaining
  for (const r of rows)
    if (selected.has(r.testId)) {
      count--
      steps -= r.steps
      observations -= r.observations
      bytes -= r.bytes
    }
  return Math.min(count, steps, observations, bytes) >= 0
}

export function SuiteImport({ project, index: full, definitions, denied, close, complete }: Props) {
  const t = useT(),
    picker = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<Source>(),
    [plan, setPlan] = useState<Plan>()
  const [picked, select] = useState(new Set<string>()),
    [confirmed, confirm] = useState(false)
  const [filter, show] = useState<Key>("all"),
    [query, search] = useState("")
  const [error, warn] = useState(""),
    [busy, wait] = useState(false),
    [stale, block] = useState(false)
  const ref = { id: project.id, revision: project.revision }
  const index = useMemo(
    () => full ?? scriptTestIndex(definitions, plan?.script),
    [full, definitions, plan?.script],
  )
  const title = (id: string) => index.scenes.get(id)?.scene.title || id
  function problem(e: unknown) {
    const code = (e as { code?: string })?.code
    if (code === "forbidden" && denied) return denied()
    block(code === "conflict")
    warn(
      code === "conflict"
        ? t("qsStale")
        : code === "invalid" || e instanceof TypeError
          ? t("qsInvalid")
          : failure(t, e),
    )
  }
  async function load(input: File | Source) {
    if (busy) return
    wait(true)
    setFile(undefined)
    setPlan(undefined)
    select(new Set())
    confirm(false)
    warn("")
    block(false)
    show("all")
    search("")
    try {
      let source: Source
      if (input instanceof File) {
        if (!input.size || input.size > sizeLimit) {
          warn(t("qsInvalid"))
          return
        }
        source = {
          name: input.name,
          text: new TextDecoder("utf-8", { fatal: true }).decode(await input.arrayBuffer()),
        }
      } else source = input
      setFile(source)
      const data = await call<Plan>("storyTestImportPreview", { ...ref, text: source.text })
      setPlan(data)
      const passing = new Set(data.rows.filter((r) => eligible(r) && r.result.passed).map((r) => r.testId))
      if (fits(data, passing)) select(passing)
    } catch (e) {
      problem(e)
    } finally {
      wait(false)
    }
  }
  const over = plan && !fits(plan, picked)
  const enabled = plan && file && !busy && !stale && !over && picked.size > 0 && (!plan.foreign || confirmed)
  async function save() {
    if (!enabled) return
    wait(true)
    warn("")
    try {
      const data = await call<{ tests: StoryTest[]; run: Run }>("storyTestImport", {
        ...ref,
        text: file.text,
        stamp: plan.stamp,
        picks: [...picked],
        allowCopy: confirmed,
      })
      complete(data.tests, data.run)
    } catch (e) {
      problem(e)
    } finally {
      wait(false)
    }
  }
  const term = query.trim().toLowerCase()
  const rows = (plan?.rows ?? []).filter(
    (r) =>
      (filter === "all" || filter === category(r)) &&
      (!term ||
        [r.name, r.target, title(r.start), title(r.end), r.testId].some((s) =>
          s.toLowerCase().includes(term),
        )),
  )
  const options = rows.filter(eligible)
  const count = options.filter((r) => picked.has(r.testId)).length
  const mark = (items: Row[], value: boolean) =>
    select((now) => {
      const next = new Set(now)
      for (const r of items)
        if (value) next.add(r.testId)
        else next.delete(r.testId)
      return next
    })
  const changed = plan?.rows.filter((r) => picked.has(r.testId) && !r.result.passed).length ?? 0
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="qs-shell">
        <Modal.Dialog
          className="qs-dialog"
          aria-busy={busy}
          data-review={!!plan}
          data-short={plan && plan.rows.length <= 4}
        >
          <Modal.Header>
            <Upload size={18} />
            <Modal.Heading>{t("qsOpen")}</Modal.Heading>
            <span className="spacer" />
            {busy ? (
              <Spinner size="sm" aria-label={t("loading")} />
            ) : (
              <Icon label={t("close")} run={close}>
                <X />
              </Icon>
            )}
          </Modal.Header>
          <div hidden>
            <Input
              ref={picker}
              type="file"
              aria-label={t("chooseFile")}
              accept=".json,application/json"
              onChange={(event) => {
                const f = event.target.files?.[0]
                event.target.value = ""
                if (f) void load(f)
              }}
            />
          </div>
          <Modal.Body inert={busy}>
            {!plan ? (
              <section
                className="qs-welcome"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  const files = e.dataTransfer.files
                  if (files.length === 1) void load(files[0])
                  else warn(t("qsInvalid"))
                }}
              >
                <FileJson2 size={28} />
                <strong dir="auto">{project.title}</strong>
                <p>{t("qsHint")}</p>
                <Button size="sm" isDisabled={busy} onPress={() => picker.current?.click()}>
                  <Upload />
                  {t("chooseFile")}
                </Button>
                <small>.tests.json · UTF-8 · 16 MiB</small>
              </section>
            ) : (
              <>
                <div className="qs-route">
                  <div>
                    <small title={plan.sourceId}>
                      {t("qsOrigin")} {plan.revision}
                    </small>
                    <strong className="ellipsis" dir="auto" title={file?.name}>
                      {file?.name}
                    </strong>
                  </div>
                  <ArrowRight size={16} />
                  <div>
                    <small title={project.id}>
                      {t("revision")} {project.revision}
                    </small>
                    <strong className="ellipsis" dir="auto" title={project.title}>
                      {project.title}
                    </strong>
                  </div>
                  <Button variant="tertiary" size="sm" onPress={() => picker.current?.click()}>
                    {t("chooseFile")}
                  </Button>
                </div>
                <div className="qs-tools">
                  {options.length > 0 && (
                    <SelectionMark
                      label={t("qsVisible")}
                      checked={count === options.length}
                      partial={count > 0 && count !== options.length}
                      set={(value) => mark(options, value)}
                    />
                  )}
                  <strong>
                    {t("qaCases")} · {rows.length}
                  </strong>
                  <span className="spacer" />
                  <WorldSearch label={t("qaSearch")} value={query} update={search} />
                  <Menu
                    label={t("filter")}
                    select={(v) => show(v as Key)}
                    items={filters.map((id) => ({
                      id,
                      label:
                        t(id) +
                        " · " +
                        (id === "all"
                          ? plan.rows.length
                          : plan.rows.filter((r) => category(r) === id).length),
                    }))}
                  >
                    {t(filter)}
                    <ChevronDown />
                  </Menu>
                </div>
                <section className="qs-list" key={query + "/" + filter} aria-label={t("qaCases")}>
                  {!rows.length && <p>{t("noResults")}</p>}
                  <Windowed items={rows} label={t("qaCases")} size={8}>
                    {(row) => {
                      const can = eligible(row),
                        selected = picked.has(row.testId),
                        pass = row.result.passed
                      const d = can ? row.result.first : undefined
                      const diff = d ? differenceText(d, index, t) : undefined
                      const status = can
                        ? pass
                          ? "qaPassed"
                          : "qaFailed"
                        : row.disconnected
                          ? "qsMissing"
                          : row.duplicate
                            ? "qsKnown"
                            : "qsRepeated"
                      const Mark = can ? (pass ? CheckCircle2 : XCircle) : CopyCheck
                      return (
                        <div
                          key={row.testId}
                          className="qs-row"
                          data-picked={selected}
                          data-state={category(row)}
                        >
                          {can ? (
                            <SelectionMark
                              label={row.target}
                              checked={selected}
                              set={(v) => mark([row], v)}
                            />
                          ) : (
                            <span />
                          )}
                          <div className="qs-name">
                            <strong dir="auto">{row.name}</strong>
                            {row.target !== row.name && (
                              <small>
                                {t("qsNewName")} · <bdi>{row.target}</bdi>
                              </small>
                            )}
                            {(row.repeat || row.duplicate) && (row.repeat || row.duplicate) !== row.name && (
                              <small>
                                <bdi>{row.repeat || row.duplicate}</bdi>
                              </small>
                            )}
                          </div>
                          <div className="qs-trip">
                            <span>
                              <bdi>{title(row.start)}</bdi>
                              {row.steps > 0 && (
                                <>
                                  {" "}
                                  → <bdi>{title(row.end)}</bdi>
                                </>
                              )}
                            </span>
                            <small>
                              {t("qaSteps")} {row.steps} · {t("revision")} {row.revision}
                            </small>
                          </div>
                          <span className="qs-state">
                            <Mark size={14} />
                            {t(status)}
                          </span>
                          {d && diff && (
                            <div className="qs-diff">
                              <span>
                                {t("qaStep")} {full ? d.at : number(d.at)} · {t(reasons[d.code])}{" "}
                                {diff.subject && (
                                  <>
                                    {" "}
                                    · <bdi>{diff.subject}</bdi>
                                  </>
                                )}
                              </span>
                              <span>
                                {t("qaExpected")} <bdi>{diff.expected}</bdi> → {t("qaActual")}{" "}
                                <bdi>{diff.actual}</bdi>
                              </span>
                            </div>
                          )}
                        </div>
                      )
                    }}
                  </Windowed>
                </section>
              </>
            )}
          </Modal.Body>
          {plan && (
            <div className="qs-note">
              {plan.foreign && plan.rows.some(eligible) && (
                <Checkbox slot={null} isDisabled={busy} isSelected={confirmed} onChange={confirm}>
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Label>{t("qsConfirm")}</Label>
                  </Checkbox.Content>
                </Checkbox>
              )}
              {changed > 0 ? (
                <p className="qs-keep">
                  <AlertTriangle size={15} />
                  {t("qsKeep")} ({changed})
                </p>
              ) : (
                <p>{t("qsSafe")}</p>
              )}
            </div>
          )}
          {(error || over) && (
            <p className="qs-error" role="alert">
              {error || t("qsLimit")}
              {stale && file && (
                <Button size="sm" variant="tertiary" isDisabled={busy} onPress={() => void load(file)}>
                  {t("qaRefresh")}
                </Button>
              )}
            </p>
          )}
          <Modal.Footer>
            {plan && (
              <small>
                {t("qsSpace")} · {plan.remaining.count}
              </small>
            )}
            <span className="spacer" />
            <Button size="sm" variant="tertiary" isDisabled={busy} onPress={close}>
              {t("cancel")}
            </Button>
            {plan && (
              <Button size="sm" isDisabled={!enabled} onPress={() => void save()}>
                {t("import")} · {picked.size}
              </Button>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
