import { useMemo, useState } from "react"
import { Button, Input, TextField } from "@heroui/react"
import { ArrowDown, ArrowRight, FileText, Info, Pencil, TriangleAlert } from "lucide-react"
import { useT } from "./i18n"
import { Picker, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { Emphasized } from "./Emphasized"
import { number, type Character, type Scene } from "./model"
import { fold } from "./navigation"
import { castName, type EditTarget } from "./PasteCast"
import {
  issueLabels,
  place,
  type Checked,
  type Placement,
  type PasteRequest,
  type Speaker,
  type IncomingScene,
  type Paragraph,
} from "./pasteModel"

type Row = {
  index: number
  scene: IncomingScene
  paragraph?: { line: Paragraph; block: number; speaker?: string }
}
function previewRows(
  scenes: IncomingScene[],
  cues: Map<number, Speaker>,
  people: Map<string, Character>,
  search: string,
  withHeading: boolean,
) {
  const rows: Row[] = []
  function resolve(line: Paragraph) {
    if (line.characterId) return people.get(line.characterId)?.name
    const entry = line.cue == null ? undefined : cues.get(line.cue)
    return entry ? (castName(entry, people) ?? (!entry.selected ? entry.name : undefined)) : undefined
  }
  const key = fold(search)
  for (const [index, scene] of scenes.entries()) {
    const showAll = !key || fold([scene.title, scene.heading, scene.productionNumber].join(" ")).includes(key)
    const lines: Row[] = []
    for (const [block, line] of scene.blocks.entries()) {
      const src = line.cue == null ? undefined : cues.get(line.cue)
      const next = scene.blocks[block + 1]
      const following = line.kind === "parenthetical" && next?.kind === "dialogue" ? next : undefined
      const name = resolve(line) ?? (following && resolve(following))
      const extension =
        line.cueExtension ?? (following && resolve(following) === name ? following.cueExtension : undefined)
      const speaker = name && extension ? name + " " + extension : name
      if (!showAll && !fold([line.text, src?.name, speaker].join(" ")).includes(key)) continue
      lines.push({ scene, index, paragraph: { line, block, speaker } })
    }
    if ((showAll || lines.length) && withHeading) rows.push({ index, scene })
    rows.push(...lines)
  }
  return rows
}

export function ScriptPreview({
  data,
  cast,
  edit,
  busy,
}: {
  data: Checked
  cast: Map<string, Character>
  edit: (target: EditTarget) => void
  busy: boolean
}) {
  const t = useT(),
    { preview, request } = data
  const [query, search] = useState("")
  const cueMap = useMemo(() => new Map(preview.cast.map((c) => [c.cue, c])), [preview])
  const changed = useMemo(() => new Set(request.edits?.map((e) => e.scene + "-" + e.block)), [request.edits])
  const rows = useMemo(
    () => previewRows(preview.scenes, cueMap, cast, query, preview.mode === "scenes"),
    [preview, cueMap, cast, query],
  )
  return (
    <section className="ps-preview">
      <header>
        <h3>
          <FileText />
          {t("psPreview")}
        </h3>
        <TextField aria-label={t("search")} value={query} onChange={search}>
          <Input placeholder={t("search")} maxLength={240} />
        </TextField>
      </header>
      <div className="ps-scroll">
        {!rows.length && <p>{t("noResults")}</p>}
        <Windowed key={query + "-" + preview.mode} items={rows} size={48} label={t("psPreview")}>
          {({ scene, index, paragraph }, n) => {
            if (!paragraph)
              return (
                <header key={index} className="ps-heading">
                  <small>
                    {t("scene")} {number(index)}{" "}
                    {scene.productionNumber ? " · #" + scene.productionNumber : ""}
                    {scene.pageBreakBefore ? " · " + t("spManual") : ""}
                  </small>
                  <strong dir="auto">{scene.heading || scene.title}</strong>
                  {scene.omitted && <small>{t("spOmitNotice")}</small>}
                  {scene.synopsis && (
                    <p dir="auto">
                      {t("synopsis")} · {scene.synopsis}
                    </p>
                  )}
                  {scene.notes && (
                    <p dir="auto">
                      {t("notes")} · {scene.notes}
                    </p>
                  )}
                  {!!scene.choices && (
                    <small>
                      <ArrowDown size={12} />
                      {t("psLink")}
                    </small>
                  )}
                </header>
              )
            const { line, block, speaker } = paragraph
            const wrap =
              line.kind === "parenthetical" && !(line.text.startsWith("(") && line.text.endsWith(")"))
            const key = index + "-" + block,
              corrected = changed.has(key)
            const firstOnPage = n % 48 === 0 && preview.mode === "scenes"
            const prev = n % 48 === 0 ? undefined : rows[n - 1]?.paragraph
            const followsDirection =
              prev?.line.kind === "parenthetical" &&
              prev.block + 1 === block &&
              prev.speaker === speaker &&
              speaker
            const showCue =
              !followsDirection && (line.kind === "dialogue" || (line.kind === "parenthetical" && speaker))
            return (
              <div key={key} className="ps-incoming">
                {firstOnPage && (
                  <small>
                    {t("scene")} {number(index)} · {scene.heading || scene.title}
                  </small>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  isDisabled={busy}
                  className={"ps-para is-" + line.kind}
                  data-corrected={corrected}
                  aria-label={
                    t("psCorrect") + " · " + number(index) + " · " + number(block) + " · " + t(line.kind)
                  }
                  onPress={() =>
                    edit({
                      scene: index,
                      block,
                      line,
                      original: data.original[index].blocks[block],
                      changed: corrected,
                    })
                  }
                >
                  <small>{number(block)}</small>
                  <span>
                    {line.pageBreakBefore && <small>{t("spManual")}</small>}
                    {line.dualDialogue && <small>{t("dualTitle")}</small>}
                    {showCue && <b dir="auto">{speaker || t("psNone")}</b>}
                    <span dir="auto">
                      {wrap && "("}
                      <Emphasized text={line.text || (wrap ? "" : "—")} emphasis={line.emphasis} />
                      {wrap && ")"}
                    </span>
                  </span>
                  <Pencil />
                </Button>
              </div>
            )
          }}
        </Windowed>
      </div>
    </section>
  )
}

export function PlacementPanel({
  data,
  scene,
  blockId,
  busy,
  set,
  move,
}: {
  data: Checked
  scene: Scene
  blockId: string
  busy: boolean
  set: (patch: Partial<PasteRequest>) => void
  move: (placement: Placement) => void
}) {
  const t = useT(),
    { preview, request } = data
  const options: Record<string, string> = {}
  const index = scene.blocks.findIndex((b) => b.id === blockId)
  if (index >= 0) {
    options.before = t("psBefore")
    options.after = t("psAfter")
  }
  options.append = t("psEnd")
  options.scenes = t("psNew")
  const value = place(request, preview)
  const paragraphCount = preview.scenes.reduce((n, s) => n + s.blocks.length, 0)
  const created = preview.cast.filter((c) => c.selected?.mode === "new").length
  const affected = new Set(preview.affectedIds)
  const numeric = request.stripNumbers || preview.scenes.some((s) => s.productionNumber)
  return (
    <section className="ps-placement">
      <h3>
        <ArrowRight />
        {t("psIssues")}
      </h3>
      <strong dir="auto">{scene.title}</strong>
      <Picker
        label={t("psDestination")}
        options={options}
        value={value}
        change={(p) => {
          if (!busy) move(p as Placement)
        }}
      />
      {index >= 0 && (value === "before" || value === "after") && (
        <p className="ps-anchor" dir="auto">
          {number(index)} ·{" "}
          <Emphasized
            text={scene.blocks[index].text || t(scene.blocks[index].kind)}
            emphasis={scene.blocks[index].emphasis}
          />
        </p>
      )}
      {numeric && (
        <SelectionMark
          label={t("psStrip")}
          checked={!!request.stripNumbers}
          caption
          set={(x) => {
            if (!busy) set({ stripNumbers: x })
          }}
        />
      )}
      <dl>
        {preview.mode === "scenes" && (
          <>
            <dt>{t("scenes")}</dt>
            <dd>{preview.scenes.length}</dd>
          </>
        )}
        <dt>{t("psParagraphs")}</dt>
        <dd>{paragraphCount}</dd>
        <dt>{t("psCues")}</dt>
        <dd>{preview.cast.length}</dd>
        <dt>{t("newCharacter")}</dt>
        <dd>{created}</dd>
        {!!request.edits?.length && (
          <>
            <dt>{t("psChanged")}</dt>
            <dd>{request.edits.length}</dd>
          </>
        )}
      </dl>
      {!!preview.issues.length && (
        <section className="ps-issues">
          <Windowed items={preview.issues} size={12} label={t("psIssues")}>
            {(issue, i) => {
              const blocking = ["empty", "ambiguous", "number", "headed", "omittedTarget", "limit"].includes(
                issue.code,
              )
              const Glyph = blocking ? TriangleAlert : Info
              const cue = preview.cast.find((c) => c.cue === issue.cue)
              const scene = issue.scene == null ? undefined : preview.scenes[issue.scene]
              return (
                <div key={i} data-blocking={blocking}>
                  <Glyph />
                  <span>
                    {cue && <b>{cue.name} · </b>}
                    {scene && <b>{scene.productionNumber ? "#" + scene.productionNumber : scene.title} · </b>}
                    {t(issueLabels[issue.code] ?? "invalid")}
                  </span>
                </div>
              )
            }}
          </Windowed>
        </section>
      )}
      {affected.size > 0 &&
        scene.blocks.map((b, i) =>
          affected.has(b.id) ? (
            <p key={b.id} className="ps-anchor">
              {number(i)} · <Emphasized text={b.text} emphasis={b.emphasis} />
            </p>
          ) : null,
        )}
    </section>
  )
}
