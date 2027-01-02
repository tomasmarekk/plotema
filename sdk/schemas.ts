import { z } from "zod"
import type { NativeCommand } from "../src/editorProtocol.js"

export const id = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/)
export const count = z.int().nonnegative()
export const version = z.int().positive()
export const ref = { id, revision: version }
export const scene = { ...ref, sceneId: id, position: count.optional() }
export const offset = count.multipleOf(40).optional().describe("Zero-based page offset, a multiple of 40")
export const window = { offset: count.optional(), limit: version.max(100).optional() }
export const status = z.enum(["draft", "review", "final"])
export const voice = z.enum(["pending", "recorded", "pickup"])
export const kind = z.enum(["action", "dialogue", "parenthetical", "transition"])
export const query = z.string().max(160).optional()
export const title = z.string().min(1)
export const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
export const line = z.strictObject({
  id: id.optional(),
  text: z.string(),
  kind: kind.optional(),
  speaker: id.optional(),
  cueExtension: z.string().optional().describe("Speaker cue suffix including parentheses, for example (V.O.)"),
  emphasis: z
    .array(
      z.strictObject({
        start: count,
        end: version,
        bold: z.boolean().optional(),
        italic: z.boolean().optional(),
        underline: z.boolean().optional(),
      }),
    )
    .optional()
    .describe("Styled spans in UTF-16 code units, start inclusive and end exclusive"),
})
export const person = z.strictObject({
  id: id.optional(),
  name: title,
  color: color.optional(),
  description: z.string().optional(),
  profile: z
    .strictObject({
      role: z.string().optional(),
      age: z.string().optional(),
      gender: z.string().optional(),
      arc: z.string().optional(),
      aliases: z.string().optional(),
      occupation: z.string().optional(),
      goals: z.string().optional(),
      conflict: z.string().optional(),
      backstory: z.string().optional(),
      personality: z.string().optional(),
      voice: z.string().optional(),
      actor: z.string().optional(),
      pronunciation: z.string().optional(),
      notes: z.string().optional(),
      portrait: id.optional(),
      assetIds: z.array(id).optional(),
      fields: z.array(z.strictObject({ name: title, value: z.string() })).optional(),
    })
    .optional(),
})
export const variable = z.strictObject({
  id,
  name: title,
  description: z.string(),
  kind: z.enum(["number", "switch", "enum"]),
  initial: z.int(),
  min: z.int().optional(),
  max: z.int().optional(),
  options: z.array(z.string()).optional(),
})
export const choice = z.strictObject({
  target: id,
  label: z.string(),
  condition: z.string().optional(),
  effect: z.string().optional(),
  once: z.boolean().optional(),
  logic: z
    .strictObject({
      mode: z.enum(["any", "all"]),
      tests: z.array(
        z.strictObject({ variable: id, op: z.enum(["eq", "ne", "gt", "ge", "lt", "le"]), value: z.int() }),
      ),
      effects: z.array(z.strictObject({ variable: id, op: z.enum(["set", "add", "toggle"]), value: z.int() })),
    })
    .optional(),
  prior: z
    .strictObject({ mode: z.enum(["any", "all"]), tests: z.array(z.strictObject({ choice: id, taken: z.boolean() })) })
    .optional(),
})
export const draft = {
  title,
  scenes: z
    .array(
      z.strictObject({
        id: id.optional(),
        title,
        status: status.optional(),
        heading: z.string().optional(),
        synopsis: z.string().optional(),
        notes: z.string().optional(),
        blocks: z.array(line).optional(),
        choices: z.array(choice.extend({ id: id.optional() })).optional(),
      }),
    )
    .min(1)
    .optional(),
  startSceneId: id.optional(),
  characters: z.array(person).optional(),
  variables: z.array(variable).optional(),
}
export const shot = z.strictObject({
  id,
  title: z.string(),
  framing: z.string(),
  movement: z.string(),
  lens: z.string(),
  setup: z.string(),
  minutes: count.max(9999),
  notes: z.string(),
  castIds: z.array(id).max(64),
  panels: z
    .array(
      z.strictObject({
        id,
        action: z.string(),
        durationMs: count,
        imageId: id.optional(),
        lineId: id.optional(),
      }),
    )
    .min(1),
})
export const range = z
  .strictObject({ start: count, end: version })
  .describe("Zero-based scene positions, end exclusive")
export const reading = {
  range: range.optional(),
  visits: z
    .array(z.strictObject({ sceneId: id, position: count }))
    .min(1)
    .optional()
    .describe("Ordered visits instead of a range. Repeats are allowed."),
}
export const unit = z.strictObject({ id, kind: z.enum(["block", "choice", "objective", "stage"]) })
export const print = z.strictObject({
  ...reading,
  paper: z.enum(["a4", "letter"]).optional(),
  includeTitle: z.boolean().optional(),
  showNumbers: z.boolean().optional(),
  contact: z.boolean().optional().describe("Explicitly include private contact details on the title page"),
})
export const runtime = z.strictObject({
  startSceneId: id.optional(),
  reachableOnly: z.boolean().optional(),
  directions: z.boolean().optional(),
  audio: z.boolean().optional(),
  audioPolicy: z.enum(["recorded", "complete", "linked"]).optional(),
  locales: z.array(title).max(16).optional(),
  requireFinal: z.boolean().optional(),
  allowFallback: z.boolean().optional(),
})
export const runtimeRef = { ...ref, options: runtime.optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/) }
export const playtestAction = z.union([
  z.strictObject({ choose: id }),
  z.strictObject({ rewind: count }),
  z.strictObject({ locale: z.string() }),
  z.strictObject({ visit: count }),
  z.strictObject({ remove: count }),
  z.strictObject({
    annotate: z.strictObject({
      index: count.optional(),
      kind: z.enum(["scene", "line", "choice"]),
      target: id,
      tag: z.enum(["comment", "question", "problem", "highlight"]),
      body: z.string(),
    }),
  }),
])
export const route = z.strictObject({
  start: id.optional(),
  initial: z.array(z.string()).optional(),
  initialValues: z.record(id, z.int()).optional(),
  path: z.array(id).optional(),
})
export const wording = z.strictObject({
  text: title,
  areas: z.array(z.string()).optional(),
  sceneIds: z.array(id).optional(),
  kinds: z.array(kind).optional(),
  sensitive: z.boolean().optional(),
  words: z.boolean().optional(),
  regex: z.boolean().optional(),
  speakerId: id.optional(),
  locale: z.string().optional(),
})
export const selection = z.strictObject({
  all: z.boolean().describe("True selects every hit except ordinals. False selects only these ordinals."),
  ordinals: z.array(count),
})
export const replacement = { ...ref, query: wording.extend({ replacement: z.string() }), selection }
export const patch = {
  ...ref,
  changes: z
    .array(
      z.union([
        z.strictObject({ op: z.enum(["test", "add", "replace"]), path: title, value: z.unknown() }),
        z.strictObject({ op: z.literal("remove"), path: title }),
      ]),
    )
    .min(1)
    .max(1000),
}
export const format = z.enum(["fountain", "json", "fdx"])
export const requestId = z.uuid().optional().describe("Reuse only for an identical request after a lost reply")
export const interaction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.enum(["focus", "reveal"]), ref: id }),
  z.strictObject({
    kind: z.enum(["click", "doubleClick"]),
    ref: id,
    ctrl: z.boolean().optional(),
    shift: z.boolean().optional(),
    alt: z.boolean().optional(),
    meta: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal("fill"), ref: id, value: z.string() }),
  z.strictObject({ kind: z.literal("selectText"), ref: id, start: count, end: count }),
  z.strictObject({ kind: z.literal("drag"), ref: id, x: z.int(), y: z.int() }),
  z.strictObject({ kind: z.literal("scroll"), ref: id.optional(), x: z.int().optional(), y: z.int() }),
  z.strictObject({
    kind: z.literal("key"),
    ref: id.optional(),
    key: title,
    ctrl: z.boolean().optional(),
    shift: z.boolean().optional(),
    alt: z.boolean().optional(),
    meta: z.boolean().optional(),
  }),
])

const request = <T extends z.ZodType>(fields: T) => z.strictObject({ request: fields })
const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const nativeArguments = {
  workspace_backup: request(
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.enum(["status", "create", "launch", "browse", "disable", "run"]) }),
      z.strictObject({ kind: z.literal("inspect"), digest: digest.optional() }),
      z.strictObject({ kind: z.literal("restore"), digest }),
      z.strictObject({ kind: z.literal("configure"), minutes: count, keep: count, choose: z.boolean() }),
    ]),
  ),
  media_library: request(
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.enum(["status", "choose", "forget"]), id }),
      z.strictObject({ kind: z.literal("start"), id, token: title, sizes: z.array(count) }),
      z.strictObject({ kind: z.enum(["read", "stop"]), token: title }),
    ]),
  ),
  paged_script: request(
    z.discriminatedUnion("action", [
      z.strictObject({ action: z.literal("import") }),
      z.strictObject({ action: z.literal("export"), ...ref, includeMedia: z.boolean().optional() }),
    ]),
  ),
  draft_recovery: request(
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("list") }),
      z.strictObject({ kind: z.enum(["clear", "release"]), token: title }),
      z.strictObject({ kind: z.enum(["resume", "inspect", "discard"]), token: title, digest }),
      z.strictObject({
        kind: z.literal("write"),
        token: title,
        draft: z.strictObject({
          ...ref,
          updatedAt: count,
          title: z.string(),
          change: z.union([
            z.strictObject({ project: z.record(z.string(), z.unknown()) }),
            z.strictObject({ scenes: z.array(z.record(z.string(), z.unknown())) }),
            z.strictObject({ script: z.record(z.string(), z.unknown()) }),
          ]),
        }),
      }),
    ]),
  ),
  capture_file: request(
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("open") }),
      z.strictObject({ kind: z.enum(["read", "close"]), id: title }),
    ]),
  ),
  download: z.strictObject({ filename: title, content: z.string() }),
} satisfies Record<NativeCommand, z.ZodType>

export type NativeArguments = { [K in NativeCommand]: z.input<(typeof nativeArguments)[K]> }
