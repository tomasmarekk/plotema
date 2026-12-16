import { Button, Checkbox, Label, TextArea } from "@heroui/react"
import { ArrowRight, FilePenLine, GitFork, Link2, Pin, Undo2, Workflow } from "lucide-react"
import { useContext, useMemo, useState } from "react"
import { Messages, useT } from "./i18n"
import { sceneLabel, type Project, type Scene } from "./model"
import { fold } from "./navigation"
import { Field } from "./ui"
import type { ReplyFork } from "./leadInModel"
import { originalLinks } from "./sceneInsert"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"

type Props = { project: Project; target: Scene }

export function ReplyDraft({
  target,
  project,
  edits,
  change,
}: Props & {
  edits: Map<string, string>
  change: (next: Map<string, string>) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [only, filter] = useState(false)
  const rows = useMemo(() => {
    const cast = new Map(project.characters.map((c) => [c.id, c.name]))
    return target.blocks.map((block, i) => {
      const label = String(i + 1).padStart(2, "0") + " · " + (cast.get(block.speaker) || t(block.kind))
      return { block, label, search: fold([block.id, label, block.text].join(" ")) }
    })
  }, [target, project.characters, t])
  const found = useMemo(() => {
    const q = fold(query.trim())
    return q ? rows.filter((r) => r.search.includes(q)) : rows
  }, [rows, query])
  const shown = only ? found.filter((r) => edits.has(r.block.id)) : found
  if (!rows.length) return null
  return (
    <div className="rv-lines">
      <div className="rv-heading">
        <h3>
          <FilePenLine />
          {t("rvLines")} · {rows.length}
        </h3>
        <Checkbox slot={null} isSelected={only} onChange={filter}>
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            <Label>
              {t("edited")} · {edits.size}
            </Label>
          </Checkbox.Content>
        </Checkbox>
      </div>
      {rows.length > 3 && (
        <div
          className="ip-filter"
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault()
          }}
        >
          <WorldSearch label={t("rvFind")} value={query} update={search} />
        </div>
      )}
      {!shown.length && <p>{t("noResults")}</p>}
      <Windowed key={query + ":" + only} items={shown} size={3} label={t("rvLines")}>
        {({ label, block }) => {
          const set = (text: string) => {
            const next = new Map(edits)
            if (text === block.text) next.delete(block.id)
            else next.set(block.id, text)
            change(next)
          }
          return (
            <div className="rv-line" key={block.id} data-edited={edits.has(block.id)}>
              <div className="rv-heading">
                <bdi>{label}</bdi>
                {edits.has(block.id) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={t("restore") + " · " + label}
                    onPress={() => set(block.text)}
                  >
                    <Undo2 />
                    {t("restore")}
                  </Button>
                )}
              </div>
              <TextArea
                fullWidth
                rows={2}
                aria-label={label}
                value={edits.get(block.id) ?? block.text}
                placeholder={t(block.kind)}
                onChange={(e) => set(e.target.value)}
              />
              {edits.has(block.id) && block.text && (
                <small>
                  {t("noteOriginal")} · <bdi>{block.text}</bdi>
                </small>
              )}
            </div>
          )
        }}
      </Windowed>
    </div>
  )
}

export function ForkPaths({ fork, title, original }: { fork: ReplyFork; title: string; original?: string }) {
  const t = useT()
  return (
    <div className="bf-paths">
      {[fork.original, fork.entry].map((step, i) => (
        <section key={step.choice.id} data-copy={i === 1}>
          <small>
            {i === 0 ? <Pin /> : <GitFork />}
            {t(i === 0 ? "liPinned" : "liSelected")} · <bdi>{step.scene.title}</bdi>
          </small>
          <div>
            <bdi>{step.choice.label || t("continue")}</bdi>
            <ArrowRight />
            <strong dir="auto">{i === 0 ? original || t("cxOriginal") : title.trim() || "…"}</strong>
          </div>
        </section>
      ))}
    </div>
  )
}

export function ForkScenes({
  fork,
  names,
  change,
}: {
  fork: ReplyFork
  names: string[]
  change: (titles: string[]) => void
}) {
  const t = useT()
  return (
    <section className="bf-via">
      <h3>
        <GitFork />
        {t("bfVia")} · {names.length}
      </h3>
      <p>{t("bfRules")}</p>
      <Windowed items={fork.stages} size={3} label={t("bfVia")}>
        {({ scene, choice }, i) => (
          <div key={choice.id}>
            <Field
              label={i + 1 + " · " + scene.title}
              value={names[i]}
              change={(v) => change(names.map((n, j) => (j === i ? v : n)))}
            />
            <small>
              <ArrowRight />
              <bdi>{choice.label || t("continue")}</bdi>
            </small>
          </div>
        )}
      </Windowed>
    </section>
  )
}

export function ReplyLinks({ project, target, fork }: Props & { fork?: ReplyFork }) {
  const t = useT()
  const { ui } = useContext(Messages)
  const links = useMemo(
    () =>
      originalLinks(
        project,
        target,
        (key) => ui[key],
        fork?.stages.map((s) => s.scene),
      ),
    [project, target, ui, fork],
  )
  const names = useMemo(
    () => new Map(project.scenes.map((s, i) => [s.id, sceneLabel(s, i) + " · " + s.title])),
    [project],
  )
  return (
    <>
      {!!target.choices.length && (
        <div className="rv-links">
          <h3>
            <Workflow />
            {t("rvExits")} · {target.choices.length}
          </h3>
          <Windowed items={target.choices} size={3} label={t("rvExits")}>
            {(c) => (
              <div key={c.id} className="rv-link">
                <bdi>
                  {c.label || t("continue")}
                  {c.once && " · " + t("chOnce")}
                </bdi>
                <ArrowRight />
                <bdi>{c.target === target.id ? t("rvLoop") : names.get(c.target)}</bdi>
              </div>
            )}
          </Windowed>
        </div>
      )}
      {!!links.length && (
        <div className="rv-links">
          <h3>
            <Link2 />
            {t("rvOriginal")} · {links.length}
          </h3>
          <Windowed items={links} size={4} label={t("rvOriginal")}>
            {(link, i) => (
              <div key={i} className="rv-link">
                <span>{link.type}</span>
                <bdi>{link.label}</bdi>
              </div>
            )}
          </Windowed>
        </div>
      )}
    </>
  )
}

export function CopyOption({
  label,
  count,
  value,
  change,
}: {
  label: string
  count: number
  value: boolean
  change: (checked: boolean) => void
}) {
  if (!count) return null
  return (
    <Checkbox slot={null} isSelected={value} onChange={change}>
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        <Label>
          {label} · {count}
        </Label>
      </Checkbox.Content>
    </Checkbox>
  )
}
