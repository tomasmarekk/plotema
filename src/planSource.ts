import { call } from "./api"
import { maxFile, verifyContent } from "./media"
import type { Asset, MapLink, MapMark, MapPoint } from "./model"

export type PlanRequest = {
  id: string
  revision: number
  locationId: string
  floorIds: string[]
  markIds: string[]
  sceneIds: string[]
  artwork: boolean
  links: boolean
  choices: boolean
  notes: boolean
}
export type PlanMark = Pick<MapMark, "kind" | "points" | "label" | "color"> & {
  key: number
  notes?: string
  link?: { kind: MapLink["kind"]; name: string }
}
export type PlanScene = { key: number; number: string; title: string; pin?: MapPoint }
type Artwork = ({ kind: "asset" } & Pick<Asset, "hash" | "mime" | "bytes">) | { kind: "sample" }
export type PlanFloor = { name: string; artwork?: Artwork; marks: PlanMark[]; scenes: PlanScene[] }
export type PlanPacket = {
  revision: number
  location: string
  floors: PlanFloor[]
  choices: { from: number; to: number; conditional: boolean }[]
}
export type PlanImage = { url: string; width: number; height: number }
export type PlanSource = { request: PlanRequest; packet: PlanPacket; images: (PlanImage | undefined)[] }

const sourceLimit = 48 * 1024 * 1024
const encodedLimit = 24 * 1024 * 1024
const imageError = { code: "lpImage" }
const oversized = { code: "lpBig" }

function dimensions(width: number, height: number) {
  if (!width || !height) throw imageError
  if (width > 16384 || height > 16384 || width * height > 32_000_000) throw oversized
}

// Bound the decoded surface before handing the compressed file to the browser.
// Only the application-supplied chart can be vector artwork.
function checkRaster(bytes: Uint8Array, mime: string) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (mime === "image/png") {
    dimensions(view.getUint32(16), view.getUint32(20))
    for (let i = 8; i + 12 <= bytes.length; i += view.getUint32(i) + 12) {
      const type = view.getUint32(i + 4)
      if (type === 0x6163544c) throw imageError // acTL, animated PNG
      if (type === 0x49444154) return // IDAT
    }
  } else if (mime === "image/webp") {
    const type = String.fromCharCode(...bytes.subarray(12, 16))
    if (type === "VP8 ") return dimensions(view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383)
    if (type === "VP8L") {
      const sizes = view.getUint32(21, true)
      return dimensions(1 + (sizes & 16383), 1 + ((sizes >>> 14) & 16383))
    }
    if (type === "VP8X") {
      if (bytes[20] & 2) throw imageError // animated WebP
      const size = (i: number) => 1 + view.getUint16(i, true) + (view.getUint8(i + 2) << 16)
      return dimensions(size(24), size(27))
    }
  } else if (mime === "image/jpeg") {
    // Skip APP/EXIF, tables and any other length-prefixed segments to SOF.
    let i = 2
    while (i < bytes.length && bytes[i] === 255) {
      while (bytes[i] === 255) i++
      const marker = bytes[i++]
      if (marker === 0xda || marker === 0xd9) break
      const size = view.getUint16(i)
      if (size < 2 || i + size > bytes.length) break
      if (marker >= 0xc0 && marker <= 0xc3 && size >= 8)
        return dimensions(view.getUint16(i + 5), view.getUint16(i + 3))
      i += size
    }
  }
  throw imageError
}

async function raster(art: Artwork): Promise<PlanImage> {
  const data =
    art.kind === "asset"
      ? await call<{ mime: string; base64: string }>("getAsset", { hash: art.hash })
      : undefined
  let objectUrl: string | undefined
  const canvas = document.createElement("canvas")
  try {
    if (art.kind === "asset") {
      if (!data) throw imageError
      const bytes = await verifyContent(art, data)
      checkRaster(bytes, art.mime)
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: art.mime }))
    }
    const image = new Image()
    image.src = objectUrl ?? "/north-point.svg"
    await image.decode()
    const w = image.naturalWidth,
      h = image.naturalHeight
    dimensions(w, h)
    const scale = Math.min(1, 2048 / Math.max(w, h))
    canvas.width = art.kind === "sample" ? 1920 : Math.max(1, Math.round(w * scale))
    canvas.height = art.kind === "sample" ? 1080 : Math.max(1, Math.round(h * scale))
    const { width, height } = canvas
    const ctx = canvas.getContext("2d", { alpha: false })
    if (!ctx) throw imageError
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, width, height)
    ctx.imageSmoothingQuality = "high"
    ctx.drawImage(image, 0, 0, width, height)
    // Keep fine lines lossless for diagrams. Avoid expanding photos to large PNG files.
    let url = art.kind === "asset" && art.mime === "image/jpeg" ? "" : canvas.toDataURL("image/png")
    if (!url || url.length > 4 * 1024 * 1024) url = canvas.toDataURL("image/jpeg", 0.95)
    if (!/^data:image\/(png|jpeg);base64,./.test(url)) throw imageError
    return { url, width, height }
  } catch (error) {
    throw error === oversized ? oversized : imageError
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    canvas.width = canvas.height = 0
  }
}

async function projectPlans(request: PlanRequest) {
  const packet = await call<PlanPacket>("atlasHandoff", request)
  if (packet.revision !== request.revision || packet.floors.length !== request.floorIds.length)
    throw { code: "conflict" }
  return packet
}

export async function preparePlans(request: PlanRequest): Promise<PlanSource> {
  const packet = await projectPlans(request)
  const images: PlanSource["images"] = []
  const cache = new Map<string, PlanImage>()
  let source = 0,
    encoded = 0
  for (const { artwork: art } of packet.floors) {
    if (!art) continue
    if (!request.artwork) throw imageError
    if (art.kind === "sample") continue
    if (
      art.kind !== "asset" ||
      !["image/png", "image/jpeg", "image/webp"].includes(art.mime) ||
      !Number.isInteger(art.bytes) ||
      art.bytes < 1 ||
      art.bytes > maxFile ||
      !/^[0-9a-f]{64}$/.test(art.hash)
    )
      throw imageError
    source += art.bytes
    if (source > sourceLimit) throw oversized
  }
  // Process one image at a time. Repeated floors share a decode but take
  // space each time their data URL appears in the self-contained document.
  for (const { artwork: art } of packet.floors) {
    if (!art) {
      images.push(undefined)
      continue
    }
    const key = art.kind === "sample" ? art.kind : [art.hash, art.mime, art.bytes].join("/")
    const image = cache.get(key) ?? (await raster(art))
    encoded += image.url.length
    if (encoded > encodedLimit) throw oversized
    cache.set(key, image)
    images.push(image)
  }
  return { request, packet, images }
}

export async function verifyPlans(source: PlanSource): Promise<void> {
  // Re-authorize the same request. The packet binds the exact media hashes,
  // so a verified preview can be exported without re-downloading its artwork.
  const current = await projectPlans(source.request)
  if (JSON.stringify(current) !== JSON.stringify(source.packet)) throw { code: "conflict" }
}
