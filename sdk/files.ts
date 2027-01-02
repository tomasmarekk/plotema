import { constants } from "node:fs"
import { lstat, open, link, unlink } from "node:fs/promises"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { invalid, PlotemaError } from "./transport.js"

export type Encoding = "text" | "base64" | "json"

function file(root: string, name: string) {
  // Flat, explicit exchange directory. Never interpret client values as paths.
  if (
    !name ||
    name !== name.trim() ||
    name.startsWith(".") ||
    /[\\/:*?"<>|\x00-\x1f]|\.$/.test(name) ||
    /^(?:con|nul|prn|aux|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/i.test(name)
  )
    invalid("Use a single visible filename in the exchange directory")
  return join(root, name)
}

export async function readExchange(root: string, name: string) {
  const path = file(root, name)
  const before = await lstat(path)
  if (!before.isFile() || before.nlink !== 1) invalid("Expected an unlinked regular input file")
  const input = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const actual = await input.stat()
    if (!actual.isFile() || actual.ino !== before.ino || actual.dev !== before.dev) invalid("Input changed")
    return { input, size: actual.size }
  } catch (e) {
    await input.close()
    throw e
  }
}

export async function readBytes(root: string, name: string, maximum: number) {
  const { input, size } = await readExchange(root, name)
  try {
    if (size > maximum) invalid("File exceeds the size limit for this operation")
    const data = await input.readFile()
    if (data.byteLength !== size) invalid("File changed during read")
    return data
  } finally {
    await input.close()
  }
}

export async function load(root: string, name: string, encoding: Encoding) {
  const bytes = await readBytes(root, name, 48 * 1024 * 1024)
  if (encoding === "base64") return bytes.toString("base64")
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  return encoding === "text" ? text : JSON.parse(text)
}

export function encode(value: unknown, encoding: Encoding) {
  if (encoding === "json") return Buffer.from(JSON.stringify(value))
  if (typeof value !== "string") invalid("Select a string field or choose JSON output")
  if (encoding === "text") return Buffer.from(value)
  const bytes = Buffer.from(value, "base64")
  if (bytes.toString("base64") !== value) invalid("The selected field is not canonical base64")
  return bytes
}

// Publish only complete output, and never replace a writer's existing file.
export async function publish(root: string, name: string, chunks: AsyncIterable<string> | Buffer[]) {
  const path = file(root, name)
  const temporary = join(root, ".plotema-" + randomUUID())
  const output = await open(temporary, "wx", 0o600)
  try {
    for await (const chunk of chunks) await output.writeFile(chunk)
    await output.sync()
    const { size } = await output.stat()
    await output.close()
    try {
      await link(temporary, path)
    } catch {
      throw new PlotemaError("file", "Cannot publish a new output file. Check its name and directory.")
    }
    return { name, bytes: size }
  } finally {
    await output.close()
    await unlink(temporary)
  }
}
