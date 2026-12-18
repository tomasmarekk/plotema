import { useState } from "react"
import { Button } from "@heroui/react"
import { ArrowUpRight, Check, ChevronLeft, GitCompare, BookOpen, TriangleAlert, X } from "lucide-react"
import { useT } from "./i18n"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import { Wording } from "./MergeComparison"
import { Emphasized } from "./Emphasized"
import { RestoreImpact } from "./LineChange"
import { byline } from "./historyModel"
import type { LineSource } from "./historyModel"
import { lineNumber, applyProblem, alternateEmphasis, type Line, type Alternate } from "./alternateModel"
import "./merge.css"
import "./history.css"

type Pair = { line: Line; alt: Alternate }
type View = { project: LineSource; line: Line; alt?: Alternate; draft?: string }

function Comparison({ project, line, alt, draft, scene = false }: View & { scene?: boolean }) {
  const t = useT()
  const text = draft ?? alt?.text
  const emphasis = alternateEmphasis(line, alt, draft)
  const problem = alt && draft === undefined ? applyProblem(line, alt) : undefined
  const changed =
    alt && line.scene && line.kind === alt.kind && line.text !== alt.baseText && text !== line.text
  const display = (s: string | undefined) => (s === "" && line.kind === "choices" ? t("continue") : s)
  const cue = (id: string) => project.characters.find((c) => c.id === id)?.name
  const blocks = line.scene?.blocks ?? []
  const current = line.kind === "choices" ? blocks.length : line.position
  function context(start: number, end: number) {
    return blocks.slice(Math.max(start, 0), end).map((b) => (
      <div key={b.id} className={"alt-context is-" + b.kind}>
        {b.speaker && <b>{cue(b.speaker)}</b>}
        <p dir="auto">
          <Emphasized text={b.text} emphasis={b.emphasis} />
        </p>
      </div>
    ))
  }
  return (
    <>
      {scene && line.scene ? (
        <div className="alt-page">
          <strong dir="auto">{line.scene.heading || line.scene.title}</strong>
          {context(current - 2, current)}
          <div className={"alt-context focus is-" + line.kind}>
            <b>{line.cue}</b>
            <p dir="auto">
              <Emphasized text={display(text ?? line.text) || "—"} emphasis={emphasis} />
            </p>
          </div>
          {line.kind === "choices"
            ? line.scene.choices
                .filter((c) => c.id !== line.id)
                .map((c) => (
                  <div key={c.id} className="alt-context is-choices">
                    <p dir="auto">{display(c.label)}</p>
                  </div>
                ))
            : context(current + 1, current + 3)}
        </div>
      ) : (
        <div className="alt-diff">
          {line.scene && (
            <div className="alt-source">
              <small>{t("altMain")}</small>
              <Wording
                text={display(line.text)!}
                emphasis={line.emphasis}
                from={display(text)}
                missing={false}
              />
            </div>
          )}
          {text !== undefined && (
            <div className="alt-candidate">
              <small>
                {t("altText")}
                {alt && draft === undefined && " · " + byline(alt.author, t)}
              </small>
              <Wording text={display(text)!} emphasis={emphasis} from={display(line.text)} missing={false} />
            </div>
          )}
        </div>
      )}
      {problem && <div className="alt-hint">{t(problem)}</div>}
      {changed && (
        <div className="alt-change">
          <strong>
            <TriangleAlert size={14} />
            {t("altChanged")}
          </strong>
          <small>
            {t("altBase")} · #{alt.revision}
          </small>
          <p dir="auto">
            <Emphasized
              text={display(alt.baseText) || "—"}
              emphasis={alt.baseText === alt.text ? alt.emphasis : undefined}
            />
          </p>
        </div>
      )}
      {!problem && text !== undefined && text !== line.text && line.scene && (
        <RestoreImpact project={project} lineId={line.id} replacement={text} locale="" />
      )}
    </>
  )
}

export function AlternatePreview({ jump, ...view }: View & { jump: () => void }) {
  const t = useT()
  const [preview, set] = useState(false)
  const { line, alt, draft } = view
  return (
    <section className="alt-preview">
      <header>
        <div>
          <small>
            {lineNumber(line)}
            {line.scene && " · "}
            {line.scene?.title ?? t("revMissing")}
          </small>
          <h2 dir="auto">{line.cue}</h2>
        </div>
        {line.scene && (
          <Icon label={t("altScript")} run={jump}>
            <ArrowUpRight />
          </Icon>
        )}
      </header>
      {line.scene && (
        <div className="alt-modes">
          <Button
            variant={!preview ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={!preview}
            onPress={() => set(false)}
          >
            <GitCompare />
            {t("altCompare")}
          </Button>
          <Button
            variant={preview ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={preview}
            onPress={() => set(true)}
          >
            <BookOpen />
            {t("altPreview")}
          </Button>
        </div>
      )}
      <Comparison {...view} scene={preview} />
      {draft === undefined && alt?.note && (
        <div className="alt-note">
          <small>{t("altNote")}</small>
          <p dir="auto">{alt.note}</p>
        </div>
      )}
    </section>
  )
}

export function AlternateReview({
  project,
  pairs,
  remove,
  back,
  apply,
  busy,
}: {
  project: LineSource
  pairs: Pair[]
  remove: (alt: Alternate) => void
  back: () => void
  apply: () => void
  busy: boolean
}) {
  const t = useT()
  return (
    <>
      <section className="alt-review">
        <h2>
          {t("altReview")} · {pairs.length}
        </h2>
        <p>{t("altApplyHint")}</p>
        <Windowed items={pairs} label={t("altReview")} size={12}>
          {({ line, alt }) => (
            <article key={line.id}>
              <header>
                <strong>
                  {lineNumber(line)} · {line.scene?.title} · {line.cue}
                </strong>
                <Icon label={t("accessRemove") + " · " + line.cue} run={() => remove(alt)} disabled={busy}>
                  <X />
                </Icon>
              </header>
              <Comparison project={project} line={line} alt={alt} />
            </article>
          )}
        </Windowed>
      </section>
      <footer className="alt-bar">
        <Button size="sm" variant="tertiary" onPress={back} isDisabled={busy}>
          <ChevronLeft />
          {t("back")}
        </Button>
        <span className="spacer" />
        <Button
          size="sm"
          onPress={apply}
          isDisabled={busy || !pairs.length || pairs.some(({ line, alt }) => !!applyProblem(line, alt))}
        >
          <Check />
          {t("altApply")} · {pairs.length}
        </Button>
      </footer>
    </>
  )
}
