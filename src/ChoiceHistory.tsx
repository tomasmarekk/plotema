import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Disclosure, Input } from "@heroui/react"
import { CornerDownRight, Link2, Plus, Search, X } from "lucide-react"
import { useT } from "./i18n"
import type { Choice } from "./model"
import { previousChoices, priorLimit, type ChoicePlace, type HistoryIndex } from "./priorChoices"
import { RuleSelect } from "./RuleEditor"
import { Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import "./choice-history.css"

type Prior = NonNullable<Choice["prior"]>

function Place({ index, row }: { index: HistoryIndex; row: ChoicePlace }) {
  const t = useT()
  const { choice, scene } = row
  const label = choice.label || t("continue")
  const source = index.names.get(scene.id)
  const target = index.names.get(choice.target)
  const title = [
    label,
    t("hcSource") + " · " + source + " (" + scene.id + ")",
    t("target") + " · " + target,
    choice.id,
  ].join("\n")
  return (
    <span className="hc-place" title={title}>
      <strong className="ellipsis" dir="auto">
        {label}
      </strong>
      <span className="hc-route">
        <span className="ellipsis" dir="auto">
          {source}
        </span>
        <CornerDownRight aria-hidden />
        <span className="ellipsis" dir="auto">
          {target}
        </span>
      </span>
      <code className="ellipsis">{choice.id}</code>
    </span>
  )
}

function PreviousPicker({
  index,
  excluded,
  choose,
  close,
}: {
  index: HistoryIndex
  excluded: Set<string>
  choose: (id: string) => void
  close: () => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const fallback = t("continue")
  const rows = useMemo(
    () => previousChoices(index, excluded, query, fallback),
    [index, excluded, query, fallback],
  )
  const form = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    form.current?.querySelector("input")?.focus({ preventScroll: true })
    form.current?.scrollIntoView({ block: "nearest" })
  }, [])
  return (
    <div
      className="hc-picker"
      ref={form}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className="hc-find">
        <Search aria-hidden />
        <Input
          fullWidth
          value={query}
          aria-label={t("hcSearch")}
          placeholder={t("hcSearch")}
          autoComplete="off"
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "ArrowDown")) return
            e.preventDefault()
            const first = form.current?.querySelector<HTMLButtonElement>(".hc-result")
            if (e.key === "Enter") first?.click()
            else first?.focus()
          }}
        />
        <Icon label={t("cancel")} run={close}>
          <X />
        </Icon>
      </div>
      {rows.length ? (
        <Windowed key={query} items={rows} label={t("hcPrior")} size={4}>
          {(row) => (
            <Button
              className="hc-result"
              variant="ghost"
              type="button"
              key={row.choice.id}
              onPress={() => choose(row.choice.id)}
            >
              <Place index={index} row={row} />
              <Plus aria-hidden />
            </Button>
          )}
        </Windowed>
      ) : (
        <small role="status">{t("noResults")}</small>
      )}
    </div>
  )
}

export function ChoiceHistory({
  draft,
  index,
  change,
}: {
  draft: Choice
  index: HistoryIndex
  change: (patch: Partial<Choice>) => void
}) {
  const t = useT()
  const [adding, show] = useState(false)
  const add = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const focusRow = useRef<number | null>(null)
  const { mode, tests } = draft.prior ?? { mode: "all", tests: [] }
  const exclude = useMemo(
    () => new Set([draft.id, ...(draft.prior?.tests ?? []).map((r) => r.choice)]),
    [draft.id, draft.prior],
  )
  const empty = index.byId.size <= tests.length + Number(index.byId.has(draft.id))
  const update = (next: Prior["tests"]) => change({ prior: next.length ? { mode, tests: next } : undefined })
  const dismiss = (row = -1) => {
    focusRow.current = row
    show(false)
  }
  useLayoutEffect(() => {
    if (adding || focusRow.current === null) return
    const buttons = panel.current?.querySelectorAll<HTMLButtonElement>(".hc-row .select__trigger")
    const row = buttons?.[Math.min(focusRow.current, buttons.length - 1)]
    ;(row ?? add.current)?.focus()
    focusRow.current = null
  }, [adding, tests])
  return (
    <section className="hc-history" ref={panel} aria-label={t("hcPrior")}>
      <div className="hc-bar">
        <SelectionMark
          label={t("hcOnce")}
          caption
          checked={!!draft.once}
          set={(once) => change({ once: once || undefined })}
        />
        {!adding && (
          <Button
            ref={add}
            type="button"
            size="sm"
            variant="tertiary"
            onPress={() => show(true)}
            isDisabled={empty || tests.length >= priorLimit}
          >
            {!empty && <Plus aria-hidden />}
            {t(empty ? "hcNone" : "hcAdd")}
          </Button>
        )}
      </div>
      {!!tests.length && (
        <div className="hc-prior">
          <div className="hc-bar">
            <h3>
              {t("hcPrior")}{" "}
              <small>
                {tests.length}/{priorLimit}
              </small>
            </h3>
            {tests.length > 1 && (
              <RuleSelect
                style="hc-mode"
                label={t("ruleMatch") + " · " + t("hcPrior")}
                value={mode}
                options={[
                  { id: "all", label: t("hcAll") },
                  { id: "any", label: t("hcAny") },
                ]}
                change={(id) => change({ prior: { mode: id as Prior["mode"], tests } })}
              />
            )}
          </div>
          {tests.map((test, i) => {
            const row = index.byId.get(test.choice)
            const label = t("hcPrior") + " " + (i + 1) + " · " + (row?.choice.label || t("continue"))
            return (
              <div className="hc-row" key={test.choice}>
                {row ? <Place index={index} row={row} /> : <span role="alert">{test.choice}</span>}
                <RuleSelect
                  label={label}
                  style="hc-taken"
                  value={test.taken ? "yes" : "no"}
                  options={[
                    { id: "yes", label: t("hcTaken") },
                    { id: "no", label: t("hcUntaken") },
                  ]}
                  change={(v) => update(tests.map((r, j) => (i === j ? { ...r, taken: v === "yes" } : r)))}
                />
                <Icon
                  label={t("delete") + " · " + label}
                  run={() => {
                    dismiss(i)
                    update(tests.filter((_, j) => i !== j))
                  }}
                >
                  <X />
                </Icon>
              </div>
            )
          })}
          {(!!draft.condition.trim() || !!draft.logic?.tests.length) && <small>{t("hcTip")}</small>}
        </div>
      )}
      {adding && (
        <PreviousPicker
          index={index}
          excluded={exclude}
          close={() => dismiss()}
          choose={(choice) => {
            if (exclude.has(choice) || tests.length >= priorLimit) return
            update([...tests, { choice, taken: true }])
            dismiss(tests.length)
          }}
        />
      )}
    </section>
  )
}

export function ChoiceDependencies({ index, rows }: { index: HistoryIndex; rows: ChoicePlace[] }) {
  const t = useT()
  return (
    <div className="hc-protected">
      <small>
        <Link2 aria-hidden />
        {t("hcProtected")}
      </small>
      <Disclosure>
        <Disclosure.Heading>
          <Disclosure.Trigger type="button" aria-label={t("hcUsedBy")}>
            <Disclosure.Indicator />
            {t("hcUsedBy")} · {rows.length}
          </Disclosure.Trigger>
        </Disclosure.Heading>
        <Disclosure.Content>
          <Disclosure.Body>
            <Windowed items={rows} label={t("hcUsedBy")} size={6}>
              {(row) => <Place key={row.choice.id} index={index} row={row} />}
            </Windowed>
          </Disclosure.Body>
        </Disclosure.Content>
      </Disclosure>
    </div>
  )
}
