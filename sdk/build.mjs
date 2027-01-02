import { chmod, copyFile, readFile, writeFile, rm } from "node:fs/promises"
import { labels } from "./dist/src/reader/offline.js"

await copyFile("../LICENSE", "dist/LICENSE")
await copyFile("README.md", "dist/guide.md")
await chmod("dist/sdk/mcp.js", 0o755)

// A server-only TypeScript build can omit the native toolchain. The platform
// package always includes the same offline reader, sources and UI translations
// as desktop delivery.
const input = "../node_modules/.plotema/reader.json"
const raw = await readFile(input, "utf8").catch((error) => {
  if (error.code !== "ENOENT") throw error
})
if (raw) {
  const { languages, ui } = JSON.parse(await readFile("../src/messages.json", "utf8"))
  const words = Object.fromEntries(
    Object.keys(languages).map((lang) => [
      lang,
      Object.fromEntries(labels.map((label) => [label, ui[label][lang] || ui[label].en])),
    ]),
  )
  await writeFile("dist/reader.json", JSON.stringify({ bundle: JSON.parse(raw), words }))
} else await rm("dist/reader.json", { force: true })
