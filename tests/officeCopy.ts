import { expect } from "@playwright/test"
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib"

// Edit the actual ZIP32 download, retaining every other Office part.
// The exporter writes DEFLATE streams with sizes in both sets of headers.
export function editPart(file: Buffer, path: string, edit: (xml: string) => string) {
  const end = file.length - 22
  expect(file.readUInt32LE(end)).toBe(0x06054b50)
  const directory = Buffer.from(file.subarray(file.readUInt32LE(end + 16)))
  const parts: Buffer[] = []
  let at = 0
  let offset = 0
  let changed = false
  for (let i = 0; i < file.readUInt16LE(end + 10); i++) {
    const local = directory.readUInt32LE(at + 42)
    const size = directory.readUInt32LE(at + 20)
    const length = directory.readUInt16LE(at + 28)
    const name = directory.toString("utf8", at + 46, at + 46 + length)
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28)
    const header = Buffer.from(file.subarray(local, start))
    let bytes = file.subarray(start, start + size)
    if (name === path) {
      const source = inflateRawSync(bytes).toString()
      const xml = edit(source)
      expect(xml).not.toBe(source)
      const updated = Buffer.from(xml)
      bytes = deflateRawSync(updated)
      header.writeUInt32LE(crc32(updated), 14)
      header.writeUInt32LE(bytes.length, 18)
      header.writeUInt32LE(updated.length, 22)
      header.copy(directory, at + 16, 14, 26)
      changed = true
    }
    parts.push(header, bytes)
    directory.writeUInt32LE(offset, at + 42)
    offset += header.length + bytes.length
    at += 46 + length + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32)
  }
  expect(changed).toBe(true)
  directory.writeUInt32LE(offset, at + 16)
  return Buffer.concat([...parts, directory])
}
