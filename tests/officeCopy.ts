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

// Minimal stored ZIP32 part for returned files with additional review data.
export function addPart(file: Buffer, name: string, xml: string) {
  const end = Buffer.from(file.subarray(-22))
  const at = end.readUInt32LE(16)
  const count = end.readUInt16LE(10)
  const directory = file.subarray(at, -22)
  const content = Buffer.from(xml)
  const path = Buffer.from(name)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt32LE(crc32(content), 14)
  local.writeUInt32LE(content.length, 18)
  local.writeUInt32LE(content.length, 22)
  local.writeUInt16LE(path.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  local.copy(central, 6, 4)
  central.writeUInt32LE(at, 42)
  end.writeUInt16LE(count + 1, 8)
  end.writeUInt16LE(count + 1, 10)
  end.writeUInt32LE(directory.length + central.length + path.length, 12)
  end.writeUInt32LE(at + local.length + path.length + content.length, 16)
  return Buffer.concat([file.subarray(0, at), local, path, content, directory, central, path, end])
}
