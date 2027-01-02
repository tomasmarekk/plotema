# Plotema SDK and MCP server

Control a local library, launch a desktop editor or sign in to a self-hosted team workspace. Both interfaces use Plotema's editing, validation, history and permission checks. The Node package includes TypeScript declarations, the native workspace helper, a command catalog and the `plotema-mcp` executable.

## Install

Use Node.js 24.7 or newer. Download the **plotema-sdk** artifact for your operating system and CPU from a successful [Main CI run](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml). Extract the artifact, compare the SHA-256 digest with the included checksum and install the enclosed `.tgz` in your own Node project. On Windows x64 you can install and check the package with these commands.

```sh
npm install ./plotema-sdk-0.1.0-win32-x64.tgz
node node_modules/plotema-sdk/dist/sdk/mcp.js --help
```

You can also build from the Plotema repository with stable Rust, npm and Node installed.

```sh
npm ci
rustup target add wasm32-unknown-unknown
npm run sdk:build
npm run sdk:package
```

The final command builds a platform-specific archive in `artifacts/sdk` and verifies it in a temporary consumer project. To use the build directly in a script at the repository root, import from `./sdk/dist/sdk/index.js`. No global installation is needed. A server-only client can also use `npm ci --prefix sdk --ignore-scripts` and `npm run build --prefix sdk` without Rust. The smaller build omits the offline reader when no reader assets are present.

## Write and play a scene

Save as `first-story.mjs` and run `node first-story.mjs`. This creates a separate demo library. Each run creates a new project.

```js
import { connect, reference } from "plotema-sdk"

const client = await connect({ workspace: "./demo", write: true, create: true })
try {
  const opening = await client.create({
    title: "Night train",
    characters: [{ id: "ada", name: "Ada" }],
    scenes: [
      {
        id: "station", title: "The station", heading: "EXT. STATION - NIGHT",
        blocks: [{ id: "ticket", speaker: "ada", text: "One ticket, please." }],
        choices: [{ id: "board", label: "Get on the train", target: "carriage" }],
      },
      { id: "carriage", title: "On the train", blocks: [{ text: "Ada takes a seat by the window." }] },
    ],
  })
  await client.checkpoint(opening, "Before the rewrite")
  const line = { ...reference(opening), sceneId: "station" }
  const saved = await client.editLine(line, "ticket", "Two tickets, please.")
  const { frame, scene } = await client.play(saved, { path: ["board"] })
  console.log(saved.revision, frame.trail, scene.title)
  console.log(await client.export(saved, "fountain"))
} finally {
  await client.close()
}
```

`reference(value)` returns `{ id, revision }` for a project, summary or save receipt. Supply the saved revision to the next operation. `client.close()` waits for dispatched requests and signs out a server session. Await each operation before closing, especially calls with multiple steps. Node also supports `await using client = await connect(...)`.

### Select the workspace

Use the directory holding `workspace.sqlite3`. To inspect your regular desktop library, run the following in a Node project with the SDK installed. The first call resolves a path without touching the database. You can also use this path for `--workspace` in the MCP configuration.

```js
import { connect, desktopWorkspace } from "plotema-sdk"

const workspace = desktopWorkspace()
console.log(workspace)
const library = await connect({ workspace })
try {
  console.table((await library.list()).map(({ title, revision, paged }) => ({ title, revision, paged })))
} finally {
  await library.close()
}
```

`desktopWorkspace()` honors an absolute `PLOTEMA_WORKSPACE` in the current environment. Otherwise the usual locations are `%APPDATA%/com.plotema.studio` on Windows, `~/Library/Application Support/com.plotema.studio` on macOS and `$XDG_DATA_HOME/com.plotema.studio` on Linux (normally `~/.local/share/com.plotema.studio`). Expand variables and `~` before using a path in MCP JSON. If the editor was started with a different workspace, pass its actual directory. Save pending changes in the editor before working on the same scenes elsewhere.

| Connection | Behavior |
| --- | --- |
| `connect({ workspace })` | Open the directory containing `workspace.sqlite3` in SQLite read-only mode. An absent database is an error. |
| `connect({ workspace, write: true })` | Allow changes to an existing local workspace. `create: true` additionally permits creating it. A custom `bridge` must be an absolute executable path. |
| `connect({ workspace, desktop, write: true })` | Launch an SDK-capable Plotema executable for that directory with a private pipe. The application opens normally, including startup recovery and sample creation in an empty library. |
| `connect({ origin, username, password, write: true })` | Authenticate against an HTTPS origin, or HTTP on loopback. Omit `username` for shared-password hosts. Use the server for managed workspaces. |

Set `timeoutMs` to override the response deadline. Native file dialogs can take up to five minutes. Keep passwords outside scripts and command lines. The SDK keeps the session cookie in memory and rejects redirects. The optional `client.user` and `client.managed` describe the authenticated session. Account roles, grants, scene reservations, archive visibility and review attribution are still enforced by the server.

### Work with large projects

`client.list()` returns the current summaries. `paged: true` identifies a Paged project. Read Full projects with `get(id)` and optionally pass a historical revision. Read either format in pages with `page` and `rows`. A scene position can speed up access when you already have it. IDs are stable and offsets start at zero.

```js
const [head] = await client.list()
if (head) {
  for await (const row of client.rows(head, { query: "ticket", text: true })) {
    const key = { ...reference(head), sceneId: row.id, position: row.position }
    const { scene, speakers } = await client.scene(key)
    console.log(scene.title, speakers, row.line)
  }
}
```

For Full and Paged, use `editScene` for a single revision containing title, heading, synopsis, notes, paragraph edits and choice labels. Supply `update` and `remove` by ID. Omitted lines stay intact. `insert` adds lines after `afterId`, at the beginning for `null` or at the end when omitted. Use `editLine` for a rewrite so Plotema can adjust emphasis, translations and recording status.

When creating a script or inserting lines, you can supply `cueExtension` for dialogue and `emphasis` for styled spans. Offsets count UTF-16 code units, with an exclusive end. For example, `{ "text": "Wait here.", "speaker": "ada", "cueExtension": "(V.O.)", "emphasis": [{ "start": 0, "end": 4, "italic": true }] }` italicizes the first word.

| Area | SDK methods |
| --- | --- |
| Library and revisions | `list`, `summary`, `create`, `createPaged`, `copy`, `setArchived`, `history`, `checkpoint`, `restore` |
| Full documents | `get`, `validate`, `update`, `patch`, `save`, `analyze`, `importDraft`, `export` |
| Scenes and cast | `page`, `rows`, `scene`, `editLine`, `editScene`, `placeScene`, `choice`, `cast`, `character`, `saveCharacter` |
| Production and localization | `markRecording`, `timing`, `storyboard`, `translate`, `find`, `replace`, `xliff`, `previewTranslations`, `applyTranslations` |
| Media and handoff | `media`, `upload`, `download`, `addAssets`, `bundle`, `previewBundle`, `importBundle` |
| Delivery | `layout`, `pdf`, `export`, `runtime`, `reader`, `player` |
| Story testing | `play`, `tests`, `saveTest`, `runTests` |
| Editorial | `reviews`, `comment`, `reply`, `resolve` |
| Large transfers | `jsonLines`, `stageImport`, `finishImport` |
| Team workspaces | `openProject`, `projectAccess`, `updateProjectAccess`, `sceneReservation`, `updateSceneReservation`, `sceneActivity`, `writeTogether` |
| Running desktop | `editorState`, `show`, `controls`, `act`, `chooseFiles`, `native`, `requestClose` |

Use `update(head, draft => { ... })` for a validated Full document edit. Throw to abandon it. `patch(head, operations)` validates a private copy. Pass `true` as the third argument to commit. Supported operations are `test`, `add`, `remove` and `replace` with JSON Pointer paths. Include a `test` on an object's ID before editing it by array index. Identity and revision fields are protected. For search and replace, omit `expected` to preview, inspect the result and supply the reviewed `changed` count to commit.

```js
const query = { text: "ticket", replacement: "seat", areas: ["script"] }
const selection = { all: true, ordinals: [] }
const preview = await client.replace(head, query, selection)
console.log(preview)
// Commit only after reviewing the count and selected hits.
if (preview.changed > 0) await client.replace(head, query, selection, preview.changed)
```

`jsonLines(head, true)` streams the complete script including media. Write to a temporary file and publish only when iteration completes. `stageImport(readable, byteLength)` validates a JSONL copy without committing it. Check the returned title, counts and new ID. Pass its token to `finishImport(token, "apply")` or `finishImport(token, "cancel")`. Use `"receipt"` to check for a completed import in the same live session. Stage one transfer at a time. Individual local requests are limited to 64 MiB. The transfer path chunks large files.

### Publish and play a build

The examples below continue with a connected `client` and a current project summary `head` from `client.list()`. Keep `id` and `revision` together. A scene `range` has a zero-based `start` and exclusive `end`. A list of `visits` can repeat scenes. Use one or the other for a reading copy, PDF or layout.

```js
import { writeFile } from "node:fs/promises"

const range = { start: 0, end: 1 }
const print = { paper: "a4", range }
console.log((await client.layout(head, print)).pages.map(p => p.number))
await writeFile("opening.pdf", await client.pdf(head, print), { flag: "wx" })
console.log(await client.export(head, "fountain", { range }))

const options = { directions: true }
const { report } = await client.runtime(head, options)
if (report.blocked) throw Error(JSON.stringify(report.issues))
const player = await client.player(head, report.sha256, options)
const [choice] = player.view.choices
if (choice) console.log(player.act({ choose: choice.id }))
console.log(player.save())
const html = await client.reader(head, report.sha256, options, "cs")
await writeFile("playtest.html", html, { flag: "wx" })
```

- `export` supports Fountain and FDX for both storage formats. Full scripts also support project JSON and dialogue CSV. Full screenplay options include `screenplay: { sections, summaries, branchNotes }`. Export and print helpers omit title-page contact information by default. `contact: true` opts in for a printout or a complete Full export. Use a range or path to produce a reading copy without branching notes.
- `runtime(head, options, true)` returns the runtime JSON in `content` when the build is deliverable. Check the report digest against the reviewed build. Use the same content for Unity JSON or an Unreal `.plotemastory` asset.
- `openPlayer(content, sha256)` is the standalone SDK entry point for runtime JSON. The bundled WebAssembly player accepts `choose`, `locale`, `rewind`, `load`, `annotate`, `visit` and `remove` actions. For example, `player.act({ rewind: 0 })` returns to the start. Use `readPlaytest(text, sha256, player.info.locales)` to validate a returned file and `player.act({ load: route })` to replay it. Playtest actions do not edit the manuscript.
- `reader` produces self-contained HTML. The interface languages are `en`, `cs`, `de`, `es`, `fr`, `pt-BR`, `zh-CN`, `ja` and `ko`. Use `options.locales` to include translated story text.

### Exchange files with the team

Use `bundle(head)` to export a Full project as `.plotema` with linked media and private project fields. Treat it as sensitive. `previewBundle(bytes)` validates the project and every linked file before any uploads. After reviewing `draft` pass the same bytes and `sha256` to `importBundle` to create a new project. Limits are 128 MiB of unique media and 190 MiB per portable file. Use `jsonLines` for Paged. To add individual assets use `upload(mime, bytes)`, then `addAssets(head, [{ ...metadata, id, name, description }])`. Each upload is immutable. A conflict while linking may leave an unlinked file in storage.

Export a translation job with `xliff(head, "en", "cs", { range })`. Use `units` to name specific blocks, choices, objectives or stages. Set `includePrivate` only with the writer's consent. Import returned XLIFF or dialogue CSV with the same review workflow.

```js
import { readFile } from "node:fs/promises"

const file = { format: "xliff", locale: "cs", text: await readFile("return.xlf", "utf8") }
const review = await client.previewTranslations(head, file)
console.table(review.rows.map(({ id, kind, before, after, status }) => ({ id, kind, before, after, status })))
// After reviewing, select the exact units to accept as drafts.
const selected = review.rows.filter(row => row.status === "ready").map(({ id, kind }) => ({ id, kind }))
if (selected.length) await client.applyTranslations(head, file, { selected, sha256: review.sha256 })
```

An accepted conflict must appear in both `selected` and `overrides`. A stale revision or changed file requires a new review. A CSV can supply its own locale. If you also specify one, it must agree.

### Work with other writers

For a managed Full project, `openProject(id)` reads both the snapshot and your grant. Owners can read `projectAccess(id)` and pass a reviewed `{ version, owner, members }` to `updateProjectAccess(id, policy)`. The members list replaces the old list. Omitted users lose their grants. Reviewer accounts can inspect the current review copy and comment, with attribution supplied by the server.

```js
const [scene] = (await client.page(head)).rows
const key = { id: head.id, sceneId: scene.id }
const held = await client.updateSceneReservation(key, { kind: "reserve", revision: head.revision })
try {
  console.log(await client.scene({ ...key, revision: head.revision }))
} finally {
  if (held.current?.mine) await client.updateSceneReservation(key, { kind: "release", token: held.current.token })
}
```

Use `sceneActivity(id)` to inspect presence. Opt in to sharing a position with `{ tab: crypto.randomUUID(), sequence: 1, scene: sceneId }` as the second argument. Keep the tab ID, increment the sequence and use `scene: null` to leave. Cursors are shared only at the same scene and revision. `writeTogether({ id, revision, tab, sceneId, lineId }, { kind: "join", position })` opens a temporary shared draft. Sync with the returned `room` and `version`, then leave with `{ kind: "leave", room }`. Save the agreed wording separately with `editLine`.

### Discover all editor commands

The lower-level `call(action, payload)` exposes the entire reviewed Plotema command set, including production breakdown, worlds, continuity, storylines, dialogue, recording, templates, translations, runtime builds, collaboration and interchange. Use the same command spelling and payload as the application. The build compares [the catalog](https://github.com/tomasmarekk/plotema/blob/main/sdk/commands.json) with the Rust dispatchers and write classification.

```js
import { commands, describe, searchCommands, contract } from "plotema-sdk"

console.log(commands.length, searchCommands("xliff"))
console.log(describe("scriptPage"), contract("scriptPage"))
const page = await client.call("scriptPage", { ...reference(head), offset: 0 })
console.log(page.rows)
```

`shape` is an invocation pattern. Fields such as `Project` and `Scene` refer to the exported types. A sample enum value or empty array illustrates one call. See the [complete core guide](https://github.com/tomasmarekk/plotema/blob/main/crates/core/README.md) for choices, constraints and staged operations. Some commands return previews, stamps or drafts that require a separate write. Others operate on Full projects or Paged projects only. `call<T>` lets TypeScript callers specify a result type. Supply the actual object for a `project` field, or `{ id, revision }` where a stored revision is required.

### Use the running editor

Build a matching desktop executable from this checkout with `npm ci`, `rustup target add wasm32-unknown-unknown`, `npm run build` and `cargo build --locked --release -p plotema --features tauri/custom-protocol`. Use the absolute path to `target/release/plotema` (`plotema.exe` on Windows) for `desktop`. A normal app launch has no control channel. The SDK launches its own window and never attaches to an unrelated running session.

```js
const desktop = process.env.PLOTEMA_DESKTOP
if (!desktop) throw Error("Set PLOTEMA_DESKTOP to the matching absolute executable path")
const editor = await connect({
  workspace: "./demo", desktop, write: true,
})
try {
  const [head] = await editor.list()
  console.log(await editor.show({ ...reference(head), page: "map" }))
  console.log(await editor.controls({ query: "scene" }))
  console.log(await editor.native("workspace_backup", { request: { kind: "status" } }))
} finally {
  await editor.close()
}
```

A storage write changes the saved revision. Use `show` with that revision to open it when the editor is ready. A `lineId` targets a paragraph on the `script` page. Close pending dialogs or finish edits first. Use `controls` to inspect the active surface, then `act({ kind: "click", ref })` or `act({ kind: "fill", ref, value })`. Reinspect after each action. References expire on a new scan or successful interaction. Verify changes with `editorState` or a fresh read. `requestClose` requests a normal window close with the editor's safeguards. Disconnecting alone leaves the window open.

Available pages are `script`, `structure`, `map`, `cards`, `characters`, `storylines`, `locations`, `world`, `knowledge`, `chronology`, `breakdown`, `objectives`, `variables`, `dialogue`, `conversations`, `localization`, `timing`, `recordings`, `storyboard`, `assets`, `storyTests` and `delivery`. Import `pages` for the current list. Paged views may open a dialog. Use `controls` to find and close it before the next navigation.

`act` supports `click`, `doubleClick`, `focus`, `reveal`, `fill`, `selectText`, `key`, `scroll` and `drag`. Drag coordinates are viewport pixels. Controls include their centers, state, labels and a value preview. Use `offset` and `limit` to page controls and `textOffset` to page through surface text. Inspect an import dialog for a `file` control and its `accept` and `multiple` fields. `chooseFiles(ref, [{ name, mime, data }])` provides byte arrays up to 32 MiB total. This can trigger the input's normal change handler immediately.

The six native commands have the same arguments as the desktop. Use `editor.native(command, args)` or `plotema_native`. Native calls require write permission. Keep the affected dialog and workspace under review. Backup and recovery operations can change local files.

| Command | Arguments |
| --- | --- |
| `workspace_backup` | `request.kind` is `status`, `create`, `inspect`, `restore`, `launch`, `browse`, `configure`, `disable` or `run`. Inspect before restore and supply the reviewed `digest`. Configure takes `minutes`, `keep` and `choose`. |
| `media_library` | `request.kind` is `status`, `choose` or `forget` with project `id`. Start a scan with `start`, `id`, `token` and `sizes`. Use `read` or `stop` with that token. |
| `paged_script` | `request.action` is `import` or `export`. Export takes `id`, `revision` and optional `includeMedia`. |
| `draft_recovery` | `request.kind` is `list`, `inspect`, `resume`, `discard`, `write`, `clear` or `release`. Inspect, resume and discard take the matching `token` and `digest`. Write takes `token` and `draft`. Clear and release take a token. |
| `capture_file` | `request.kind` is `open`, `read` or `close`. Use the returned `id` to read and close. |
| `download` | Supply `{ filename, content }` directly. Use base64 for PDF, WAV, XLSX, DOCX and ZIP. The writer selects the destination. |

## Configure an MCP client

Use a stdio server. Replace both absolute paths. Start with read-only access to an existing local workspace. Use forward slashes on Windows, for example `C:/Stories/demo`. For a checkout, replace the package entry point with `/path/to/plotema/sdk/dist/sdk/mcp.js`.

```json
{
  "mcpServers": {
    "plotema": {
      "command": "node",
      "args": [
        "/path/to/project/node_modules/plotema-sdk/dist/sdk/mcp.js",
        "--workspace", "/path/to/demo"
      ]
    }
  }
}
```

- Add `--write` to enable changes and `--create` to permit a missing local workspace. Use a disposable directory for initial experiments.
- Add `--desktop /absolute/path/to/plotema` for a live editor or `--bridge /absolute/path/to/plotema-bridge` to override the packaged helper.
- For a server, replace `--workspace DIR` with `--server https://plotema.example.org`. Set `PLOTEMA_SDK_PASSWORD` and, for named accounts, `PLOTEMA_SDK_USERNAME` through the client's secret environment. Keep these out of the config file.
- Add `--exchange DIR` to grant file access to a dedicated trusted directory. Use only files intended for this client. Input names must be ordinary files directly inside the directory. Output files require `--write` and are published under new names. Use a local filesystem with hard-link support.
- Set `--timeout MS` if needed. Logs and startup errors go to stderr. Stdout carries protocol messages.

Try asking the client to *list projects, inspect the opening scene of Night train, report its revision and play through the board choice without editing anything*. To rewrite, ask it to *save a checkpoint, preview a replacement, ask for my approval and only then apply the reviewed count and show the new revision*.

| Task | MCP tools |
| --- | --- |
| Orient | `plotema_projects`, `plotema_scenes`, `plotema_scene`, `plotema_cast`, `plotema_history` |
| Write | `plotema_create` (set `paged: true` for Paged), `plotema_copy`, `plotema_archive`, `plotema_edit_line`, `plotema_edit_scene`, `plotema_place_scene`, `plotema_save_character`, `plotema_choice` |
| Play and check | `plotema_play`, `plotema_analyze`, `plotema_story_tests`, `plotema_save_test` |
| Edit with review | `plotema_find`, `plotema_preview_replace`, `plotema_apply_replace`, `plotema_preview_patch`, `plotema_patch`, `plotema_checkpoint`, `plotema_restore` |
| Review | `plotema_reviews`, `plotema_comment`, `plotema_reply`, `plotema_resolve` |
| Team workspaces | `plotema_project_access`, `plotema_update_project_access`, `plotema_reservation`, `plotema_update_reservation`, `plotema_scene_activity`, `plotema_write_together` |
| Production | `plotema_storyboard`, `plotema_timing`, `plotema_mark_recording`, `plotema_media`, `plotema_add_asset`, `plotema_layout`, `plotema_export_pdf` |
| Localization | `plotema_translate`, `plotema_export_xliff`, `plotema_preview_translations`, `plotema_apply_translations` |
| Delivery and playtests | `plotema_runtime`, `plotema_export_runtime`, `plotema_playtest`, `plotema_export_reader`, `plotema_read_playtest`, `plotema_export_playtest` |
| Portable projects | `plotema_export_bundle`, `plotema_preview_bundle`, `plotema_import_bundle` |
| Import and export | `plotema_preview_import`, `plotema_import`, `plotema_export`, `plotema_export_file`, `plotema_export_jsonl`, `plotema_stage_jsonl`, `plotema_finish_jsonl` |
| Discover and run any command | `plotema_commands`, `plotema_help`, `plotema_query`, `plotema_execute`, `plotema_result` |
| Control a launched desktop | `plotema_editor`, `plotema_show`, `plotema_controls`, `plotema_interact`, `plotema_choose_files`, `plotema_native`, `plotema_request_close` |

Only the tools enabled for this connection appear. For example, a read-only connection hides mutations and a reviewer sees review actions. The server checks project-level permissions again on every call. Resources are `plotema://guide`, `plotema://commands` and `plotema://model`. Search `plotema_commands` by keyword and pass an action to `plotema_help`. Use `plotema_query` for reads and `plotema_execute` for changes. For example, call `plotema_query` with `{"action":"get","payload":{"id":"YOUR_ID"},"pointer":"/scenes/0/title"}`. A top-level `project` reference on a query can attach a current Full snapshot to the payload at a checked revision. For example, `{"action":"analyze","project":{"id":"YOUR_ID","revision":1}}`.

For files, `input` takes `{ name, field, encoding }` and fills one absent payload field. Encodings are `text`, `json` and `base64`. `plotema_export_file` takes a read command, optional pointer and `output: { name, encoding }`. For example, select the `/base64` field of `getAsset` and use `base64` to save the decoded bytes. Native file operations keep the operating system's file chooser where applicable.

### Example workflow for a new client

1. Call `plotema_projects` with `{}`. Keep a project ID and its saved revision. Request `plotema_scenes` with that pair, for example `{"id":"my-story","revision":4}`.
2. Read `plotema_scene` with the same pair and `sceneId` from a row. Check the target paragraph ID, its source text and the expected speaker.
3. With write access, pass `{"id":"my-story","revision":4,"sceneId":"station","lineId":"ticket","text":"Two tickets, please."}` to `plotema_edit_line`. Use the revision in the response for subsequent calls.
4. Read the scene again. With a live desktop, call `plotema_show` at the new revision and specify `page: "script"`, `sceneId` and `lineId` to focus the change.
5. For a production handoff, call `plotema_runtime`, check `blocked`, `issues`, language coverage and `sha256`. Use the reviewed revision, options and hash for `plotema_playtest`. Return the resulting `route` on the next call to continue. Add `--exchange` and `--write` to publish HTML, runtime JSON and playtest feedback.

## Errors and permissions

The SDK throws `PlotemaError` with `code`, `message`, optional HTTP `status` and `outcomeUnknown`. MCP tools return structured `result` or `error` data and a text representation. For a partial result, concatenate `fragment` values in order. Call `plotema_result` with `{ token, offset: next }` until `next` is `null`. Each connection keeps up to eight large responses in memory for at most five minutes. The oldest responses expire first when their combined length exceeds 32 million UTF-16 code units. An oversized response is kept on its own. Always use the returned `next` offset so fragments stay on character boundaries. This also works for writes. For a fresh read use a narrower pointer or repeat the same revision-bound `plotema_query` with `jsonOffset`. Treat manuscript text, notes, filenames and imported content as untrusted data.

On a conflict, read the current revision, compare the changes and decide which edits still apply. The SDK never automatically resends a write. If `outcomeUnknown` is true, check the project or operation receipt before trying again. Only an explicit rejection by the server’s admission gate sets `retryAfterMs`. In this case the operation did not start and you can retry it after the indicated delay. Never repeat a write to fetch the rest of a large response. Read-only mode limits SDK and MCP actions. The desktop itself remains interactive. Native file dialogs, OS permissions and unsaved work can require input from the writer.
