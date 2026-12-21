import { useVisibleRecord } from "./useNavigation"
import { useWorld, WorldSearch } from "./WorldLinks"
import { withoutWorldAsset } from "./worldModel"
import { detachPlanAsset } from "./floorModel"
import { unlinkAudio } from "./timing"
import { useMemo, useState, type ReactNode } from "react"
import { Button } from "@heroui/react"
import {
  Image as ImageIcon,
  FileCheck2,
  Library,
  Plus,
  Link2,
  Replace,
  Star,
  Unlink,
  Upload,
} from "lucide-react"
import { type Asset, type Project } from "./model"
import { useT } from "./i18n"
import { Icon, Popup, Field, Menu } from "./ui"
import { uploadMedia } from "./media"
import { OriginalWave } from "./OriginalWave"
import { assetKind } from "./assetType"
import { AssetGlyph, DocumentDownload, AssetMedia, AssetList, AssetPreview, MediaUpload, UsageRow } from "./AssetBrowser"
import MediaCheck from "./MediaCheck"
import { AssetLinks } from "./AssetLinks"
import { Pager } from "./ScriptRoster"
import {
  assetIndex, filterAssets, usesText, usageOffset, refKey, isImage as image, mediaSize,
  type AssetLocation, type MediaUse, type UsagePage,
} from "./assetIndex"
export { AssetMedia } from "./AssetBrowser"
import "./assets.css"

type Props = { project: Project; change: (p: Project, key?: string) => void }
type Attachment = {
  ids: string[]
  portrait?: string
  map?: boolean
  library?: (select: (asset: Asset) => void) => ReactNode
  uploaded?: (created: string[]) => void
  apply: (next: Project, ids: string[], cover: string) => void
}
function UploadDialog({
  project,
  done,
  close,
}: {
  project: Project
  done: (p: Project, ids: string[], created: string[]) => void
  close: () => void
}) {
  return (
    <MediaUpload close={close} submit={async (selection, report) => {
      const { next, attached, created } = await uploadMedia(project, selection, report)
      done(next, attached, created)
    }} />
  )
}
export function AssetPicker({ project, ids, portrait, map, apply, library, uploaded }: Props & Attachment) {
  const t = useT()
  const [popup, show] = useState<"library" | "upload">()
  const assets = project.assets ?? []
  const linked = new Set(ids)
  if (portrait) linked.add(portrait)
  const byId = new Map(assets.map((a) => [a.id, a]))
  const attached = [...linked].map((id) => byId.get(id)).filter((a): a is Asset => !!a)
  const other = assets.filter((a) => !linked.has(a.id))
  const cover = portrait !== undefined
  const assign = (next: Project, added: string[]) => {
    const all = [...new Set([...attached.map((a) => a.id), ...added])]
    const images = new Set(next.assets?.filter(image).map((a) => a.id))
    const first = all.find((id) => images.has(id))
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
        <Icon label={t("libraryLink")} disabled={!other.length && !library} run={() => show("library")}>
          <Library />
        </Icon>
      </div>
      {attached.map((a) => (
        <div key={a.id} className="asset-entry">
          <div className="row" data-document={assetKind(a.mime) === "document"}>
            {image(a) ? <AssetMedia asset={a} /> : <AssetGlyph mime={a.mime} />}
            <span className="ellipsis" title={a.name}>
              <bdi>{a.name}</bdi>
              {assetKind(a.mime) === "document" && (
                <small>{a.mime === "application/pdf" ? "PDF" : "TXT"} · {mediaSize(a.bytes)}</small>
              )}
            </span>
            {assetKind(a.mime) === "document" && <DocumentDownload inRow key={a.hash} asset={a} />}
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
          {assetKind(a.mime) === "audio" && (
            <AssetMedia asset={a} audioFallback={a.mime === "audio/wav" && <OriginalWave clip={a} />} />
          )}
        </div>
      ))}
      {popup === "upload" && (
        <UploadDialog
          project={project}
          done={(next, ids, created) => {
            uploaded?.(created)
            assign(next, ids)
          }}
          close={() => show(undefined)}
        />
      )}
      {popup === "library" && (
        <Popup title={t("libraryLink")} close={() => show(undefined)}>
          {library ? (
            library((asset) =>
              assign(byId.has(asset.id) ? project : { ...project, assets: [...assets, asset] }, [asset.id]),
            )
          ) : (
            <AssetList assets={other} select={(a) => assign(project, [a.id])} />
          )}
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
  position,
  project,
  change,
  timing,
  storyboard,
  go,
  cast,
  location,
}: {
  initial?: string
  position: AssetLocation
  timing: (sceneId: string, blockId: string) => void
  storyboard: (sceneId: string, shotId: string, panelId: string) => void
  go: (id: string) => void
  cast: (id: string) => void
  // Missing floor follows the active scene, an empty ID opens the main map.
  location: (id: string, floorId?: string) => void
} & Props) {
  const t = useT()
  const { open: visit, continuity } = useWorld()
  const [checking, check] = useState(false)
  const index = useMemo(() => assetIndex(project), [project])
  // A direct jump takes priority. A file can be removed or stop matching
  // a filter while the library is closed, including after an undo.
  const [resume] = useState(() => {
    const saved = position.current
    if (initial || !saved) return
    if (saved.outsideFilter && project.assets?.some((item) => item.id === saved.focus)) return saved
    const matches = filterAssets(project.assets ?? [], index, saved.filter, saved.query)
    return matches.some((item) => item.id === saved.focus) ? saved : { ...saved, focus: matches[0]?.id ?? "" }
  })
  const [active, activate] = useState(initial ?? resume?.focus ?? ""),
    [usage, setUsage] = useState<UsagePage | undefined>(resume?.usage),
    [dialog, open] = useState<"upload" | "remove" | "rename" | "attach" | "replace" | "detach">()
  const assets = project.assets ?? [],
    a = assets.find((a) => a.id === active) ?? assets[0]
  useVisibleRecord("assets", "asset", a?.id)
  const [name, edit] = useState("")
  const patch = (patch: Partial<Asset>, key?: string) =>
    change({ ...project, assets: assets.map((v) => (v === a ? { ...v, ...patch } : v)) }, key)
  const links = a ? (index.uses.get(a.id) ?? []) : []
  const current = usage && usage.assetId === a?.id ? usage : undefined
  const usageQuery = current?.query ?? ""
  const text = usageQuery.trim().normalize("NFC").toLowerCase()
  const matching = text ? links.filter((row) => usesText(row).includes(text)) : links
  const step = 40
  const offset = usageOffset(current?.offset ?? 0, matching.length, step)
  function pick(id: string, query = "") {
    activate(id)
    const uses = index.uses.get(id)
    const key = query.trim().normalize("NFC").toLowerCase()
    const match = key && uses && uses.length > 1 && uses.some((row) => usesText(row).includes(key))
    setUsage({ assetId: id, query: match ? query : "", offset: 0 })
  }
  function navigate({ ref, context, primary }: MediaUse) {
    const { id, owner } = ref
    switch (ref.kind) {
      case "character":
        return cast(id)
      case "scene":
        return go(id)
      case "location":
        return location(id, primary ? "" : undefined)
      case "floor":
        return location(context!, id)
      case "entry":
        return visit("entry", id)
      case "cue":
        return timing(owner!, id)
      case "panel":
        return storyboard(owner!, context!, id)
      case "state":
        return continuity(context!, owner)
    }
  }
  return (
    <section className="media-workbench">
      <aside className="media-index">
        <div className="row spread">
          <h2>
            {t("assets")} · {assets.length}
          </h2>
          <Icon label={t("mcCheck")} disabled={!assets.length} run={() => check(true)}>
            <FileCheck2 />
          </Icon>
          <Button size="sm" onPress={() => open("upload")}>
            <Plus />
            {t("addAsset")}
          </Button>
        </div>
        <AssetList
          index={index}
          assets={assets}
          autoSelect
          resume={resume}
          position={position}
          usage={current && { ...current, offset }}
          select={(a, query) => pick(a.id, query)}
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
                {a.mime} · {mediaSize(a.bytes)}
              </small>
            </div>
            <div className="media-preview">
              <AssetPreview asset={a} />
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
            <div className="ar-actions">
              <Button size="sm" variant="secondary" onPress={() => open("attach")}>
                <Link2 />
                {t("arAttach")}
              </Button>
              {!!links.length && (
                <>
                  <Button size="sm" variant="secondary" onPress={() => open("replace")}>
                    <Replace />
                    {t("arReplace")}
                  </Button>
                  <Button size="sm" variant="secondary" onPress={() => open("detach")}>
                    <Unlink />
                    {t("arDetach")}
                  </Button>
                </>
              )}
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
            {(links.length > 1 || usageQuery) && (
              <WorldSearch label={t("arFind")} value={usageQuery}
                update={(query) => setUsage({ assetId: a.id, query, offset: 0 })} />
            )}
            {(matching.length > step || !!usageQuery) && (
              <Pager roster step={step} count={matching.length} offset={offset}
                move={(next) => setUsage({ assetId: a.id, query: usageQuery, offset: next })} />
            )}
            {text && !matching.length && <small>{t("noResults")}</small>}
            {matching.slice(offset, offset + step).map((row) => (
              <UsageRow key={refKey(row.ref)} row={row} open={() => navigate(row)} />
            ))}
            <small>SHA-256</small>
            <code>{a.hash}</code>
          </aside>
          {(dialog === "attach" || dialog === "replace" || dialog === "detach") && (
            <AssetLinks
              project={project}
              asset={a}
              index={index}
              mode={dialog}
              close={() => open(undefined)}
              finish={(p, id) => {
                change(p)
                if (id !== a.id) pick(id)
                open(undefined)
              }}
            />
          )}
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
              <p>{t("removeReference")}</p>
              {!!links.length && (
                <strong>
                  {t("usage")} · {links.length}
                </strong>
              )}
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
      {checking && <MediaCheck id={project.id} revision={project.revision} local={assets} index={index} close={() => check(false)} />}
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
