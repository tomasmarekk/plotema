import type { Asset, Project } from "./model"
import { call, download } from "./api"
import { assetKind, validDocument } from "./assetType"

export const mimeTypes = ["image/jpeg", "image/png", "image/webp", "audio/mpeg", "audio/wav", "audio/ogg", "application/pdf", "text/plain"]
type Content = { mime: string; base64: string }
type MediaKey = Pick<Asset, "hash" | "mime" | "bytes">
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
function hex(digest: ArrayBuffer) {
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("")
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

const limit = 128 * 1024 * 1024
const invalid = { code: "invalid" }

// Match the container signatures checked by core/src/assets.rs. A mislabeled
// last item should fail before we store even the first item in the package.
function matchesMedia(mime: string, raw: string, length = raw.length) {
  const byte = (i: number) => raw.charCodeAt(i)
  switch (mime) {
    case "image/png":
      return raw.startsWith("\x89PNG\r\n\x1a\n") && raw.startsWith("IHDR", 12)
    case "image/jpeg":
      return raw.length >= 4 && raw.startsWith("\xff\xd8\xff")
    case "image/webp":
      return raw.startsWith("RIFF") && ["WEBPVP8 ", "WEBPVP8L", "WEBPVP8X"].includes(raw.slice(8, 16))
    case "audio/wav":
      return raw.startsWith("RIFF") && raw.startsWith("WAVE", 8)
    case "audio/ogg": {
      if (!raw.startsWith("OggS\0") || raw.length < 28 || !byte(26)) return false
      const start = 27 + byte(26),
        end = start + byte(27)
      const packet = raw.slice(start, end)
      return (
        end <= raw.length &&
        ["OpusHead", "\x01vorbis", "Speex   ", "\x7fFLAC"].some((tag) => packet.startsWith(tag))
      )
    }
    case "audio/mpeg": {
      if (!raw.startsWith("ID3"))
        return (
          raw.length >= 4 &&
          byte(0) === 255 &&
          (byte(1) & 224) === 224 &&
          (byte(1) & 24) !== 8 &&
          (byte(1) & 6) !== 0 &&
          (byte(2) & 240) !== 240 &&
          (byte(2) & 12) !== 12
        )
      if (raw.length < 10 || byte(3) < 2 || byte(3) > 4) return false
      let size = 0
      for (let i = 6; i < 10; i++) {
        if (byte(i) >= 128) return false
        size = size * 128 + byte(i)
      }
      return size + 10 < length
    }
    default:
      return false
  }
}

export async function verifyContent(asset: MediaKey, value: Content) {
  if (
    !value ||
    value.mime !== asset.mime ||
    typeof value.base64 !== "string" ||
    value.base64.length !== 4 * Math.ceil(asset.bytes / 3)
  )
    throw invalid
  let raw
  try {
    raw = atob(value.base64)
  } catch {
    throw invalid
  }
  if (raw.length !== asset.bytes || btoa(raw) !== value.base64) throw invalid
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  if (assetKind(asset.mime) === "document" ? !validDocument(asset.mime, bytes) : !matchesMedia(asset.mime, raw))
    throw invalid
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  const hash = hex(digest)
  if (hash !== asset.hash) throw invalid
  return bytes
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

export async function bundle(project: Project) {
  const entries = new Map((project.assets ?? []).map((a) => [a.hash, a]))
  if (Array.from(entries.values()).reduce((size, a) => size + a.bytes, 0) > limit)
    throw { code: "bundleLimit" }
  const media: Record<string, Content> = {}
  for (const hash of entries.keys()) media[hash] = await read(hash)
  return JSON.stringify({ format: "plotema-1", project, media })
}
export async function importBundle(file: File, scriptOnly = false) {
  if (file.size > 190 * 1024 * 1024) throw { code: "bundleLimit" }
  let data
  try {
    data = JSON.parse(await file.text())
  } catch {
    throw invalid
  }
  if (
    data?.format !== "plotema-1" ||
    !data.project ||
    !data.media ||
    typeof data.media !== "object" ||
    Array.isArray(data.media)
  )
    throw invalid
  const project = await call<Project>("import", { format: "json", text: JSON.stringify(data.project) })
  if (scriptOnly) return project
  // Validate all references and hash one file at a time before any putAsset.
  const entries = new Map<string, MediaKey>()
  let total = 0
  for (const asset of project.assets ?? []) {
    const prior = entries.get(asset.hash)
    if (prior) {
      if (prior.bytes !== asset.bytes || prior.mime !== asset.mime) throw invalid
      continue
    }
    total += asset.bytes
    if (total > limit) throw { code: "bundleLimit" }
    await verifyContent(asset, data.media[asset.hash])
    entries.set(asset.hash, asset)
  }
  for (const asset of entries.values()) {
    const key = await upload({ mime: asset.mime, base64: data.media[asset.hash].base64 })
    if (key.hash !== asset.hash || key.bytes !== asset.bytes || key.mime !== asset.mime) throw invalid
  }
  return project
}
