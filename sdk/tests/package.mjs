import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"

const root = fileURLToPath(new URL("../../", import.meta.url))
const { version, name } = JSON.parse(await readFile(join(root, "sdk/package.json")))
const pkg = join(root, "artifacts/sdk", [name, version, process.platform, process.arch].join("-") + ".tgz")
const dir = await mkdtemp(join(tmpdir(), "plotema-consumer-"))
const run = (...args) => execFileSync(process.execPath, args, { cwd: dir, windowsHide: true, stdio: "inherit" })

async function checkGettingStarted() {
  // Keep the relative import, demo path and MCP arguments from the main README.
  // Only replace the absolute path placeholder with this isolated directory.
  const markdown = await readFile(join(root, "README.md"), "utf8")
  const section = markdown.replaceAll("\r\n", "\n").split("### Control Plotema with the SDK and MCP\n")[1]
  const example = section.split("```js\n")[1].split("\n```")[0]
  const config = JSON.parse(section.split("```json\n")[1].split("\n```")[0]).mcpServers.plotema
  await cp(join(dir, "node_modules/plotema-sdk"), join(dir, "sdk"), { recursive: true })
  await writeFile(join(dir, "demo.mjs"), example)
  const output = execFileSync(process.execPath, ["demo.mjs"], { cwd: dir, windowsHide: true, encoding: "utf8" })
  assert.match(output, /The last train arrives\./)
  assert.equal(config.command, "node")
  const args = config.args.map((arg) => arg.replace("/path/to/plotema", () => dir))
  const client = new Client({ name: "getting-started", version })
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args, cwd: dir }))
    const result = await client.callTool({ name: "plotema_projects", arguments: {} })
    const [project] = result.structuredContent.result.rows
    assert.equal(project.revision, 2)
    assert.equal(project.title, "Night train")
    assert.ok((await client.listTools()).tools.every((tool) => tool.annotations.readOnlyHint))
  } finally {
    await client.close()
  }
}

try {
  await writeFile(join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }))
  run(process.env.npm_execpath, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-save", pkg)
  // clsx ships a lowercase "license". Check the actual reader source in
  // the installed package, including on case-sensitive filesystems.
  const { bundle } = JSON.parse(await readFile(join(dir, "node_modules/plotema-sdk/dist/reader.json")))
  const notices = execFileSync("tar", ["-xzOf", "-", "NOTICES.txt"], {
    input: Buffer.from(bundle.source, "base64"),
    encoding: "utf8",
    windowsHide: true,
  })
  const license = await readFile(join(root, "node_modules/clsx/license"), "utf8")
  assert.ok(notices.includes("/clsx/license\n" + license), "Expected the clsx notice in the reader source")
  await checkGettingStarted()
  const entry = join(dir, "node_modules/plotema-sdk/dist/sdk/mcp.js")
  const guide = await readFile(join(dir, "node_modules/plotema-sdk/README.md"), "utf8").then((text) =>
    text.replaceAll("\r\n", "\n"),
  )
  const [example] = guide.split("```js\n")[1].split("\n```")
  assert.ok(example.includes("await client.play"))
  await writeFile(join(dir, "first-story.mjs"), example)
  run("first-story.mjs")
  await writeFile(
    join(dir, "consumer.mts"),
    [
      'import { connect, type SceneResult, type CommandName } from "plotema-sdk"',
      'const action: CommandName = "scriptScene"',
      'const c = await connect({ workspace: "workspace", write: true, create: true })',
      "try {",
      '  const p = await c.create({ title: "First project" })',
      "  const scene: SceneResult = await c.scene({ ...p, sceneId: p.scenes[0].id })",
      "  if (scene.revision !== 1) throw Error(action)",
      "  const { report } = await c.runtime(p)",
      "  const player = await c.player(p, report.sha256)",
      '  if (player.view.sceneId !== scene.scene.id) throw Error("offline reader")',
      "} finally { await c.close() }",
    ].join("\n"),
  )
  run(
    join(root, "sdk/node_modules/typescript/bin/tsc"),
    "--ignoreConfig",
    "--strict",
    "--target",
    "esnext",
    "--module",
    "nodenext",
    "--noEmit",
    "consumer.mts",
  )
  run("consumer.mts")
  run(entry, "--version")
  const client = new Client({ name: "standalone", version })
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [entry, "--workspace", join(dir, "workspace")],
        cwd: dir,
      }),
    )
    const result = await client.callTool({ name: "plotema_projects", arguments: {} })
    assert.equal(result.structuredContent.result.rows[0].title, "First project")
    const resource = await client.readResource({ uri: "plotema://guide" })
    assert.ok(resource.contents[0].text.includes("first-story.mjs"))
    console.log("The installed SDK, bundled bridge, TypeScript consumer and MCP CLI work outside the checkout.")
  } finally {
    await client.close()
  }
} finally {
  await rm(dir, { recursive: true, maxRetries: 5 })
}
