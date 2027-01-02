import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"
import { connect } from "plotema-sdk"

export const root = fileURLToPath(new URL("../../", import.meta.url))
export const cli = join(root, "sdk/dist/sdk/mcp.js")
export const binary = (name) =>
  resolve(
    root,
    process.env.CARGO_TARGET_DIR || "target",
    "release",
    name + (process.platform === "win32" ? ".exe" : ""),
  )
export const bridge = binary("plotema-bridge")
export const desktop = binary("plotema")

export function story() {
  return {
    title: "Přístav ⛴",
    characters: [{ id: "ida", name: "Ida", profile: { aliases: "Ivy" } }],
    scenes: [
      {
        id: "harbor",
        title: "At the pier",
        heading: "EXT. PIER - DAY",
        blocks: [
          { id: "ferry", text: "A ferry approaches." },
          { id: "greet", text: "You came.", speaker: "ida" },
        ],
        choices: [{ id: "go", target: "arrival", label: "Board the ferry" }],
      },
      { id: "arrival", title: "Home", heading: "INT. KITCHEN - NIGHT", blocks: [{ id: "fog", text: "Fog outside." }] },
    ],
  }
}

export async function until(read, predicate, timeout = 20_000) {
  const end = Date.now() + timeout
  do {
    const value = await read()
    if (predicate(value)) return value
    await delay(80)
  } while (Date.now() < end)
  assert.fail("Timed out waiting for " + predicate.toString())
}

export async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "plotema-sdk-"))
  const workspace = join(dir, "Scénáře and drafts")
  const cleanup = []
  t.after(async () => {
    try {
      for (const close of cleanup.reverse()) await close()
    } finally {
      await rm(dir, { recursive: true, maxRetries: 10, retryDelay: 200 })
    }
  })
  const local = { workspace, bridge }
  const created = { ...local, create: true, write: true }
  async function sdk(options = created) {
    const client = await connect(options)
    cleanup.push(() => client.close())
    return client
  }
  async function mcp(args = ["--workspace", workspace, "--bridge", bridge], env = {}) {
    const client = new Client({ name: "plotema-integration", version: "1.0.0" })
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...args], env })
    cleanup.push(() => client.close())
    await client.connect(transport)
    async function tool(name, args = {}, error = false) {
      const result = await client.callTool({ name: "plotema_" + name, arguments: args })
      assert.equal(!!result.isError, error, name + " " + (result.content?.[0]?.text ?? "").slice(0, 250))
      if (error && !result.structuredContent) return result.content[0].text
      assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text))
      return error ? result.structuredContent.error : result.structuredContent.result
    }
    return { client, tool }
  }
  return { dir, workspace, local, created, sdk, mcp, cleanup }
}
