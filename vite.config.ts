import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import catalog from "./src/messages.json" with { type: "json" }

// Keep one source for translators. Vite resolves these literal imports in dev
// and bundles the same modules as local assets in the desktop app.
function languagePacks(): Plugin {
  const root = "virtual:plotema-languages"
  const { languages, ...groups } = catalog
  const modules = new Map<string, string>()
  const imports: string[] = []
  for (const locale of Object.keys(languages) as (keyof typeof languages)[]) {
    const pack = Object.fromEntries(
      Object.entries(groups).map(([group, entries]) => [
        group,
        Object.fromEntries(Object.entries(entries).map(([key, row]) => [key, row[locale]])),
      ]),
    )
    const path = `${root}/locale-${locale}.js`
    modules.set(path, "export default " + JSON.stringify(pack))
    if (locale !== "en")
      imports.push(`${JSON.stringify(locale)}: () => import(${JSON.stringify(path)}).then(m => m.default)`)
  }
  modules.set(
    root,
    `export { default as english } from "${root}/locale-en.js"
     export const languages = ${JSON.stringify(languages)}
     export const loaders = {${imports.join(",")}}`,
  )
  return {
    name: "plotema-language-packs",
    resolveId(id) {
      if (modules.has(id)) return "\0" + id
    },
    load(id) {
      if (id.startsWith("\0")) return modules.get(id.slice(1))
    },
  }
}

export default defineConfig({
  plugins: [languagePacks(), react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/target/**", "**/src-tauri/**", "**/data/**"] },
  },
  build: {
    license: { fileName: "licenses/dependencies.txt" },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: "locale-en", test: /\/locale-en\.js$/ },
          ],
        },
      },
    },
    target: ["safari16.4", "chrome111", "firefox128"],
  },
})
