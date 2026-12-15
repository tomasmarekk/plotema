import { useVisibleRecord } from "./useNavigation"
import { useWorld } from "./WorldLinks"
import { withoutWorldAsset } from "./worldModel"
import { detachPlanAsset } from "./floorModel"
import { unlinkAudio } from "./timing"
import { useEffect, useState } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import {
  ArrowUpRight,
  AudioLines,
  Image as ImageIcon,
  Library,
  Plus,
  Search,
  Star,
  Unlink,
  Upload,
} from "lucide-react"
import { number, sceneLabel, type Asset, type Project } from "./model"
import { useT } from "./i18n"
import { Icon, Popup, Field, Menu } from "./ui"
import { mediaUrl, mimeTypes, uploadMedia } from "./media"
import "./assets.css"

type Props = { project: Project; change: (p: Project, key?: string) => void }
type Attachment = {
  ids: string[]
  portrait?: string
  map?: boolean
  apply: (next: Project, ids: string[], cover: string) => void
}
const image = (a: Asset) => a.mime.startsWith("image/")
export function AssetMedia({ asset, className = "" }: { asset?: Asset; className?: string }) {
  const t = useT()
  // A cut replaces the old frame immediately, even before passive effect cleanup.
  return asset?.hash ? (
    <MediaSource key={asset.hash} asset={asset} className={className} />
  ) : (
    <small>{t("mediaMissing")}</small>
  )
}
function MediaSource({ asset, className }: { asset: Asset; className: string }) {
  const [url, set] = useState(""),
    [error, fail] = useState(false)
  const t = useT(),
    hash = asset.hash
  useEffect(() => {
    let active = true,
      source = ""
    mediaUrl(hash)
      .then((value) => {
        source = value
        if (active) set(value)
        else URL.revokeObjectURL(value)
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
      if (source) URL.revokeObjectURL(source)
    }
  }, [hash])
  if (error) return <small>{t("mediaMissing")}</small>
  if (!url) return <Spinner size="sm" />
  return image(asset) ? (
    <img src={url} alt={asset.name} className={className} draggable={false} onError={() => fail(true)} />
  ) : (
    <audio
      aria-label={asset.name}
      controls
      src={url}
      preload="metadata"
      className={className}
      onError={() => fail(true)}
    />
  )
}

function UploadDialog({
  project,
  done,
  close,
}: {
  project: Project
  done: (p: Project, ids: string[]) => void
  close: () => void
}) {
  const t = useT()
  const [selection, set] = useState<File[]>([])
  return (
    <Popup
      title={t("addAsset")}
      close={close}
      disabled={!selection.length}
      submit={async () => {
        const { next, attached } = await uploadMedia(project, selection)
        done(next, attached)
        close()
      }}
      button={t("add") + " · " + selection.length}
    >
      <p>{t("fileTypes")}</p>
      <Input
        type="file"
        multiple
        accept={mimeTypes.join(",")}
        aria-label={t("chooseFile")}
        onChange={(e) => set(Array.from(e.target.files ?? []))}
      />
      {selection.map((file, i) => (
        <div className="row spread" key={i}>
          <span className="ellipsis">{file.name}</span>
          <small>{(file.size / 1024).toFixed(1)} KiB</small>
        </div>
      ))}
    </Popup>
  )
}
function AssetList({
  assets,
  select,
  selected,
}: {
  assets: Asset[]
  select: (a: Asset) => void
  selected?: string
}) {
  const t = useT()
  const [filter, set] = useState(""),
    [limit, more] = useState(40)
  const matches = assets.filter((a) =>
    [a.name, a.description, a.mime].join(" ").toLowerCase().includes(filter.toLowerCase()),
  )
  return (
    <div className="asset-list">
      <div className="row search">
        <Search size={14} />
        <Input
          aria-label={t("filter")}
          placeholder={t("filter")}
          value={filter}
          onChange={(e) => set(e.target.value)}
        />
      </div>
      {matches.slice(0, limit).map((a) => (
        <Button variant="ghost" key={a.id} onPress={() => select(a)} aria-pressed={a.id === selected}>
          {image(a) ? <ImageIcon /> : <AudioLines />}
          <span className="ellipsis">{a.name}</span>
          <small>{(a.bytes / 1024).toFixed()} KiB</small>
        </Button>
      ))}
      {matches.length > limit && (
        <Button variant="tertiary" onPress={() => more(limit + 40)}>
          +{matches.length - limit}
        </Button>
      )}
      {!matches.length && <small>{t("noResults")}</small>}
    </div>
  )
}
export function AssetPicker({ project, ids, portrait, map, apply }: Props & Attachment) {
  const t = useT()
  const [popup, show] = useState<"library" | "upload">()
  const assets = project.assets ?? []
  const attached = assets.filter((a) => ids.includes(a.id) || a.id === portrait)
  const other = assets.filter((a) => !attached.includes(a))
  const cover = portrait !== undefined
  const assign = (next: Project, added: string[]) => {
    const all = [...new Set([...attached.map((a) => a.id), ...added])]
    const first = next.assets?.find((a) => all.includes(a.id) && image(a))?.id
    apply(next, all, portrait || (cover ? first : "") || "")
    show(undefined)
  }
  return (
    <div className="asset-picker">
      <div className="row wrap">
        <Button variant="secondary" size="sm" onPress={() => show("upload")}>
          <Upload />
          {t("addAsset")}
        </Button>
        <Icon label={t("libraryLink")} disabled={!other.length} run={() => show("library")}>
          <Library />
        </Icon>
      </div>
      {attached.map((a) => (
        <div key={a.id} className="asset-entry">
          <div className="row">
            {image(a) ? <AssetMedia asset={a} /> : <AudioLines size={15} />}
            <span className="ellipsis" title={a.name}>
              {a.name}
            </span>
            {image(a) && cover && (
              <Icon
                label={t(map ? "useMap" : "setCover") + " · " + a.name}
                className={portrait === a.id ? "asset-cover" : ""}
                run={() => apply(project, ids, portrait === a.id ? "" : a.id)}
              >
                <Star fill={portrait === a.id ? "currentColor" : "none"} />
              </Icon>
            )}
            <Icon
              label={t("detach") + " · " + a.name}
              run={() =>
                apply(
                  project,
                  ids.filter((id) => id !== a.id),
                  portrait === a.id ? "" : (portrait ?? ""),
                )
              }
            >
              <Unlink />
            </Icon>
          </div>
          {!image(a) && <AssetMedia asset={a} />}
        </div>
      ))}
      {popup === "upload" && <UploadDialog project={project} done={assign} close={() => show(undefined)} />}
      {popup === "library" && (
        <Popup title={t("libraryLink")} close={() => show(undefined)}>
          <AssetList assets={other} select={(a) => assign(project, [a.id])} />
        </Popup>
      )}
    </div>
  )
}

export function withoutAsset(p: Project, id: string): Project {
  const omit = (list?: string[]) => list?.filter((k) => k !== id)
  return {
    ...detachPlanAsset(withoutWorldAsset(p, id), id),
    assets: p.assets?.filter((a) => a.id !== id),
    characters: p.characters.map((c) =>
      !c.profile
        ? c
        : {
            ...c,
            profile: {
              ...c.profile,
              assetIds: omit(c.profile.assetIds),
              portrait: c.profile.portrait === id ? undefined : c.profile.portrait,
            },
          },
    ),
    scenes: p.scenes.map((s) => {
      let next = unlinkAudio(s, id)
      if (s.shots?.some((shot) => shot.panels.some((panel) => panel.imageId === id))) {
        next = {
          ...next,
          shots: s.shots.map((shot) =>
            shot.panels.some((panel) => panel.imageId === id)
              ? {
                  ...shot,
                  panels: shot.panels.map((panel) =>
                    panel.imageId === id ? { ...panel, imageId: undefined } : panel,
                  ),
                }
              : shot,
          ),
        }
      }
      return s.assetIds?.includes(id) ? { ...next, assetIds: omit(s.assetIds) } : next
    }),
  }
}

export function AssetLibrary({
  initial,
  project,
  change,
  timing,
  storyboard,
  go,
  cast,
  location,
}: {
  initial?: string
  timing: (sceneId: string, blockId: string) => void
  storyboard: (sceneId: string, shotId: string, panelId: string) => void
  go: (id: string) => void
  cast: (id: string) => void
  // Missing floor follows the active scene, an empty ID opens the main map.
  location: (id: string, floorId?: string) => void
} & Props) {
  const t = useT()
  const { open: visit } = useWorld()
  const [active, pick] = useState(initial ?? ""),
    [visible, expand] = useState(40),
    [dialog, open] = useState<"upload" | "remove" | "rename">()
  const assets = project.assets ?? [],
    a = assets.find((a) => a.id === active) ?? assets[0]
  useVisibleRecord("assets", "asset", a?.id)
  const [name, edit] = useState("")
  const patch = (patch: Partial<Asset>, key?: string) =>
    change({ ...project, assets: assets.map((v) => (v === a ? { ...v, ...patch } : v)) }, key)
  const places = project.floors?.length ? new Map(project.locations?.map((l) => [l.id, l.name])) : undefined
  const links = a
    ? [
        ...project.characters
          .filter((c) => c.profile?.assetIds?.includes(a.id) || c.profile?.portrait === a.id)
          .map((c) => ({ name: c.name, run: () => cast(c.id), type: t("character") })),
        ...project.scenes
          .filter((s) => s.assetIds?.includes(a.id))
          .map((s) => ({ name: s.title, run: () => go(s.id), type: t("scene") })),
        ...project.scenes.flatMap((s) => {
          const first = s.blocks.find((b) => b.timing?.audioId === a.id)
          return first ? [{ name: s.title, run: () => timing(s.id, first.id), type: t("timing") }] : []
        }),
        ...project.scenes.flatMap((s, sceneIndex) => {
          const uses: { type: string; name: string; run: () => void }[] = []
          s.shots?.forEach((shot, i) => {
            shot.panels.forEach((panel, j) => {
              if (panel.imageId === a.id)
                uses.push({
                  type: t("storyboard"),
                  name: [number(i) + "." + number(j), sceneLabel(s, sceneIndex), s.title, shot.title]
                    .filter(Boolean)
                    .join(" · "),
                  run: () => storyboard(s.id, shot.id, panel.id),
                })
            })
          })
          return uses
        }),
        ...(project.world?.entries
          .filter((e) => e.assetIds.includes(a.id))
          .map((e) => ({ name: e.name, run: () => visit("entry", e.id), type: t("world") })) ?? []),
        ...(project.worldTracks?.flatMap((track) =>
          track.states
            .filter((state) => state.assetId === a.id)
            .map((state) => ({
              name: [track.title, state.label].join(" · "),
              run: () => visit("entry", track.entryId),
              type: t("wctTitle"),
            })),
        ) ?? []),
        ...(project.locations
          ?.filter((l) => l.assetIds?.includes(a.id) || l.mapId === a.id)
          .map((l) => ({
            name: l.name,
            run: () => location(l.id, l.mapId === a.id ? "" : undefined),
            type: t("location"),
          })) ?? []),
        ...(project.floors
          ?.filter((floor) => floor.assetId === a.id)
          .map((floor) => ({
            name: [places?.get(floor.locationId), floor.name].join(" · "),
            run: () => location(floor.locationId, floor.id),
            type: t("atFloor"),
          })) ?? []),
      ]
    : []
  return (
    <section className="media-workbench">
      <aside className="media-index">
        <div className="row spread">
          <h2>
            {t("assets")} · {assets.length}
          </h2>
          <Button size="sm" onPress={() => open("upload")}>
            <Plus />
            {t("addAsset")}
          </Button>
        </div>
        <AssetList
          assets={assets}
          select={(a) => {
            pick(a.id)
            expand(40)
          }}
          selected={a?.id}
        />
      </aside>
      {!a ? (
        <div className="media-empty">
          <ImageIcon size={34} />
          <h2>{t("assets")}</h2>
          <small>{t("fileTypes")}</small>
          <Button onPress={() => open("upload")}>
            <Upload />
            {t("addAsset")}
          </Button>
        </div>
      ) : (
        <>
          <div className="media-stage">
            <div className="row">
              <strong className="ellipsis">{a.name}</strong>
              <span className="spacer" />
              <small>
                {a.mime} · {(a.bytes / 1024).toFixed(1)} KiB
              </small>
            </div>
            <div className="media-preview">
              <AssetMedia asset={a} />
            </div>
          </div>
          <aside className="media-info">
            <div className="row spread">
              <h2>{t("details")}</h2>
              <Menu
                label={t("more")}
                items={[
                  { id: "rename", label: t("rename") },
                  { id: "remove", label: t("delete"), danger: true },
                ]}
                select={(id) => {
                  edit(a.name)
                  open(id as "rename" | "remove")
                }}
              >
                •••
              </Menu>
            </div>
            <Field
              label={t("description")}
              multi
              value={a.description}
              change={(description) => patch({ description }, a.id + "/asset")}
            />
            <h3>
              {t("usage")} · {links.length}
            </h3>
            {links.slice(0, visible).map(({ name, type, run }, i) => (
              <Button size="sm" variant="ghost" key={i} onPress={run}>
                <small>{type}</small>
                <span className="ellipsis" title={name}>
                  {name}
                </span>
                <ArrowUpRight />
              </Button>
            ))}
            {links.length > visible && (
              <Button size="sm" variant="tertiary" onPress={() => expand(visible + 40)}>
                +{links.length - visible}
              </Button>
            )}
            <small>SHA-256</small>
            <code>{a.hash}</code>
          </aside>
          {dialog === "remove" && (
            <Popup
              title={t("delete") + " · " + a.name}
              close={() => open(undefined)}
              danger
              button={t("delete")}
              submit={() => {
                change(withoutAsset(project, a.id))
                open(undefined)
              }}
            >
              {t("removeReference")}
            </Popup>
          )}
          {dialog === "rename" && (
            <Popup
              title={t("rename")}
              close={() => open(undefined)}
              disabled={!name.trim()}
              submit={() => {
                patch({ name: name.trim() })
                open(undefined)
              }}
            >
              <Field label={t("name")} value={name} change={edit} />
            </Popup>
          )}
        </>
      )}
      {dialog === "upload" && (
        <UploadDialog
          project={project}
          close={() => open(undefined)}
          done={(p, ids) => {
            change(p)
            pick(ids[0])
          }}
        />
      )}
    </section>
  )
}
