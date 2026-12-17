import { useContext, useEffect, useState } from "react"
import { Button, Checkbox, Input, Label, Radio, RadioGroup, Spinner, TextField } from "@heroui/react"
import { BookOpen, Folder, Copy } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, Language, useT } from "./i18n"
import { type Summary } from "./model"
import { validTitle } from "./outline"
import { Popup } from "./ui"
import "./script-format.css"

type Size = {
  scenes: number
  entries: number
  bytes: number
  metadataBytes: number
  largeScene: boolean
  limits: {
    scenes: number
    entries: number
    bytes: number
    metadataBytes: number
    sceneBytes: number
    pagedBytes: number
  }
}

export function PagedOption({ value, change }: { value: boolean; change: (v: boolean) => void }) {
  const t = useT()
  return (
    <div className="sf-option">
      <Checkbox className="pt-check" aria-label={t("pgPaged")} isSelected={value} onChange={change}>
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>{t("pgPaged")}</Label>
        </Checkbox.Content>
      </Checkbox>
      {value && <small>{t("pgModeHint")}</small>}
    </div>
  )
}

export function CopyProject({
  entry,
  close,
  created,
}: {
  entry: Summary
  close: () => void
  created: (copy: Summary) => void
}) {
  const t = useT()
  const locale = useContext(Language)
  const suggested = entry.title + " – " + t("copyTitle")
  const [title, rename] = useState(validTitle(suggested) ? suggested : entry.title)
  const [paged, select] = useState(!!entry.paged)
  const [data, receive] = useState<Size>()
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [saving, wait] = useState(false)
  const [source, update] = useState(entry)
  const { id, revision } = source
  useEffect(() => {
    let live = true
    let timer: number | undefined
    let current = entry
    async function load(step: number) {
      try {
        if (attempt && !step) {
          const list = await call<Summary[]>("list")
          if (!live) return
          const row = list.find((p) => p.id === entry.id)
          if (!row) throw { code: "not_found" }
          current = row
          update(row)
        }
        const response = await call<Size | { pending: true }>("scriptCopyInfo", {
          id: current.id,
          revision: current.revision,
          background: step < 20,
        })
        if (!live) return
        if ("pending" in response) {
          timer = window.setTimeout(() => void load(step + 1), Math.min(250, 80 + 40 * step))
        } else receive(response)
      } catch (e) {
        if (live) fail(e)
      }
    }
    void load(0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [entry, attempt])
  const size = (n: number) => {
    const megabytes = n >= 1024 * 1024
    const value = n / (megabytes ? 1024 * 1024 : 1024)
    return value.toLocaleString(locale, { maximumFractionDigits: 2 }) + (megabytes ? " MiB" : " KiB")
  }
  const name = title.trim()
  const extra = new TextEncoder().encode(JSON.stringify(name)).length - 2
  const bytes = (data?.bytes ?? 0) + extra
  const metadata = (data?.metadataBytes ?? 0) + extra
  const limits = data?.limits
  const regularProblem =
    data &&
    limits &&
    (data.scenes > limits.scenes
      ? t("scenes") + " · " + limits.scenes.toLocaleString(locale)
      : data.entries > limits.entries
        ? t("pgEntries") + " · " + limits.entries.toLocaleString(locale)
        : bytes > limits.bytes
          ? size(limits.bytes)
          : "")
  const pagedProblem =
    data &&
    limits &&
    (data.largeScene
      ? t("scene") + " · " + size(limits.sceneBytes)
      : metadata > limits.metadataBytes
        ? t("pgMetadata") + " · " + size(limits.metadataBytes)
        : bytes > limits.pagedBytes
          ? size(limits.pagedBytes)
          : "")
  const valid = !!data && validTitle(name) && !(paged ? pagedProblem : regularProblem)
  const conflict = (issue as Failure)?.code === "conflict"
  const options = [
    {
      value: "full",
      label: t("pgFullEditor"),
      detail: t("pgFullHint"),
      problem: regularProblem,
      icon: Folder,
    },
    { value: "paged", label: t("pgPaged"), detail: t("pgModeHint"), problem: pagedProblem, icon: BookOpen },
  ]
  return (
    <Popup
      title={t("duplicate")}
      close={close}
      button={t("pgCreateCopy")}
      disabled={!valid || !!issue || saving}
      submit={async () => {
        if (!valid || saving || issue) return
        wait(true)
        try {
          const result = await call<Summary>("copyScript", { id, revision, title: name, paged })
          created(result)
        } catch (e) {
          if ((e as Failure)?.code === "conflict") fail(e)
          else throw e
        } finally {
          wait(false)
        }
      }}
    >
      <div className="sf-dialog" inert={saving}>
        <div className="sf-source">
          <Copy size={16} />
          <strong className="ellipsis" dir="auto" title={source.title}>
            {source.title}
          </strong>
          <small>
            {t("revision")} {revision}
          </small>
          {data && (
            <div className="sf-size">
              <span>
                {t("scenes")} {data.scenes.toLocaleString(locale)}
              </span>
              <span>
                {t("pgEntries")} {data.entries.toLocaleString(locale)}
              </span>
              <span>{size(bytes)}</span>
            </div>
          )}
        </div>
        <TextField
          fullWidth
          autoFocus
          isRequired
          value={title}
          onChange={rename}
          isInvalid={!!title && !validTitle(name)}
        >
          <Label>{t("projectName")}</Label>
          <Input dir="auto" onFocus={(e) => e.target.select()} />
        </TextField>
        <RadioGroup
          aria-label={t("tools")}
          value={paged ? "paged" : "full"}
          onChange={(v) => select(v === "paged")}
        >
          {options.map(({ value, label, detail, problem, icon: Icon }) => (
            <Radio key={value} value={value} aria-label={label} isDisabled={!!problem}>
              <Radio.Content>
                <Radio.Control>
                  <Radio.Indicator />
                </Radio.Control>
                <Label>
                  <strong>
                    <Icon size={15} />
                    {label}
                  </strong>
                  <small>{detail}</small>
                  {!!problem && (
                    <small className="sf-limit">
                      {t("pgOverLimit")} · {problem}
                    </small>
                  )}
                </Label>
              </Radio.Content>
            </Radio>
          ))}
        </RadioGroup>
        <small>{t("pgCopyHint")}</small>
        {!!issue ? (
          <div className="sf-error">
            <p role="alert">{conflict ? t("pgChanged") : failure(t, issue)}</p>
            <Button
              variant="secondary"
              size="sm"
              onPress={() => {
                receive(undefined)
                fail(undefined)
                retry(attempt + 1)
              }}
            >
              {t(conflict ? "latest" : "retry")}
            </Button>
          </div>
        ) : !data || saving ? (
          <div role="status" className="row">
            <Spinner size="sm" />
            {t(saving ? "saving" : "loading")}
          </div>
        ) : null}
      </div>
    </Popup>
  )
}
