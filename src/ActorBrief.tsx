import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Checkbox, Label, Modal, Spinner } from "@heroui/react"
import { ChevronLeft, ChevronRight, Download } from "lucide-react"
import { call, textParts, type Failure } from "./api"
import { briefBody, briefHeader, briefLines, briefOptions, type BriefLine, type Credits } from "./castModel"
import { failure, useGridLabels, useT, type Key } from "./i18n"
import type { Character } from "./model"
import { Icon } from "./ui"
import "./actor-brief.css"

type Script = { id: string; revision: number }
type Scope = Script & { characterId: string; finalOnly: boolean }
type Page = { rows: BriefLine[]; total: number; spoken: number }
type Props = { character: Character; close: () => void } & (
  { script: Script; credits?: never } | { script?: never; credits: Credits }
)

async function read(
  scope: Scope,
  offset: number,
  limit: number,
  signal: AbortSignal,
  expected?: Page,
  previous?: BriefLine,
) {
  const page = await call<Page & Omit<Scope, "id"> & { offset: number }>(
    "scriptActorBrief",
    { ...scope, offset, limit },
    signal,
  )
  signal.throwIfAborted()
  const { rows, total, spoken } = page
  if (
    page.revision !== scope.revision ||
    page.characterId !== scope.characterId ||
    page.finalOnly !== scope.finalOnly ||
    page.offset !== offset ||
    !Number.isSafeInteger(total) ||
    !Number.isSafeInteger(spoken) ||
    spoken < total ||
    total < offset ||
    (expected && (expected.total !== total || expected.spoken !== spoken)) ||
    !Array.isArray(rows) ||
    rows.length > limit ||
    offset + rows.length > total ||
    (limit && !rows.length && offset < total)
  )
    throw { code: "conflict" }
  for (const row of rows) {
    if (
      !Number.isSafeInteger(row.scene) ||
      !Number.isSafeInteger(row.block) ||
      row.scene < 0 ||
      row.block < 0 ||
      typeof row.text !== "string" ||
      (previous &&
        (row.scene < previous.scene || (row.scene === previous.scene && row.block <= previous.block)))
    )
      throw { code: "conflict" }
    previous = row
  }
  return page
}

const size = 40
export function ActorBrief({ character, credits, script, close }: Props) {
  const t = useT(),
    l = useGridLabels()
  const [fields, set] = useState(() => new Set<string>(["lines"]))
  const [finalOnly, approve] = useState(true)
  const [history, turn] = useState([0])
  const [attempt, retry] = useState(0)
  const [issue, fail] = useState<unknown>()
  const [progress, update] = useState<number>()
  const writing = useRef<AbortController | null>(null)
  const saving = progress !== undefined
  const lines = fields.has("lines")
  const offset = lines ? history.at(-1)! : 0
  const limit = lines ? size : 0
  const { id, revision } = script ?? {}
  const scope = useMemo(
    () => (id && revision !== undefined ? { id, revision, characterId: character.id, finalOnly } : undefined),
    [id, revision, character.id, finalOnly],
  )
  const local = useMemo(
    () => credits && briefLines(character.id, credits.appearances, finalOnly),
    [character.id, credits, finalOnly],
  )
  const [result, receive] = useState<{
    scope: Scope
    offset: number
    limit: number
    data?: Page
    error?: unknown
  }>()
  const current =
    result?.scope === scope && result?.offset === offset && result.limit === limit ? result : undefined
  const page = local
    ? { rows: local.rows.slice(offset, offset + limit), total: local.rows.length, spoken: local.spoken }
    : current?.data
  // Keep the focused page button mounted while the next chunk is in flight.
  // Never reuse a preview after the role, revision or approval scope changes.
  const pending = result && result.scope === scope && result.limit === limit && !page ? result : undefined
  const visible = page ?? pending?.data
  const start = pending?.offset ?? offset
  const end = start + (visible?.rows.length ?? 0)
  const error = issue ?? current?.error
  const stale = (error as Failure)?.code === "conflict"
  useEffect(() => {
    if (!scope) return
    const task = new AbortController()
    void read(scope, offset, limit, task.signal).then(
      (data) => {
        if (!task.signal.aborted) receive({ scope, offset, limit, data })
      },
      (error) => {
        if (!task.signal.aborted) receive({ scope, offset, limit, error })
      },
    )
    return () => task.abort()
  }, [scope, offset, limit, attempt])
  useEffect(
    () => () => {
      writing.current?.abort()
    },
    [],
  )
  const header = briefHeader(character, fields, t)
  const options: Key[] = briefOptions(character)
    .filter(([, value]) => !!value?.trim())
    .map(([label]) => label)
  const title = t("castBrief") + " · " + character.name
  async function save() {
    if (!page || writing.current || error) return
    const task = new AbortController()
    writing.current = task
    update(0)
    try {
      const file = textParts("txt")
      file.append(header)
      if (scope) {
        let start = 0,
          last: BriefLine | undefined
        // A profile-only handoff also rechecks membership and the saved revision.
        do {
          const chunk = await read(scope, start, lines ? 512 : 0, task.signal, page, last)
          file.append(briefBody(chunk.rows, t, last?.scene))
          last = chunk.rows.at(-1)
          start += chunk.rows.length
          update(start)
        } while (lines && start < page.total)
      } else if (local && lines) file.append(briefBody(local.rows, t))
      task.signal.throwIfAborted()
      file.append("\n")
      if ((await file.save(character.name.slice(0, 90) + " – " + t("castBrief"))) && !task.signal.aborted)
        close()
    } catch (e) {
      if (!task.signal.aborted) fail(e)
    } finally {
      writing.current = null
      if (!task.signal.aborted) update(undefined)
    }
  }
  function dismiss() {
    writing.current?.abort()
    close()
  }
  function option(key: Key) {
    return (
      <Checkbox
        key={key}
        isDisabled={saving}
        isSelected={fields.has(key)}
        onChange={(v) => {
          const next = new Set(fields)
          if (v) next.add(key)
          else next.delete(key)
          set(next)
        }}
      >
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>{t(key)}</Label>
        </Checkbox.Content>
      </Checkbox>
    )
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!saving}
      onOpenChange={(v) => {
        if (!v) dismiss()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="cast-brief" aria-label={title}>
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <Modal.Heading>{title}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="fields">
            <p>{t("castBriefHint")}</p>
            {!!options.length && <div className="cast-public">{options.map(option)}</div>}
            <div className="cast-approval row wrap">
              {option("lines")}
              <Checkbox
                isSelected={finalOnly}
                isDisabled={saving || !lines}
                onChange={(v) => {
                  approve(v)
                  turn([0])
                }}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label>{t("castFinalOnly")}</Label>
                </Checkbox.Content>
              </Checkbox>
              <span className="spacer" />
              <span role="status">{visible && lines ? visible.total + " / " + visible.spoken : ""}</span>
            </div>
            {!!error && (
              <div className="row wrap">
                <p role="alert">{stale ? t("pgChanged") : failure(t, error)}</p>
                {!stale && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      fail(undefined)
                      receive(undefined)
                      retry(attempt + 1)
                    }}
                  >
                    {t("retry")}
                  </Button>
                )}
              </div>
            )}
            {!error && !visible && <Spinner size="sm" aria-label={t("loading")} />}
            {visible && !stale && (
              <>
                <pre key={start} aria-busy={!page} className="cast-preview" dir="auto" tabIndex={0}>
                  {header}
                  {briefBody(visible.rows, t)}
                </pre>
                {lines && !visible.total && <p role="status">{t("noResults")}</p>}
              </>
            )}
          </Modal.Body>
          <Modal.Footer>
            {lines && !stale && visible && (start > 0 || end < visible.total) && (
              <div className="row cast-pages">
                <Icon
                  label={l("previous")}
                  disabled={saving || !start}
                  run={() => {
                    if (page) turn(history.slice(0, -1))
                  }}
                >
                  <ChevronLeft />
                </Icon>
                <span aria-live="polite">
                  {page ? (
                    <>
                      {start + 1}–{end} / {visible.total}
                    </>
                  ) : (
                    t("loading")
                  )}
                </span>
                <Icon
                  label={l("next")}
                  disabled={saving || end >= visible.total}
                  run={() => {
                    if (page) turn([...history, end])
                  }}
                >
                  <ChevronRight />
                </Icon>
              </div>
            )}
            <Button variant="tertiary" onPress={dismiss}>
              {t("cancel")}
            </Button>
            <Button
              variant="primary"
              isDisabled={
                !!error || !page || saving || (!options.some((k) => fields.has(k)) && (!lines || !page.total))
              }
              onPress={() => void save()}
            >
              {saving ? <Spinner size="sm" /> : <Download />}
              {saving && lines ? progress + " / " + page?.total : t("export") + " .txt"}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
