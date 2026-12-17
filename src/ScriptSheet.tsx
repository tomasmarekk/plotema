import { memo, useMemo, type ComponentProps, type ReactNode } from "react"
import { Button } from "@heroui/react"
import { GitFork, MapPin, Pencil } from "lucide-react"
import { useT } from "./i18n"
import { number, sceneLabel, type Character, type Scene, type Project } from "./model"
import { relevantLine, type Recipe } from "./collectionModel"
import type { Activate } from "./ScriptFlow"
import { ScriptRows } from "./ScriptRows"
import { WritingArea } from "./ui"
import { dualLayout } from "./dualDialogue"

export function sceneStories(project: Pick<Project, "storylines">, scene: Scene) {
  return (project.storylines ?? []).filter(
    (a) => scene.storylineIds?.includes(a.id) || a.beats.some((b) => b.sceneId === scene.id),
  )
}

function SceneLinks({
  stories,
  location,
  showStory,
  showLocation,
}: {
  stories: NonNullable<Project["storylines"]>
  location?: NonNullable<Project["locations"]>[number]
  showStory: (id: string) => void
  showLocation: (id: string) => void
}) {
  return (
    <>
      {(stories.length > 0 || location) && (
        <div className="story-reference">
          {stories.map((a) => (
            <Button
              className="arc-short"
              variant="tertiary"
              size="sm"
              key={a.id}
              onPress={() => showStory(a.id)}
            >
              <i style={{ background: a.color }} />
              <span className="ellipsis">{a.title}</span>
            </Button>
          ))}
          {location && (
            <Button variant="ghost" size="sm" onPress={() => showLocation(location.id)}>
              <MapPin />
              <span className="ellipsis">{location.name}</span>
            </Button>
          )}
        </div>
      )}
    </>
  )
}

type Sheet = {
  filter?: Recipe
  scene: Scene
  index: number
  active: boolean
  visit?: number
  activate: Activate
  cast: Map<string, Character>
  header?: ReactNode
  links: Pick<Project, "storylines" | "locations"> & {
    showStory: (id: string) => void
    showLocation: (id: string) => void
  }
  paper?: ComponentProps<"div">
  slug?: ReactNode
  rows?: ReactNode
  tail?: ReactNode
}

// Focusing a neighbouring scene transfers control of the same DOM field.
// A stable subtree keeps clicks, native selection and IME attached to that field.
export const ScriptSheet = memo(function ScriptSheet({
  filter,
  scene,
  index,
  active,
  visit,
  activate,
  cast,
  header,
  links,
  paper,
  slug,
  rows,
  tail,
}: Sheet) {
  const t = useT()
  const { blocks } = scene
  const layout = useMemo(() => (!active ? dualLayout(blocks) : undefined), [blocks, active])
  return (
    <article className={active ? "manuscript" : "flow-page"} data-scene={scene.id} aria-label={scene.title}>
      {active ? (
        header
      ) : (
        <>
          <div className="row scene-no">
            <span className="script-number">
              {t("scene")} {sceneLabel(scene, index)}
            </span>
            <span className="spacer" />
            <Button
              size="sm"
              variant="ghost"
              className="flow-edit"
              onPress={() => activate(index, undefined, visit)}
            >
              <Pencil size={12} />
              {t("swActivate")}
            </Button>
          </div>
          <h1>
            <Button variant="ghost" className="scene-title" onPress={() => activate(index, undefined, visit)}>
              {scene.title}
            </Button>
          </h1>
          {(scene.omitted || scene.pageBreakBefore) && (
            <div className="script-print-note">
              {scene.omitted && <span>{t("spOmitNotice")}</span>}
              {scene.pageBreakBefore && <span>{t("spManual")}</span>}
            </div>
          )}
        </>
      )}
      <SceneLinks
        stories={sceneStories(links, scene)}
        location={links.locations?.find((l) => l.id === scene.locationId)}
        showStory={links.showStory}
        showLocation={links.showLocation}
      />
      <div className="screenplay" {...paper}>
        {active ? (
          slug
        ) : (
          <WritingArea
            style="flow-slug"
            label={t("heading") + " · " + scene.title}
            value={scene.heading}
            placeholder={t("heading")}
            focus={() => activate(index, undefined, visit)}
            change={() => {}}
          />
        )}
        {layout ? (
          <ScriptRows blocks={blocks} layout={layout} active="">
            {(b, i) => {
              const range = layout.speeches[i]
              const cue = layout.cueAt(i)
              const speaker = cue >= 0 ? cast.get(blocks[cue].speaker) : undefined
              return (
                <div
                  key={b.id}
                  className={"paragraph " + b.kind}
                  data-continuation={(range && range.start !== i) || undefined}
                  data-collection-hit={relevantLine(b, filter) || undefined}
                >
                  {b.pageBreakBefore && <div className="script-break">{t("spManual")}</div>}
                  <span className="lineno">{number(i)}</span>
                  {cue >= 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="speaker"
                      onPress={() => activate(index, blocks[cue].id, visit)}
                    >
                      <span
                        style={{
                          color: speaker
                            ? "color-mix(in srgb, " + speaker.color + " 72%, var(--foreground))"
                            : undefined,
                        }}
                      >
                        {speaker?.name ?? t("speaker")}
                        {blocks[cue].cueExtension && (
                          <span className="voice-extension"> {blocks[cue].cueExtension}</span>
                        )}
                      </span>
                    </Button>
                  )}
                  <WritingArea
                    key="entry"
                    id={visit === undefined ? "b-" + b.id : undefined}
                    label={t(b.kind) + " " + (i + 1) + " · " + scene.title}
                    value={b.text}
                    placeholder={t(b.kind === "action" ? "write" : b.kind)}
                    emphasis={b.emphasis ?? []}
                    focus={() => activate(index, b.id, visit)}
                    change={() => {}}
                  />
                </div>
              )
            }}
          </ScriptRows>
        ) : (
          rows
        )}
      </div>
      {active ? (
        tail
      ) : visit !== undefined ? null : (
        <div className="flow-boundary row">
          {scene.choices.length > 0 ? (
            <Button size="sm" variant="ghost" onPress={() => activate(index, undefined, visit)}>
              <GitFork size={13} />
              {t("choices")} · {scene.choices.length}
            </Button>
          ) : (
            <small>{t("end")}</small>
          )}
        </div>
      )}
    </article>
  )
})
