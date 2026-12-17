import { useMemo, useState } from "react"
import { Button } from "@heroui/react"
import { ArrowUpRight, CornerUpLeft, Pencil, Plus, TriangleAlert } from "lucide-react"
import { ArcEditor, type ArcDraft } from "./ArcEditor"
import { arcHere, type CastHistory, type CastPath } from "./castContext"
import { arcSequence, deleteArc, level, updateArc } from "./characterArc"
import { useT } from "./i18n"
import type { Project } from "./model"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./character-arcs.css"

interface Props {
  project: Project
  person: string
  history: CastHistory
  path?: CastPath
  change: (project: Project) => void
  show: (id: string) => void
  jump: (sceneId: string, visit: number) => void
}

export function InspectorArcs({ project, person, history, path, change, show, jump }: Props) {
  const t = useT()
  const [draft, edit] = useState<ArcDraft>()
  const arcs = useMemo(
    () => project.characterArcs?.filter((a) => a.characterId === person) ?? [],
    [project.characterArcs, person],
  )
  const rows = useMemo(() => {
    if (draft?.kind !== "point") return []
    const visits = path?.path.scenes.slice(0, path.through + 1)
    return arcSequence(project, draft.arc, visits).rows
  }, [draft, project, path?.path, path?.through])
  const close = () => edit(undefined)
  return (
    <section className="ci-arcs">
      <div className="row spread">
        <h3>
          {t("caTitle")}
          {arcs.length > 0 && " · " + arcs.length}
        </h3>
        <Icon label={t("caNew")} run={() => edit({ kind: "arc", character: person })}>
          <Plus />
        </Icon>
      </div>
      {arcs.length > 0 && (
        <div className="ci-key">
          {!path && t("scriptOrder") + " · "}
          {t("caArrival")} → {t("caAfter")}
        </div>
      )}
      <Windowed items={arcs} label={t("caTitle")} size={3}>
        {(arc) => {
          const { before, after, point, source, from, mismatch } = arcHere(arc, history)
          const excluded = history.omitted
          return (
            <article key={arc.id}>
              <div className="row">
                <Button
                  size="sm"
                  variant="ghost"
                  className="ci-arc"
                  aria-label={t("caTitle") + " · " + arc.title}
                  onPress={() => show(arc.id)}
                >
                  <span dir="auto">{arc.title}</span>
                  {!excluded && (
                    <strong data-mismatch={mismatch}>
                      {level(before)} → {level(after)}
                    </strong>
                  )}
                  <ArrowUpRight />
                </Button>
                <Icon
                  label={t(point ? "relEditTurn" : "relAddTurn") + " · " + arc.title}
                  run={() =>
                    edit({
                      kind: "point",
                      arc,
                      point,
                      sceneId: history.sceneId,
                      before: excluded ? arc.initial : before,
                    })
                  }
                >
                  {point ? <Pencil /> : <Plus />}
                </Icon>
              </div>
              {excluded ? (
                <small>{t("spOmitted")}</small>
              ) : (
                <>
                  {mismatch && (
                    <div className="ci-warning">
                      <TriangleAlert size={14} />
                      <span>
                        {t("caMismatch")} · {t("caExpected")} {level(point!.expected!)}
                      </span>
                    </div>
                  )}
                  {source?.sceneId && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="ci-source"
                      aria-label={[t("caVia"), source.title, path && t("cpStep") + " " + (from + 1)]
                        .filter(Boolean)
                        .join(" · ")}
                      onPress={() => jump(source.sceneId!, from)}
                    >
                      <CornerUpLeft />
                      <span className="ellipsis" title={source.title}>
                        {source.title}
                      </span>
                      {path && (
                        <small>
                          {t("cpStep")} {from + 1}
                        </small>
                      )}
                    </Button>
                  )}
                </>
              )}
              {point && (
                <div className="ci-point">
                  <b dir="auto">{point.title}</b>
                  {point.motivation && <p dir="auto">{point.motivation}</p>}
                </div>
              )}
            </article>
          )
        }}
      </Windowed>
      {draft && (
        <ArcEditor
          project={project}
          rows={rows}
          edit={draft}
          close={close}
          save={(arc, point) => {
            change(updateArc(project, arc, point))
            close()
          }}
          remove={(arc, point) => {
            change(deleteArc(project, arc, point))
            close()
          }}
        />
      )}
    </section>
  )
}
