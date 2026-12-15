import { Portrait } from "./CastPortrait"
import { AtScene } from "./RelationshipContext"
import { useMemo, useState } from "react"
import { Button, Input, Label, TextField } from "@heroui/react"
import { ArrowUpRight, Plus } from "lucide-react"
import { AssetPicker } from "./Assets"
import { indexCast, patchCharacter, patchProfile } from "./castModel"
import { useT } from "./i18n"
import { sceneLabel, type Character, type Project } from "./model"
import { WritingArea } from "./ui"
import "./cast.css"

interface Props {
  project: Project
  person: Character
  sceneId: string
  change: (next: Project, key?: string) => void
  go: (sceneId: string, blockId?: string) => void
  open: () => void
  showArc: (arc: string) => void
}

export function CastInspector({ project, person: c, sceneId, change, go, open, showArc }: Props) {
  const t = useT()
  const [limit, show] = useState(6)
  const credits = useMemo(
    () => indexCast(project.scenes, project.storylines).get(c.id),
    [project.scenes, project.storylines, c.id],
  )
  const arcs = project.characterArcs?.filter((a) => a.characterId === c.id) ?? []
  const profile = c.profile ?? {}
  const assets = useMemo(() => new Map(project.assets?.map((a) => [a.id, a])), [project.assets])
  const prefix = "cast/" + c.id + "/"
  const edit = (key: "role" | "actor" | "voice" | "arc", value: string) =>
    change(patchProfile(project, c.id, { [key]: value }), prefix + key)
  const appearances = credits?.appearances ?? []
  return (
    <div className="inspector cast-context">
      <div className="cast-context-title row">
        <Portrait character={c} assets={assets} />
        <div>
          <strong>{c.name}</strong>
          <Button size="sm" variant="ghost" onPress={open} aria-label={t("castProfile") + " · " + c.name}>
            {t("castProfile")}
            <ArrowUpRight />
          </Button>
        </div>
      </div>
      <section className="cast-context-fields">
        <TextField fullWidth value={profile.role ?? ""} onChange={(v) => edit("role", v)}>
          <Label>{t("castRole")}</Label>
          <Input dir="auto" placeholder={t("none")} />
        </TextField>
        <TextField fullWidth value={profile.actor ?? ""} onChange={(v) => edit("actor", v)}>
          <Label>{t("castActor")}</Label>
          <Input dir="auto" placeholder={t("none")} />
        </TextField>
      </section>
      <section>
        <h3>{t("description")}</h3>
        <WritingArea
          label={t("description")}
          placeholder={t("characterHint")}
          value={c.description}
          change={(description) =>
            change(patchCharacter(project, c.id, { description }), prefix + "description")
          }
        />
        <h3>{t("castArc")}</h3>
        <WritingArea
          label={t("castArc")}
          placeholder={t("write")}
          value={profile.arc ?? ""}
          change={(v) => edit("arc", v)}
        />
        <div className="cast-arc-links">
          {(arcs.length ? arcs.slice(0, 4) : [undefined]).map((a) => {
            const point = a?.points.find((p) => p.sceneId === sceneId)
            return (
              <Button
                key={a?.id ?? ""}
                variant="ghost"
                size="sm"
                onPress={() => showArc(a?.id ?? "")}
                aria-label={[t("caTitle"), a?.title].filter(Boolean).join(" · ")}
              >
                <span className="ellipsis">{a?.title ?? t("caTitle")}</span>
                {point && (
                  <strong>
                    {point.value > 0 ? "+" : ""}
                    {point.value}
                  </strong>
                )}
                <ArrowUpRight />
              </Button>
            )
          })}
        </div>
        <h3>{t("castVoiceDirection")}</h3>
        <WritingArea
          label={t("castVoiceDirection")}
          placeholder={t("write")}
          value={profile.voice ?? ""}
          change={(v) => edit("voice", v)}
        />
      </section>
      <AtScene project={project} person={c.id} sceneId={sceneId} change={change} />
      <section>
        <h3>{t("castMedia")}</h3>
        <AssetPicker
          project={project}
          change={change}
          ids={profile.assetIds ?? []}
          portrait={profile.portrait ?? ""}
          apply={(next, assetIds, portrait) => change(patchProfile(next, c.id, { assetIds, portrait }))}
        />
      </section>
      <section className="cast-context-scenes">
        <h3>
          {t("castAppearances")} · {appearances.length}
        </h3>
        {appearances.slice(0, limit).map(({ scene, index, lines }) => {
          const first = lines.find((line) => line.spoken)
          return (
            <Button
              key={scene.id}
              size="sm"
              variant="ghost"
              aria-current={scene.id === sceneId || undefined}
              onPress={() => go(scene.id, first?.block.id)}
            >
              <span className="ordinal">{sceneLabel(scene, index)}</span>
              <span className="ellipsis" title={scene.title}>
                {scene.title}
              </span>
              <ArrowUpRight />
            </Button>
          )
        })}
        {appearances.length > limit && (
          <Button size="sm" variant="ghost" onPress={() => show(limit + 12)}>
            <Plus />
            {Math.min(12, appearances.length - limit)} {t("scenes")}
          </Button>
        )}
      </section>
    </div>
  )
}
