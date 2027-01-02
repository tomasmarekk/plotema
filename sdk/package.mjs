import { execFileSync } from "node:child_process"
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// Package only the compiled public API, stdio entry point, docs and a matching
// native bridge. Never ship a checkout, build cache, user database or .env.
const root = fileURLToPath(new URL("../", import.meta.url))
const target = resolve(root, process.env.CARGO_TARGET_DIR || "target")
const dir = await mkdtemp(join(target, "sdk-package-"))
const out = join(root, "artifacts", "sdk")
const bin = "plotema-bridge" + (process.platform === "win32" ? ".exe" : "")
const { devDependencies, scripts, ...manifest } = JSON.parse(await readFile(new URL("package.json", import.meta.url)))
const file = [manifest.name, manifest.version, process.platform, process.arch].join("-") + ".tgz"
const npm = process.env.npm_execpath
if (!npm) throw Error("Run npm run sdk:package from the repository root")

try {
  await mkdir(out, { recursive: true })
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify(
      {
        ...manifest,
        os: [process.platform],
        cpu: [process.arch],
        repository: "github:tomasmarekk/plotema",
      },
      null,
      2,
    ),
  )
  await copyFile(join(root, "sdk/README.md"), join(dir, "README.md"))
  await copyFile(join(root, "LICENSE"), join(dir, "LICENSE"))
  await mkdir(join(dir, "dist/sdk/generated"), { recursive: true })
  await mkdir(join(dir, "dist/src"))
  await mkdir(join(dir, "dist/src/reader"))
  const modules = [
    "src/project",
    "src/editorProtocol",
    "src/dualDialogue",
    "src/pageProof",
    "sdk/generated/catalog",
    "src/reader/offline",
    "src/mediaBundle",
    "src/assetType",
    "sdk/author",
    "sdk/commands",
    "sdk/delivery",
    "sdk/files",
    "sdk/index",
    "sdk/mcp",
    "sdk/patch",
    "sdk/review",
    "sdk/schemas",
    "sdk/tools",
    "sdk/transport",
    "sdk/translations",
    "sdk/types",
  ]
  for (const file of ["core.md", "guide.md", "reader.json", ...modules.flatMap((m) => [m + ".js", m + ".d.ts"])])
    await copyFile(join(root, "sdk/dist", file), join(dir, "dist", file))
  await chmod(join(dir, "dist/sdk/mcp.js"), 0o755)
  await copyFile(join(root, "public/licenses/native.txt"), join(dir, "dist/native-notices.txt"))
  await copyFile(join(target, "release", bin), join(dir, "dist", bin))
  await chmod(join(dir, "dist", bin), 0o755)
  const [packed] = JSON.parse(
    execFileSync(process.execPath, [npm, "pack", "--json", "--ignore-scripts"], {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
    }),
  )
  const archive = join(out, file)
  await rename(join(dir, packed.filename), archive)
  const hash = createHash("sha256")
    .update(await readFile(archive))
    .digest("hex")
  await writeFile(archive + ".sha256", hash + "  " + file + "\n")
  console.log("Created " + archive)
} finally {
  await rm(dir, { recursive: true, maxRetries: 5 })
}
