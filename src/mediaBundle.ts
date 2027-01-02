import type { Asset, Project } from "./project.js"
import { assetKind, validDocument } from "./assetType.ts"

export type Content = { mime: string; base64: string }
export type MediaKey = Pick<Asset, "hash" | "mime" | "bytes">

export function hex(digest: ArrayBuffer) {
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("")
}

const limit = 128 * 1024 * 1024
export const invalid = { code: "invalid" }

// Match the container signatures checked by core/src/assets.rs. A mislabeled
// last item should fail before we store even the first item in the package.
export function matchesMedia(mime: string, raw: string, length = raw.length) {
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
        end <= raw.length && ["OpusHead", "\x01vorbis", "Speex   ", "\x7fFLAC"].some((tag) => packet.startsWith(tag))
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

export async function writeBundle(project: Project, read: (hash: string) => Promise<Content>) {
  const entries = new Map((project.assets ?? []).map((a) => [a.hash, a]))
  if (Array.from(entries.values()).reduce((size, a) => size + a.bytes, 0) > limit) throw { code: "bundleLimit" }
  const media: Record<string, Content> = {}
  for (const hash of entries.keys()) media[hash] = await read(hash)
  return JSON.stringify({ format: "plotema-1", project, media })
}

export async function readBundle(
  file: File,
  decode: (text: string) => Promise<Project>,
  upload?: (value: Content) => Promise<MediaKey>,
  scriptOnly = false,
) {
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
  const project = await decode(JSON.stringify(data.project))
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
  if (!upload) return project
  for (const asset of entries.values()) {
    const key = await upload({ mime: asset.mime, base64: data.media[asset.hash].base64 })
    if (key.hash !== asset.hash || key.bytes !== asset.bytes || key.mime !== asset.mime) throw invalid
  }
  return project
}
