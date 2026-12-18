import { useState } from "react"
import { Button, Checkbox, Label, Tabs } from "@heroui/react"
import { ArrowUpRight, Download, FileWarning } from "lucide-react"
import { download } from "./api"
import { failure, useT, type Key } from "./i18n"
import type { Project } from "./model"
import { Picker } from "./ui"
import { Windowed } from "./Windowed"

const categories = {
  skipped: "fxSkipped",
  alternates: "fxAlternates",
  notes: "fxNotes",
  omitted: "fxOmitted",
  action: "fxAction",
  revision: "fxRevision",
  style: "fxStyle",
  production: "fxProduction",
} as const satisfies Record<string, Key>
type Category = keyof typeof categories
export type Example = { line: number; scene?: number; detail: string; text: string; truncated: boolean }
export type Issues = Partial<Record<Category, { count: number; items: Example[] }>>

export function withNotes(project: Project, picks: Set<Example>, issues: Issues): Project {
  if (!picks.size) return project
  const additions = new Map<number, string[]>()
  // Apply complete, explicitly chosen runs in source order. The original
  // parser output stays untouched when a choice is reversed or the user goes back.
  for (const row of issues.skipped?.items ?? []) {
    if (!picks.has(row) || row.truncated || row.scene === undefined || !row.text.trim()) continue
    const notes = additions.get(row.scene) ?? []
    notes.push(row.text)
    additions.set(row.scene, notes)
  }
  return {
    ...project,
    scenes: project.scenes.map((scene, i) => {
      const added = additions.get(i)
      if (!added || scene.omitted) return scene
      return { ...scene, notes: [scene.notes, ...added].filter(Boolean).join("\n") }
    }),
  }
}

export function FdxReview({
  project,
  issues,
  picks,
  choose,
  showScript,
  script,
  busy,
}: {
  project: Project
  issues: Issues
  picks: Set<Example>
  choose: (picks: Set<Example>) => void
  showScript: (scene: number | "preview" | undefined) => void
  script: boolean
  busy: boolean
}) {
  const t = useT()
  const keys = (Object.keys(categories) as Category[]).filter((key) => issues[key])
  const [selected, select] = useState(keys[0])
  const [error, fail] = useState<unknown>()
  const [page, turn] = useState(0)
  const group = issues[selected]!
  function openCategory(key: Category) {
    select(key)
    turn(0)
  }
  const label = (key: Category) => t(categories[key])
  const name = (index: number) => {
    const scene = project.scenes[index]
    return (scene.productionNumber || String(index + 1).padStart(2, "0")) + " · " + scene.title
  }
  const source = (item: Example) => "XML " + item.line + " · " + item.detail
  const example = (item: Example) => item.text + (item.truncated ? "…" : "")
  async function saveReport() {
    fail(undefined)
    const report = [project.title, t("fxHint"), t("fxLimit")]
    for (const key of keys) {
      const { count, items } = issues[key]!
      report.push("", label(key) + " (" + count + ")")
      for (const item of items) {
        report.push(source(item) + (item.scene === undefined ? "" : " · " + name(item.scene)))
        if (item.text) report.push(example(item))
      }
    }
    try {
      await download(project.title + " - FDX", "txt", report.join("\n"))
    } catch (error) {
      fail(error)
    }
  }
  return (
    <div className="fx-review">
      <div className="fx-switch">
        <Tabs
          selectedKey={script ? "script" : "check"}
          onSelectionChange={(v) => showScript(v === "script" ? "preview" : undefined)}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("oxReview")}>
              <Tabs.Tab id="check">
                <FileWarning size={15} />
                {t("fxReview")} · {keys.reduce((sum, key) => sum + issues[key]!.count, 0)}
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="script">
                {t("script")}
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        {!!picks.size && (
          <small role="status">
            {t("notes")} +{picks.size}
          </small>
        )}
        <Button type="button" size="sm" variant="secondary" onPress={() => void saveReport()}>
          <Download size={14} />
          {t("fxExport")}
        </Button>
      </div>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {!script && (
        <>
          <p>{t("fxHint")}</p>
          <div className="fx-body">
            <div className="fx-picker">
              <Picker
                label={t("fxReview")}
                value={selected}
                options={Object.fromEntries(keys.map((key) => [key, label(key) + " · " + issues[key]!.count]))}
                change={(key) => openCategory(key as Category)}
              />
            </div>
            <nav aria-label={t("fxReview")}>
              {keys.map((key) => (
                <Button
                  type="button"
                  key={key}
                  size="sm"
                  variant="ghost"
                  className="fx-filter"
                  aria-pressed={key === selected}
                  onPress={() => openCategory(key)}
                >
                  <span>{label(key)}</span>
                  <b>{issues[key]!.count}</b>
                </Button>
              ))}
            </nav>
            <section key={selected} aria-label={label(selected)}>
              <h3>{label(selected)}</h3>
              {selected === "skipped" && <p>{t("fxRecover")}</p>}
              {(group.items.length < group.count || group.items.some((item) => item.truncated)) && (
                <p>{t("fxLimit")}</p>
              )}
              <Windowed
                size={12}
                label={label(selected)}
                items={group.items}
                cursor={{ index: page, select: (item) => turn(group.items.indexOf(item)) }}
              >
                {(item, index) => (
                  <div className="fx-entry" key={index}>
                    <small>{source(item)}</small>
                    {item.scene !== undefined && (
                      <Button type="button" size="sm" variant="ghost" onPress={() => showScript(item.scene)}>
                        <span>{name(item.scene)}</span>
                        <ArrowUpRight size={14} />
                      </Button>
                    )}
                    {item.text && <blockquote>{example(item)}</blockquote>}
                    {selected === "skipped" &&
                      item.scene !== undefined &&
                      !item.truncated &&
                      !project.scenes[item.scene].omitted && (
                        <Checkbox
                          slot={null}
                          isDisabled={busy}
                          isSelected={picks.has(item)}
                          onChange={(checked) => {
                            const next = new Set(picks)
                            if (checked) next.add(item)
                            else next.delete(item)
                            choose(next)
                          }}
                        >
                          <Checkbox.Content>
                            <Checkbox.Control>
                              <Checkbox.Indicator />
                            </Checkbox.Control>
                            <Label>{t("fxKeep")}</Label>
                          </Checkbox.Content>
                        </Checkbox>
                      )}
                  </div>
                )}
              </Windowed>
            </section>
          </div>
        </>
      )}
    </div>
  )
}
