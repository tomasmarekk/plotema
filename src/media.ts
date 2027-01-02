import type { Asset, Project } from "./model"
import { call, download } from "./api"
import { assetKind, validDocument } from "./assetType"
import { hex, invalid, matchesMedia, readBundle, verifyContent, writeBundle, type Content, type MediaKey } from "./mediaBundle.ts"
export { verifyContent } from "./mediaBundle.ts"

export const mimeTypes = ["image/jpeg", "image/png", "image/webp", "audio/mpeg", "audio/wav", "audio/ogg", "application/pdf", "text/plain"]
const read = (hash: string) => call<Content>("getAsset", { hash })
const upload = (value: Content) => call<MediaKey>("putAsset", value)
const mimeByExtension: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  pdf: "application/pdf",
  txt: "text/plain",
}
export const maxFile = 6 * 1024 * 1024

export function fileBase64(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function fileType(file: File) {
  const mime = mimeTypes.includes(file.type)
    ? file.type
    : mimeByExtension[file.name.split(".").pop()?.toLowerCase() ?? ""]
  if (!mimeTypes.includes(mime) || !file.size || file.size > maxFile) throw { code: "fileTypes" }
  return mime
}

// Inspect a replacement on the client. Only a confirmed edit stores its bytes.
export async function localReplacement(file: File, original: Pick<Asset, "mime">): Promise<Asset> {
  const mime = fileType(file)
  if (assetKind(mime) !== assetKind(original.mime)) throw { code: "fileTypes" }
  return inspectFile(file, mime)
}

async function inspectFile(file: File, mime: string): Promise<Asset> {
  const bytes = await file.arrayBuffer()
  // Ogg starts its first packet after up to 255 segment lengths.
  const header = String.fromCharCode(...new Uint8Array(bytes, 0, Math.min(27 + 255 + 255, bytes.byteLength)))
  if (assetKind(mime) === "document"
    ? !validDocument(mime, new Uint8Array(bytes))
    : !matchesMedia(mime, header, bytes.byteLength)) throw { code: "fileTypes" }
  const hash = hex(await crypto.subtle.digest("SHA-256", bytes))
  return { id: crypto.randomUUID(), hash, bytes: file.size, mime, name: file.name, description: "" }
}
export type MediaProgress = { step: "loading" | "saving"; current: number; total: number }
type Progress = (progress: MediaProgress) => void

// Inspect the whole selection before transferring bytes. Retain only File
// handles and catalog entries, even for large batches of voice recordings.
async function inspectSelection(files: File[], progress?: Progress) {
  const batch = new Map<string, { asset: Asset; file: File }>()
  for (const [i, file] of files.entries()) {
    progress?.({ step: "loading", current: i + 1, total: files.length })
    const asset = await inspectFile(file, fileType(file))
    if (!batch.has(asset.hash)) batch.set(asset.hash, { asset, file })
  }
  return batch
}

async function transfer(asset: Asset, file: File) {
  const key = await upload({ mime: asset.mime, base64: await fileBase64(file) })
  if (key.hash !== asset.hash || key.bytes !== asset.bytes || key.mime !== asset.mime) throw invalid
}

export async function prepareScriptAssets(id: string, revision: number, files: File[], progress: Progress) {
  const batch = await inspectSelection(files, progress)
  type Match = { hash: string; id: string; position: number }
  const hashes = [...batch.keys()]
  const known = new Map<string, Match>()
  let total = 0
  let pageSize = 1
  for (let i = 0; i < hashes.length; i += 256) {
    const result = await call<{ rows: Match[]; total: number; pageSize: number }>("scriptAssets", {
      id, revision, hashes: hashes.slice(i, i + 256),
    })
    for (const row of result.rows) known.set(row.hash, row)
    total = result.total
    pageSize = result.pageSize
  }
  const assets: Asset[] = []
  for (const { asset, file } of batch.values()) {
    if (known.has(asset.hash)) continue
    progress({ step: "saving", current: assets.length + 1, total: batch.size - known.size })
    await transfer(asset, file)
    assets.push(asset)
  }
  const first = assets.length ? { id: assets[0].id, position: total } : known.get(hashes[0])
  if (!first) throw invalid
  return { assets, focus: first.id, offset: Math.floor(first.position / pageSize) * pageSize }
}

export async function uploadMedia(project: Project, files: File[], progress?: Progress) {
  const assets = [...(project.assets ?? [])]
  const byHash = new Map<string, Asset>()
  for (const asset of assets) if (!byHash.has(asset.hash)) byHash.set(asset.hash, asset)
  const attached: string[] = []
  const created: string[] = []
  const batch = await inspectSelection(files, progress)
  for (const { asset, file } of batch.values()) {
    progress?.({ step: "saving", current: attached.length + 1, total: batch.size })
    let item = byHash.get(asset.hash)
    if (!item) {
      // The paged cast knows only the files attached to the open profile.
      const existing = project.paged
        ? (await call<{ asset: Asset | null }>("scriptCharacters", {
            id: project.id, revision: project.revision, view: { kind: "file", hash: asset.hash },
          })).asset
        : null
      item = existing ?? asset
      if (!existing) {
        await transfer(asset, file)
        created.push(item.id)
      }
      assets.push(item)
    }
    attached.push(item.id)
  }
  const next = { ...project, assets }
  // The paged cast holds only a metadata projection. Its attachment list
  // is checked against the actual revision in saveScriptCharacter.
  if (!project.paged) await call("validate", { project: next })
  return { next, attached, created }
}

export type AssetWave = { durationMs: number; sampleRate: number; channels: number; peaks: number[] }
export async function mediaUrl(
  hash: string,
  receiveBlob?: (blob: Blob) => void,
  wave?: (info?: AssetWave) => void,
) {
  const content: Content & { waveform?: AssetWave } = wave
    ? await call<Content & { waveform?: AssetWave }>("getAsset", { hash, waveform: true })
    : await read(hash)
  wave?.(content.waveform)
  const { mime, base64 } = content
  if (!mimeTypes.includes(mime) || assetKind(mime) === "document") throw { code: "mediaMissing" }
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  const blob = new Blob([bytes], { type: mime })
  receiveBlob?.(blob)
  return URL.createObjectURL(blob)
}

// Retrieve only on request. Never mount a document in the editor's origin.
// Use the verified MIME for the extension even if a catalog entry was renamed.
export async function downloadDocument(asset: MediaKey & { name: string }) {
  if (assetKind(asset.mime) !== "document") throw invalid
  const value = await read(asset.hash)
  const bytes = await verifyContent(asset, value)
  const title = asset.name.replace(/\.(pdf|txt)$/i, "")
  return asset.mime === "application/pdf"
    ? download(title, "pdf", value.base64)
    : download(title, "txt", new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
}

export function bundle(project: Project) {
  return writeBundle(project, read)
}
export function importBundle(file: File, scriptOnly = false) {
  return readBundle(file, (text) => call<Project>("import", { format: "json", text }), upload, scriptOnly)
}
