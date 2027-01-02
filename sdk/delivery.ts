import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { readBundle, type Content, type MediaKey } from "../src/mediaBundle.js"
import type { Project } from "../src/project.js"
import {
  makeReader,
  readRoute,
  startPlayer,
  type Annotation,
  type Bundle,
  type Route,
  type View,
  type Words,
} from "../src/reader/offline.js"
import type { RuntimeBuild } from "./types.js"
import { invalid, PlotemaError } from "./transport.js"

export type { Route as PlaytestRoute, Note as PlaytestNote, View as PlayerView } from "../src/reader/offline.js"

export async function decodeBundle(
  input: string | Uint8Array,
  decode: (text: string) => Promise<Project>,
  commit?: { sha256: string; upload: (content: Content) => Promise<MediaKey> },
) {
  const size = typeof input === "string" ? Buffer.byteLength(input) : input.byteLength
  if (size > 190 * 1024 * 1024) invalid("Portable project exceeds 190 MiB")
  const data = Buffer.from(input)
  const sha256 = createHash("sha256").update(data).digest("hex")
  if (commit && commit.sha256 !== sha256) throw new PlotemaError("conflict", "Bundle changed since preview")
  try {
    const draft = await readBundle(new File([data], "project.plotema"), decode, commit?.upload)
    return { sha256, draft }
  } catch (e) {
    if (e instanceof PlotemaError) throw e
    if ((e as { code?: string })?.code === "bundleLimit") invalid("Bundle media exceeds 128 MiB")
    invalid("Invalid portable project or media")
  }
}

export function checkedRuntime(build: RuntimeBuild, sha256: string) {
  if (!build.content || build.report.blocked) invalid("Resolve the build issues before exporting")
  if (build.report.sha256 !== sha256) throw new PlotemaError("conflict", "Review the current build report")
  return build.content
}

async function readerAssets(): Promise<{ bundle: Bundle; words: Record<string, Words> }> {
  try {
    return JSON.parse(await readFile(new URL("../reader.json", import.meta.url), "utf8"))
  } catch {
    throw new PlotemaError("unavailable", "Install a complete SDK package or run npm run sdk:build")
  }
}

export async function offline(build: RuntimeBuild, sha256: string, language: string) {
  const story = checkedRuntime(build, sha256)
  const assets = await readerAssets()
  if (!Object.hasOwn(assets.words, language)) invalid("Choose a supported Plotema interface language")
  return makeReader(assets.bundle, { story, sha256, language, words: assets.words[language] })
}

export type PlayerAction =
  | { choose: string }
  | { rewind: number }
  | { locale: string }
  | { load: Route }
  | { annotate: Annotation & { index?: number } }
  | { visit: number }
  | { remove: number }

function playerError(e: unknown): never {
  if (e instanceof Error && e.message === "mismatch")
    throw new PlotemaError("conflict", "Playtest refers to another runtime")
  invalid("Invalid runtime, playtest action or locale")
}

/** Run story data with the SDK's own offline player. Never load executable code from an input file. */
export async function openPlayer(story: string, sha256: string) {
  const { bundle } = await readerAssets()
  const { info, call } = await startPlayer({ story, sha256 }, Buffer.from(bundle.wasm, "base64")).catch(playerError)
  let view = info.view
  return {
    info,
    get view() {
      return view
    },
    act(action: PlayerAction) {
      try {
        view = call<View>(JSON.stringify(action))
        return view
      } catch (e) {
        return playerError(e)
      }
    },
    save() {
      try {
        return call<Route>(JSON.stringify("save"))
      } catch (e) {
        return playerError(e)
      }
    },
  }
}

export type Player = Awaited<ReturnType<typeof openPlayer>>

/** Validate a reader feedback file against the exact runtime it was written for. */
export async function readPlaytest(text: string, sha256: string, locales: string[] = []) {
  try {
    return await readRoute(new File([text], "playtest.json"), sha256, locales)
  } catch (error) {
    return playerError(error)
  }
}
