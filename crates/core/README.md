# Plotema core

The Tauri application and the self-hosted server use the same Rust commands. Desktop workspaces use `Store::call(action, payload)`. Shared-password and workspace-wide account servers use `Store::workspace_call(account, action, payload)` with the authenticated account or `None` for a shared password. Servers with project permissions use `Store::managed_call(actor, accounts, action, payload)`. Each workspace owns one SQLite database. The native app and remote workspace keep independent histories. To transfer media with a project, use a `.plotema` bundle for a regular project or a JSONL export with **Include media files** for either storage format.

## SDK and Model Context Protocol

See [SDK usage and MCP configuration](../../sdk/README.md) for executable examples and the [command catalog](../../sdk/commands.json) for input patterns. The TypeScript client calls the ordinary store through `plotema-bridge` or connects to the hosted API. The helper opens an explicitly chosen local directory. Its default connection is read-only and performs no migrations. Managed libraries require authenticated server access.

The SDK owns both ends of a private child-process transport. The helper and the opt-in `--sdk-stdio` desktop window answer one newline-delimited JSON request at a time. Writes never run from unterminated frames. The 64 MiB request limit is separate from chunked JSONL transfers. Start `plotema-mcp` for MCP over stdio. The native helper itself speaks only the internal protocol.

## Paged scripts

A project summary with `"paged":true` opens via `scriptPage` and `scriptScene`. Use `saveParagraph` with the observed revision, scene position, scene ID and line ID. By default, a stale write returns a conflict. The full-project commands, including `get` and `openProject`, cannot materialize this format. A local scene replacement through `saveScenes` must supply one scene and preserve the dependencies required by incremental validation.

### Editable JSONL download

Editors can request `scriptTransfer` with `{"id":"harbor","revision":7,"offset":0}` for either storage format. The response includes `id`, `revision`, zero-based scene `offset`, total scene `count`, the next offset `next` and UTF-8 `text`. The first part starts with the same Plotema JSONL header as the desktop exporter. Each part includes up to 256 complete scenes. It ends after reaching 2 MiB of scene records or the final scene. The metadata header and the last record can take a part over 2 MiB.

Append each part verbatim, including its final newline. Request the returned `next` offset with the same ID and revision until `next` equals `count`. Publish the file only after the last part. Each call checks current project access and revision. Discard all parts on cancellation, lost access or conflict. With the default format, you need access to all referenced media in the destination workspace. Desktop and command-line imports require an unused project ID. A transfer starts an independent history.

For a portable copy, first request `{"id":"harbor","revision":7,"summary":true}`. The response contains `id`, `revision`, the catalog entry count `assets`, the distinct file count `files` and their combined raw size `bytes`. Include `"includeMedia":true` on **every** download request. In this mode, `offset`, `next` and `count` count file and scene records together, excluding the header. Each file part contains up to 256 whole files targeting 2 MiB. A larger file gets its own part. Scenes begin in a separate part when there are files. The combined result matches `Store::export_paged_with_media`.

### Hosted JSONL import

The [server upload endpoint](../../docs/hosting.md#large-script-transfer) passes a private file to `PagedImport::read`. It validates the complete script, including translations, and generates a new project ID. It releases the scene list before returning. The server retains the opaque import for that session. The source project ID never selects an existing project.

Call `Store::preview_paged_import(user, directory, &import)` with the authenticated account for named sessions and the current account directory for managed access. The result includes `id`, `title`, `scenes`, `lines` (paragraphs), `choices` and `assets`. A portable copy also reports `media` with `files` and `bytes`. Preview verifies the included files without storing them. On confirmation, `Store::apply_paged_import(user, directory, &mut import, active)` rechecks access, required media, the destination ID and the uploaded bytes inside the write transaction. The final callback supplies a live session guard held through commit or returns `None` to roll back. Success returns the same `id` that was previewed. Reviewers cannot use either operation.

### Returning to filtered results

On a filtered `scriptPage` request, pass `matchTarget: {sceneId}` for a scene search or `matchTarget: {sceneId, lineId}` for a paragraph or choice search. The latter requires `text: true` and either a nonblank query or a line filter. Do not combine this option with `locate` or `locateBlock`. The requested page and counts stay unchanged.

If the exact target matches all filters, the response includes `matchIndex`, its zero-based position across all matches, even outside the requested page. Otherwise the field is absent. A partial report can only locate a result within its checked portion. To retrieve a different page, keep the same filters and returned revision, set `offset` to `Math.floor(matchIndex / pageSize) * pageSize` and confirm the IDs before selecting the result.

### Paged translation queues

Pass `"text":true` and `"lineFilter":{"locale":"pt-BR","translation":"unfinished"}` to `scriptPage`. Omit `translation` to see all strings, or choose `missing`, `draft`, `review`, `final` or `unfinished` (everything except final). The query searches both versions. Empty sources and omitted scenes are skipped. With a locale, unfiltered results include choice labels after the paragraphs of each scene. Use `choicesOnly:true` to isolate them, or use the usual paragraph and recording filters to narrow the search to blocks. A choice row has `line.choice:true` and its own zero-based choice index. An absent `line.translation` means missing text. The server returns excerpts and keeps a search projection for one language per connection.

Editors can add `termId` to `lineFilter` alongside `locale` in `scriptPage`. Pin `revision` to the version that supplied the glossary entry. The response includes `termSource` and counts each matching source paragraph or choice once, following the glossary’s word boundaries and case setting. Without a query, the source excerpt highlights the first occurrence. A query further narrows results and highlights its own match on either side. An unknown ID or a term belonging to a different language returns `invalid`. Reviewers cannot use this filter. It is also unavailable in `scriptDialogue`.

Set `lineFilter.termIssueOnly` to `true` with `termId` to return only nonblank translations that lack all accepted forms of that specific term. Checks use the same case setting and word boundaries as `localizationCheck` on the stored text. Missing translations are excluded. The filter applies before counting or paging, and combines with the literal query and progress filter. Enabling it without a term ID returns `invalid`.

For a language-wide terminology check, editors can pass `text: true` and `lineFilter: {locale, glossaryIssues: true}` to `scriptPage` at a pinned revision. This filter is incompatible with `termId`, `termIssueOnly: true` and `scriptDialogue`. The response adds `glossaryCheck: {terms, checked, truncated}`. The counts cover all glossary entries for the language and all fully checked translations after the other filters and query, including correct translations. Omitted scenes, blank sources and missing or blank translations are skipped.

Each affected paragraph or choice counts once toward `matches`. Its `line.termIssue` contains `source` and `target` for the first missing term in glossary order and `count` for the total number of missing terms on that line. Notes and alternatives are excluded. Pages share the same ordering as other text searches. If the glossary scanner exhausts its candidate or target scan budget, `truncated` is true and all counts of translations and issues stop before the incomplete line. Narrow the selection and retry before treating any partial result as complete.

Editors can use `lineFilter: {locale, placeholderIssues: true}` instead to detect placeholder mismatches. This uses the same visibility, paging and revision rules and cannot be combined with a glossary filter. The response includes `placeholderCheck: {checked, truncated}`. The [placeholder scanner](src/localization/placeholders.rs) compares literal source and target text with a shared allowance of 250,000 tokens per search. If the allowance runs out, only fully checked translations contribute to the results.

Each affected paragraph or choice appears once. Its `line.placeholderIssue` contains the first discrepancy in `localizationCheck` order and `others`, the number of additional distinct discrepancies. For `code` equal to `missingPlaceholder` or `extraPlaceholder`, `token` is the literal expression and `count` is the difference in occurrences. When the counts match but unnumbered format codes are out of sequence, `code` is `placeholderOrder` and both `token` and `count` are absent.

For length and reading speed, editors can pass `text: true` and `lineFilter: {locale, translationLimits: {maxDialogue: 80, maxChoice: 40, maxReadingSpeed: 15}}` to `scriptPage`. Supply at least one of these integer limits. The character limits accept 1 to 65,536 and the speed limit accepts 1 to 100 characters per second. The filter cannot be combined with glossary or placeholder checks or used in `scriptDialogue`.

The response includes `limitCheck: {checked}`, counting translations covered by at least one rule after applying the other filters, even when they pass. The check skips omitted scenes, blank sources and absent or blank translations. As in `localizationCheck`, length counts extended grapheme clusters in the stored translation, including whitespace. Speed uses only a dialogue block’s explicit `timing.durationMs`. A value equal to the limit passes. Each violating row appears once with `line.limitIssues` containing records of the form `{code, actual, limit}`. A `length` issue precedes a `speed` issue when both apply. Speed is compared at full precision and reported rounded up to two decimal places. These warnings do not prevent approval.

For consistency, editors can pass `text: true` and `lineFilter: {locale, inconsistentFinals: true}` to `scriptPage`. Omit `translation` or set it to `final`. This check excludes other quality and glossary filters and is unavailable in `scriptDialogue`. It compares nonblank final translations across all non-omitted scenes before applying the query or other filters. The source must match exactly, including paragraph type, speaker, listener, direction, preceding dialogue cue and name extension. Choices must have the same label and destination.

`consistencyCheck.checked` counts the final translations in the filtered selection, including those without conflicts. Each result includes `line.inconsistentWith: {sceneId, lineId, position, excerpt}` for the first different translation in manuscript order, even outside that selection. Fetch its full wording with `scriptScene` using `editorOnly: true`, the same revision and the zero-based scene position. This optional flag rejects the request if the editor has since become a reviewer. Ordinary scene reads remain available to reviewers. Use `matchTarget` on the unfiltered consistency list to locate the other entry by its two IDs.

Submit `saveScriptTranslations` with `id`, `revision`, `position`, `sceneId`, `locale` and an array of `changes`. Each entry contains a unique `lineId`, the exact original `source` from `scriptScene`, nonempty `text` and a `status` of `draft`, `review` or `final`. Final wording must preserve placeholders and the order of unnumbered format arguments. The store applies the entire batch to one scene in one revision. It preserves the spelling of existing language tags, the other translations, recording metadata and branch logic. The optional `reconcile` flag follows the same rules as paragraph edits.

Editors can manage the [project glossary](#translation-checks-and-terminology) in Paged mode. Send the project `id`, current `revision` and `locale` to `scriptGlossary`. It returns `{revision,total,terms}`. The total counts entries across all languages. The list preserves project order and includes only exact language tags, ignoring ASCII case.

For `saveScriptTerm`, send the same fields, a fresh lowercase hyphenated UUID as `requestId` and exactly one of `term` (the complete entry) or `removeId` (an existing term ID). Term IDs are case-sensitive and unique across the glossary. A new ID appends an entry. Reuse its ID to replace it in place, including when renaming the source. Both the supplied entry and any existing entry must match the requested language.

The store validates the whole glossary and returns `{id,revision,updatedAt}` without rewriting scenes. Use that revision for the next `scriptTranslationCheck`. After a lost response, the same editor can retry the identical request while the saved revision is current. Reusing the request ID for a different edit on that project or retrying after another revision returns `conflict`.

Two read-only commands assist editors with individual Paged translations. Both require the current `id`, `revision`, zero-based `position`, `sceneId`, `lineId` and `locale`. The source and context come from the stored paragraph or choice. An outdated head or a different scene at that position invalidates the request.

- `scriptTranslationCheck` takes the draft `text` (up to 65,536 UTF-8 bytes) and returns `{revision,terms,issues,truncated}`. Terms are the matching glossary entries for the source, including accepted alternatives and usage notes. An empty target can still have matching terms. Nonblank targets use the terminology and placeholder checks of `localizationCheck`. Treat a truncated result as incomplete.
- `scriptTranslationMemory` takes a single `sourceRevision` between 1 and the current revision, inclusive. It returns `{revision,sourceRevision,matches}` with at most eight distinct nonblank final translations for the exact source text and language. Each match includes `sceneId`, `title`, `lineId`, `text` and `sameContext`. The current line is excluded when searching the current revision. An earlier revision can supply that line's former translation even after conversion from Full. Exact contexts precede other matches, with manuscript order within each group. Applying a suggestion to the scene is a separate, explicit edit.

For **Paged Delivery**, `previewScriptApproval` scans nonblank paragraphs and choice labels on the current revision. Filter by `query` (up to 4,096 UTF-8 bytes), `kind` (`dialogue`, `directions`, `choice`) and `status` (`missing`, `pending`, `draft`, `review`, `final`). Supply all three fields, using empty strings for unrestricted filters. Pending matches nonblank drafts and entries in review. Up to 40 rows from zero-based `offset` include excerpts of up to 4,096 characters each followed by an ellipsis when cut. Searching and placeholder checks use complete strings. The result counts all eligible matches and separately reports missing, mismatched, omitted and final entries.

Omit `selected` for all eligible results, or supply a nonempty array of unique paragraph and choice IDs from eligible results across pages. Take `expected` from the exact preview’s `changed` count. `applyScriptApproval` checks the same filter against stored text, the count, project access, scene reservations and a 32 MiB limit on changed scenes. Any failure cancels the entire write. Retry an ambiguous response with the same request ID and payload. The operation retains locale spelling, other translations, IDs, choices and recordings. See [translation tests](tests/translations.rs).

### Confirming a scene save after a connection failure

The browser can attach `"attempt":{"editor":"c6d545ed-03be-489e-9c96-a9c318ada0bf","number":1}` to `saveScriptScene` or `saveScriptTiming`. A timing attempt covers cue changes, storyboard edits and any accompanying image registrations in one transaction. The attempt works with `receiptOnly: true` as well. Generate a fresh UUID per editor instance. Use one outstanding save at a time and increase the positive number for each new save. The optional field leaves existing clients compatible. A successful write records its outcome in the same transaction. Only the latest attempt for each project, authenticated principal and editor UUID is retained, without duplicating scene text.

When the outcome is unknown, call `checkScriptSceneSave` with the original `id`, `sceneId`, `revision`, zero-based `position` and `attempt`. This command requires current editing access. **The check can cancel a pending write.** Run it only after losing the reply.

- `{"saved":true,"receipt":...}` identifies the exact committed revision, including a relocated scene if applicable. Other writers may already have advanced the project.
- `{"saved":false}` closes the number. A delayed copy of the original write can no longer commit. Submit the current draft with a new number.
- Repeating a check is safe until a newer attempt supersedes it. A stale number or a mismatched location returns a conflict. A failed check leaves the outcome unknown. Keep the draft and check again.

### Following scene changes

Editors can call `scriptSceneChanges` with `id`, `sceneId`, zero-based `position` and the saved `revision` from `scriptScene`. An unchanged head returns only `revision`. A newer head includes the current position of that scene, `updatedAt`, the latest revision's `author` and `review`. When `scene` and `speakers` are absent, reuse the existing scene at the new position. When present, compare them with the original scene and local edits. Always require confirmation for `review: true`, including a restore or an incompatible project context. A false value still requires a local conflict check. The server reads membership and content together. The call never saves or announces a selection.

On paged projects, `saveParagraph`, `saveScriptScene` and `saveScriptChoice` accept an optional `"reconcile":true`. Under the write lock the store checks for an uninterrupted sequence of saves. It reads the full scene digest from the original position and locates that digest in the current manifest, then verifies the scene ID. The project metadata must match apart from the ordered outline, an explicit entry point that preserves the original implicit start and variables appended by other choices. All original variable definitions must remain unchanged and in order. If these checks pass it applies the edit to the current head, including the usual checks on cross-scene IDs and approvals. An advanced base is reported as `reconciledFrom` with the original revision number and `position` with the new zero-based scene position, even if the requested edit was a no-op. Refresh the directory and searches at the returned revision. A change within the same scene requires comparison before retrying.

To insert a screenplay excerpt into a saved project use `pastePreview` and `pasteApply` for the Full editor or `scriptInsertPreview` and `applyScriptInsert` for a paged script. Supply the original UTF-8 text (up to 1 MiB) and the destination at its exact revision. For example, preview an action after a known paragraph.

```json
{"id":"story","revision":2,"sceneId":"pier","blockId":"arrival","position":"after","format":"plain","text":"The water rises."}
```

For `blocks`, use position `before` or `after` with a block ID, or `append` for the end of the scene. The `scenes` mode places new siblings after the destination. Check `issues`, `affectedIds` and `canApply` after each correction. Resubmit the source, explicit mode, corrections and confirmed cast assignments on apply. The store reparses the text and validates the resulting revision. A stale base requires a new review. The paged preview reuses the verified revision and reads the destination scene, consulting directory entries for incoming production numbers. The final save validates the full source and reuses untouched scene records.

The Full editor receives the saved project. A paged apply returns `id`, `revision`, `updatedAt`, `sceneId` and the first inserted `blockId` (null for a scene without paragraphs). Send a fresh UUID as `requestId` with a paged apply. If the response is lost, retry the same request as the same actor with the same UUID to recover the destination while that revision remains current.

Use `placeScriptScene` with the exact current revision to change paged script order. Set `before` relative to an existing scene's `anchorId`. The command returns the project ID, scene ID, zero-based position, revision and update time. Editors can insert a draft with a generated scene ID and a blank action paragraph, or move a scene with its existing identity. Both operations preserve the story entry point and every choice. A stale revision requires a fresh preview.

```json
{"id":"story","revision":2,"anchorId":"pier","before":false,"change":{"insert":{"title":"Low tide","heading":"EXT. BAY - DAWN","productionNumber":"1A"}}}
```

```json
{"id":"story","revision":3,"anchorId":"pier","before":true,"change":{"move":"deck"}}
```

To divide a paged scene, call `scriptSplitPreview` with `id`, `revision`, `sceneId` and `after`, the ID of the last paragraph to keep in the first part. Both parts must contain text blocks. The cut must keep a direction with its dialogue and preserve dual dialogue pairs. The response includes the original and resulting clocks (`before`, `first`, `second`), production `impact`, panel assignments by shot (`shots`) and names of visiting story tests (`tests`). It also gives the zero-based scene `position`, production `numbers` in script order with `null` for gaps, destination titles and speaker names keyed by ID (`targets`, `speakers`), and selectable unanchored `beats` with their ID, title and storyline title.

Send the reviewed settings to `applyScriptSplit`. Use an empty `number` for an unnumbered scene. If the original is omitted, both parts stay omitted and the new part requires a unique production number. Select only unanchored beat IDs and shots marked `free` in the preview. The store recomputes all linked placements and checks editing access, the source reservation and the exact revision.

```json
{"id":"story","revision":4,"sceneId":"pier","after":"signal","title":"Low tide","number":"1B","copyCast":true,"copyAssets":true,"beats":[],"freeShots":[],"requestId":"b2196dbd-728b-4c45-a464-b75436b13af7"}
```

One revision inserts the second part immediately after the first and links them with a new continuation. Moved paragraphs, outgoing choices and panels retain their IDs. A shot spanning the cut gets a new ID on the second side and keeps its setup minutes on the first. Saved tests keep their original expectations. The receipt contains `id`, `revision`, `updatedAt`, the new `sceneId` and its first `blockId`. Retry the identical request with the same UUID after a lost response. A later revision prevents receipt replay. Use `restoreScriptRevision` to undo or redo both parts together.

Editors can save, list, run, rename, recapture, delete, export and import story tests on paged scripts with the same `storyTest` commands as regular projects. A paged run adds `script` with the full scene and choice counts, titles of the recorded start and end scenes, and labels for the first differences. A paged import preview includes the same labels for the incoming tests, including names of referenced characters, arcs and turning points. On confirmation, the store checks the preview stamp, the current revision and available space in one transaction. It keeps the original expectations even for a failed imported path. Coverage describes the selected tests only. Playback and tests share the current revision's verified choice index. Recorded routes are limited to 10,000 decisions per test. For a saved route, request `history: true` in `scriptPlay` to receive a deduplicated map of visited titles and short prompts for the trace. Use `scriptContinuityCheck` to preview a payoff, character knowledge or world continuity against the current revision.

Editors can preview a paged script with `scriptPlay`. Send the project `id`, observed `revision` and a `route` such as `{"start":"","initial":[],"initialValues":{},"path":[]}`. An empty start selects the project entry scene. Otherwise use a scene ID. The server replays every decision against that revision and returns the current scene, position, speaker names, labels of earlier choices used in its rules and the same `frame` as `play`. The scene is a reading copy with the source manuscript and rules. Translations, notes, production details and attachments stay in storage. Always use `scriptScene` to load an editable scene. Set `setup` to true for the variable definitions. Append one available choice ID to advance, or submit a shorter prefix to rewind. Initial flags and values apply only to this run. The server rejects unavailable decisions and stale revisions. For large scripts, set `background` to true and retry on `{"pending":true}` as for choice editing.

When creating a proposal with `alternateSave` or adopting proposals with `alternateApply`, the paged writer sends a `scope` object with the saved `sceneId` and zero-based `position`. The current revision must match. Every selected paragraph or choice must belong to that scene. One transaction retains the displaced wording privately and commits the selected proposals together. A scoped adoption returns `id`, `revision`, `updatedAt`, `position`, `scene` and `speakers`. Editing an existing proposal still uses its own ID and version without a scene scope.

For the project library, read `alternateIndex` and send `alternateTargets` the project `id`, current `revision`, library `version` and up to 256 distinct `lineIds` per request. It returns current locations and excerpts for visible proposals on existing paragraphs and choices. Search with `query` to receive matching IDs from the complete source text or use `full: true` to retrieve unabridged text and emphasis for comparison reports. These options are mutually exclusive. A deleted source retains its proposals in the index.

To adopt wording across paged scenes, send `alternateApply` the project `id`, `revision`, `paged: true` and up to 256 `picks` containing each proposal's `altId` and `version`. Omit `scope`. The server locates the selected lines, validates every affected scene and returns a single revision receipt. Send a unique UUID as `requestId` to retry the same batch after a lost response. The receipt belongs to the original principal and the exact submitted payload. A later script revision prevents replay. A stale selection, missing or omitted target, or reservation conflict cancels the transaction. The original scenes in one batch can total up to 32 MiB of encoded data.

The scene writer passes a zero-based `targetOffset` to `scriptChoiceContext` with the scene location. It returns up to 16 `targets` in choice order with scene `id`, `title` and zero-based `position`. This range query uses verified directory pages and excludes variables and rules. It returns directly without preparing the project for a write. It is mutually exclusive with `choiceId`.

Editors use `scriptChoiceContext` with a `scriptScene` location to load project variables. Include `choiceId` for the destination, earlier choices in the rule and a usage summary. The summary includes the first beat and objective stage that reference the choice, plus the total dependent choice count and up to eight examples. For an existing choice, send `"background":true` to let others read the workspace during initial verification. On `{"pending":true}`, retry the same request after a short delay. Each call rechecks permissions and the revision. Omit `background` for synchronous completion.

To add a scene between existing choices and their destination in a paged project, call `scriptRoutePreview` with `id`, `revision`, `choiceId` and `targetId`. The response contains a review `stamp`, crossing tests, approved locales by choice ID and a `project` projection for display only. It retains scene order, names, production numbers, the original one-based `menuPosition` of eligible choices, unplaced beats and speaker names. Never save the projection.

Pass the same request with `insert` to `scriptRouteImpact`. Include the primary choice and any other arrivals that should go through the new scene. For example, use the actual stamp from the first call in the following request.

```json
{"id":"story","revision":2,"choiceId":"cross","targetId":"bank","insert":{"stamp":"REVIEW_STAMP","choices":["cross"],"beforeTarget":false,"title":"Wheelhouse","heading":"","text":"The engine stalls."}}
```

Optional `productionNumber`, `beatId` and `speaker` belong inside `insert`. The impact report includes both sets of scene labels and the original and proposed journeys of every recorded test. Use `scriptPlay` to replay an original visit. Use `scriptRoutePlay` with the same playback fields and the entire impact request under `insertion` to play the proposed route. The temporary scene and continuation remain addressable during rehearsal. The response includes only the current scene's reading copy. Test paths support up to 10,000 choices.

Send the reviewed impact request to `applyScriptRoute` with a fresh top-level UUID in `requestId`. Retry a lost response with the identical request. The receipt includes the persisted `sceneId`, project ID, revision and timestamp. Use this scene ID after saving. Changes to tests crossing the junction require a fresh preview even when the manuscript revision stays the same. For a shared destination, `scriptChoiceContext` returns `sharedReply: true` on an outside entrance. Send `variant: true` with the preview, impact and apply requests to copy that destination. The preview includes its paragraphs, exits, the names of references that remain on the original, and `variant` with the count of eligible `shots` and `tags` and the entrance IDs in `retain`. If this list is nonempty, leave at least one of its choices on the original.

Use an empty `insert.text` and include `insert.copy` with booleans `shots` and `breakdown` plus an optional `edits` list of original paragraph IDs and replacement text, for example `[{"id":"reply","text":"Hurry."}]`. The saved variant receives fresh scene, paragraph and exit IDs. Copied translations return to draft. Each draft playback request uses stable temporary menu IDs, including once-only choices and loops.

To separate two arrivals after silent transitions, include `fork` with `path` and `keep` arrays of choice IDs in preview, impact and apply. Use the last distinct entrance on `path` as `choiceId` and the final reply as `targetId`. Set `variant: true`, select only that entrance in `insert.choices` and supply one title per shared transition in `insert.copy.transitions`. The two paths must share between 1 and 64 final choices. Impact returns the remapped `path` for rehearsal. Both the original and a retried receipt identify the final new reply.

Use `saveScriptChoice` with the same location and a single `change`. For `add` or `update`, send the final zero-based `index` and all editable fields. Include `once`, `logic` and `prior` in `fields` to retain those rules. An update also requires the existing choice ID. The store assigns new IDs and preserves existing translations, returning approved translations to review when the wording or destination changes. For `remove`, send only `kind` and the choice ID in `change`. Remove references from prior-choice rules, beats and objective stages first. The response includes `choiceId`, the saved scene, speaker names and its current position.

For `add` and `update`, `newVariables` is an optional array beside `change`. Supply a fresh ID for each declaration and use that ID in a condition or effect of this choice. The host validates the combined variable list, rules and size limits in the same transaction as the choice. It rejects unused declarations, name or ID collisions, and declarations on removal. A name taken by a concurrent writer requires reviewing the latest revision. Existing declarations cannot be changed through this command.

```json
{"id":"story","revision":4,"sceneId":"pier","position":1,"change":{"kind":"add","index":0,"fields":{"label":"Board the ferry","target":"deck","condition":"ticket","effect":"aboard","once":true}}}
```

Create a paged project with `createPagedScript` and a `project` containing a new ID, revision zero and update time zero. This request takes a regular validated project, such as the result of `templateBuild`. Use the streaming importer for larger inputs.

Use `scriptCopyInfo` with the current `id` and `revision` to check the size and counts before copying a project in either format. With `background` enabled, retry while `pending` is true. The estimated byte counts include an empty title. Add the UTF-8 byte length of the JSON-escaped title without the surrounding quotes. Submit `copyScript` with the same ID and revision, a new `title` and a boolean `paged` selecting the destination format. The store verifies the revision, limits, media access and source data again. The result is a project summary with a new ID and revision 1. A managed copy belongs to the caller. The source project retains its discussion threads, assignments, access settings and history. Paged `archive` and `unarchive` also return summaries. Both require the current revision and owner access in managed workspaces.

Editors can use `scriptCharacters` with `id`, `revision` and an optional `view` object. Omit `view` for the original full roster and file metadata response. For interactive use choose a smaller response.

- `{"kind":"page","offset":0,"query":"west keeper","filter":"all"}` returns at most 40 names and short role summaries. Use offsets in multiples of 40 and queries up to 160 characters. All terms must match across names, aliases, roles, occupations, actors and IDs. Searches ignore case and combining marks. Filters include `all`, `noActor`, `noPortrait` and `scene`. The last requires `"scene":{"sceneId":"pier","position":0}` and includes listeners and listed cast.
- `{"kind":"profile","characterId":"keeper"}` returns one full character, its linked file summaries and the directory offset. Without a character ID it selects the first record. Use `{"kind":"create"}` to start without selecting a record. Use `{"kind":"name","name":"River","characterId":"keeper"}` to check for another character with that name.
- `{"kind":"files","query":"portrait","exclude":["cover"],"offset":0}` searches file names, descriptions, IDs, formats and hashes. File summaries omit description text. Use `{"kind":"file","hash":"..."}` to reuse an existing project file after uploading identical content.

For a compact response from `scriptRelationships` include `"picker":{}`. It returns the selected peer with portrait information and up to 40 choices in `options`. Use `"picker":{"only":true,"query":"river","offset":0}` to search additional pages without requesting the relationship history again.

`scriptAppearances` also takes `characterId` and an optional zero-based `offset`. It returns totals for scenes, dialogue lines and listener cues, with up to 40 scenes in script order. Each row identifies explicit cast membership and the first relevant paragraph when available. Pass `"background":true` and retry while `pending` during initial verification.

Use `scriptStorylines` with `id`, `revision` and the current `sceneId`. Optionally choose a `storylineId`, or default to the first storyline connected to this scene. The response lists all storylines with counts and returns up to 40 beats with their scene summaries. Set `view` to `beats` (default), `script`, `current` or `unplaced`. Filter beats by title, description or ID with `query`, and page by zero-based `offset` or `locate` a beat by ID. The `scenes` view pages through distinct scenes linked directly or through beats. The same background preparation option applies.

Use `saveScriptStoryline` with `id`, `revision`, `storylineId` and one `change`. For a new storyline omit the ID and send `{"kind":"storyline","title":"Escape","summary":"","status":"draft","color":"#84cebe"}`. Use the same fields with the ID to update. Send `{"kind":"beat","title":"The signal","description":"","status":"draft"}` with an optional zero-based `index`, `sceneId` and `anchor` (for example `{"kind":"choice","id":"board"}`). Include a `beatId` to replace the editable fields and keep existing payoff rules. Use `outline` to append an array of `cards` with a title and description each. Use `removeBeat` with a beat ID or `removeStoryline` for an empty, unused storyline. Setups used by a payoff cannot be deleted. Writes require the current revision. The receipt includes the resulting revision, update time, storyline ID and, for additions and updates, the first affected beat ID.

To pick setups, send `scriptStorylines` with `view: "setups"`, the target `beatId` and the usual `id`, `revision` and `sceneId`. This view starts with the target's storyline and excludes the target itself. Optionally filter by the source `storylineId`, `query` (beat title, ID, description or storyline title) or `selected` (up to 16 beat IDs). The response contains `revision`, `offset`, `pageSize`, `matches`, the project-wide `payoffCount`, scene summaries in `scenes` and up to 40 candidates in `rows`. Each candidate carries its ID, title, zero-based index within its storyline, storyline ID, scene ID, anchor and a `cycle` flag. The flag includes indirect dependencies across all storylines and pages.

To set or replace the rule on an existing beat, use `saveScriptStoryline` with the target's `storylineId` and a change such as `{"kind":"payoff","beatId":"reveal","payoff":{"setups":["key","hint"],"origins":{"hint":"trail"},"mode":"any","required":true}}`. Use `all` or `any` with 1 to 16 distinct other beats. Include an origin storyline ID for each external setup only. Cycles and more than 1,000 rules per project are rejected. Send `{"kind":"removePayoff","beatId":"reveal"}` to clear the rule. Both actions preserve the beat and its anchor, return the affected `beatId` and support retry with the same `requestId`.

To evaluate a proposed rule without saving, send `scriptContinuityCheck` with `id`, `revision`, `kind: "continuity"` and a `query` containing the target `storylineId`, `beatId`, `payoff` and a reading `mode` of `paths` or `outline`. The response follows the single-beat `continuity` report, with `titles` keyed by beat ID for the payoff and setups and `sceneTitles` keyed by scene ID for skipped endings. Check `complete` before drawing conclusions from missing evidence.

For a paged character table, call `scriptCastTable` with `id`, `revision` and zero-based `offset` starting at zero. Append `rows` in order, advancing by the number returned until `total` is reached. The first page also includes portrait descriptors and storyline labels. Pages contain up to 512 characters, targeting 1 MiB of profile data except for a single larger profile. A revision change invalidates the read.

Use `scriptCastCounts` with `id`, `revision` and a storyline ID in `story` (empty for all). Totals by character ID exclude omitted scenes and count silent cast and listeners once per scene. Dialogue lines include pending, recorded and pickup totals. To match incoming speaker cues, set `matching: true` on each `scriptCastTable` page. Rows include character IDs, names, colors, aliases and portrait IDs with an empty description. The first page includes portrait descriptors. This view excludes storyline labels and cannot be combined with the breakdown view. For a compact cast breakdown, request `scriptCastTable` with `breakdown: true` on each page. Rows contain only `id`, `name` and `actor`. The response omits asset and storyline lists. Join to counts by character ID.

The full editor can include unsaved dialogue in its totals. Call `castWords` with the project `id` and `groups`, an array containing one list of spoken strings per character in the requested scope. The result is an array of Unicode word counts in the same order. No profile data is required. Both paths use the same segmentation.

Use `scriptActorBrief` with `id`, `revision`, `characterId`, `finalOnly`, zero-based `offset` and `limit` up to 512. The response echoes the revision, character, approval filter and offset. It includes `spoken` (nonblank active lines), `total` (eligible lines) and `rows` with zero-based `scene` and `block` coordinates and source `text`. Final status comes from the line when present and otherwise from its scene. Omitted scenes are always skipped. Use the returned row count to advance, as pages target 1 MiB of text except for a single larger line. Set both offset and limit to zero for a metadata-only check. The caller adds explicitly selected profile fields and must discard incomplete results if access or revision changes.

Both storage modes support `castSheetExport` and `castSheetPreview`. Workbook comparison follows the export revision even after changing storage mode. For paged scripts, send `applyScriptCast` with the exact `id`, `revision`, a unique UUID `requestId` and either the reviewed `source`, `picks` and `overrides`, or direct edits in `cells` such as `[{"id":"keeper","column":"actor","value":"Alex"}]`. Use `field:` before a custom field name. Only editable profile text is accepted. Repeat the identical request to recover a missing receipt containing `id`, `revision` and `updatedAt`. All character table operations require editor access.

For paged cast relationships, call `scriptRelationships` with `id`, `revision`, `characterId` and an optional `peerId`. The background option works as for appearances. Without a peer the store favors an existing relationship, then the largest number of shared scenes. The response includes counts for connected characters, both directions of the selected pair and summaries of scenes linked to their turning points. To page through mutual appearances, include the same `peerId` in `scriptAppearances`. Speaking and listening totals refer to the focus character in those scenes.

Use `saveScriptRelationship` with the exact revision, both character IDs and a `change` object. To add a relationship, send `{"kind":"relationship","reverse":false,"label":"Protects","description":"","tone":"warm"}`. Set `reverse` to start from the peer. Include `relationshipId` when editing an existing link. For a turning point, send `kind` set to `turn`, the relationship ID, label, description, optional tone and optional `sceneId`. Include `turnId` when updating a point. Omitting the scene leaves it unplaced. Use `removeTurn` with both record IDs or `removeRelationship` with the relationship ID. The store assigns new record IDs and returns the affected IDs, revision and update time. Both commands require editor access.

For character development, call `scriptCharacterArcs` with `id`, `revision` and `characterId`. The result contains the selected character's arcs, summaries of their linked scenes in script order, storyline labels and project-wide arc and point counts. The same background preparation option applies. Omitted scenes remain addressable.

Pass the same identifiers and one `change` to `saveScriptArc`. Use `{"kind":"arc","title":"Trust","description":"","low":"Fear","high":"Confidence","initial":0}` with an optional `storylineId`. To add a point, use `{"kind":"point","arcId":"…","title":"Confession","sceneId":"inn","motivation":"","action":"","outcome":"","value":3,"expected":0}`. Both `sceneId` and `expected` are optional. To replace the editable fields of an existing record, supply its `arcId` or `pointId` respectively. Use `removePoint` with both IDs or `removeArc` with the arc ID to delete. The receipt includes the affected IDs and the resulting revision and update time. Saved story tests retain their original expectations.

Use `saveScriptCharacter` at the exact revision to replace one complete profile. For example, `{"id":"harbour","revision":8,"characterId":"keeper","fields":{"name":"Ellis","color":"#317a62","description":"Night watch","profile":{"aliases":"El"}}}`. Omit `characterId` to create a character with a new ID. The response includes the saved character, revision and update time. Upload new files first and include only their metadata in `assets` alongside the matching profile references. The portrait must reference an image. The store checks media access and the 32 MiB project metadata limit. Renames update the relevant line history while preserving the original scene records. Assigning a new speaker requires a separate scene save at the returned revision.

The paged scene editor uses two more `scriptCharacters` views, each pinned to the project revision.

- `{"kind":"cues","scene":{"sceneId":"pier","position":3},"include":["keeper"]}` returns IDs, names and colors in project order for the listed cast, speakers, listeners and first two fallback characters. Omit `include` unless a local draft or undo history references additional IDs. Unknown IDs are skipped.
- `{"kind":"speakers","query":"el","priority":["keeper","captain"],"offset":0}` searches names, aliases and IDs across the whole cast. Exact matches come first, followed by name and alias prefixes, then substrings. The optional priority list breaks ties before project order. The response contains `revision`, `offset`, total `matches` and up to 40 `rows` with ID, name, color, aliases and a `duplicate` flag for names shared across the cast. Use multiples of 40 for `offset`. An empty query lists every character in the same order.

`scriptCast` still takes the same revision and location as `scriptScene` and returns the full array of character IDs, names, aliases and colors. `saveScriptScene` accepts that location, `title`, `heading`, `synopsis`, `notes`, ordered `blocks` and explicit `removed` paragraph IDs. Send `id`, `kind`, `speaker` and `text` per block, plus `insert: true` for new IDs. A new paragraph can include `emphasis` and `cueExtension` for a continuation. Omit those fields for existing and restored paragraphs. The server validates UTF-16 ranges, delivery cues and cast membership. Every original ID must appear exactly once in the order or the removal list. The transaction retains production data on surviving IDs, rechecks dependent approvals and returns the saved scene and speaker names. A conflict leaves the active revision untouched.

When an existing paragraph with emphasis changes in multiple places, an editor may include `textEdits` on that block. Each triple `[start, end, length]` replaces the half-open range in the original text with the given length of the new text. All three values count UTF-16 code units. For example, wrapping `A red light` in quotation marks sends `[[0,0,1],[11,11,1]]` so any emphasis on `red` stays in place. The server verifies the order, boundaries and unchanged text between edits before remapping its stored styles. Empty, overlapping or inconsistent edits reject the whole save. The block-level field requires an existing formatted paragraph. Omitting the edit list retains the single replacement inferred from the common prefix and suffix.

When undoing a saved deletion, use the same paragraph ID, `insert: true` and `"restore":{"revision":3,"position":7}`. These coordinates identify the original scene before the deletion. For separate changes to that paragraph, place the offsets inside `restore`, for example `"restore":{"revision":3,"position":7,"textEdits":[[0,0,1],[11,11,1]]}` when wrapping `A red light`. The store validates these offsets against the historical paragraph and remaps its stored emphasis. A block-level edit list, explicit styles or a delivery cue on a restored paragraph reject the save. The write still checks current access, reservations, references and production approvals.

When typing at the join left by an earlier edit, the new text can inherit fewer styles than the original range. For a nonempty replacement, the optional fourth item `"left"`, `"right"` or `"both"` includes the corresponding adjacent characters of the original text in the style intersection only. The characters stay outside the replacement. For example, if all of `red` is bold, `re` is italic and `ed` is underlined, `[1,2,1,"both"]` replaces the middle letter using bold alone. The server rejects a missing neighbor or a hint that removes no style. Stored paragraphs contain the resulting emphasis and omit the edit instructions.

The same write accepts optional `choiceLabels` in either scene. Supply only changed entries as `{"id":"branch-1","label":"Stay"}`. An empty label is valid. Each ID must occur once in the request and belong to that scene. Omit unchanged choices. The store preserves their order, routing, rules and translation records, and reopens approved translations of changed text for review. Use `saveScriptChoice` for structural or routing edits.

Before confirming a cut, call `scriptCutImpact` with `id`, `revision` and the unique `blockIds` from both panes. The result gives counts in `beats`, `knowledge` and `tracks`, plus up to eight affected beat titles in `titles`. A confirmed `saveScriptScene` may set `updateLinks: true` in each affected scene. The transaction unplaces only the beats and events linked to the explicitly removed paragraphs. Without this option, removing a linked paragraph fails. When undoing a saved removal, pass the same option and the original `restore` coordinates. Only unchanged records that remain unplaced are reconnected. An event or beat moved or edited by another author keeps its new state.

When a writer begins editing, clients may send `prepareScriptEdit` with the project `id` and observed `revision`. This optional hint returns `null` without changing the project. A successful response does not guarantee a completed check. Submit the save normally even if preparation is still running or failed.

Named editors can call `sceneReservation` with `id`, `sceneId` and optional `history` to read a reservation. The result includes the current project revision, server time in milliseconds, the active reservation or null and optionally the 20 most recent periods. Call `updateSceneReservation` with the same fields and an `edit`. Use `{"kind":"reserve","revision":7}` to claim a current, non-omitted scene for 30 minutes. Use `{"kind":"extend","token":9}` to restart the timer or `{"kind":"release","token":9}` to release it. Each renewal issues a fresh token. The token identifies the observed period. The caller's authenticated account determines authority. A project owner or workspace administrator can release a colleague's reservation.

A script write that changes or removes another writer's reserved scene returns HTTP 409 with `sceneReserved`. A stale reservation action returns `reservationChanged`. Both preserve the prior state of the entire operation. Regular revision checks still apply to the holder. Content protection compares the scene record, including its paragraphs, choices, translations and scene metadata. Moving a scene, updating a separate assignment, adding a comment or changing a shared character profile does not alter that record.

For a paged writing schedule, call `sceneAssignments` with `id`, `revision` and a `view` containing the caller's local `today` date (YYYY-MM-DD). Optional fields include a `query` of up to 160 characters, a `filter` (all, open, mine, late, today, urgent or unassigned) and a zero-based `offset` in multiples of 40. Pass `locate` with a matching scene ID to find its page. To refresh a selection, use `ids` with up to 40 distinct active scene IDs and no other filters. The response contains `matches`, `offset`, `pageSize` and `rows` in script order, including zero-based scene indices, word and line counts, briefs and assignment versions. Only the all filter includes final scenes.

For a scope picker, pass `view.today` and `view.board.scopes` set to true. This returns only `revision` and a list of `scopes` with `id`, `kind`, `name`, `depth` and active scene `count`. Use a returned ID as `board.scope` for schedule pages, calendar totals, writer workload and filtered collections. Omit the field for the entire project or an explicit selection. Chapter and group IDs distinguish repeated names. Storylines include directly linked scenes and beat scenes once each. Read a fresh catalog after a revision change. An unknown ID fails the request.

To use the schedule board, add a `board` object to the view. Choose `order` from `script`, `deadline`, `writer` and `words`. An optional `writer` restricts the result to that person's unfinished work. Writer ordering compares trimmed, NFC-normalized lowercase names by Unicode scalar value, keeping manuscript order for ties. An optional `calendar` has a date `focus` and a `mode` of `month`, `day` or `undated`. The response adds `board.days` with count and overdue totals for every dated match, `board.undated` and the number of open rows in the selected period. Day counts honor the writer, filter and search before the period is applied. Set `workload` to true for open scene and word totals by writer over the query and filter, across all pages and dates. Reading the calendar alone does not require measuring off-screen scenes.

For a spreadsheet or deadline preview over the entire filtered result, use `board.collect` with `csv` or `plan`. Start at offset zero without a locator or workload request. Advance by the returned page size while rows remain. Reuse the original `board` request fields and add the previous response's `snapshot` to that object on each subsequent call. Keep the same script revision. A different sequence of IDs or assignment versions invalidates the combined result. Discard incomplete output and refresh on conflict. These batches omit briefs and editor identities. Only the CSV batch includes word and line counts.

For bulk editing, `board.collect` set to `selection` uses that protocol and includes the assignment brief and author on each row. Check the first snapshot against the visible schedule before adding all matches to the selection. To reload checked scenes, send the same `view.ids` on each request in script order without filters. Keep this data private to the editor.

For a writing set, use the same chunk protocol with `board.collect` set to `write`. A row supplies only `id`, `index`, `title` and assignment `version`. Compare the first snapshot with `board.snapshot` from the visible schedule when opening all matches. For an explicit selection send the complete list of active `view.ids` on each request without filters, calendar, writer or a custom sort. Compare every selected version with the reviewed rows. This collection accepts up to 20,000 distinct IDs. Sort the verified result by manuscript index before opening the first scene. A script save can advance the project revision independently of assignment versions.

Both script formats support `planDeadlines`. Send `edit.scenes` with the selected IDs and versions and `edit.plan` with the initial date `start`, a weekday bitmask `days` (Monday is 1, Sunday is 64) and a daily scene `limit` of 1 to 100. Only unfinished, active scenes are eligible. The plan follows script order, including for a selection made in reverse order. Unassigned scenes share one queue. Other open scenes occupy a writer's capacity even outside the current view. Confirm the preview through `assignScenes` with the same edit and the exact returned `deadlines` map inside `plan`. The server recomputes dates at commit time. A changed schedule that moves a reviewed date requires a fresh preview.

Use `assignScenes` with the same revision and an `edit` containing `scenes` (ID and assignment version pairs) and the fields to change from `writer`, `deadline`, `urgent` and `brief`. A stale version rejects the entire edit. The paged receipt contains only the affected entries. An @username label confers no privileges. The assignment belongs to the workspace and editing it leaves the script revision unchanged. `sceneBrief` and `assignmentHistory` use the same requests for both script formats. For a paged item in `writingInbox`, `openAssignment` returns a `paged` summary with the current access and `initialScene` for navigation after rechecking the revision and assignment version.

For editorial sign-off in a paged project, call `sceneReviewQueue` with `id`, `revision` and `after: 0`. Each page returns up to 512 active scene summaries with one-based manuscript positions and optional decision heads. Use the returned `next` as `after` and echo `decisions` until `next` is null. A new decision can leave the script revision unchanged. Discard incomplete pages on conflict. For a full project, omit both cursor fields for the existing decision map.

Use `scriptRevisionScene` with `id`, current `revision`, `sceneId`, `sourceRevision` and `review: true` to compare a single scene across either format. The response includes the speakers, destination titles and previous choice labels of that revision. Read notes with `sceneReviewHistory` using the current revision, scene ID and decision version. Use the returned `before` cursor for earlier notes.

Use `applyScriptReview` for paged decisions with `id`, `revision`, `sceneId`, the latest decision `version` (zero initially), `action` (`submit`, `approve` or `return`) and `note`. Send an optional reviewer label on submission. A return requires a nonblank note. Supply a fresh lowercase UUID as `requestId` and reuse that exact request on a lost response. Decisions require editing access and respect reservations. A status change and its decision commit together. The receipt contains `id`, `revision` and `updatedAt`. The full editor continues to use `sceneReviewApply`. The shared `reviewInbox` checks current membership. On `openSceneReview`, supply both the review version and `assignmentVersion`. A paged result contains a `paged` summary with access and the target `initialScene`.

For comments on a paged script, add the zero-based scene `position` to the anchor sent to `reviewCreate` or a reattachment. Use the observed revision, scene ID, target kind and ID. Quotes use UTF-16 offsets within a paragraph. The store derives the original text, speaker and scene title from the scene. A save elsewhere can intervene under the same identity and metadata checks as a reconciled scene edit. Thread anchors retain their original coordinates. The overview reports positions at the current revision. Refresh without `since` after a revision change because moves do not change the discussion version. A change within the scene requires refreshing the anchor. Paged comments support discussions, assignments and replacement suggestions on paragraphs, quotes and choices. Send the proposed wording as `suggestion`. Use `reviewList` with `sceneId` to read one scene's threads, and reset `since` when switching scenes. Reviewer accounts can read the active paged script and create or reply to threads, with no changes to writing or resolution permissions.

For paged scripts with at least 128 scenes, the store can copy up to 64 MiB of compressed scene records from the initial transaction. This budget applies to the compressed input. The decoded source and validation indexes use additional memory. Only one preparation may run per store. The desktop and server use `Store::enable_script_prefetch` to read subsequent batches through a weak reference to the same workspace. Each read checks the revision and database state under a short transaction. The worker releases the workspace before decoding. A save can take over the remaining work. Stores without prefetch finish any remaining scenes during the save.

The write transaction rechecks permissions, revision, manifest, local and external changes, and the scene directory before reusing a result. Direct local changes to reviews, membership and individual story tests preserve preparation and text search. Every request still checks the caller's current access. Trigger side effects and commits from other connections still invalidate preparation. With no matching preparation or verified revision, the save performs the full check. The script size limits are unchanged.

Use `plotema-script` for local transfer. The tool runs on the database host and refuses managed workspaces. To start a managed production, import before enabling project permissions. The default transfer requires all referenced media in the destination workspace. With a portable transfer, import stores the files and project together in a single transaction. A full workspace backup also carries history, permissions and media.

```sh
cargo build --release --locked -p plotema-core --bin plotema-script
plotema-script export ferry --database source.sqlite3 --output ferry.jsonl
plotema-script import ferry.jsonl --database destination.sqlite3

# Alternatively, include this revision's complete asset library.
plotema-script export ferry --database source.sqlite3 --output ferry.plotema-media.jsonl --include-media
plotema-script import ferry.plotema-media.jsonl --database empty.sqlite3
```

A UTF-8 file has one JSON object per line. Use LF or CRLF, with an optional final newline and no extra records. The first record contains the project with an empty scene list and zeroed revision and timestamp. In the default format, each subsequent record is a complete scene, including its choices and translations. The count is required to detect a truncated transfer. The following file illustrates a choice that points forward.

```jsonl
{"format":"plotema-script/1","sceneCount":2,"project":{"id":"ferry","title":"Night ferry","revision":0,"updatedAt":0,"scenes":[],"characters":[]}}
{"id":"quay","title":"At the quay","heading":"","synopsis":"","notes":"","status":"draft","blocks":[{"id":"horn","kind":"action","speaker":"","text":"The ferry sounds its horn."}],"choices":[{"id":"board","label":"Board the ferry","condition":"","effect":"","target":"deck"}]}
{"id":"deck","title":"On deck","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]}
```

For a portable transfer, use the header format `plotema-script-media/1`. Between the header and the scenes, write one compact JSON record containing `hash`, `mime` and standard padded `base64` for each distinct SHA-256 hash in `project.assets`, in order of first appearance. Keep each file record within its base64 length plus 256 bytes. Include unused catalog entries and retain their individual IDs, names and descriptions. The reader checks order, content, length, type and digest. Limits are 6 MiB per file and 128 MiB of distinct raw files. The header's `sceneCount` still counts scenes alone. The importer detects the format from the header.

Import creates revision 1 in one transaction. Project IDs must be new. A duplicate identity, broken reference, missing scene or failed media check cancels the entire import. Export preserves the active content and stable IDs. It refuses existing destinations. The compact project may occupy up to 1 GiB with 20,000 scenes, 400,000 blocks and choices combined, 32 MiB of project metadata and 4 MiB per scene. Scene records excluding paragraph and choice translations have a combined budget of 128 MiB. Keep each input scene line within 4 MiB, including whitespace. The first edit may scan all records to validate the base. A paged project requires a version of Plotema that understands this storage format. Keep a backup before migrating a workspace.

Each revision has its own checksummed root. Version 3 shares immutable pages of scene digests and keeps the cast and production records together. A save with at least 256 KiB of compact project metadata writes a version 4 manifest. It splits the JSON on either side of the scene list into separate pages of up to 64 KiB. Page boundaries depend on the content so a longer description can reuse unchanged pages at different offsets. SHA-256 binds each revision to its ordered pages within the same project.

When browsing a version 4 project, the store keeps one verified directory in memory and decodes the project header on demand. A change to the database or the current revision can require another read. The 32 MiB allowance covers the combined metadata. Individual browser commands to `/api/call` still have a 16 MiB request limit.

Small saves still use version 3. Versions 2 and 3 remain readable and their original revisions stay intact. Upgrade every installation that opens the same database directly, including backup and restore tools, before saving large projects. The default JSON Lines interchange format remains `plotema-script/1`.

## Command contract

The payload and result are JSON values. See [the Rust model](src/model.rs) for field types and [the integration tests](tests/workflows.rs) for runnable examples.

| Action | Payload fields | Result |
| --- | --- | --- |
| `list` | Optional `archived` boolean, default false | Project summaries in descending update order |
| `get` | `id`, optionally `revision` | Latest project or exact snapshot |
| `openProject` | `id` | Active `project` and effective `access` together in managed workspaces |
| `projectAccess` | `id` | Current `version`, `owner`, `members` and public `accounts` for a managed project owner |
| `updateProjectAccess` | `id`, access `version`, `owner`, complete `members` array | Updated permissions in the same shape as `projectAccess` |
| `save` | `project` | Saved project with server-assigned revision and Unix timestamp in milliseconds |
| `knowledgeAt` | `project`, `mode` (outline or paths), `blockId`, optional route fields and `factId`. Select one of `characterId`, `eventId` (requires a fact) or `perspectiveIds` (one or two distinct characters). | Per-fact `rows` with holders before and after the line and ordered event results. Each requested perspective has a `sources` entry with its last actual change before and after, when present, as an event ID and zero-based visit step. |
| `saveScenes` | Active project `id`, exact positive `revision`, nonempty `scenes` array of complete replacements with distinct existing IDs | `{id,revision,updatedAt}` after one atomic save. Project order stays fixed. Unknown or duplicate IDs fail the whole request. Stale revisions return a conflict. |
| `cardStats` | Active project `id`, `revision` | Array of per-scene timing, word and dialogue counts |
| `cardReport` | `id`, `revision`, report options and optional `order` and `sceneIds` | HTML treatment, printable cards or CSV as `{content,count}` |
| `cardApply` | Full project `id`, `revision`, complete `order` | Saved project in the new editorial order |
| `scriptSetup` | Paged project `id`, `revision`, zero-based `offset`, optional `proof` | [Screenplay headings](#paged-screenplay-setup-and-page-preview) and title information |
| `saveScriptSetup` | Paged project `id`, `revision`, changed `rows`, optional `titlePage` and `requestId` | Saved revision as `{id,revision,updatedAt}` |
| `scriptProof` | Paged project `id`, `revision`, `start`, `end` and `options` | Page layout for the selected scenes |
| `scriptProofPdf` | Same as `scriptProof` plus optional `pages` | Base64 PDF of the selected pages |
| `scriptCards` | Paged project `id`, `revision`, zero-based `offset` | Card fields and measures for up to 256 scenes, plus the catalog on the first page |
| `saveScriptCards` | Paged project `id`, `revision`, an `order`, a `conversation` or card edits, optional `requestId` | Saved revision as `{id,revision,updatedAt}` |
| `bookmarkList` | `id` | The current editor's `{revision,version,folders,items}` |
| `bookmarkSave` | `id`, `revision`, `version`, `folders`, `items` | Updated collection without a new script revision |
| `collectionList` | `id` | Personal and shared [scene collection](#scene-collections) summaries |
| `collectionRead` | `id`, `viewId` | One summary with its `settings` |
| `collectionSave` | `id`, `viewId`, `version`, `name`, `shared`, `settings` | Saved collection with its new version and settings |
| `collectionDelete` | `id`, `viewId`, `version` | `null` |
| `collectionPreview` | `id`, `revision`, `settings` | `{revision,ids}` in outline order |
| `cardPlanList` | `id` | Personal and shared plan summaries, ordered by name |
| `cardPlanGet` | `id`, `planId` | Plan summary plus its complete `order` |
| `cardPlanSave` | `id`, `revision`, `order`, `name`, `shared`, plus `planId` and `version` for updates | Saved plan including its new version |
| `cardPlanDelete` | `id`, `planId`, `version` | `null` |
| `projectSearch` | Active project `id`, `revision`, `query`, optional `project` draft, `offset`, `limit` and `selection` | Page of occurrences with total and area counts |
| `projectReplace` | Same `id`, `revision`, optional `project`, `query` including `replacement`, and required `selection` | Validated unsaved `project`, count of occurrences `changed` and count of changed `fields` |
| `scriptFind` | Saved paged script `id`, `revision`, [wording query](#replacing-text-across-a-paged-script), optional `offset`, `limit` and `selection` | Page of matches with source IDs, UTF-16 ranges and original ordinals |
| `previewScriptReplace` | Same script, query with replacement, required `selection`, optional `limit` | Counts of `changed`, `fields`, `scenes`, `pickups`, `approvals` and optional `firstPage` |
| `applyScriptReplace` | Script, query and `selection` from review, optional `requestId` for retries | Saved `id`, `revision` and `updatedAt` |
| `castNameScan` | Active project `id`, `revision`, character and [spelling options](#renaming-a-character) | Original fields with matches, alias and collision information |
| `castNamePreview` | Scan payload plus `ordinals` | Validated candidate `project`, empty `fields` and the same alias and collision information |
| `castNameApply` | Same payload as `castNamePreview` | Saved project with one attributed revision |
| `dialogueEchoes` | Active project `id`, `revision`, `characterId` and [nearby repeat options](#nearby-repeats) | Pairs of nearby lines in script or saved route order |
| `dialoguePatterns` | Active project `id`, `revision`, `characterId` and [pattern options](#dialogue-patterns) | Speaker totals, ranked phrases and optional occurrence ranges |
| `dialoguePassPreview` | Active project `id`, `revision`, `characterId` and [line edits](#editing-one-voice) | Validated unsaved project |
| `dialoguePassApply` | Same payload as `dialoguePassPreview` | Saved project with one attributed revision |
| `mergePreview` | Unsaved `project`, optional `latestRevision` and `resolutions` | Read-only three-way proposal with `revision`, `conflicts`, `notices`, `problem` and `result` |
| `mergeApply` | Same unsaved `project`, reviewed `latestRevision` and all required `resolutions` | Validated saved project |
| `validate` | `project` | `null` if the complete project meets model constraints. Leaves storage unchanged. |
| `history` | `id` | Snapshots in descending revision order with title, timestamp, operation, author and optional source revision and checkpoint |
| `checkpointCreate` | `id`, saved `revision`, `name`, optional `note`, `color` | Decorated history row. A second checkpoint for the same revision returns a conflict |
| `lineHistory` | `id`, `lineId`, saved `revision`, optional exclusive `before` cursor | Newest changes first in `entries`, optional `nextBefore` for older entries |
| `wordExport` | `id`, saved `revision`, inclusive one-based scene positions `first` and `last`, boolean `a4`, optional `layout` (`screenplay` by default or `manuscript`) | Base64 DOCX review copy. Manuscripts skip empty and omitted scenes and require at least one written scene. The return commands read the layout from the revision bookmark. |
| `wordPreview` | `id`, expected head `revision`, base64 DOCX `data` | Source revision and range, linked edits in source order, context changes and counts for unchanged and unlinked paragraphs |
| `wordApply` | Preview inputs, nonempty `lineIds` and the exact subset `overrideIds` acknowledging context or wording conflicts | Rechecks both snapshots and the document, then saves all selected wording as one revision |
| `gridPastePreview` | `id`, saved `revision`, ordered `lineIds`, `text`, `columns`, `header`, `ordered`, `locale` | Proposed row changes, unchanged and blank counts or the first input issue |
| `gridPasteApply` | Same payload and nonempty `picks` of changed line IDs | Rechecks the paste and saves the selected rows as one revision |
| `dialogueWorkload` | `id`, saved `revision`, `groupBy`, `includeOmitted`, optional `baseline`, `locale`, `lineIds` or `view`, `summary` or `detail` | Group totals, a full report or a page of matching current and previous dialogue |
| `workloadWorkbook` | Same report options without `summary` or `detail` | Base64 XLSX with counts, group names and line IDs, excluding dialogue text |
| `workbookExport` | `id`, saved `revision`, ordered unique `lineIds` | Base64 XLSX review copy of the requested active dialogue |
| `workbookPreview` | `id`, expected head `revision`, base64 XLSX `data` | Original revision, row counts, changed cells, context differences and diagnostics |
| `workbookApply` | Preview inputs, nonempty `cells` and the exact subset `overrides` acknowledging context or wording conflicts | Rechecks the workbook and both revisions, then saves all selected cells in one revision |
| `applyScriptWorkbook` | Same as `workbookApply` plus a new UUID `requestId` | Paged script receipt with `id`, `revision` and `updatedAt` |
| `restoreText` | `id`, expected head `revision`, `lineId`, `fromRevision`, optional `locale` | New head with the selected wording and affected approvals updated |
| `restore` | `id`, current `revision`, `fromRevision` | New head containing the selected snapshot |
| `archive`, `unarchive` | `id`, current `revision` | New head with changed library visibility |
| `reviewList` | `id`, optional `sceneId`, `overview` or `proposals`, optional last seen review version in `since` | `version`, current script `revision` and `threads` or `overview` when needed |
| `reviewCreate` | Review identity, `anchor`, `body`, `priority`, optional `assignee` | `threadId` |
| `reviewReply` | Review identity, `threadId`, `body` | `threadId` |
| `reviewBatchPreview` | Project `id`, saved `revision`, `items` of `{threadId,version}` | `revision` and proposed `lines` in script order |
| `reviewUpdate` | Review identity, `action`, thread ID and version or a selection, and action arguments | First `threadId`, plus `project` or a `paged` revision receipt on acceptance |
| `recordingQueue` | Paged script `id`, current `revision`, `selection` with `speaker`, `locale` (empty for original), `query`, zero-based `offset`, `limit` (1–2,000), optional `sceneId` and `voice` | Ordered `lineIds`, parallel preview `rows` with one-based scene numbers and up to 180 characters of dialogue, eligible `total`, excluded `unapproved` count, zero-based `first` and `last` scene positions or null |
| `recordingSource` | Paged script `id`, current `revision`, `lineIds` including cues, `locale`, optional `speaker` | Read-only selection of scenes, preceding context, cast and one language with original zero-based scene `positions` and paragraph `ordinals`. Never pass this projection to a save operation |
| `recordingDraftList` | `id` | Recording drafts, most recently updated first |
| `recordingDraftGet` | `id`, `draftId` | Draft `summary`, `speaker` and `plan` |
| `recordingDraftSave` | `id`, `draftId`, `name`, draft `version`, current `revision`, `speaker`, `plan` | Saved draft |
| `recordingDraftDelete` | `id`, `draftId`, draft `version` | `null` |
| `recordingPreview` | `id`, current `revision`, `plan` | Performer packet, without saving a session |
| `recordingIssue` | `id`, current `revision`, `sessionId`, `plan` | Issued session including private production data |
| `recordingList` | `id` | Issued session summaries, newest first |
| `recordingGet` | `id`, `sessionId` | Session including changes since issue |
| `recordingLog` | `id`, `sessionId`, session `version`, `readId`, `action` and its arguments | Updated session |
| `recordingApply` | `id`, `sessionId`, current script `revision`, session `version`, nonempty `lineIds`, optional `requestId` | Saved project or paged recording selection with updated recording statuses for the issued language |
| `recordingAudioLink` | `id`, `sessionId`, current script `revision`, session `version`, nonempty `readIds`, `fit`, optional `requestId` | Saved project or paged recording selection with the chosen clips and optional source duration changes |
| `recordingExport` | `id`, `sessionId`, `format` | Performer `html` or `csv`, or private production CSV with `log` |
| `planPath` | `project`, `stops`, optional `avoid`, `ending` and `prefix` | Shortest playable continuation through ordered scenes and choices |
| `scriptPlanPath` | Paged project `id`, `revision`, `stops`, optional `avoid` and `ending` | Shortest playable path from the saved entry, with the checked revision |
| `scriptPath` | `project`, `route`, `scenes`, `visit`, optional `details` and `continuity` | Last playable visit, first interruption, choice menu and optional narrative state at a visit |
| `scriptStoryPath` | `id`, `revision`, `test` containing `testId` and `version` | Last verified visit and first interruption of a saved test in a paged script |
| `scriptComparePaths` | Paged project `id`, `revision`, two versioned `tests`, `side` and `visit` | Detailed arrival state for one visit while comparing two saved paths |
| `beatCoverage` | `project`, optional `endingIds` and `beatId` | Beat occurrence across completed paths or playable examples for one cell |
| `scriptBeatCoverage` | `id`, `revision` | [Beat coverage](#beat-coverage) across all reachable endings of the current paged script |
| `storyPacing` | `project`, optional `path` | Storyline coverage, per-scene measures and verified visit order |
| `scriptStoryPacing` | `id`, `revision`, `storylineId`, optional `test`, `positions` or `visit` with `offset` | [Paged storyline pacing](#storyline-pacing), scene labels or beats reached on one visit |
| `pacingCsv` | `project`, `storylineId`, optional `path` | Timing and coverage of one storyline for each visit, including gaps |
| `sceneLeadIns` | `project`, `sceneId` | [Playable lead-ins](#scene-lead-ins) with shortest examples through silent scenes |
| `choicePaths` | `project`, `choiceId` | Reachable condition results, counts, example paths and values before the choice |
| `arcPaths` | `project`, `arcId`, `sceneId` | Playable arrival levels at one scene with a shortest path per level and a `truncated` flag |
| `arcReview` | `project`, optional `arcId` | Turning point arrivals across arcs, per-arc completeness and shared replay routes |
| `relationshipPaths` | `project`, `sceneId`, optional `playable` and `relationshipId` | Arrival `variants` grouped by relationship, optional playback checks and a `truncated` flag |
| `play` | `project`, optional `start` scene ID, `path` of choice IDs, `initial` array of true flag names and `initialValues` map of variable IDs to integers | `sceneId`, sorted active `flags`, `available` choice IDs in author order, `blocked` choices, `trail` of scene IDs, current `values` and `lastChanges` |
| `storyTestList` | `id`, `revision` | Shared story tests |
| `storyTestArcVisits` | `id`, `revision`, `arcId` | Replay saved tests checking this arc. Each test has zero-based visits into `scenes` up to its last relevant checkpoint. Each check refers to a recorded `site`, even if that visit is now unreachable. |
| `storyTestCapturePreview` | `id`, `revision`, `route` | Validate a playable path and list its visits, captions and character turning points without saving a test |
| `scriptPresenceCatalog` | Paged project `id`, `revision`, zero-based `offset` | [Presence](#cast-presence) scene headings, explicit cast IDs and directed dialogue counts |
| `saveScriptPresence` | Paged project `id`, `revision`, `characterId`, distinct `sceneIds`, `listed` and optional `requestId` | Saved revision as `{id,revision,updatedAt}` |
| `castPresence` | `id`, `revision`, optional `test` containing `testId` and `version` | Ordered scene visits, per-scene credits and optional test outcome |
| `storyTestSave` | `id`, `revision`, `name`, `notes`, `route`, optional `turn` or `turns` | New test captured from the saved script |
| `storyTestUpdate` | `id`, `revision`, `testId`, `version`, `name`, `notes`, boolean `recapture` | Updated test, optionally with a new expectation for the same route |
| `storyTestDelete` | `id`, `revision`, `testId`, `version` | Null |
| `storyTestRun` | `id`, `revision`, `tests`, optional `continuity` | Ordered results, observed coverage and optional continuity checks |
| `storyTestExport` | `id`, `revision`, `tests` | Portable suite as JSON text |
| `storyTestImportPreview` | `id`, `revision`, `text` | Replay a portable suite, check for duplicates and show available capacity |
| `storyTestImport` | `id`, `revision`, `text`, `stamp`, `picks`, `allowCopy` | Add selected expectations together and replay the imported tests |
| `storyTestPlan` | `id`, `revision`, `focus` | Remaining capacity, coverage targets, proposed paths and a plan stamp |
| `storyTestPlanSave` | Same inputs plus `stamp` and `picks` | Refreshed `tests` and a `run` for the new cases |
| `storyTestSuggest` | `id`, `revision`, either `stageId` alone or `sceneId` with optional `choiceId` | Shortest path from project start for either storage format, or null with a `complete` search flag |
| `analyze` | `project` | `issues`, `words`, `reachable`, `endings`, `complete` and optional shared `routes` for issue playback |
| `import` | `format`, `text`, optional fallback `title` | Unsaved project with a fresh ID and revision zero |
| `inspectFdx` | `format: "fdx"`, `text`, optional fallback `title` | Unsaved `project` and grouped `issues` from the same parse |
| `chronology` | `project` | Continuity findings and truncation flag |
| `eventReview` | `project`, `changes` | Proposed events and continuity before and after the edit |
| `eventShift` | `project`, `ids`, `delta`, `cascade` | Proposed event starts in minutes |
| `eventCsv` | `project`, `ids` | UTF-8 schedule in the requested order |
| `runtimeBuild` | `project`, `options`, boolean `emit` | Delivery report and optional compiled JSON text |
| `scriptRuntimeBuild` | `id`, current `revision`, `options`, boolean `emit` | Saved revision report, source excerpts for findings and optional compiled JSON text |
| `scriptRuntimePlay` | `id`, current `revision`, `options`, `path`, `locale`, optional `feedback` | Resolved run with translated path labels and optional feedback contexts |
| `runtimeUpdate` | `id`, `fromRevision`, current `revision`, current export `sha256`, `options`, boolean `emit` | Compare two saved exports. Returns `ready`, `baseBlocked` or `full`. Only a smaller verified update with `emit` enabled includes `content`. |
| `runtimePlay` | `project`, `options`, `path`, `locale`, optional `feedback` | Resolved scene, choices, runtime state and optional feedback contexts |
| `responseRehearse` | `id`, `revision`, `eventId`, `seed`, `steps` | Single-event history, last decision and variable values, or a blocking report |
| `responseTrace` | `id`, `revision`, `trace` | Replay a JSON trace across events and return the inputs, per-call decisions and effects, and final values |
| `responseTestList` | `id`, `revision` | Shared dialogue test summaries for the active project |
| `responseTestSave` | `id`, `revision`, `name`, `trace` | Capture the saved source script's responses to the trace string |
| `responseTestRun` | `id`, `revision`, `test`, optional `step` | Changed defaults and calls, or the expected and current readings for one zero-based step |
| `responseTestRead` | `id`, `revision`, `testId`, `version` | Original trace and selected response IDs, including nulls for silence |
| `responseTestRename` | `id`, `revision`, `test`, `name` | Update the name without replacing expectations |
| `responseTestAccept` | `id`, `revision`, `testId`, `version` | Capture all expectations again using the original trace |
| `responseTestDelete` | `id`, `revision`, `testId`, `version` | Delete one shared test |
| `responseTestExport` | `id`, `revision`, `tests` | Portable test suite JSON in `content` |
| `scriptResponses` | `id`, `revision`, optional `linked` or `query` and `offset` | Paged response definitions, linked lines or eligible dialogue |
| `responseBuild` | `id`, `revision`, `options`, boolean `emit` | Response bank report and optional compiled JSON text |
| `sceneTiming` | `project`, `sceneId`, optional `locale` or separate `dubLocale` | Scene duration and ordered cues, or dubbing coverage and hashes |
| `scriptTiming` | `id`, `revision`, `position`, `sceneId`, optional `navigation` and `storyboard` or separate `dubLocale` | Saved scene for playback, or dubbing coverage and hashes |
| `subtitles` | `project`, `sceneIds`, `format`, `speakers`, optional `locale` | UTF-8 subtitle text |
| `scriptSubtitles` | `id`, `revision`, `scope`, optional `output` and `cursor` | Subtitle readiness or a page of complete cues |
| `storyboardReport` | `project`, `sceneIds`, `format`, `notes`, `bySetup`, optional `sceneNumber` | Panel count and CSV or printable HTML |
| `scriptDialogue` | `id`, `revision`, `omitted`, optional `offset`, `query`, `lineFilter`, `resume`, `csv`, `catalog`, `production`, `workbookScope` | Paged dialogue rows, production view metadata, restored location and selection, or part of a CSV report |
| `scriptLineFields` | `id`, `revision`, optional `lineIds` | Field definitions and counts across all paragraphs or the selected dialogue |
| `saveScriptLineFields` | `id`, `revision`, `fields`, optional `requestId` | Save the production schema and return the revision receipt |
| `scriptGlossary` | `id`, `revision`, `locale` | Terms for one language and the glossary size across all languages |
| `saveScriptTerm` | `id`, `revision`, `locale`, `requestId`, either `term` or `removeId` | Add, replace or remove one glossary entry and return the revision receipt |
| `scriptTranslationCheck` | `id`, `revision`, `position`, `sceneId`, `lineId`, `locale`, `text` | Check an unsaved translation against the current source, glossary and placeholders |
| `scriptTranslationMemory` | `id`, `revision`, `position`, `sceneId`, `lineId`, `locale`, `sourceRevision` | Approved wording and its origin in the selected version |
| `previewScriptApproval` | `id`, `revision`, `locale`, `filter`, optional `offset` and `selected` | Page of source and target excerpts, eligibility, exclusions and exact write counts |
| `applyScriptApproval` | Same scope without `offset`, required `expected` count, optional UUID `requestId` | Approve the reviewed translations in one revision |
| `previewScriptDialogue` | `id`, `revision`, `lineIds`, `change` | Changed lines, scenes, exclusions and write limits |
| `applyScriptDialogue` | Same as `previewScriptDialogue`, optional `requestId` | Apply an entire dialogue edit in one revision |
| `scriptStoryboard` | `id`, `revision`, optional `draft`, `output` and `cursor` | Board totals or a page of a project report |
| `paginate` | `project`, `paper`, `includeTitle`, `showNumbers`, optional `firstSceneNumber` | Page dimensions, lines and positions |
| `screenplayPdf` | Same as `paginate`, optional `pages` array | Base64 PDF |
| `editionList` | `id` | Edition summaries, newest first |
| `scriptEditionCover` | `id`, `revision` | Paged title and optional title-page details with contact excluded |
| `editionPlan` | `id`, `revision`, `latest`, `base`, `name`, `color`, `date`, `paper`, `includeTitle`, `showNumbers` | Proposed proof without writing to the archive |
| `editionCreate` | Same as `editionPlan` | Archived proof |
| `editionRead` | `id`, `seq` | Archived proof |
| `editionPdf` | `id`, `seq`, optional `pages` array | Base64 PDF of issued pages |
| `editionCsv` | Same as `editionPdf` | Page list as UTF-8 CSV |
| `editionPacket` | `id`, `seq`, `base` (earlier issue in series or explicit null for a first copy), `focus` (all, roles or scenes), `ids` (distinct stable IDs, empty for all) | Archived choices and sheet actions in print order. Only inserts and replacements have printable page numbers. An empty role or scene selection matches nothing. |
| `editionPacketCsv` | Same as `editionPacket` | UTF-8 change list including retained and withdrawn sheets |
| `editionPacketPdf` | Same as `editionPacket` | Base64 PDF of inserts and replacements only. Rejects an empty print run. |
| `export` | `project`, `format`, optional `lineIds` and `locale` for CSV or `firstSceneNumber` for Fountain and FDX | UTF-8 text |
| `sheetRead` | `data`, `format`, optional `sheet` | One visible worksheet or delimited grid |
| `sheetBuild` | `source`, `title`, `header`, `columns`, `edits`, `fillDown`, `linear` | Unsaved project preview and cell issues |
| `worldCsv` | `project`, optional `ids` array of world entry IDs | UTF-8 spreadsheet of selected world entries |
| `translations` | `project`, `text` containing a returned locale CSV | Read-only preview with `locale` and ordered `rows` |
| `localizationCheck` | `project`, `locale`, optional `units`, `maxDialogue`, `maxChoice` and `maxReadingSpeed` | Quality issues, glossary matches, number checked and truncation flag |
| `xliffExport` | `project`, `source`, `locale`, `context`, `includePrivate`, optional `units` | UTF-8 XLIFF 2.0 text |
| `xliffPreview` | `project`, `locale`, `text` | Read-only translation preview with source and target languages |
| `scriptTranslationCsvPreview` | `id`, `revision`, `text` | Dialogue translation comparison with current scene, speaker and source |
| `applyScriptTranslationCsv` | `id`, `revision`, `locale`, `text`, `selected`, `overrides`, optional `requestId` | One draft revision and its receipt |
| `scriptXliffScope` | `id`, `revision` | Per-scene counts, objective units and private unit count |
| `scriptXliffExport` | `id`, `revision`, `source`, `locale`, `context`, `includePrivate`, `scope` | UTF-8 XLIFF 2.0 from saved records |
| `scriptXliffPreview` | `id`, `revision`, `locale`, `text` | Same typed comparison against the saved revision |
| `applyScriptXliff` | `id`, `revision`, `locale`, `text`, `selected`, `overrides`, optional `requestId` | One draft revision and its receipt |
| `assetLinks` | `project`, `links`, `target` with optional `source` or `source` with `detach: true` | Draft with the selected media links added, replaced or detached |
| `putAsset` | `mime`, `base64` | Immutable file metadata with `hash`, `mime` and decoded `bytes` |
| `getAsset` | `hash`, optional `waveform` boolean | Verified `mime` and `base64`. With `waveform` enabled, supported studio WAV files also return `waveform` with `durationMs`, `sampleRate`, `channels` and 256 peak levels from 0 to 255. Other files omit that field. |

Create a project with a fresh ID and revision zero. Subsequent writes require the exact head revision. A stale write returns `conflict`. Keep the edited document available so the user can merge, save a copy under a fresh ID or explicitly reload. The other error codes are `invalid`, `not_found`, `forbidden` and `storage`.

SQLite compares and updates the head in an immediate transaction. Identical ordinary saves reuse the existing revision. Restores and archive changes preserve all previous revisions. Small snapshots store compressed JSON inline. For projects of at least 256 KiB with two or more scenes, a revision stores the compressed project fields and ordered SHA-256 keys for immutable, compressed scene content in the same database. Adjacent scenes under 1 KiB share a compression window in groups of up to 16. A revision can open without replaying older edits. Keys are scoped to one project. Existing inline rows remain readable and a later save can switch formats in either direction. Full-project validation and the 8 MiB document limit still apply. History grows with use and the database is unencrypted. See [hosting and backups](../../docs/hosting.md) for operational guidance.

## Scene collections

Editors can save a list of scenes or the criteria for selecting them. Each collection belongs to one project and one login. The desktop, shared password and individual accounts have separate identities. Shared collections are readable by other project editors. Collection changes leave the screenplay revision untouched. Workspace backups include collections.

Each summary includes `viewId`, `name`, `author`, `shared`, `canEdit` and `version`. Create a collection with an unused ID and version zero. For updates or deletion use the creator's identity and the last returned version. A successful save increments the version. On `conflict`, refresh the list and compare the latest collection before saving again. Deleted IDs remain retired. Names are unique per creator within a project after trimming and lowercasing. Use 1–64 characters on one line. Each editor can own 128 collections per project. Up to 64 per project can be shared.

A fixed list uses `{"mode":"list","ids":["arrival","departure"]}`. Supply 1–10,000 distinct scene IDs. Previews skip unavailable IDs and return matches in the current outline order. Omitted scenes can be selected explicitly.

For a filter, pass all the following fields in `settings`.

```json
{
  "mode": "filter",
  "storyline": "",
  "character": "lee",
  "partner": "vera",
  "role": "exchange",
  "location": "",
  "status": null,
  "query": "",
  "omitted": false
}
```

All conditions apply to the scene. An empty ID disables that condition. A storyline matches direct links and beats. Location uses the scene's location ID. Status accepts `null`, `draft`, `review` or `final`. Set `omitted` to true to include omitted scenes. The query accepts up to 256 characters without control characters. The core trims and lowercases it before substring matching against titles, headings, synopses, block text and choice labels.

- `present` includes explicit scene and shot cast, speakers and listeners. Speech and listening require nonblank dialogue.
- `speaks` and `listens` require the corresponding credit on at least one line. A character can meet both conditions.
- `silent` requires presence and no spoken lines in that scene.
- `exchange` requires one line with the two characters as speaker and listener in either direction.

Without a character, use `present` and an empty partner. A partner must differ from the character. It is required for `exchange`. For other roles a specified partner only needs to be present. Pass the current saved revision to `collectionPreview` and refresh the project on `conflict`. The client can keep the returned IDs stable for an editing session and request a new preview when the user reopens the selection.

## Editor bookmarks

`bookmarkList` requires the ID of an active project with editor access. The collection is scoped to the current principal. Its initial version is zero. Use the returned `version` and the saved project `revision` to replace the entire ordered collection with `bookmarkSave`. A successful save returns the collection with an incremented version, even when cleared.

```json
{
  "id": "lighthouse",
  "revision": 7,
  "version": 0,
  "folders": [{ "id": "pass", "name": "Continuity" }],
  "items": [
    {
      "id": "first-call",
      "kind": "block",
      "targetId": "radio-line",
      "folderId": "pass",
      "label": "",
      "note": "Check the name against the final scene."
    }
  ]
}
```

All item fields are required. An empty `folderId` means unfiled. An empty `label` asks the client to display the live title. Folder and bookmark IDs must be unique within the collection. Each (`kind`, `targetId`) pair may appear once. New or redirected items must resolve in the saved project. A missing target can remain in the collection while its note, folder and position change.

The target kinds are `scene`, `block`, `choice`, `group`, `character`, `relationship`, `turn`, `storyline`, `beat`, `location`, `entry`, `asset`, `objective`, `stage`, `event` and `variable`. Groups require explicit outline IDs. Block and choice IDs are resolved across scenes.

The limit is 128 folders and 1,000 items per project and principal, with a combined serialized size of 2 MiB. Trimmed folder names must be distinct ignoring case and contain 1–64 Unicode scalar values. Labels accept up to 128 and notes up to 4,096. Only notes allow tabs and line breaks.

The transaction checks access and both versions. HTTP 409 with `bookmarkConflict` means the collection changed. Preserve the draft, reload the collection and compare the affected fields before retrying. HTTP 409 with `conflict` means the project revision changed. Refresh the project before resolving targets. Desktop, shared password, named and managed identities have separate collections. Workspace backups include these notes.

## Scene cards

All card commands require an active project and editor access. Save pending script edits first. Commands that take a project `revision` read the current stored project and reject a stale revision with `conflict`. A proposed `order` contains only placements. For example, the following `cardApply` request moves a scene to the root and leaves an existing group empty.

```json
{
  "id": "harbor",
  "revision": 8,
  "order": [
    {"type": "scene", "id": "return"},
    {"type": "group", "id": "arrival", "children": [
      {"type": "scene", "id": "landing"}
    ]},
    {"type": "group", "id": "departure", "children": []}
  ]
}
```

Include each scene exactly once. Groups retain their IDs, parents, sibling order relative to other groups, titles, summaries and kinds. A scene can move between groups or to the root. For a legacy script without an explicit outline, each consecutive run of the same nonempty trimmed `section` is a chapter. Its ID is `section-` followed by the zero-based index of the first scene in the run.

`cardApply` checks the expected head and writes the new outline and depth-first scene order in one transaction. An unchanged order reuses the saved revision. A move updates each scene's legacy section label to its nearest parent title and preserves the original playback entry, pinning it explicitly if the first scene changed. Choices, audio, production numbers, omitted scenes and linked records stay with their stable IDs. Existing editions and recording packets remain as issued. A changed scene ordinal can flag an issued recording for comparison.

### Paged screenplay setup and page preview

Request `scriptSetup` as an editor at offset zero. Advance by the returned row count until reaching `total`, keeping the same project ID, revision and proof mode. A batch contains at most 256 headings and normally stays within 1 MiB. A single longer heading can occupy its own batch. The first batch includes the title. In editing mode it also returns any saved title page. With `proof: true`, the first batch reports only whether contact details are available and all omitted scene headings are withheld.

Send every changed row together to swap numbers or update omissions atomically. Use an empty number to remove a label from an active scene. Omit `titlePage` to preserve the credits or send `{}` to clear them. The service validates numbers across the resulting script and checks reservations for the scenes that change. To retry a lost response, repeat the same request and UUID under the same account.

```json
{
  "id": "project-id",
  "revision": 8,
  "requestId": "417125ad-8157-4a05-ac77-8a772933723e",
  "rows": [
    { "id": "scene-id", "number": "10A", "omitted": false, "pageBreak": true }
  ]
}
```

For a fresh preview, use a zero-based inclusive `start` and exclusive `end` in manuscript order. Set `options` to an object such as `{"paper":"a4","includeTitle":true,"showNumbers":true}`. Paper can also be `letter`. Contact details require explicit `contact: true` and a title page. Use the same revision, scene range and options for PDF output. Use the page numbers returned by the preview for `pages`, including zero for the cover if selected. Reduce the scene range if pagination exceeds its output limits. Preview and PDF export leave issued editions unchanged.

### Paged scene cards

Start with `scriptCards` at offset zero, then advance by the actual number of rows until reaching `total`. Keep the same project and revision. The first page carries the outline, starting scene, storylines, character and location labels and file metadata. Each row has `stats` and a `scene` for display. The cast includes speaking and listening characters. The preview includes at most three nonempty blocks of up to 420 characters each. Use `scriptScene` to open a full scene. Never save preview blocks or inferred credits as authored content.

For Structure and the scene table, request `structure: true` on every page. This includes the scene notes and counts words using the same whitespace boundaries as the Full outline. Ordinary card reads omit notes and use production word counts. To save a hierarchy, send a complete `outline` with `saveScriptCards`. Optional top-level fields are `startSceneId`, `notes` (an array of changes with `id`, `before` and `after`) and `continuations` (an array with `source`, a new choice `id` and `target`). A continuation requires a source without choices and a newly inserted target. Existing choices and translated text are preserved.

For Delivery request `delivery: true` on every `scriptCards` read. Each row has a scene locator, choices with their rules and a list of language tags. The first page adds character labels, runtime variables, objective and stage labels, journal excerpts and objective language tags. Fetch a complete scene with `scriptScene` before editing a translation. The empty block lists in this catalog are placeholders.

For path planning set `planning: true` on every `scriptCards` read and leave the other projections off. The first page includes the starting scene and runtime variables. Each row provides a scene ID, title, production number, heading, ordered choices with rules and an empty `blocks` placeholder. This projection omits manuscript excerpts, translations, notes, character data and variable descriptions.

For saved path comparison set only `comparison: true`. This includes the planner fields and adds character names, objective and stage titles, arc points, relationship turns, facts, tracked world entry names and state labels. Record and event arrays preserve their original order for the history indices returned by `scriptComparePaths`. Each scene's `blocks` contains only `{ id, lineIndex }` for paragraphs with knowledge or world events. Use the zero-based `lineIndex` for the paragraph number. The projection omits paragraph text, translations, notes and editorial descriptions.

For Conversations use `conversation: true` on every `scriptCards` read. Each scene includes its menu with rules, the first nonblank excerpt (up to 420 characters), `sourceBlockCount` and `firstSpeaker`. The catalog includes character labels, variables and the outline. Fetch the complete reply with `scriptScene`. To find a speaker or a line beyond the excerpt, use `scriptStructureSearch` with the same project and revision, `conversation: true`, `query` and the usual `on` and `off` labels. Match prompt and scene titles locally.

Send a single `conversation` object to `saveScriptCards` alongside `id`, `revision` and a unique `requestId`. Retry a lost receipt with the same payload. Keep other card edits separate.

- `sceneId` identifies the scene whose menu changes. Include each existing choice exactly once in the ordered `menu` as `{"keep":{"id":"ask","once":true}}`. The stored target, rules and translations follow its ID. Insert new choices with `{"add":choice}`, including the target, label, empty condition and effect, optional `once` and optional `prior` requirements. Use the choice editor for other rule changes.
- `replies` contains new scenes in insertion order. Each supplies `id`, `title`, `blockId`, `text`, `speaker` and a `back` object with its own `id` and `label`. Use an empty speaker for an action. A new ending goes last, with empty text and speaker and no `back`. Each new scene needs a corresponding new choice. Use an empty array when changing only the menu.
- Optional `group` supplies `id` and `title` for the conversation in the outline. Its children are the new replies. The ending follows the group. A rejected edit leaves both the menu and the outline unchanged.

To apply a plan, send `saveScriptCards` the same placement request as `cardApply`. Use the usual `cardPlan*`, `cardStats` and `cardReport` commands in either storage mode. Plans remain associated with the same project when its storage changes.

Send card edits separately as an `edits` list keyed by scene `id`. Each edit may specify `title`, `heading`, `synopsis`, `status`, `assetIds` or `storylineIds`. Additional file metadata goes in `assets`. For a new card, provide a new scene ID, `newLineId` for its blank action paragraph, a title and a complete `outline` containing every old and new scene exactly once. Optional `placements` bind loose beats to new cards by `storyId`, `beatId` and `sceneId`. Each placement must belong to one of the card's storylines.

Use a new UUID `requestId` for each save. Retry an identical lost response with the same identifier and account. A competing revision, revoked access, an invalid reference or a conflicting scene reservation prevents the batch from replacing another editor's work.

### Saved arrangements

Plans live in the workspace outside project history and exports. Each summary contains `planId`, `name`, `revision`, `version`, `author`, `shared` and `owned`. The project revision identifies the script used when the plan was saved. The separate plan version starts at 1. Omit both `planId` and `version` to create a plan. Only the owner can update or delete it, using its current version. A shared plan can be reviewed or applied by another editor. Saving a plan never applies it.

Names are trimmed, single-line and limited to 1–64 Unicode scalars. Each owner must use distinct names ignoring case. Per project, an owner can keep 128 plans and the team can share 64. Desktop, shared-password, named and project-managed identities have separate ownership. People using the same shared password have a single identity. Plans remain readable after later script revisions, including restores. Review compatibility before applying an older plan. Missing scenes or changed group structure can invalidate an arrangement.

### Statistics and treatments

`cardStats` returns one `{id,durationMs,estimated,words,lines}` per scene, including omitted scenes. Duration uses the source-language cue clock. `estimated` means at least one cue lacks a manual duration. Words count Unicode words in script blocks and lines count dialogue blocks.

`cardReport` requires `format` (`treatment`, `cards` or `csv`) and booleans `headings`, `cast`, `beats` and `omitted`. Supply a complete `order` to export an experiment before applying it. Optional `sceneIds` must be distinct, known and nonempty. The report follows the proposed or saved reading order and keeps the corresponding ordinal for each selected scene. Empty results are rejected.

The standalone HTML files include complete synopses and omit notes, scripts and external resources. Cards print at 5 by 3 inches at actual size, expanding vertically for longer copy. UTF-8 CSV includes a byte order mark, word and dialogue counts, duration in milliseconds, an estimated flag and spreadsheet formula guards. All formats have a 64 MiB limit. Statistics and reports leave both the project and plans unchanged. See [order and ownership tests](tests/card_order.rs) and [report tests](tests/card_report.rs).

## Find and replace

Both commands require editor access to an active project. They read the authorized project at its current revision. A stale revision returns `conflict`. An optional unsaved `project` must be valid and carry the same ID and revision as the request. Neither command changes the database. Review the returned draft, keep the previous version for undo and use `save` to commit it. The usual revision check still applies.

```json
{
  "id": "harbor",
  "revision": 8,
  "query": {
    "text": "old pier",
    "words": true,
    "areas": ["script"],
    "kinds": ["dialogue"],
    "replacement": "east pier"
  },
  "selection": {"all": true, "ordinals": [2]}
}
```

In this example, `projectSearch` previews every writable dialogue occurrence except the third. Send the same payload to `projectReplace` to produce the draft. Omit `selection` when browsing all results. Set `all` to false to include only the listed zero-based ordinals. Supply at most 10,000 distinct ordinals. The selection applies before paging and keeps the original ordinals. Discard selections when the query, input draft or revision changes.

- `text` is a nonempty string of up to 1,024 UTF-8 bytes. Literal matching preserves whitespace and Unicode composition. Matching ignores case by default. Set `sensitive` to true for case-sensitive matching, `words` to require Unicode word boundaries at both ends or `regex` to use Rust regular expressions. Patterns capable of empty matches are rejected. Matches are non-overlapping and stay within one field.
- `areas` accepts `script`, `scenes`, `choices`, `production`, `translations`, `characters`, `locations`, `assets`, `storylines`, `relationships`, `objectives`, `chronology`, `structure`, `world` and `variables`. Filters intersect. Limit block types with `kinds`, scenes and their children with `sceneIds`, blocks spoken by a character with `speakerId`, and translated wording with a case-insensitive exact `locale`. Omitted or empty lists leave that dimension unrestricted.
- Without `replacement`, results include read-only values such as identifiers and resolved names. Supplying `replacement` limits the search to editable fields. Replacement text is literal even in regex mode, up to 8,192 UTF-8 bytes. An empty string deletes the selected wording. Changing source copy can return final translations to review. Changing recorded dialogue or its performance context can also mark it for pickup.

`projectSearch` accepts a zero-based `offset` and a `limit` of 1–100, default 40. It returns `hits`, `total`, `truncated` and sparse `areas` counts. Browsing counts other areas before applying the area filter. A selection preview counts only the selected occurrences. Counts are bounded at 100,000. When `truncated` is true, use explicit ordinals or narrow the query. A blanket replacement is refused.

Each hit identifies the item with `area`, `kind`, `id`, `field`, `ordinal`, `title` and `editable`. Depending on the field it can include `sceneId`, `blockKind`, `parentId`, `locale` and `detail`. The half-open range `[start, end)` uses UTF-16 code units within the original field. The excerpts `before` and `after` contain up to 90 Unicode scalars each. A `match` over 320 scalars is abbreviated for display. Replacement always uses the complete match.

With both `selection` and `query.replacement`, each preview hit also includes `rewrittenBefore` and `rewrittenAfter`. These excerpts show up to 90 Unicode scalars on either side of the proposed replacement. They include the effects of all selected changes in the same field, even those on other pages. Unselected text stays intact. The original excerpts and offsets remain available for comparison. The preview does not materialize the full rewritten field. `projectReplace` validates the complete draft before returning it.

Search-specific failures return an `error` value of `empty`, `pattern`, `limit`, `selection` or `invalid`. Query work is bounded by the compiled expression size, 192 MiB of searchable text including repeated references, 96 MiB of possible repeated scanning and two million candidate matches. The resulting project must pass full validation including the 8 MiB serialized size limit. No partial draft is returned on failure. See the [query tests](tests/search.rs) and [field coverage](tests/search_fields.rs).

### Replacing text across a paged script

An editor can review a selection across multiple scenes at the current saved revision. Use the same query syntax and zero-based selection as above. The available areas are `script`, `scenes`, `choices`, `production` and `translations`. The scan visits non-omitted scenes in manuscript order. To navigate text and read-only references such as scene titles and speaker names, omit both `query.replacement` and `selection` from `scriptFind`. Each result identifies its scene, record, field and UTF-16 range. A translated result also identifies its locale.

For replacement, set `query.replacement` on all three commands. This restricts results to editable fields and changes their ordinals. Start a new selection when switching modes. Use an empty string while browsing editable fields. An empty replacement on confirmation deletes the selected matches.

1. Call `scriptFind` without `selection` to browse the original matches. Use `offset` and `limit` to page through them. Keep the same filters and revision when building a selection.
2. Send `previewScriptReplace` with the selected ordinals and replacement text. The response counts changed occurrences, fields, scenes, new pickups and approvals to revisit. Pass `limit` to receive the first page of selected excerpts as `firstPage` from the same scan. Use `scriptFind` with the identical selection and replacement for subsequent pages.
3. On confirmation, send `applyScriptReplace` with the same project ID, revision, query and selection. Omit page bounds and supply a new UUID in `requestId`. Retry a lost response using the identical request. A later revision invalidates the receipt for undo. Reload the current script and review a new selection after a conflict.

The server reads one scene at a time and reconstructs the edits from stored text. The original size of all changed scenes in one operation is limited to 32 MiB. Narrow the scope or choose fewer occurrences if a batch exceeds this limit. A reservation conflict on any changed scene prevents the entire write. A successful write creates one revision, preserving IDs, emphasis outside the changed ranges and production links. Rewriting dialogue, direction or a preceding cue may require a pickup. Editing a translation alone reopens its approval and leaves the source recording intact.

## Copying profiles between projects

Use `list` to choose another editable project in the same workspace. Call `castCopySource` with its `id` and current `revision`. It returns `id`, `revision`, `title`, `characters`, the `assets` referenced by profiles and the base `relationships` without scene turns. It exposes full profiles, including production details, to editors.

Either project may use paged storage. For a paged destination, call `scriptCopyTarget` with `id`, `revision` and `kind: "cast"` to get current characters, base relationships and asset metadata. Add `paged: true` to both preview and apply for that destination. Include a fresh `requestId` UUID on apply to retry a lost response. Reuse it only for the identical request by the same caller while the saved destination revision is current. The returned `project` is a catalog with a revision and an empty `scenes` array. Use the existing scene reader for the manuscript. A storage change or stale revision requires a fresh preview.

Send a selection to `castCopyPreview`. In this example the first character updates an existing role. The second becomes a new character.

```json
{
  "id": "episode-two",
  "revision": 3,
  "sourceId": "episode-one",
  "sourceRevision": 17,
  "characters": [
    {
      "sourceId": "night-shift",
      "targetId": "station-chief",
      "name": "",
      "allowDuplicateName": false,
      "fields": ["voice", "pronunciation"],
      "custom": [],
      "assetIds": []
    },
    {
      "sourceId": "driver",
      "targetId": "",
      "name": "Jo",
      "allowDuplicateName": false,
      "fields": ["description", "portrait"],
      "custom": [0],
      "assetIds": ["driver-call"]
    }
  ],
  "relationshipIds": ["colleagues"]
}
```

All keys are required. The core reads the values from the specified source revision. Both projects must be distinct, active and editable. Both revisions must match their current heads.

- A new character uses the source color. Set `allowDuplicateName` to true only for an intentional name collision. Comparison uses trimmed, NFC-normalized lowercase names, including earlier additions in the same request. Existing characters require an empty `name` and false `allowDuplicateName`. Each source and each existing destination may occur once.
- `fields` can select nonempty `description`, `role`, `age`, `gender`, `aliases`, `occupation`, `goals`, `conflict`, `arc`, `backstory`, `personality`, `voice`, `actor`, `pronunciation`, `notes` and `portrait`. Existing characters also accept `color`. Unselected fields remain unchanged.
- `custom` selects zero-based indices into the source profile's `fields`. A matching normalized field name replaces its value and keeps the local spelling. Blank names, blank values and ambiguous names reject the request.
- `assetIds` appends selected attachments from that profile. A portrait is selected separately. Original bytes are verified against their stored digest. Reuse requires identical digest, name, description, MIME type and size. Different captions on the same bytes remain separate library items.
- Both endpoints of each requested relationship must be selected. An existing directional pair with the same normalized label is a conflict in the selection. Only the base relationship transfers. A character can be selected solely to map an endpoint.

The result contains `project` and `characterIds` in selection order. After inspection send the same request to `castCopyApply`. Use the IDs **from the saved response**. IDs generated during preview are temporary. Apply repeats the checks in the write transaction, creates a single destination revision and leaves the source unchanged. An empty change is rejected. Source identifiers and access grants are absent from the copied profiles.

Limits are 500 selected characters, 500 relationships, 128 MiB of distinct original media counted once per hash, and either 8 MiB for a Full project or 32 MiB for paged metadata. See the [transfer tests](tests/cast_copy.rs).

## Location plans

The main plan uses the existing location `mapId` and scene `pin`. Projects can omit `floors`, `mapMarks` and scene `floorId`. An additional floor has its own `id`, `locationId`, `name` and optional image `assetId`. A scene may belong to a floor before receiving a pin. Omit `floorId` for the main plan. A named floor reference must belong to the same location.

An annotation has an `id`, `locationId`, optional `floorId`, `kind`, `label`, `notes`, `color` and `points`. Its optional `link` pairs a `kind` of `scene`, `character`, `location` or `entry` with an existing `target` of that kind. Coordinates are fractions in [0, 1] measured from the top left. The editor displays percentages.

| Constraint | Limit |
| --- | --- |
| Additional floors | 64 per location and 2,000 per project |
| Annotations | 20,000 per project with up to 100,000 points in total |
| Points per shape | One for a spot, 2–128 for a path, 3–128 for a zone |
| Floor name or annotation label | One line, up to 256 UTF-8 bytes |
| Notes | Up to 4,096 UTF-8 bytes |

Adjacent vertices must differ. A zone needs three distinct points and closes implicitly. Floor names within a location are compared after trimming, NFC normalization and lowercasing. The project size limit still applies.

Editable revisions preserve the plans. Reviewer projections omit additional floors, annotations and scene placements specific to those floors. Runtime choices use the story graph. Drawings never supply conditions or trigger movement. Project templates and world transfers leave project-specific floor layouts and annotations behind.

### Selected location plans

`atlasHandoff` reads an active saved head for an editor. The request requires `id`, `revision`, `locationId`, `floorIds`, `markIds`, `sceneIds` and the booleans `artwork`, `choices`, `links` and `notes`. Use an empty string in `floorIds` for the main plan. Select at least one floor. The request order controls the order of floors. All row IDs must be unique within their respective selections and belong to the requested floors. Omitted scenes are ineligible.

The response has a location name, revision, ordered floors and connections. Within each floor, scenes in script order precede annotations in project order. Keys start at 1 and continue across floors. Each connection gives its source key, destination key and conditional flag. The projection omits choice text, conditions and effects. Enabled links expose the target type and display name. Scene targets must be selected and location targets must match the requested location. No other linked records are traversed.

Each floor allows 250 items, including unplaced scenes. The whole selection allows 2,000 items and 5,000 distinct connections. Requested image placements share a 48 MiB source budget. Repeated placements count toward that budget. File references are verified against stored bytes. Only the editor uses the returned media descriptors to fetch the images. It flattens still images on white and re-encodes them before embedding them in the output, with a 2,048 pixel long edge and a combined limit of 24 MiB for image data URLs. The printable document is limited to 512 sheets and 32 MiB.

## Project templates

A portable `plotema-template-1` document contains `format`, `name`, `description`, `outline`, `start`, `links`, `storylines`, `lineFields` and `worldTemplates`. Scene references are zero-based positions in depth-first outline order. Groups have `type: "group"`, a group `kind`, a title and children. Scene nodes have only `type: "scene"` and a title. The entry position can differ from the first outline position.

```json
{
  "format": "plotema-template-1",
  "name": "Arrival",
  "description": "Two connected scenes",
  "outline": [
    { "type": "scene", "title": "At the gate" },
    { "type": "scene", "title": "Inside" }
  ],
  "start": 0,
  "links": [{ "from": 0, "to": 1, "label": "Enter" }],
  "storylines": [{ "title": "Arrival", "color": "#84cebe", "scenes": [0, 1] }],
  "lineFields": [{ "name": "Voice direction", "kind": "text" }],
  "worldTemplates": []
}
```

- `templateImport { text }` validates UTF-8 JSON, including duplicate keys, unknown fields, reference bounds and the expanded project. It returns the portable document. `templateBuild { template, title }` returns an unsaved project with fresh IDs, blank action paragraphs and unconditional choices. Persist it with `save` or `createPagedScript`. The new project has its own revision history and access list.
- `templateExtract` requires edit access to an active Full or Paged project and a matching `id` and `revision`. A stale revision returns `conflict`. Send `name`, `description`, the localized prefixes `sceneLabel`, `groupLabel`, `choiceLabel` and the booleans `outline`, `names`, `links`, `labels`, `storylines`, `lineFields`, `worldTemplates`. Choice text requires connections. Field definitions retain their types and option labels. World templates carry a name, color and fields. The response excludes source identities, dialogue, translations, private notes and field values.
- For Paged sources the core reads the saved directory and visits scene records only for legacy sections, selected storyline assignments or links. Selected choices retain their full labels when `labels` is true. An oversized outline is rejected in full. With `outline: false`, even a script over 10,000 scenes can supply definitions. The result has one blank scene, no links and no memberships.
- `templateList {}` returns the caller's summaries with `id`, `name`, `description`, `version` and `updatedAt`. `templateGet { id }` and `templateSave { template }` return `{ id, version, updatedAt, template }`. Supply both `id` and `version` to replace an entry. `templateDelete { id, version }` returns an empty object. Concurrent edits require a fresh read before retrying.
- Each principal can store 64 templates. Names and descriptions are limited to 120 and 4,096 UTF-8 bytes respectively. Each choice label allows up to 65,536 bytes including tabs and line breaks. A template fits in 2 MiB and its project must fit the normal project budget. Limits include 10,000 scenes, 10,000 groups, 12 group levels, 20,000 links, 2,000 storylines and 50,000 memberships.

## World continuity

An optional `worldTracks` array belongs to the project. Each track refers to an existing world entry and has 1–64 states. For example, a track on a pass with an optional pickup might look like this.

```json
{
  "id": "custody",
  "entryId": "pass",
  "title": "Custody",
  "notes": "",
  "initial": "office",
  "states": [
    { "id": "office", "label": "At the office" },
    { "id": "held", "label": "With the passenger", "link": { "kind": "character", "target": "passenger" } },
    { "id": "collected", "label": "Collected" }
  ],
  "events": [
    { "id": "take", "blockId": "pickup", "next": "held", "note": "" },
    { "id": "deliver", "blockId": "gate", "expected": "held", "next": "collected", "note": "" }
  ]
}
```

Track IDs, state IDs and event IDs must each be unique across the project within their own collection. State labels must be unique within the track after trimming and lowercasing. The optional state `link` targets a character, a location or another entry. An optional `assetId` references an existing image. Omit unused properties. The limits are 1,000 tracks, 10,000 states and 10,000 events per project, subject to the 8 MiB project limit. Track notes and event notes each allow 65,536 bytes.

Events run in paragraph order with array order as the tie breaker. Each event checks `expected` against the current state and then applies `next` even after a mismatch. At least one of the two is required. An absent `blockId` leaves the event unplaced. These editorial checks never gate a choice. Runtime builds, reviewer projections and world library transfers exclude the tracks.

- Call `worldContinuity` with `project`, `mode` and an optional `trackId`. Mode `outline` skips omitted scenes. Mode `paths` explores available choices from the entry scene with each track evaluated independently. The reply contains `complete`, `results` and `routes`. Each result identifies the track, event and scene, with an empty scene ID for a detached event. Possible issues are `unplaced`, `unreachable` and `mismatch`. The latter includes `actual`, the state observed on a failing visit.
- The optional `success` and `failure` indexes can both be present. Index 0 is the empty route. Follow each `{parent, choice}` backward to 0 and reverse the collected choice IDs to replay the example in paths mode. An incomplete result preserves observations but cannot establish absence. Retry a single track with its own search budget.
- Call `worldContinuityAt` with the same inputs and a `blockId`. In paths mode supply a `path` of choice IDs ending in that scene. Playback overrides `start`, `initial` and `initialValues` are optional. Omit playback inputs in outline mode. Each row in `rows` includes `trackId`, `before`, `after` and ordered `events` with `eventId`, `before`, `after` and `passed`. The optional `origin` on a row or event identifies the last actual change before it, by `eventId` and zero-based visit `step`. Prior visits to the same scene run through their final paragraph.

See the [continuity tests](tests/world_continuity.rs) for guarded choices, cycles, unplaced events, permissions and revision handling.

## World library

Call `worldCopySource` with `id` and the current `revision` of an active editable project. Optional `atRevision` reads an earlier saved version after checking the current head. The reply contains `id`, `revision` of the returned snapshot, `title`, `world` with `templates` and `entries`, `locations`, referenced `assets` and a list of external `targets` with `kind`, `target` and `name`. It includes labels for linked characters, scenes, storylines and variables. Text and assets may be sensitive.

Both projects may use either storage mode. For a paged destination, combine `scriptWorld` with `scriptCopyTarget` at the same `id` and `revision` using `kind: "world"`. The latter returns locations and per-location `mapUsage.pins` and `mapUsage.marks` counts for the base map. Replacing a map retains the coordinates. Show these counts before applying. Add `paged: true` to preview and apply for a paged destination. Use a fresh `requestId` UUID on apply with the same retry rules as cast transfers. The returned `project` contains the revised world, locations and asset metadata. Keep the existing scene and character labels. The empty `scenes` and `characters` arrays in this catalog do not describe the manuscript.

Send the following form to `worldCopyPreview`. Here an incoming template maps to an existing one. The new entry copies one field and links to a new location and an existing character.

```json
{
  "id": "episode-two",
  "revision": 8,
  "sourceId": "season",
  "sourceRevision": 27,
  "templates": [
    {
      "id": "equipment",
      "targetId": "props",
      "name": "",
      "fields": [{ "id": "surface", "targetId": "finish" }]
    }
  ],
  "entries": [
    {
      "id": "clock",
      "targetId": "",
      "name": "Station clock",
      "properties": ["description", "tags"],
      "fields": ["surface"],
      "assetIds": [],
      "links": [
        { "index": 0, "targetId": "" },
        { "index": 1, "targetId": "caretaker" }
      ]
    }
  ],
  "locations": [
    {
      "id": "hall",
      "targetId": "",
      "name": "Ticket hall",
      "description": true,
      "map": false,
      "assetIds": []
    }
  ]
}
```

- Each record pairs a source `id` with a distinct local `targetId` and empty `name`, or an empty `targetId` with a new name. Include each selected entry's template once. New templates require `fields: []` and clone the complete schema with fresh IDs. Existing templates accept explicit one-to-one field pairs. Kinds must agree except for text and long text. List values resolve by unique label after trimming, NFC normalization and lowercasing.
- `properties` selects whole nonempty values from `description`, `aliases`, `tags` and `cover`. Entry `fields` contains source field IDs. Zero and false are valid. A selected cover is attached automatically. A selected location map does not add a separate gallery attachment. Attachments are additive. Media uses the same content and metadata checks as cast transfers.
- Each `index` is a zero-based position in the source entry's links. For a selected entry or location, use an empty link `targetId` to resolve its assigned identity, including forward references and cycles. Otherwise supply a local target of the same kind. Self-links and duplicate targets are invalid.
- The response contains `project`, `templateIds`, `entryIds` and `locationIds` in request order. Send the original request to `worldCopyApply` and keep **only the IDs returned by apply**. The transaction checks current edit access to both active projects, both head revisions, media integrity and the resulting project. Only a nonempty change creates a destination revision. The source is read-only throughout.

Limits are 256 templates, 500 entries, 500 locations, 5,000 links, 128 MiB of distinct files by hash and either 8 MiB for a Full project or 32 MiB for paged metadata. See the [integration tests](tests/world_copy.rs).

## Merging characters

Use `castMergePreview` in a Full project or `previewScriptMerge` in a paged script. Both require editor access to an active project and the exact saved revision. The retained character keeps its ID, name and color. Choose 1 to 100 distinct source IDs.

```json
{
  "id": "episode",
  "revision": 8,
  "keepId": "lead",
  "removeIds": ["operator", "offscreen"],
  "choices": [{"field": "actor", "characterId": "operator"}]
}
```

Start without choices. For each field in `conflicts`, select one of the proposed nonempty values by its character ID and preview again. Inspect the combined `character`, `impact` and `losses`. The paged preview adds `paged.affected`, `paged.cleared`, `paged.clips`, linked asset descriptors and the conflicting relationships, facts and world links. It leaves `affectedIds` and `losses.listeners` empty. Use `scriptCastCounts` with `includeOmitted: true` when comparing identities across the entire manuscript, including omitted scenes.

For a paged review, call `scriptMergeLines` with the same project and character IDs, revision, `query` (up to 512 characters) and `cleared` (true for removed listeners only). A page scans up to 128 scenes and returns up to 64 rows, targeting 1 MiB. Continue with `cursor` set to the returned `next` pair even after an empty page. Stop at null. A revision change invalidates every page.

Apply with `castMergeApply` or `applyScriptMerge`. Send the reviewed selection and choices and set `acknowledge` to true if any connections or aliases will be lost, including a nonzero `paged.cleared`. Include a new UUID `requestId` for the paged write. Retrying the identical request as the same editor recovers the retained profile while that revision is current. The store recomputes the plan, checks reservations, redirects references, preserves source text and linked audio, and reopens affected approvals. Each merge creates one revision. To undo a paged merge, call `restoreScriptRevision` against that exact revision with the preceding `fromRevision`. See the [integration tests](tests/cast_merge.rs).

## Renaming a character

Renaming requires editor access to an active project and the exact saved revision. Send the following payload to `castNameScan` for a Full project or `scriptNameScan` for a paged script. All fields are required. The server reads the project from storage.

```json
{
  "id": "harbor",
  "revision": 8,
  "characterId": "mara",
  "name": "Lea Vale",
  "keepAlias": true,
  "sensitive": false,
  "wholeWords": true,
  "adaptCase": true,
  "forms": [{"from": "Mara Vale", "to": "Lea Vale"}, {"from": "Mara", "to": "Lea"}]
}
```

For a paged script, append the returned `fields` in order. Pass each non-null `next` back as `cursor` alongside the original request, even on an empty page. Each call examines up to 128 scenes or part of the project metadata. A page keeps each matching field intact, adds its `caption` and optional `speakerId`, and reports its combined field size in `bytes`. The final page includes the alias and collision report. Discard incomplete results on cancellation or conflict.

1. Read `collisions` (other characters whose names or aliases match the proposed name), `sharedForms` (zero-based spelling indices used by other characters) and `aliasAdded`. Collisions return character IDs and leave identities separate. Keeping the former name requires it to fit a single alias.
2. Flatten `fields[].matches[]` in response order, numbering every occurrence from zero **before** filtering. Each field has `area`, `kind`, `id`, `field`, original `text` and optional `sceneId`, `parentId`, `blockKind` and `locale`. Each match gives a zero-based `form` index, UTF-16 range `[start, end)` and literal `replacement`. Translations and unchanged matches count toward numbering but cannot be selected.
3. Add `ordinals` in strictly increasing order, for example `[0, 3]` for the first and fourth matches. Call `castNamePreview`, then send the identical payload to `castNameApply` after review. Each call recomputes matches. Rescan after changing any option or on `conflict`. Empty `forms` and `ordinals` allow a display-only rename. Keeping the current name allows wording-only edits. A no-op or invalid selection fails without saving.

For paged review use `previewScriptName` without a cursor. Its `impact` reports reopened `approvals`, recording `pickups` and the number of `tagged` blocks with rewritten text. Send the reviewed payload with a new UUID `requestId` to `applyScriptName`. It returns the updated character sheet. Retrying an identical request as the same editor recovers the receipt while the revision is current. The write checks reservations on changed scenes and commits the profile and all selected wording together. Use `restoreScriptRevision` against that revision with the preceding `fromRevision` to undo.

Up to 24 trimmed, single-line `from` and `to` pairs are allowed, each string 1–256 UTF-8 bytes. The display name accepts 1–1,024 bytes. Set `to` equal to `from` for reference only. Source spellings must be unique after NFC normalization and optional Unicode simple case folding. Whole words protect compound names and allow possessive suffixes. The earliest match wins, then the longest at that position. Replacements never trigger more matches. `adaptCase` preserves uniform upper or lower case.

The [field allowlist](src/search/cast_name.rs) covers script paragraphs, directions, choice labels, scene and outline prose, profile and story descriptions, relationships, objectives, facts and translations. The entire scan is limited to 100,000 matches and 8 MiB of proposed replacement text, even for a small selection. Script replacements inherit common emphasis. Changed performance context can reopen approvals and mark pickups. IDs, assignments, production tags, translated wording, breakdown anchors and issued packets stay intact. See the [integration tests](tests/cast_name.rs).

## Dialogue patterns

`dialoguePatterns`, `dialoguePassPreview` and `dialoguePassApply` require editor access to an active project and the current saved revision. All three read the script from storage. On `conflict`, fetch the latest project and review the affected lines again.

Use `dialoguePatterns` to find expressions a character repeats or shares with another speaker. Only `phrase` is optional in this request.

```json
{
  "id": "p",
  "revision": 1,
  "characterId": "a",
  "compareId": "b",
  "sceneIds": ["s"],
  "listenerId": "",
  "mode": "phrase",
  "width": 2,
  "sort": "repeat",
  "offset": 0,
  "query": "hey",
  "phrase": "hey hey"
}
```

- `sceneIds` lists up to 10,000 distinct existing scenes. An empty array selects none. Explicitly selected omitted scenes count. Occurrences follow script order within the selection.
- `compareId` names a different character. An empty string compares the selected voice with all other assigned speakers together. An empty `listenerId` accepts any audience. Otherwise both groups require that exact listener.
- Each nonblank source dialogue block with an assigned speaker counts as one line. The analyzer extracts Unicode words, lowercases them, normalizes them to NFC and joins them with spaces. Punctuation alone contributes zero words. Patterns never cross a block boundary.
- `mode` selects overlapping windows (`phrase`), the first or last words (`start` or `end`) or all words in a block (`line`). `width` must be 1–5 even for `line`, which ignores it. The other modes require at least that many words.
- `query` filters rows by normalized substring. Use `""` for no filter. `offset` is a zero-based row offset. Each page contains up to 50 rows.

| `sort` | Included phrases | Highest rank first |
| --- | --- | --- |
| `repeat` | At least twice in the main voice | Main count |
| `unique` | At least twice in the main voice and absent from the comparison | Main count |
| `shared` | Appears in both groups | Smaller of the two counts, then their sum |

Ties use ascending normalized phrase order. For example, suppose the main speaker says “Stay now.” and “Hey, hey HEY!” and the other speaker says “Wait.” The second main line has ID `chant`. The two matches overlap, so the phrase occurs twice on one line.

```json
{
  "main": { "lines": 2, "words": 5 },
  "other": { "lines": 1, "words": 1 },
  "total": 1,
  "rows": [{ "phrase": "hey hey", "count": 2, "lines": 1, "otherCount": 0, "otherLines": 0 }],
  "hits": [{ "lineId": "chant", "ranges": [[0, 8], [5, 12]] }]
}
```

`main` and `other` cover all scoped lines. `total` counts matching ranked phrases before paging. Each row distinguishes occurrences from distinct lines. Supply `phrase` to locate an exact normalized pattern for either group, independently of row filtering, ranking and paging. Without it, `hits` is empty. Ranges are zero-based UTF-16 offsets `[start, end)` in the original line, including gaps between words.

The query limit is 512 UTF-8 bytes. Individual words and patterns are limited to 256 KiB. The analyzer allows up to 500,000 distinct main patterns using 32 MiB of normalized phrase text, 100,000 occurrence ranges and an 8 MiB serialized report. Narrow the scope if a limit is exceeded. See the [analyzer and examples](src/dialogue_patterns.rs).

### Nearby repeats

`dialogueEchoes` uses the same project revision and editor access as `dialoguePatterns`. This read-only query checks which lines repeat within earshot. Omit `test` for script order. Supply a saved test ID and version to replay its path against the current revision. A changed test version returns `conflict`. Only the part of the route reached by the replay contributes matches.

```json
{
  "id": "p",
  "revision": 1,
  "test": { "testId": "t", "version": 1 },
  "characterId": "a",
  "compareId": "",
  "listenerId": "",
  "sceneIds": ["s"],
  "includeOmitted": false,
  "width": 2,
  "between": 5,
  "category": "all",
  "offset": 0,
  "edits": []
}
```

- Use the scene, comparison and listener filters from `dialoguePatterns` for both ends of each pair. Every intervening nonblank dialogue block counts toward `between` (0–100), including unassigned speakers and lines outside the filters. Without `includeOmitted`, omitted scenes are skipped in script order. On a replay, omitted scenes visited by the test still contribute to distance, but cannot supply a match.
- `width` selects the minimum number of consecutive matching words (1–5). Zero requires the same complete word sequence. The analyzer uses the same word normalization as `dialoguePatterns`. Pass up to 1,000 proposed replacements in `edits` using the [single speaker format](#editing-one-voice). It checks the proposed wording in memory for every visit.
- For each later line the analyzer keeps the nearest eligible earlier line in each category. `same` requires distinct source lines by the selected speaker. `shared` requires the selected speaker and another voice, in either order. `revisit` pairs two visits to one source line by the selected speaker. Request one category or `all`. Ties use the first matching window in the later line and then the first in the earlier one. The highlighted phrase extends forward while the following words match.
- The response includes `spoken` (all lines counted for distance), `same`, `shared`, `revisit` (counts before category filtering), `total` (filtered count) and `pairs`. Use zero-based `offset` in multiples of 30. Each page has up to 30 pairs with `category`, `between`, `earlier` and `later`. Each end includes `lineId`, `step` (one-based script scene position or replay visit) and `range` (UTF-16 offsets `[start, end)` in the checked text).
- The [analyzer](src/story_tests/echoes.rs) indexes up to 500,000 distinct main patterns totaling 32 MiB. It limits both the indexed windows and the sum of spoken lines and windows across visits to 3,000,000. Narrow the selection or choose a shorter route on overflow.

### Editing one voice

Send complete replacement lines to `dialoguePassPreview`. The returned project keeps the current revision. After reviewing it, send the same request to `dialoguePassApply`. Both commands return the project directly. A prior pattern search is optional.

```json
{
  "id": "p",
  "revision": 1,
  "characterId": "a",
  "edits": [{ "lineId": "chant", "text": "Hey, wait for me!" }]
}
```

Select 1–1,000 distinct, nonblank source dialogue lines by this speaker, including omitted scenes if needed. Each replacement must change the text and remain nonblank. Spaces, tabs and line breaks are preserved. Other control characters are rejected. The combined replacement text and the final serialized project must each fit in 8 MiB.

Apply rechecks the entire batch and saves all edits together. One invalid edit prevents the save. Changed lines retain their IDs, timing, media, tags and relationships. New wording inherits emphasis common to the replaced span. Final source and translation approvals return to review, and recorded lines become pickups. Translation text and original breakdown quotes stay intact. See the [dialogue pass tests](tests/dialogue_pass.rs).

## Cast presence

`castPresence` reads the active project head in an editor session for either storage mode. The project revision and optional test version must match. Omit `test` for script order. For playback, send the key of a saved test. The regression engine uses its starting conditions and follows choices against the current revision. A divergence can still leave later choices playable. Invalid starting conditions produce an empty trace. The command never changes the test or project.

For a paged matrix, fetch the characters in stored order with `scriptCastTable` and the scene headers with `scriptPresenceCatalog`. Begin at offset zero and advance each offset by its actual row count. The first header page includes the outline and storyline beat references. Each batch contains up to 256 scenes. A scene’s `exchanges` lists triples of speaker ID, listener ID and nonblank addressed lines. Multiply by the visit count for a repeated scene. Fetch the selected scene with `scriptScene` to see its text.

To add or remove a listed role, send `saveScriptPresence` with a single character, the distinct scene IDs to change and `listed` set to the desired state. Exclude rows already in that state. The operation rejects duplicates, stale selections, missing roles and reservations held by another writer before publishing a revision. Supply the same UUID and payload to recover a lost response. Use an `actor` cell in `applyScriptCast` to change the performer separately.

- `visits` contains ordered scene IDs, including repetitions. `scenes` holds each visited scene once in script order. Join by `sceneId`. Presentation filters such as `omitted` apply after tracing.
- Scene rows contain `omitted`, `durationMs`, `estimated`, `unassigned` and sparse `cast` entries. The required `person` field indexes the saved revision's character array from zero. Resolve it to the character's stable ID before storing or exporting anything.
- Missing flags and counters mean false and zero. `listed` denotes a scene cast assignment and `shot` a storyboard credit. Nonblank dialogue contributes `lines`, Unicode `words`, `speechMs` and `estimated` for its speaker. An explicit listener other than the speaker gains one `listens` credit. `unassigned` counts nonblank dialogue without a speaker.
- `paired` flags multiple speaking roles with the same nonempty actor name in that scene. Names use collapsed whitespace, Unicode NFC and lowercase. The flag says nothing about simultaneous delivery.
- A test adds `result` with the same outcome and first difference as `storyTestRun`. The report rejects more than 200,000 distinct scene and character combinations or more than 16 MiB of serialized data. It never silently truncates the cast.

## Continuity on a recorded path

Pass `continuity: true` to `scriptPath` to inspect the requested zero-based visit. An interrupted route can still return a fallback menu at the last playable scene. The response omits `continuity` when the requested visit itself is unreachable.

The response arrays `arcs`, `relationships`, `facts` and `tracks` follow the order of `characterArcs`, `relationships`, `facts` and `worldTracks` in the submitted project. Resolve indices against that same project. Each fact contains a sparse map of character IDs to histories. Omitted histories and empty histories retain the initial value.

| Optional field | Meaning |
| --- | --- |
| `prior` | Pair of the earlier event index and its visit. For arcs and relationships this is the last turn. Knowledge and world tracks record the last actual change. |
| `changes` | Indices of turns or actual changes in the current visit, in reading order. |
| `failed` | Pairs of the failed check's index and the index supplying its actual value just before the check. A null second index uses the initial value. |

Each event index starts at zero within its own list of points, turns or events. Both paragraph-based readings allow up to 2,000,000 event evaluations each, including repeats. Exceeding either budget returns `{"limited":true}` in the continuity field and leaves the route report intact.

## Character arc arrivals

`arcPaths` returns `states` sorted by arrival level. Each state has a `value`, a `path` of choice IDs and an optional `fromSceneId` identifying the last earlier turning point. The search targets one scene, including scenes without a turning point. A true `truncated` flag means that other arrivals may exist.

`arcReview` starts at the project's opening scene with the default state. Each entry in `results` contains an `arcId`, a `complete` flag and one record per turning point. Each record contains the `pointId` and an `arrivals` object mapping signed decimal levels to indices in `routes`. Index zero represents the opening visit. For each positive index, follow `parent` to zero and reverse the collected `choice` IDs to replay a shortest example. The point sets its level **after** the arrival is recorded. A return to the same scene can have a different incoming level.

The check explores each arc independently over a shared graph of reachable playback states. A request allows 2,000,000 units for visits, actions and outgoing edges across arcs, up to 50,000 states per search and 50,000 shared route slots including the root. An incomplete arc can still have valid examples. Only an empty result on a placed point of a complete arc proves the scene unreachable. Pass `arcId` to devote a new search to a single arc.

## Relationship turning points

A directed relationship has a starting label and description. Each turn has its own `id`, `label`, `description`, optional `tone` and optional `sceneId`. Turn IDs are unique across the project. A turn label must contain non-whitespace text and fit in 240 Unicode scalar values without control characters. Both starting and subsequent tones can be `warm`, `tense`, `mixed` or `neutral`. An absent tone leaves the tone unspecified.

At most one turn per relationship can refer to each scene. An absent or empty scene ID represents a draft. In playback, use the last placed turn along the visited scene IDs in `trail`, falling back to the starting relationship. A turn takes effect after reading its scene. It changes no flags, variables or choice rules.

`relationshipPaths` reports relationships with multiple possible origins **on entry** to the requested scene. Each element of `variants` has a `relationshipId` and a list of `states`. A state can contain a `turnId` and an example `path` of choice IDs from the project start. An omitted `turnId` means the starting relationship. A turn in the target scene can already apply when a path returns to it. An empty path represents initial entry. An omitted path means the example exceeded the output budget.

By default the search follows the graph without conditions or effects. Supply `relationshipId` to spend the search budget on one relationship and include scenes with a single arrival, even when no turn has been placed. A scene disconnected from the start returns no variants.

Set `playable` to true to check each example against the project’s default starting values. The original structural `path` stays intact. A zero-based `blockedAt` marks its first unavailable choice. A playable detour must have the same last turn on arrival. Arrivals with identical game state and different last turns remain distinct.

| State status | Interpretation |
| --- | --- |
| `playable` | Use `alternative` if present. Otherwise use `path` only if it exists and `blockedAt` is absent. A confirmed detour can exceed the output budget. |
| `locked` | Exhaustive search found no playable route to this particular arrival. |
| `unknown` | A limit prevented a conclusion. |

The structural search stops at 4,000,000 reverse edge visits or 512 reported states. Examples and alternatives share a 32,000-choice budget. Blocked examples trigger a shared search over gameplay states that can lead to this scene, then a separate traversal per relationship. The latter share 2,000,000 node and edge visits with at most 50,000 distinct visits per traversal. When `truncated` is true the result can omit alternatives or example paths. Use `play` directly for a different initial state.

Concurrent edits merge by relationship and turn ID. A collision between two assignments to one scene produces a `$placement` dependency decision. The selected side determines the disputed placements. New turns from the other side can remain unplaced, preserving their text.

## Revision history

The store writes the snapshot, its origin and line index in the same transaction. An account stamp captures the username and display name at save time. Desktop, shared-password and pre-upgrade saves use `desktop`, `shared` and `unknown` respectively. The account that files a checkpoint is recorded separately. Checkpoints label existing revisions and never advance the script head. A name supports up to 80 characters, notes up to 500. The available markers are `blue`, `mint`, `gold`, `rose` and `violet`. Project exports omit this workspace history.

Line history follows a block or choice ID across scene boundaries. Each change includes its revision and categories, the locale tags whose wording changed, and the saved line if present. A client should join entries to history by revision and distinguish a change of wording from a move or approval. Keep the requested revision fixed across pages. On each page, indexed revisions can skip immutable groups already checked for the requested ID. Speaker names and matching lines come from the revision being shown. The page ends after at most 24 examined entries and can end earlier as the scan or response budget is reached. Use the returned cursor regardless of page length. Older databases may return an empty page with a continuation cursor while scanning unindexed snapshots.

A text restore reads the source directly from the saved revision. It requires the same kind of line in the current draft. Restoring a translation affects only its locale. A cue change can also invalidate approvals on its following dialogue. A choice retains its current destination and rules. See the [history](tests/history.rs) and [line restore](tests/line_history.rs) integration tests.

## Merging concurrent edits

1. Send the unsaved draft to `mergePreview` with its original saved `project.revision`. The workspace reads that base snapshot and the latest active revision from SQLite. Both commands require editing access. The draft must have a positive revision older than the current head.
2. Keep the draft unchanged and use the returned `revision` as `latestRevision` on subsequent calls. Each conflict supplies an opaque `id`, a `kind` of `value`, `order`, `delete`, `add` or `dependency`, a string array `path`, three values named `base`, `local` and `latest` with `null` for absence, and an `editable` flag. Send decisions in the `resolutions` array. Each decision has an `id` and `side` of `local` or `latest`. For editable text only, `side` may be `custom` with a required `text` string.
3. Preview accepts partial decisions and shows the latest side for unresolved conflicts. Resolved conflicts remain visible. Inspect the proposed `result` and approval `notices`. An invalid combination produces a `problem` and a null result. Change the decisions or edit the draft and start a fresh review.
4. Call `mergeApply` with the original unsaved draft and the reviewed decisions. The core recomputes the merge, validates the combined project and checks media and permissions in one write transaction. Unknown, duplicate or missing decisions fail with `invalid`. A changed head returns `conflict` and requires a new preview. A successful merge uses the same history rules as `save`. Comments and recording sessions remain independent of revisions.

The [merge engine](src/merge/mod.rs) matches records by ID. Moving a block or choice to another scene preserves concurrent edits to its contents. Translation locale keys compare case-insensitively. Anonymous sequences such as tests in a choice remain a single editable unit. Order decisions preserve separate insertions from both sides while choosing the order of common rows. Some decisions cover dependent references together to prevent a restored scene from losing its lines or an enum index from silently changing meaning.

Paths use IDs in place of array offsets. For example, `["scenes","s","blocks","line","text"]` refers to a line's words. Synthetic path components identify placement (`$scene`, `$parent`), sequence (`$order`), related deletions (`$references`), typed choice logic (`$logic`), map and pin decisions (`$pins`), world field definitions and values (`$values`) and file identity (`$file`). The root outline parent is the empty string. Nested outline order uses tokens such as `scene:s` and `group:chapter`.

The core rechecks approvals against the combined dialogue context. Each notice gives the `lineId`, whether a script approval was reset in `status`, whether the line now needs a `pickup`, and the affected translation `locales`. See [merge examples](tests/merge.rs) and [approval tests](tests/merge_approvals.rs).

## Managed project access

When the server is configured with at least one administrator, it calls `Store::enable_project_access()`. This persists a one-way workspace setting and indexes historical media references in one transaction. Repeating the call is safe. Back up the database before switching modes. Keep credentials outside the database and retain an administrator account. The server checks `Store::is_managed()` at startup. A managed database rejects both `Store::call` and `Store::review_project`, including on a connection opened before the switch.

The server authenticates the user and supplies a trusted `Account` and current directory of public accounts for every managed command. Each account has a `username`, `displayName` and workspace `role` of `admin`, `editor` or `reviewer`. The client cannot choose the principal or stamp a review identity. The core checks permissions and reads data in the same SQLite snapshot. Writes acquire an immediate transaction before checking membership. A grant removed on another connection takes effect on the next request.

### Effective access

Administrators have owner access to all projects. Projects that predate enrollment start at access version 0 with no assigned owner or members. A newly saved project starts at access version 1 with its creator as owner. This also applies to a copy or imported document. Changes to the screenplay, discussion and membership each advance independent versions. Project exports contain no membership or directory information.

| Project access | Available operations |
| --- | --- |
| `reviewer` | List active assigned projects, read their current saved script, read comments, create threads and reply |
| `editor` | Reviewer operations plus script edits, history, restoration, review updates, playback, analysis, translation tools, recording sessions and exports |
| `owner` | Editor operations plus project membership, transfer, archive and unarchive |

Workspace editors can create their own projects and can be reviewers on other projects. Workspace reviewers cannot create projects. A workspace downgrade to reviewer caps even a previously assigned owner or editor grant. Removing an account or changing its username leaves the old grant visible to an owner for cleanup. Names in grants and upload records match the exact stored username. Avoid recycling a username for a different person.

Managed `list` returns only visible projects, with `access` on each summary. Only owners can see archived projects. Use `openProject` to fetch the latest active script and access level atomically. Reviewers may also use `get` with exactly one field, `id`. Every managed `reviewList` includes the current `access`, even when `since` matches. On a downgrade, stop privileged operations. On `forbidden`, close the inaccessible project and refresh the library. Archiving also ends active review access.

### Replacing a membership list

An owner first fetches `projectAccess` and then sends `updateProjectAccess` with the returned version. The following example transfers ownership to a workspace editor and keeps the previous owner as a project editor.

```json
{
  "id": "crossing",
  "version": 4,
  "owner": "Alex",
  "members": [
    { "username": "Sam", "access": "editor" },
    { "username": "Quinn", "access": "reviewer" }
  ]
}
```

The new owner must be a known editor or administrator. Only an administrator can explicitly set `owner` to `null`. Submit each remaining member once. Exclude the owner and administrators, who already have access. Workspace reviewers can receive only `reviewer` grants. A stale version returns `conflict`. Refresh the list before applying a revised change. An owner who transfers a project without retaining membership loses access on the next request.

### Media and backups

For managed uploads, the core records who supplied the actual file bytes, including a deduplicated upload. An editor or administrator can fetch or attach a file they uploaded or one referenced by a current or historical revision of a project they can edit. A project reviewer grant alone cannot grant file access. Checking a hash and saving the referencing revision share the same transaction. An inaccessible hash and a missing hash produce the same error.

Back up the entire workspace database to preserve membership, upload records, media, review history, recording drafts and issued sessions. Restrict direct file access to trusted operators. Project permissions are enforced by the application and do not encrypt SQLite files. See the [access tests](tests/access.rs) and [media tests](tests/project_media.rs).

Workspace backup verification recognizes the earlier schema without the two scene discussion indexes and, for older workspaces, without the source revisions of imported story tests. Both indexes must be present in workspaces with scene reservations. A partial pair or a changed definition fails verification. Verification leaves the archive intact. Opening a restored workspace adds the missing objects. See the [backup tests](tests/workspace_backup.rs) and [recovery procedure](../../docs/hosting.md#backup-and-recovery).

## Comparing a returned manuscript

Editors can request `draftSource` with `{"id":"quay","sourceRevision":12}`. Omit `sourceRevision` to read the current revision. The first page carries the title, cast names and aliases. Each page supplies the active `revision`, requested `sourceRevision`, zero-based scene `offset`, total scene `count` and up to 128 consecutive scenes. Send the same revisions and increase `offset` by the returned scene count until complete. Restart on a revision conflict. The projection omits production detail and translated text. Compare the opaque `reviewKey` on a scene, paragraph or choice to detect changes outside the displayed wording. Never save a projection as a project.

`draftPreview` accepts the current `id` and `revision`, a saved `fromRevision` and a regular incoming `draft`. The two saved revisions can use different storage formats. For results over 200,000 rows, append each base index in `removed` to `rows` as a removed line with null incoming index and method. These rows leave production content intact. Preview with selected `picks` and `insertions` to inspect approval and recording impact. Include the returned additions stamp when committing placements.

`draftApply` rechecks selections, saved review version, route impact and scene reservations in one transaction. Include a fresh UUID `requestId` and reuse it only to retry that exact submission. The response is the updated project for regular storage and `{id, revision, updatedAt}` for paged storage. A receipt cannot undo or acknowledge another editor’s later revision.

## Editorial review

Each workspace keeps a separate discussion for each saved project. A comment leaves the script revision, its update time and its undo history untouched. Restoring an earlier script preserves the entire discussion, including references to removed passages. Archived projects reject review reads and writes until restored to the library. The error is `forbidden` in managed mode and `not_found` otherwise. Unmanaged servers can use `Store::review_project(id)` to read only the latest unarchived script for a reviewer.

Review events and the original text they quote stay in the workspace database. Back up the database to preserve them. Project copies, imports and exports start without discussion history. Treat the database as sensitive even after removing a passage from a script.

### Adding a note

All three writes include the project `id` and a fresh UUID `requestId`. Named sessions derive the display name and optional `authorId` from the signed-in user. Desktop and shared-password callers supply a self-reported display name in `author`. An assignee is a label and grants no permissions.

For a project-wide list, send `reviewList` with `{"id":"project-id","overview":{"status":"open","query":"","offset":0}}`. The response replaces `threads` with `overview`, containing the total `matches`, zero-based `offset`, `pageSize` (40) and summary `rows` in most recently updated order. `status` accepts `open` (default), `high` (open high-priority), `resolved` or `all`. Search accepts up to 160 characters and matches posts, authors, assignees and saved anchor context. The preview shows the latest matching post or the opening message. For paged scripts use the returned `position` and `sceneId` to open the scene, then request its threads and select `threadId`. Regular projects have no scene position in these results. Clear `since` when changing scope, query, filter or offset. The two scopes cannot be combined.

The following `reviewCreate` payload selects the first four UTF-16 code units of a block in saved revision 7.

```json
{
  "id": "crossing",
  "requestId": "c79ab7cc-bbeb-4178-a5fa-b3ea9c2caece",
  "author": "Alex",
  "anchor": {
    "revision": 7, "sceneId": "dock", "kind": "block", "targetId": "last-line",
    "start": 0, "end": 4
  },
  "body": "Does the pilot know the name of the ship yet?",
  "assignee": "Sam",
  "priority": "high"
}
```

Flush pending edits before creating or moving a note. The anchor must refer to the current saved revision, checked again under the write lock. The core fills in `sceneTitle`, `speaker` and `text` from that snapshot. The text is the scene title for `scene`, full paragraph for `block` or button label for `choice`. Scene anchors require `targetId` equal to `sceneId`. Blocks and choices must belong to the given scene. Omit both offsets to discuss the whole target. Only a block accepts a selection. Use zero-based UTF-16 offsets into the original saved text, with an exclusive end. The selection must contain non-whitespace text and cannot split a surrogate pair.

### Polling and concurrent edits

`reviewList` returns the script `revision` and a project-wide review `version` starting at zero. Pass that version as `since` on the next poll. When it matches, keep the previous thread list. This response omits `threads` and reads only the counters, even if a script autosave changed the revision. Otherwise the default result includes all threads in descending order of last activity. Supply `sceneId` for the threads currently attached to one scene. Each thread carries its own integer `id`, `version`, `anchor`, `priority`, `assignee`, `resolved` and chronological `events`.

The initial note creates thread version 1. Every subsequent event increments both the thread version and the project's review version. Replies require an open thread. Multiple reviewers can append replies concurrently without supplying a version. Each `reviewUpdate` requires the current thread version, so an unseen reply prevents a stale resolution.

| Update action | Extra fields | Effect |
| --- | --- | --- |
| `resolve` | None | Close an open thread |
| `reopen` | None | Open a resolved thread |
| `assign` | `assignee` | Set a display label or clear with an empty string |
| `prioritize` | `priority` | Set `normal` or `high` |
| `reattach` | `anchor` | Move the thread and retain the prior snapshot as `previousAnchor` on the event |
| `accept` | Current script `revision` | Apply one pending suggestion |
| `decline` | None | Close a suggestion without changing the script |
| `acceptBatch` | Current `revision` and `items` in place of a single thread ID and version | Apply a selection in one script revision |

In a paged script, `overview.pending` counts pending wording suggestions across the current filter. To open the full selection, send the same filter as `proposals` instead of `overview` to `reviewList`. This scope ignores the page offset. It returns matching pending `threads` with replies and a read-only `context` containing the relevant passages in script order, speaker names, emphasis and approval flags. Directions retain enough information about the next paragraph to flag pickups. Translated text, scene notes and unrelated paragraphs are omitted. Missing passages remain in the thread list for review. Narrow the filter if the projected scene data exceeds 32 MiB.

Start a new selection with no `since` value. While it is open, keep the initial revision and passages fixed and compare thread versions on refresh. Reopen after a revision change, even if the review cursor is unchanged.

Editors can submit 1–128 distinct pending suggestions to `reviewBatchPreview`. Each result line has `kind`, `sceneId`, `targetId` and the complete proposed `text`. Send the same revision and ordered items with a review identity and `action` of `acceptBatch` to `reviewUpdate`. The server recomputes the result, checks every thread version and writes one acceptance event per thread in the same transaction. A successful retry returns the saved revision even after later edits. For paged acceptances the receipt contains `threadId` and `paged` with `id`, `revision` and `updatedAt`. Refresh the affected scenes by ID. Both single and batch acceptance verify the original speaker, paragraph type, cue extension, choice destination and full source text by stable line ID. A reservation conflict on any affected scene prevents the entire batch.

All ranges on a paragraph refer to the unchanged original text and use UTF-16 offsets. Adjacent ranges may touch. Overlapping ranges, multiple edits to a whole paragraph or choice, or a combined result that is blank, unchanged or exceeds 256 KiB are rejected. A scene move is safe if the original paragraph type, speaker ID or choice destination and complete text still match.

Events include `action`, `author`, optional `authorId`, Unix milliseconds in `createdAt` and a `body`. The body records the note or reply, the new assignee or priority, or an empty string for other actions. The event sequence determines order when timestamps coincide.

Retry a write with the original payload and request ID after an uncertain network result. A committed retry returns the original thread ID without duplicating an event, even after the script or discussion has advanced. Reusing an ID with different content, editing a stale anchor or thread version, or replying to a resolved thread returns `conflict`. Refresh before making a new decision.

Display names and assignees are single lines of up to 128 UTF-8 bytes. Messages accept up to 16 KiB after trimming and may contain tabs and line breaks. The original target text can occupy up to 256 KiB. Each project permits 10,000 threads, 50,000 total events and 32 MiB of serialized thread headers and events, including prior anchors. A failed operation leaves all counters and events unchanged. See the [review tests](tests/reviews.rs) for concurrent connections, storage failures and archive recovery.

## Story bible and media

The [story bible types](src/bible.rs) are optional extensions. Existing documents retain their structure. IDs remain stable across renames and reordering. Each collection has unique IDs and beat IDs are unique across storylines.

| Field | References and constraints |
| --- | --- |
| Project `storylines` | Titled, colored arcs with a summary, status and ordered beats. Each beat can refer to an existing scene by `sceneId`. |
| Project `locations` | Named locations can use an image asset as `mapId` and list other files in `assetIds`. |
| Project `relationships` | Each link connects two distinct character IDs through `from` and `to`, with a label and description. Optional fields include `tone` and an array of `turns`. |
| Project `assets` | Each entry has its own `id`, `name`, `description` and the file metadata returned by `putAsset`. Multiple entries may reference one file. |
| Character `profile` | Optional biographical, story and performance notes, ordered custom `fields` with `name` and `value`, image asset ID `portrait` and related `assetIds`. Blank custom fields are valid drafts. |
| Scene links | Optional `storylineIds`, `castIds`, `assetIds`, `locationId` and map `pin`. Both coordinates `x` and `y` range from 0 to 1 inclusive. |

Use `assetLinks` for a single undoable draft edit. Send the current `project`, a `target` asset ID and a nonempty list of `links`. Each link specifies a `kind` and an `id`. Omit `source` to append the target to the galleries of selected `character`, `scene`, `entry` and `location` records. This preserves existing portraits and maps.

Supply a different `source` asset ID to replace only matching uses with a file in the same category. The three categories are image, audio and document. The same four record kinds update matching gallery references and matching portrait, cover or map fields together. If both IDs are in a gallery, the earlier slot wins. Additional kinds are `floor`, `state` (include the track ID as `owner`), `panel` and `cue` (include the scene ID as `owner` and use the panel or block ID as `id`). Timing, offsets and map annotations are preserved. Unknown, duplicate or stale uses reject the whole edit. The result is a validated project with the original revision and both asset records. Save it through the normal project workflow.

To detach selected uses in a draft, send `source`, `detach: true` and the selected `links`. Omit `target`. This clears matching primary and gallery references on the selected records. Detaching an audio cue clears its file offset and preserves its duration and gap. The asset remains in the library even when no links remain.

For a paged script, preview existing uses with `scriptLinkPage` using `assetId`, `replace: true` and the current `id` and `revision`. Send the same selection to `saveScriptLinks` with `detach: true` and `expected` equal to the selected count. Omit both `target` and `upload`. The server checks the count, revision and affected scene reservations before committing one revision. Reuse the same `requestId` when retrying a lost response.

Optional single references may be empty strings. Arrays of references must contain distinct, known IDs. Names and titles are single lines of 1 to 1,024 UTF-8 bytes containing at least one non-whitespace character. Colors use `#rrggbb`. The 8 MiB project size limit includes metadata and excludes media content.

1. Send each file to `putAsset` using standard padded base64 without a data URL prefix. Decoded files are limited to 6 MiB each. Accepted types are `image/png`, `image/jpeg`, `image/webp`, `audio/mpeg`, `audio/wav`, `audio/ogg`, `application/pdf` and `text/plain`. Documents share the `document` filter in `scriptAssets`. Text must be nonempty UTF-8. Among ASCII control characters, only tabs and line breaks are allowed. PDFs must start with a PDF 1.x or 2.x header and end with the EOF marker apart from trailing ASCII whitespace. These are file format checks only. Clients should offer explicit downloads and keep documents out of embedded media players. The core checks [format signatures](https://mimesniff.spec.whatwg.org/#matching-an-image-type-pattern) and looks for Opus, Vorbis, Speex or FLAC at the start of the first [Ogg packet](https://www.rfc-editor.org/rfc/rfc3533#section-6). Playback depends on the client decoder.
2. Keep the returned file metadata in the project. Each lowercase SHA-256 hash identifies one workspace file. Projects and historical revisions reuse these bytes. Removing an entry leaves its file available to earlier revisions. Uploaded files also remain if the user abandons the edit.
3. Use `getAsset` once per distinct hash to include media in a backup. Core JSON exports include metadata only. For a transfer, import and validate the metadata, upload the files in the destination workspace and then save. The save transaction checks the hash, media type and byte count of every declared file. A missing file rejects the entire save. See the [transfer and migration tests](tests/bible.rs).

## World templates and entries

The optional project field `world` contains ordered `templates` and `entries` arrays. A template defines a record type, such as a vehicle, organization or event. An entry can leave any custom fields unset. For example, the following project fragment records a ferry with an unknown passenger capacity.

```json
{
  "world": {
    "templates": [
      {
        "id": "vessel", "name": "Vessel", "color": "#83cfc6",
        "fields": [
          { "id": "capacity", "name": "Passengers", "kind": "number" },
          {
            "id": "drive", "name": "Propulsion", "kind": "list",
            "options": [{ "id": "wind", "name": "Sail" }, { "id": "steam", "name": "Steam" }]
          }
        ]
      }
    ],
    "entries": [
      {
        "id": "ferry", "templateId": "vessel", "name": "North Star",
        "description": "The last boat across the river.", "aliases": "", "tags": "ferry",
        "status": "draft", "values": { "drive": "steam" },
        "links": [{ "kind": "scene", "target": "crossing", "label": "first seen in" }],
        "assetIds": []
      }
    ]
  }
}
```

The example assumes the project contains a scene with ID `crossing`. Links are directed. A pair of entries can refer to each other. Each entry can target a given combination of `kind` and `target` once. The allowed kinds are `scene`, `entry`, `character`, `location`, `storyline` and `variable`. An entry cannot link to itself. Resolve all references before deleting their targets. A cover is optional. When specified, `cover` must identify an image included in that entry's `assetIds`.

| Field kind | Stored value |
| --- | --- |
| `text`, `paragraph` | String |
| `number` | Integer from −1,000,000,000 through 1,000,000,000 |
| `switch` | JSON boolean |
| `list` | ID of an option declared on that field |

Use field IDs as keys in `values`. Omit missing keys. This keeps blank entries distinct from explicit values such as 0 and `false`. Only a list declares `options`, with 2 to 64 choices. Using IDs lets a list change labels or order while preserving selected values. The editorial `status` accepts `draft`, `review` and `final`.

The project permits 256 templates, 64 fields per template, 10,000 entries and 100,000 directed links in total. The 8 MiB project size limit still applies. Template IDs and entry IDs must be unique within their respective collections. Field IDs are local to each template and option IDs to each list. Names must be nonblank single lines of at most 1,024 UTF-8 bytes. The core compares trimmed lowercase names for uniqueness across templates, within a template's fields, within each list's options and among entries using a particular template. Aliases and link labels may be empty and accept at most 1,024 UTF-8 bytes. Tags accept up to 4,096 bytes. These three fields are single lines.

### World records in a paged script

Project editors can open the same templates and entries with `scriptWorld`. Send `id`, `revision` and an initial `offset` of zero. The first response includes a `catalog` with the world records, asset metadata, non-scene link targets, protected continuity owners and counts of external references by entry ID. Each page supplies up to 2,560 scene targets in `rows`. Advance the offset by the number returned until it reaches `total`. Keep the same revision for every page. Discard incomplete results on conflict. Scene targets carry the ID, title and sequence number. The manuscript and media bytes stay out of this response. The paged header shares its 32 MiB budget with other project metadata.

To save, send `saveScriptWorld` with the project ID, revision and five arrays. Include complete replacement records in `templates` and `entries`, explicit IDs in `removeTemplates` and `removeEntries`, and only new attached file descriptors in `assets`. Retain existing record IDs. Supply a fresh lowercase UUID in `requestId` to recover a lost reply by repeating the identical request. The receipt contains `id`, `revision` and `updatedAt`.

The server validates the resulting catalog in one operation. Include updates to any entries that would otherwise point to missing templates, fields or destinations. Removing an entry detaches its map annotations, breakdown elements and links from continuity states. Delete its own continuity tracks first. A stale write leaves the saved project unchanged.

To suggest scene links, call `scriptWorldMentions` with `id`, `revision`, `offset` (initially zero) and the entry's current `name` and `aliases`. Draft names are allowed. Each response covers at most 512 scenes and stops after the first scene reaching 4 MiB of cumulative scene data. Advance by `scanned` until `total` is reached, even on a page with no matches. Each row has a zero-based `position`, scene identity, a short `text` excerpt and an optional `block` or `choice` ID. Search order is title, heading, synopsis, paragraph text, then choice labels. Notes and translations are excluded. Filter out already linked scene IDs using the current draft. Suggestions never change the project. Confirm links explicitly and save with `saveScriptWorld`.

Use `scriptWorldCsv` with `id`, `revision` and ordered entry `ids` for the same spreadsheet from the saved revision. Save local edits before exporting.

### Paged location plans

Request `scriptWorld` with `atlas: true`, the current project ID, revision and a zero-based offset. The initial catalog also includes locations, floors, marks and the cast directory under `atlas`. Each page contains up to 256 scene summaries. Advance by the actual row count. The summaries carry placement, production numbers, synopsis, cast including listeners and choice destinations with availability flags. They omit dialogue, production notes, translations and rule bodies.

Use the same `saveScriptWorld` command and request ID for one atomic edit. Add an `atlas` object with arrays for `locations`, `floors`, `marks`, `removeLocations`, `removeFloors`, `removeMarks` and `placements`. Include only changed records and explicit removal IDs. When reordering, include all surviving floor IDs once in `floorOrder`. Each placement replaces the location, floor and pin of one scene by ID. An ID alone detaches that scene. Moving a marker to the main map removes its floor ID. Supply the updated world links, marks and placements when deleting a location. The server clears affected chronology, objective and continuity references and checks scene permissions and media before publishing.

Use `atlasHandoff` on the saved revision in either editor. Choose floors, marks and scenes explicitly. A selected scene keeps its original production number or manuscript position. If the project changes, review the new selection before exporting.

### Character knowledge and world continuity in paged scripts

Pass `continuity: true` to `scriptWorld` for the editorial view. Use the same revision for every page and advance the offset by the number of scenes received. Each scene includes its exits and numbered excerpts for the paragraphs used by facts or state changes. Optional `anchor` includes one additional paragraph by ID. The first page carries facts, tracks, character labels, image references, locations and the starting scene. This view cannot be combined with `atlas`.

Use `scriptContinuityLines` with `id`, `revision`, `query` and an optional `scene` ID to find paragraphs for a new or moved event. The search compares the complete text, speaker name, line ID and paragraph number. Follow `next` as `cursor` while it is present, including on empty pages. The returned `lineIndex` is zero-based within its scene. Save the paragraph ID on the event.

For a draft report, send `scriptContinuityCheck` with `id`, `revision`, `kind` and `query`. For character knowledge and world continuity choose `knowledge`, `knowledgeAt`, `worldContinuity` or `worldContinuityAt`. Use the corresponding check parameters in `query`, replacing `query.project` with the four arrays `facts`, `removeFacts`, `tracks` and `removeTracks`. Provide complete records for changes and IDs for removals. Empty arrays check the saved version. Rust resolves the script and rules from the verified revision and checks drafts without saving.

Commit those same four arrays under `continuity` in `saveScriptWorld` with empty world edit arrays. Save world records and map changes separately. The order of operations on each paragraph follows the event array of its fact or track. A stale revision must be refreshed before saving.

### World spreadsheet

`worldCsv` returns entries in project order. Pass an `ids` array to select rows in a specified order. Duplicate and unknown IDs reject the request. An empty selection or a project with no entries produces only the base header.

The first thirteen columns are `entry_id`, `template_id`, `template`, `name`, `status`, `aliases`, `tags`, `description`, `links`, `asset_ids`, `assets`, `cover_id` and `cover`. Links include target kind, current name, ID and any label. Multiple references share a cell with one per line. Linked items resolve even if excluded from the selected rows.

The remaining columns use `Template / Field` headings, escaping literal slashes and backslashes in names. Only templates represented by selected rows contribute fields. Columns follow template and field order. Missing and unrelated values produce blank cells. Lists show the current option name. The same UTF-8, quoting and formula protection rules apply as for dialogue CSV. Use JSON for lossless transfer and revision history to restore earlier definitions.

The writer checks the minimum table size before expanding sparse rows and enforces the 64 MiB limit as it resolves links and names. For an oversized export, select entries from fewer templates per request. See the [world tests](tests/world.rs).

## Outline and entry point

The optional project field `outline` is an ordered array of scene references and groups. For a project whose scenes are `prologue`, `arrival` and `crossing`, the following fields place two scenes in a chapter and start playback at the second scene.

```json
{
  "outline": [
    { "type": "scene", "id": "prologue" },
    {
      "type": "group",
      "id": "ch1",
      "kind": "chapter",
      "title": "The river",
      "summary": "The team reaches the ferry.",
      "children": [
        { "type": "scene", "id": "arrival" },
        { "type": "scene", "id": "crossing" }
      ]
    }
  ],
  "startSceneId": "arrival"
}
```

Each group must have a unique group ID, a nonblank single-line title of at most 1,024 UTF-8 bytes, a summary string and a children array. Both the summary and the array can be empty. Supported kinds are `folder`, `chapter`, `act`, `episode`, `sequence`, `quest` and `conversation`. A project can contain up to 10,000 groups and 12 nested group levels.

Reading the outline depth first must visit every scene exactly once in the same order as `scenes`. Update both fields together when moving, inserting or deleting scenes. Grouping and reordering leave choice targets unchanged. Projects without an outline retain their flat scene order. The existing scene `section` field works with either structure.

Set `startSceneId` to an existing scene ID to keep the entry point fixed across scene moves. Omit it to start at the first scene in script order. If an edit removes the entry scene, choose a new one or remove the field in the same edit. JSON export, import and SQLite snapshots preserve the outline and entry point. See the [outline tests](tests/outline.rs).

## Objectives

The optional `objectives` array holds up to 1,000 objectives with up to 10,000 stages across the project. Objective and stage IDs share one unique namespace. Each title is a nonblank single line of at most 1,024 UTF-8 bytes. An objective has `title`, `published`, author `notes` and an ordered `stages` array, which may be empty. Optional `characterId`, `locationId` and `storylineId` links must identify an existing item or be empty.

Each stage has a working `title`, journal `text` of up to 65,536 UTF-8 bytes, `notes`, an `outcome` of `active`, `completed` or `failed`, a `mode` of `all` or `any`, and a `requires` array. The array may reference up to 64 distinct earlier stages in that objective. A `trigger` names a `kind` of `scene` or `choice` and an existing `target` of that kind. Omit the trigger for an unplaced draft. The editor permits blank journal text and prerequisites on terminal stages so writers can revise an incomplete sequence.

Only the objective title and stage text provide journal wording. Each accepts the same optional `translations` map as choice labels. Saving changed source wording sends inherited final translations back to review. A historical restore preserves that revision's approvals. JSON project exchange and snapshots retain all authoring fields, including private objectives. Screenplay exports exclude objectives.

Three-way merges match stages by ID even across objectives. Trigger kind and target move together. Incompatible changes to prerequisite mode and membership use a single `$requires` decision. When a deletion conflicts with a reference, choosing deletion can leave the edited stage as a draft. Publishing concurrently edited private wording needs an explicit `$published` or `$objective` decision. The merged order must still satisfy every prerequisite. Translation review notices carry `objectiveId` and the objective or stage ID in `lineId`. See the [objective tests](tests/objectives.rs).

### Paged objective editing

Request `scriptWorld` with `objectives: true`, `id`, `revision` and an initial `offset` of zero. The first page carries `catalog.objectivePlan` with the objectives, optional start scene and names of linked records. Each page supplies up to 512 scene summaries, decision captions, destinations and the language tags used on that page in `locales`. Advance the offset by the received row count until `total`. Keep the same revision for every page. The summaries omit dialogue and rules and cannot replace a scene.

Use `saveScriptWorld` with empty `entries`, `templates`, `removeEntries`, `removeTemplates` and `assets` arrays. Include `objectives` with `changed` (complete changed objectives in insertion order, each with its ordered stages) and `removed` (objective IDs). Retain IDs on edits. A save validates links, triggers and prerequisites against that revision. Reuse the same `requestId` and body to recover a missing acknowledgement.

For a rehearsal, send the saved revision and `stageId` to `storyTestSuggest`. An empty path means the opening scene triggers the stage. A null path with `complete: false` means the search reached a limit. Pass a returned path to `scriptPlay` with the same revision, an empty start, default values and `history: true` to retrieve captions and journal progress.

## Story logic

Every connection is explicit. An empty label represents a plain continuation. A scene without outbound choices is an ending.

Flags begin false by default. For a condition, `key` requires the flag to be true and `!key` requires it to be false. As an effect, `key` turns the flag on and `!key` turns it off. A blank condition always passes. A blank effect changes nothing. Names are case-sensitive and permit Unicode letters and numbers, periods, underscores and hyphens. Invalid conditions never pass. Invalid effects are ignored. Both produce a diagnostic.

### Conversation topics

Use ordinary scenes for a conversation. Each question can lead to an answer scene whose continuation points back to the menu. Leave a repeatable exit available if players should always be able to leave. A scene with outgoing choices that are all disabled is blocked.

```json
[
  { "id": "ask", "label": "Ask about the ship", "target": "answer", "condition": "", "effect": "", "once": true },
  { "id": "press", "label": "Ask who sailed", "target": "crew", "condition": "", "effect": "",
    "prior": { "mode": "all", "tests": [{ "choice": "ask", "taken": true }] } },
  { "id": "leave", "label": "Leave", "target": "street", "condition": "", "effect": "" }
]
```

By default a choice is repeatable. `once: true` disables the choice after its first successful use in a run. A `prior` group requires 1–32 tests on distinct other choice IDs anywhere in the project. Set `taken` to `true` for a previous selection or `false` for a choice never selected. Use `all` for conjunction or `any` for alternatives. All conditions read the state before selection. The history group, once limit, flag and variable rules must each pass. The run starts with empty choice history even when starting midway through the script. Replaying a shorter path also rolls back its later decisions.

Renaming or moving a choice preserves its ID. Remove references before deleting the choice. Line history classifies changes to these options as `rules`. Concurrent edits to a prior group are resolved as a unit. Project JSON keeps the exact predicates. CSV and screenplay notes give readable labels with stable IDs. Runtime builds with excluded scenes replace individual references to excluded choices with constant results. See the [conversation tests](tests/topics.rs).

### Variables and choice rules

The optional project array `variables` accepts up to 1,000 definitions. Each needs a unique `id`, a `name`, a `description` string, a `kind` and an integer `initial` within its domain. Names must be nonblank single lines of at most 1,024 UTF-8 bytes. The core compares trimmed lowercase names for uniqueness. All rules refer to IDs, so renaming a variable preserves the logic. Remove or replace all references before deleting a definition.

| Kind | Domain and required fields | Test operators | Effect operators |
| --- | --- | --- | --- |
| `number` | Inclusive integer `min` and `max` between −1,000,000 and 1,000,000, with `min < max` | `eq`, `ne`, `lt`, `le`, `gt`, `ge` | `set`, `add` |
| `switch` | 0 for off or 1 for on | `eq`, `ne` | `set`, `toggle` |
| `enum` | Zero-based index into `options`, an ordered array of 2 to 64 distinct names following the same naming rules | `eq`, `ne` | `set` |

Omit bounds for switches and enums. Only enums accept `options`. Their order matters because stored values refer to positions. For example, a project can declare two variables as follows.

```json
{
  "variables": [
    { "id": "trust", "name": "Trust", "description": "", "kind": "number", "initial": 1, "min": -2, "max": 3 },
    { "id": "route", "name": "Route", "description": "", "kind": "enum", "initial": 0, "options": ["Road", "Ferry"] }
  ]
}
```

This choice requires the `key` flag and enough trust. Boarding clears the flag and selects the ferry.

```json
{
  "id": "board",
  "target": "crossing",
  "label": "Board the ferry",
  "condition": "key",
  "effect": "!key",
  "logic": {
    "mode": "all",
    "tests": [{ "variable": "trust", "op": "ge", "value": 2 }],
    "effects": [{ "variable": "route", "op": "set", "value": 1 }]
  }
}
```

The optional `logic` object accepts up to 32 tests and 32 effects. The legacy flag condition must pass in both modes. In `all` mode every test must pass. In `any` mode one passing test is sufficient. An empty test list passes in either mode. All tests read values before the choice takes effect. Each effect must target a distinct variable. Tests and `set` require an integer within the variable's domain. A signed `add` accepts −1,000,000 through 1,000,000 and clamps the result to the declared bounds. A `toggle` flips a switch and requires `value` to be 0. Unknown IDs, unsupported operators and additional rule fields fail validation. The core never executes script text.

### Playback and analysis

To reproduce a problem, supply the project revision, optional start scene and initial state, and the exact sequence of choices. For example, `"initial":["key"]` and `"initialValues":{"trust":2}` make the example choice available. The flag array accepts positive names only. Each overridden variable must exist and its value must be in range. The remaining variables start at their declared defaults. A run can contain up to 100,000 steps and 100,000 initial flags.

Playback rejects illegal paths. The returned `trail` includes the starting scene and every subsequent visit. The `values` object maps every variable ID to its current integer value. The `lastChanges` array lists actual changes from the final step in effect order, for example `[{"variable":"route","before":0,"after":1}]`. It is empty before the first step and after an operation that leaves all variable values unchanged. Replaying a shorter path recomputes prior values without changing the saved project.

Each unavailable choice appears in `blocked` with its `id` and original `condition`. Choices with `logic`, `once` or `prior` also report `flagBlocked`. For typed logic, `failed` lists zero-based failing test indices and is empty when the group passes. A failing history group adds `priorFailed` with indices into its own tests. A spent one-use choice adds `consumed: true`. When the path has selected choices tracked by these guards, `taken` lists their distinct IDs in sorted order. Flags and playback overrides affect only that request. See the [logic tests](tests/logic.rs).

Analysis starts at the project entry point with no active flags, empty choice history and each variable at its declared initial value. It explores exact combinations of scenes, selections, flags and variable values that can affect conditions. The analyzer skips writes to values that no choice ever tests. It can discard selected IDs once every scene that reads them lies behind the current strongly connected component. It follows the reverse graph from endings to find paths with no possible exit. A loop with an available exit is valid. Incomplete drafts can be saved with empty paragraphs, missing speakers, invalid flag expressions or unreachable scenes. Broken ID references and duplicate line IDs are rejected.

- Exploration stops at 50,000 states, 250,000 transition checks or a copying budget of two million tracked selections, active flags and nondefault variable entries. When `complete` is false, reachability and ending counts are lower bounds. The analyzer suppresses conclusions that require exhaustive exploration.
- `words` counts Unicode word segments in script blocks. It excludes titles, notes, choices and speaker names. This is an estimate, particularly for languages that require dictionary-based segmentation.
- A project may contain 1 to 10,000 scenes, up to 100,000 blocks and choices combined, and at most 8 MiB of compact UTF-8 JSON. Input files are limited to 8 MiB and generated text exports to 64 MiB. IDs use ASCII alphanumerics, periods, underscores or hyphens, up to 128 bytes. Project titles, scene titles and character names must be nonempty single lines up to 1,024 UTF-8 bytes.

### Reproducing an analysis issue

When an issue has a `witness`, its integer value indexes the report's shared `routes` array. Index 0 is valid and represents the initial state. The first slot is `null`. Every other slot contains a choice ID in `choice` and an earlier slot number in `parent`. For example, the following excerpt describes a problem reached by ringing a bell and then boarding a ferry.

```json
{
  "issues": [
    { "sceneId": "boat", "code": "blocked", "message": "A reachable state has no available choice.", "witness": 2 }
  ],
  "routes": [null, { "parent": 0, "choice": "ring" }, { "parent": 1, "choice": "board" }]
}
```

Walk from `witness` to 0 via `parent`, collecting each `choice`. Reverse this list to obtain the playback path, here `["ring", "board"]`. Call `play` with that path and the same project snapshot, omitting `start`, `initial` and `initialValues`. This reconstructs the full flags and variable values, including changes to values that never affect conditions. Reanalyze after edits or revision changes.

| Issue | What the shortest route demonstrates |
| --- | --- |
| `blocked` | A state in this scene where all outgoing choices fail. Other visits to the scene may still allow progress. |
| `noExit` | A state in this scene from which no ending can be reached. A loop may still offer playable choices. |
| `neverAvailable` | The first reachable state of this scene. The issue's `choiceIds` lists, in author order, only the choices that fail in every reachable state of the scene. The full analysis establishes that conclusion. |

Equal-length routes use author order. A proven `blocked` state keeps its witness on an incomplete traversal. A cutoff suppresses `noExit`, `neverAvailable` and `unreachable` conclusions. Unreachable scenes and editorial checks have no witness. The response omits `routes` if no issue needs one. Prefixes are shared and unrelated branches are excluded. The route table is bounded to 50,000 slots and 8 MiB of compact JSON. The longest path contains 49,999 choices, within the playback limit.

## Production breakdown in paged scripts

Call `scriptWorld` with `id`, `revision`, `offset` and `breakdown: true`. Advance the offset by the returned row count until it reaches `total`. Each page holds up to 512 scene headings. The first page includes `catalog.production` with the elements, tags, cast names and outline, plus `catalog.world` with display names and aliases. Use `scriptScene` for the text of an individual sheet. Keep all reads at one revision.

Send unsaved changes to `scriptBreakdown` as a sparse draft. This example checks the positions of all stored tags.

```json
{
  "id": "project-id",
  "revision": 12,
  "draft": { "elements": [], "removeElements": [], "tags": [], "removeTags": [] },
  "query": { "kind": "breakdownCheck" }
}
```

- `breakdownCheck` returns the current scene and one-based paragraph number (`line`) for surviving paragraphs. Text offsets are zero-based UTF-16 code units.
- `breakdownSuggest` accepts `elementId`, optional `sceneIds` and an optional `phrase`. The parallel `matches` and `contexts` arrays hold up to 1,000 proposed anchors and surrounding excerpts. Review `truncated` before using the results.
- `breakdownReport` takes tag `ids`, a `format` of `sheets` or `csv`, and explicit `notes` and `quotes` flags. It uses the proposed draft. `breakdownChanges` compares saved revisions across both storage formats.

For a save, pass the draft object as `breakdown` to `saveScriptWorld` with the original revision, a unique `requestId` and empty world edits. Include complete changed elements and tags, and IDs for removals. Retry a lost reply with the same request. The server verifies each new or moved anchor against the stored scene and rejects the whole edit on a mismatch. A tag awaiting repair can still receive a new quantity or note. See the [breakdown tests](tests/breakdown.rs).

## Dialogue production

### Paged dialogue

Call `scriptDialogue` with the current saved revision and editor access to an active paged project. Set `omitted` to true to include omitted scenes. The order follows the script. Only dialogue blocks qualify. A literal `query` of up to 160 characters searches source text and the requested translation using canonical normalization and lowercase matching. Use the same `lineFilter` fields as `scriptPage` for speaker, listener, both directions, voice, locale and translation status. Omit `kind` or set it to `dialogue`. The table retains dialogue IDs for empty source lines.

If the grid advertises `productionViews`, request `catalog: true` separately to read scene IDs and titles in batches of 640. Start at offset zero for the character names and production field definitions. Advance by the number of scenes received until you reach `total`. Keep the same revision throughout.

For a saved or temporary layout, supply `production` with the dialogue view's `settings`, a BCP 47 `collation` locale and display strings `onLabel` and `offLabel` for switch values. Match `query` to the view's search (up to 256 characters) and `lineFilter.locale` to its language. Put all other filters and sorts in `settings`. The server validates references and orders the entire filtered result before paging. Use the same view for resume, IDs, paste and CSV. To produce a custom report, send the ordered column IDs in `csv.columns`. Omitting `columns` keeps the standard translation CSV format.

Read `rows`, `offset`, `pageSize` and `total` from the response. Grid offsets start at zero and must be multiples of 40. Each row has a stable line `id`, `sceneId`, zero-based scene `position`, optional `productionNumber`, omission state, speaker and listener IDs and names, source text, direction, status, voice, assignee, tags and section. Translation fields apply only when requesting a locale.

Each page lists the nearest editable dialogue IDs outside the page as `previousEditable` and `nextEditable`. Both respect the current filter and skip omitted scenes even when those scenes are visible. A null value means there is no editable line in that direction. Earlier hosts omit these fields. To continue editing after a save, use the next line's ID as the resume anchor and confirm it is present and editable in the returned page.

To return after editing a script, send the new saved revision, previous filters and page offset with `"resume":{"anchor":"line-17","lineIds":["line-5","line-23"]}`. The optional anchor locates the page containing that line. If absent or no longer in the view, the previous page is clamped to the last available page. Use an empty array when nothing was checked. The response gives the new `offset`, the filtered `total`, and `unavailable` IDs from the selection in request order. By default this lookup returns no dialogue text. Read the resulting page at the same revision. If the grid advertises `resumePage`, set `resume.includePage` to true to receive the resolved grid in `page` with the validation result. The grid contains all matches on that page, including unchecked lines. For a new filter, omit the anchor and set the offset to zero. With several batches of IDs, request the page only with the last batch. Keep exports disabled until the user resolves any missing, omitted or filtered selections. Never retry a lost selection as an export of all lines.

For CSV output add `"csv":{"bytes":0}` to the first request. Optionally add a nonempty array of unique matching `lineIds` inside `csv`. A stale, unknown or filtered-out ID fails the request. Each part returns `text`, `count`, `total` and cumulative UTF-8 `bytes`. Append the text verbatim, advance `offset` by `count` and send the returned byte count in `csv.bytes`. Keep the selection, filters and revision identical. The first part includes the UTF-8 byte order mark and header. Stop when the cumulative row count reaches `total`. Each part ends at a row boundary after 512 lines by default or after reaching 1 MiB, whichever comes first. If a grid response advertises `csvMaxRows`, the client can request a different row limit by setting `csv.maxRows` to an integer from 1 through that value (currently 8,192). Always advance by the actual returned count. Check the 64 MiB total limit and discard every part if a request fails.

When previewing `{"change":{"translation":{"locale":"fr","status":"final"}}}` for selected `lineIds`, `previewScriptDialogue` counts placeholder mismatches in `placeholders`. If the count is positive, current hosts also return `firstPlaceholderId`, the first selected mismatch in script order, skipping omitted scenes. Older hosts may return only the count. To open a correction, verify the ID belongs to the selection and read `scriptDialogue` again at the preview revision with that ID as `resume.anchor`. After editing, preview the batch at the new revision. `applyScriptDialogue` rechecks every selected line and rejects the whole batch on a mismatch.

### Editing production fields in a paged script

A grid advertising `productionFields` supports the same field definitions as a Full project. Call `scriptLineFields` without `lineIds` for the schema editor. The result includes `revision`, `fields`, `total` paragraphs and a `counts` object keyed by field ID. Each entry contains `filled`, `mixed` and an `options` map of counts by list item ID. Unused fields have no count entry. Use `saveScriptLineFields` with the full ordered array of definitions, keeping field and option IDs stable. Renames and moves preserve existing values. Removing a used field, changing its type or removing a referenced option fails even when only an omitted scene or an action paragraph uses it.

For value edits, pass a nonempty array of unique dialogue IDs to `scriptLineFields`. Verify `total` against the requested count and block the edit if `omitted` is nonzero. A populated field has a `value` only if all selected rows share it. Confirm replacement of existing values across multiple lines. Send the exact selection with a change such as `{"values":{"studio":"east","ready":false,"priority":0,"notes":null}}` to `previewScriptDialogue`. Use a list option ID for a list field. An omitted key leaves its value untouched. Only an explicit null clears the value. The empty string is valid text.

Check the preview for a nonzero change count, the expected selection, no omissions and no size limit. Submit the same edit to `applyScriptDialogue`. Both writes recheck the revision and permissions. Line edits also check reservations for every affected scene. Use a fresh lowercase UUID in `requestId` on either write and resend the same request if its response is lost. A conflict requires a fresh read and review.

### Production metadata

The optional scene field `section` groups scenes under a single-line name up to 1,024 UTF-8 bytes. Blocks may have a `meta` object. All its fields are optional, so older JSON and SQLite snapshots retain their original structure.

| Field | Meaning and constraints |
| --- | --- |
| `listener` | Character ID or empty string. Clear references before removing that character. |
| `direction` | Performance notes up to 16 KiB |
| `assignee` | Free-text label up to 512 bytes. This does not grant permissions. |
| `tags` | Comma-separated string up to 4 KiB |
| `status` | `draft`, `review` or `final`. Inherits the scene status when absent. |
| `voice` | `pending`, `recorded` or `pickup`. Defaults to `pending`. |
| `translations` | Up to 128 language tags, each holding `text` up to 64 KiB and a required `status` using the same editorial values. |

Language keys such as `ja`, `pt-BR` and `zh-Hant-TW` accept a two-to-eight-letter ASCII language code followed by optional hyphen-separated alphanumeric subtags of one to eight ASCII characters. Each tag may have at most 64 bytes. Case-only duplicates are rejected. This validates the shape of the key without checking a registry of languages.

### Recording sessions

Each recording command uses the active project's `id`. Managed workspaces require project editor or owner access, including for previews and downloads. Drafts, issued packets and take logs live in separate SQLite tables. They never enter the script, project exports, copies or revision history. Restoring a script leaves them intact. Archiving temporarily blocks all recording commands.

Use fresh nonzero, hyphenated UUIDs for drafts, sessions, reads and takes. A read identifies one performance of a dialogue line. Multiple variants can use the same source `lineId`, each with a distinct `readId` and variant label. The following plan requests a timed English source line with a cue.

```json
{
  "alias": "Night crossing",
  "role": "Navigator",
  "brief": "The engine has just stopped.",
  "locale": "",
  "fps": 24,
  "picture": "Cut 4",
  "reads": [
    {
      "readId": "2055860a-a352-4d5a-8d75-18be403afd53",
      "lineId": "arrival",
      "cueId": "distant_horn",
      "direction": "Quietly, still listening.",
      "listener": "Pilot",
      "variant": "Near",
      "sync": "timed",
      "inTime": "01:02:06:04",
      "outTime": "01:02:08:12"
    }
  ]
}
```

All plan fields are required. An empty `locale` uses source words. Otherwise each line and cue needs a final dialogue translation in that locale. Omit a cue with `cueId: ""`. Source cues accept dialogue, action or a parenthetical. All issued lines must have the same assigned speaker. Use `free`, `timed` or `lip` for `sync`. Free reads may leave both timecodes empty. Otherwise supply ascending non-drop-frame `HH:MM:SS:FF` timecodes at 24, 25, 30, 48, 50 or 60 fps.

1. Save work in progress with `recordingDraftSave`. Set `version` to 0 for creation and use the returned version for later updates or deletion. A draft can have empty reads, incomplete timing and a blank `speaker` or a project character ID. Nonempty line and cue IDs must resolve. Each draft summary has `draftId`, `name`, `version`, `revision`, `updatedAt` and `total`. Draft names are single lines of up to 1,024 UTF-8 bytes.
2. Save the script, then preview and issue against its exact head revision. Preview resolves the selected words and cue, scene ordinal and filename. Review all explicit fields for sensitive information before sharing. Only the performer packet reaches HTML and delivery CSV. Those downloads exclude private line IDs, character IDs, working notes and takes.
3. Keep the issued `sessionId` for later retrieval. Issuing freezes the packet without deleting the draft. Repeating the same request returns the current session, even after the script changes. Reusing the ID with a different plan or revision returns `conflict`.
4. Read `recordingGet` after saving script changes. Each session includes `summary`, original `plan`, private original `speaker` ID, frozen `packet`, `currentRevision`, `changes` and `logs`. The summary gives `sessionId`, `alias`, `role`, `locale`, original `revision`, `createdAt`, `version`, `total`, `selected` and `pickups`. The last three fields count reads. The `changes` map compares saved revisions for each read ID. Reasons can include `missing`, `speaker`, `text`, `translation`, `cue`, `direction`, `listener` and `scene`. An empty array indicates no detected change. Changes leave pickup decisions to the director.

#### Private take log

Session versions begin at 1. Submit the latest version with every `recordingLog` mutation. On a conflict, retrieve the session and review changes before resubmitting. A read missing from `logs` has no takes, selection or pickup. Each present log holds `takes`, `chosen` and `pickup`. All timestamps use Unix milliseconds.

| Action | Required fields | Effect |
| --- | --- | --- |
| `take` | `takeId`, `actual`, `note` | Append one take with server-assigned `createdAt`. Empty wording and notes are valid. Retrying the identical request with its original version returns the current session. |
| `choose` | `takeId` | Select one existing take for this read. An empty string clears the selection. Pickup stays unchanged. |
| `pickup` | `reason` | Set a trimmed reason for another recording. Blank clears the pickup while preserving the choice. |

Use `recordingExport` with `format: "log"` only for the production team. This CSV retains the source line ID, delivery filename, every take's actual wording and note, and the selection. The pickup reason appears on the first row for each read. A read without takes receives one row. The same spreadsheet formula guard applies as for dialogue CSV.

#### Updating the script after recording

For `recordingApply` and `recordingAudioLink`, send a fresh UUID as `requestId` for each new action. Repeat an interrupted request with the identical payload and account. A receipt can recover only the exact current revision. Linking already matching audio can return the unchanged revision. Keep the current undo history in that case.

For a paged script, these actions return a bounded selection for the issued plan. To receive that same shape after undo or redo, include `recordingSessionId` with `restoreScriptRevision`. The selection uses the restored script and original read IDs. A missing session or failed projection rolls back the restore. The session, log and choice of takes remain independent of script revisions.

To update voice statuses with `recordingApply`, review the saved session and submit the selected dialogue line IDs once each. The command checks project access, current script revision and session version in one write transaction. Refresh both views on `conflict`. The stored plan, packet and session summary must agree on the locale. The request cannot override it.

The source language uses `meta.voice` and `timing.audioId` as before. Translated dialogue uses the optional `meta.voiceTracks` map with up to 128 lowercase language tags per line. Each entry has optional `voice` (pending, recorded or pickup) and `audioId` (a project audio asset ID). A missing track means pending without audio. Language matching ignores ASCII case, so a session for `pt-BR` writes only `voiceTracks["pt-br"]`. Existing projects require no migration. Upgrade readers of the workspace before storing these fields, as old clients reject unknown metadata.

For `recordingAudioLink`, choose at most one read for each line. Send `fit: false` for translations. The server verifies the final wording of the translation and preserves all source timing. To replace a pickup, link the selected clip before confirming it. Each translated use in `assetLinks` and in a paged media selection is a `cue` reference with an additional lowercase `locale`. Omitting the locale selects the source. Editing a final translation or replacing its clip through the library reopens the corresponding recorded track for a pickup. Changing an audio asset’s content hash under the same ID reopens the recorded source and translations that use it, including on merge. Renaming a file leaves its performances intact. The recording queue filters the issued language. The general script search and runtime audio policy continue to use source status.

Every selected line must still match its original words and speaker, with no change reasons on any variant. The `direction` comparison includes the trimmed text of the immediately preceding parenthetical in that scene. A pickup request on any variant sets the current language’s voice status to `pickup`. Otherwise every variant needs a chosen take to set `recorded`. An unknown, duplicate, ineligible or already up-to-date line rejects the entire request without adding history. Unselected lines do not block the operation.

A successful batch creates one script revision. It preserves all other metadata, source and translated words, recorded wording, notes and session versions. The script contains only the resulting voice statuses. No private session or take IDs are attached.

Plans allow 2,000 reads. Each plan, performer packet and session log has an independent 8 MiB compact JSON limit. Each read permits up to 128 takes. Actual wording allows 16,384 UTF-8 bytes. Notes and pickup reasons each allow 4,096 bytes. These fields allow tabs and line breaks. A project can hold 2,000 drafts and 2,000 issued sessions, each collection limited to 512 MiB of compact data before compression. See the [recording integration tests](tests/recording.rs) and [packet projection](src/packet.rs).

## Planning a playable path

`planPath` searches a validated working draft. It requires editing access and writes nothing. Supply up to 32 ordered `stops` and up to 32 exclusions in `avoid`. Each item identifies one existing scene or choice. Include at least one stop or set `ending` to true to require a scene with no outgoing choices. Locked choices alone do not make an ending.

```json
{
  "stops": [{"scene":"gate"}, {"choice":"depart"}, {"scene":"train"}],
  "avoid": [{"choice":"express"}],
  "ending": true
}
```

Include the project alongside those fields. By default, the first scene counts as an arrival. For a continuation pass `prefix: { route, scenes }` using the exact history through the selected visit as described under `scriptPath`. The prefix must still play. Its starting overrides, decisions and effects carry forward. Only new departures and arrivals count toward the stops and exclusions. A choice followed by its destination can satisfy two successive stops. Two consecutive occurrences of the same scene require two visits.

The reply contains `outcome`, the number of discovered `states`, new choice IDs in `path` and zero-based visits in `steps` for the matched stops. Each step locates the arrival for a scene or the departure for a choice, counting the prefix. Append the new IDs to the original decisions for playback.

- `found` gives a shortest solution by decision count. Ties follow choice order.
- `unreachable` means no complete path meets these requirements.
- `limit` is inconclusive. The search caps work at 50,000 states, 250,000 transitions, two million copied state entries and 100,000 decisions including the prefix.

For either unsuccessful outcome, the reply includes a shortest example for the most leading stops matched before the search ended. An empty path can be a success at the entry point. Check the outcome before using it.

For a paged script, editors can call `scriptPlanPath` with `id`, `revision` and the same `stops`, `avoid` and `ending` fields. The search uses the verified menus and starting state of the saved script. It rejects caller-supplied `project` and `prefix` fields. The reply adds `revision` to the four result fields above. Read the planner catalog and request the path at the same revision. On `conflict`, reload the catalog and run the search again.

To replay a result through `scriptPlay`, send that same `id` and `revision` with `route` containing `start: ""`, `initial: []`, `initialValues: {}` and the returned `path`. Use the same route with `storyTestSave` to capture a test. Playback with `history: true` and saved tests accept up to 10,000 choices.

## Checking a script path

`scriptPath` checks a draft against a fixed sequence of visits. It requires project editing access and does not write a revision. Pass `project`, a `route` with the same four fields used by story tests, the expected scene IDs in `scenes` and a zero-based `visit`. Include the starting scene and every repeat. The scene list must have exactly one more entry than `route.path`, with up to 100,000 decisions. An empty start uses the project's current entry.

- `through` is the index of the last visit reached through the expected choices. Each step checks the choice ID, source, requirements and destination before applying its effects.
- `stop` is null on success. A changed or missing starting scene returns `start`, `through: -1` and a null menu. Otherwise the first failed decision at `route.path[through]` yields `missing`, `moved`, `locked` or `redirected`. Invalid initial overrides on a matching start fail validation.
- `menu.visit` is the requested visit or the last playable one if the interruption comes earlier. The menu exposes `available`, `blocked` and `values` as in `play`. The cost of returning a menu is independent of the number of earlier visits to the same decision. Use `play` with the corresponding prefix to inspect the journal. Use story tests to compare saved outcomes.

Set `details: true` to include state on arrival in `menu.details`. Indexes are zero-based. The member is absent by default. When a path stops early these fields belong to `menu.visit`, never to an unreachable visit.

- `valueSteps` maps each variable changed on the way to this visit to the source visit of the last choice that changed it. A missing key means the current value still comes from the starting state. Resetting to a default counts as a change. A clamped or redundant write that leaves the value unchanged does not.
- `flags` maps flags currently on or previously changed to `{ on, step }`. An initial flag still on without a change has a null step. A missing flag is off and has never changed.
- `journal` lists triggered stages as `{ id, step, outcome }` in firing order. The step is the arrival visit, including 0 for stages reached at the start. A choice event and the destination it leads to share an arrival step.

For example, after the first decision sets a flag and advances a stage, requesting visit 1 returns flag step 0 and journal step 1. Compare two paths by inspecting one visit on each. Include only decisions strictly before the returned visit when counting previous selections.

For a paged script, editors can call `scriptStoryPath` with the active `id`, `revision` and `test: { testId, version }` from `storyTestList`. This read checks both versions and resolves the recorded route and expected scenes in one transaction. Each saved test allows up to 10,000 decisions. The response contains only `revision`, `through` and `stop` with the same interruption rules as `scriptPath`. A changed test or project returns a conflict. Checking the path leaves both unchanged.

To inspect visit `i` of that test, require `0 <= i <= through` and a paragraph in `scenes[i]`. Send `scriptContinuityCheck` with `kind` set to `knowledgeAt` or `worldContinuityAt`. Use the same revision, continuity edits and paragraph ID in both readings. For character knowledge, select the same `characterId`. For `mode: "paths"`, include the first `i` choice IDs in `path`, preserve `initial` and `initialValues`, and include `start` when nonempty. For `mode: "outline"`, omit the playback fields. Earlier visits run to completion. The last actual change is identified by `origin.eventId` and the zero-based `origin.step`. Resolve its paragraph through the matching event and use the original `lineIndex` from `scriptWorld` for the displayed number.

To compare two saved paths, keep both complete routes and scene lists from `storyTestList`, including repeated visits and any interrupted suffix. Request `scriptComparePaths` with `id`, `revision`, `tests` containing two distinct `{ testId, version }` objects in display order, `side` (0 or 1) and the zero-based `visit` on that side. Each read requires editing access and checks the active script revision and both test versions in one transaction. The core obtains the route and expected scenes from the saved test. On `conflict`, refresh the tests and comparison catalog before comparing again.

The reply adds `revision` to the `scriptPath` result with `details` and `continuity` enabled. When a path stops before the requested visit, `menu` describes the last verified arrival or is null if the start changed. The reply omits `continuity` for that unreachable visit. Resolve history indices using the comparison catalog from the same revision.

## Beat coverage

`beatCoverage` validates the draft and requires editing access. It leaves the revision unchanged. All queries use the opening scene and default state. The analysis respects conditions, effects, past choices, one-use choices and repeat visits. Only a scene with no choices finishes a path.

Supply up to two distinct terminal scene IDs in `endingIds`. The response has `complete` and `results` in storyline and beat order. Each row has `beatId` and `cells`. The first cell covers all endings. Following cells cover the requested endings in order. For a placed beat, `always`, `sometimes` and `never` describe occurrence on completed routes. `noEnding` means no completed route in scope. An unattached beat yields `unplaced`. Finding a path both with and without the beat proves `sometimes` even in a partial search. Other inconclusive results use `unknown`.

For a paged script, send only `id` and the current saved `revision` to `scriptBeatCoverage`. It requires editing access and returns the same summary as `beatCoverage` with no filters. Each row has one cell covering all reachable endings. The search uses the saved opening scene and default state. Arrival counts scene and paragraph beats even in omitted scenes. A choice beat counts only when the path takes that choice. Match the results to the visible page by `beatId` and discard them when the revision changes. A stale request returns `conflict`.

To inspect one cell, supply a placed `beatId` and zero or one IDs in `endingIds`. The response has `complete`, `status`, `withBeat` and `withoutBeat`. Each example is a list of choice IDs suitable for `play`, or null if none was found. An empty list reaches an ending at the opening scene. A focused ending drops branches with no structural route to it before evaluating choices. The examples are shortest within the explored graph.

The summary propagates separate presence and absence flags for up to 64 distinct placements at once over the guarded state graph. The propagation budget is 12 million node and edge visits across batches. A focused search retains both histories per state and reconstructs examples only for the requested beat. An absent example in an incomplete report cannot prove absence across all routes.

## Storyline pacing

`storyPacing` and `pacingCsv` validate the supplied draft, require editing access and leave the revision unchanged. Without `path`, each non-omitted scene appears once in script order. Pass `path: { route, scenes }` with the same route and expected scene IDs as `scriptPath` to measure a particular sequence. Include the starting scene and repeated visits. An omitted scene still counts when the path visits it.

`storyPacing` returns the following fields.

- `sequence` contains zero-based indices into `project.scenes` in verified visit order. On interruption, `stop` gives the same reason as `scriptPath` and the sequence ends before the failed transition. Otherwise `stop` is null.
- `scenes` follows project order. Each record contains `visits` across the sequence, `words` and `durationMs` for one visit, and `estimated` if any cue uses an estimate. Words come from Unicode word boundaries in source block text. Duration is the scene timeline length.
- `total` accumulates visits, words and duration, including repeats. Its `estimated` flag covers visited scenes only.
- `tracks` follows `project.storylines` order. Each record has the same totals for linked visits plus distinct `scenes` and placed `beats` reached. A direct link and any number of beats in the same scene count as one appearance per visit.

`pacingCsv` requires a known storyline and a complete, nonempty sequence. CSV positions are one-based. `position` follows visit order and `script_position` follows project order. `start_ms` is the sum of earlier visit durations. `linked` reports coverage for this visit and `beats` counts the selected storyline's beats placed in the scene.

For a paged script, editors can read `scriptStoryPacing` with `id`, `revision` and `storylineId`. Omit `test` for script order or pass `test: { testId, version }` from `storyTestList` for a saved path. Each request checks the active revision, editing access and any supplied test version. The core resolves the route and expected scenes from the saved test. The result uses the same timing and counting rules as `storyPacing`. A choice anchor counts in script order or on a verified exit through that choice. A stopped path proves no exit from its last visit.

- The report includes `revision`, `total`, `stop`, the selected `track` and ordered `visits` through the last verified arrival. Each visit contains its zero-based script `position`, `words`, `durationMs`, `estimated`, `direct` for an explicit scene link and `beats` reached on this visit. Gaps and repeats remain visible. Distinct beats and scenes count once in the track totals.
- Add `positions` with up to 40 script positions to request labels. The response has `revision` and sorted, deduplicated `scenes` containing `position`, `id`, `title`, `number` and `omitted`. This reads the directory without recomputing pacing.
- Alternatively add a zero-based `visit` in the verified sequence and optional `offset` to inspect its beats. The result has `revision`, `offset`, `matches`, `pageSize` (40) and `rows`. Each row includes the beat's `id`, `title`, zero-based `index` in the storyline and line or choice `anchor` (null for a scene placement). No response contains manuscript paragraphs, notes or beat descriptions.

## Scene sequences

Editors can call `beatSequencePreview` with `id`, `revision` and `sequence`. For example, the following sequence places an unassigned beat and a new beat in the same scene, then continues to the original destination.

```json
{
  "anchorId": "port",
  "before": false,
  "route": { "kind": "through", "choiceId": "ferry", "targetId": "bank" },
  "scenes": [{
    "title": "The broken seal",
    "heading": "INT. WHEELHOUSE - NIGHT",
    "synopsis": "Nora recognises the handwriting.",
    "beats": [
      { "kind": "existing", "id": "letter" },
      { "kind": "new", "storyId": "trust", "title": "The promise", "description": "Nora promised to stay." }
    ]
  }]
}
```

A `script` route leaves the graph alone. An `extend` route requires an ending. Both take only `kind`. Connected routes require `before: false`. Each scene needs a nonempty list of beats. Existing beats must be unplaced and distinct within the entire request. The service appends new beats to their storylines in request order and deduplicates each scene's direct storyline links.

The preview returns `draft`, `tests` and `stamp`. For a connected sequence, `tests` contains the before and after journeys from the same suite. For script order alone the array is empty. Send the same request with the returned `stamp` to `beatSequenceApply`. The stamp covers the project revision, complete sequence and any test versions reviewed. A conflict requires a fresh preview. Apply returns the saved project. Only IDs in the saved project are permanent.

## Scene lead-ins

`sceneLeadIns` takes a validated draft `project` and a destination `sceneId`. It requires editor access and makes no changes. The analyzer starts at the story entry with the default values. It uses the playback rules for flags, variables, previously taken choices and once-only links.

For a paged script, send `id`, `revision` and `sceneId` to `scriptLeadIns`. The response contains the same analysis under `report` and a `project` index for scene titles, speakers and relevant choices. To read dialogue and action, send the same `id` and `revision` with up to 128 strictly increasing, zero-based scene `positions` to `scriptLeadCues`. Each row includes the scene ID, position and source blocks. A batch can end early after 2 MiB of readings. Continue with the remaining positions. Restart the comparison if the revision changes.

The response contains `complete`, `examples` and `routes`. Each example gives two indices into the shared route table. Follow `parent` from `witness` back to the null root at slot 0, then reverse the collected choice IDs to replay the example. `departure` points to the first choice after the last scene with dialogue on that route. It is a slot on the witness path, including the witness itself for a direct entrance.

```json
{
  "complete": true,
  "examples": [{ "witness": 2, "departure": 1 }],
  "routes": [null, { "parent": 0, "choice": "ask" }, { "parent": 1, "choice": "enter" }]
}
```

- The example above leaves the question, crosses a silent scene and enters the destination. If nobody has spoken, the first choice is the departure. For the opening itself, the initial example has both indices set to 0. An unreachable scene can have two empty arrays.
- Each distinct pair of departure and final choice IDs gets one shortest playable witness. Ties follow choice order. The last nonblank source dialogue counts even without an assigned speaker. A speaking scene replaces the earlier context on departure. Actions and blank lines preserve it. Returning to a scene can therefore yield a new example.
- Find unconfirmed entrances by subtracting witnessed final choice IDs from the choices targeting the scene. A missing example when `complete` is false is inconclusive. All returned witnesses remain playable for the supplied snapshot.
- The [search](src/graph/lead_ins.rs) bounds its route table at 50,000 slots and output at 8,192 examples. It also uses the shared limits of 250,000 attempted transitions and 2,000,000 state entries copied.

### Splitting a shared approach

Pass `variant: true` and `fork: { path, keep }` to `sceneInsertPreview`, `sceneInsertImpact` and `sceneInsertApply`. Both arrays contain complete choice IDs from the default story opening to `targetId`. The last choice in `path` before the common suffix is `choiceId`. It must be absent from `keep`. Both paths must have an entrance before the suffix. The suffix must cover 1 to 64 silent scenes. The selected walk may visit each copied scene, including the reply, only once.

Use the returned stamp, set `insert.choices` to the single entrance and supply one title per shared scene in `insert.copy.transitions`, in traversal order. The reply uses `insert.title`. Text edits refer to the original reply's block IDs. The preview and impact calls leave the stored project untouched. Impact returns a remapped `path` for playback against its temporary `draft`. Discard those temporary IDs after the preview.

The service replays both original routes and checks the two revised destinations. It routes the entrance into a contiguous sequence of copies. Each step follows the selected choice in its copy. Other exits retain their destinations except for self-loops. History checks inside the copies use the corresponding new choice IDs. External rules and existing tests keep their original references. Review test failures before applying the edit in one revision.

## Choice conditions

`choicePaths` accepts a validated project snapshot and an existing `choiceId` in that snapshot. A draft can include new choices, variables and scenes. The operation requires editor access and writes nothing. It starts at the project entry with default values and evaluates the choice on arrival at its source, before applying its effects.

- `states` counts distinct scene and reduced state pairs visited by a breadth-first search. The search skips branches that cannot lead back to the source. It retains later visits to the same scene when state differs. The search limits are 50,000 states, 250,000 attempted transitions and a copy budget of 2,000,000 state entries. Check `complete` before concluding that a scene or condition result is unreachable.
- `available` and `locked` count distinct combinations of individual check results for each outcome. Raw values with the same check results share a combination. Counts include combinations without a retained example.
- Each entry in `examples` contains `allowed`, `checks`, `values`, `priorPass`, `variablesPass` and a route `witness`. The two group results respect their respective all or any mode. `values` gives the numeric value for each variable test in declaration order. There is one shortest example per retained combination, with ties in choice order and an independent cap of 64 for each outcome.
- `checks.flag` records whether the flag requirement passes, including negation. `checks.unused` is false only for an already consumed single-use choice. `checks.prior` and `checks.tests` give individual results in the order of `prior.tests` and `logic.tests`. `possible` has the same shape, with each result combined by logical OR across every discovered combination. It is null if the source was never reached. True entries can come from different visits.
- `routes[0]` is null. Follow each `{parent, choice}` from the witness index back to zero and reverse the collected choice IDs to get a path for `play`. Witness zero represents an empty path. A locked example still reaches the scene that owns the choice.

## Story tests

All story test commands take a project ID in `id` and the current saved project `revision`. The revision pins the operation to the editor's visible snapshot. Tests live in SQLite and are shared by project editors. A reviewer cannot read or modify the test list. A mismatched head or test version returns a conflict. An archived project cannot run or update tests.

Use `storyTestPlan` with a focus of `choices`, `scenes`, `endings`, `guards` or `continuity`. The planner reruns the full suite from the project's default start, excluding cases with explicit starting scenes, flags or variable overrides. The `custom` count identifies these exclusions. The `failed` count covers only normal runs. Their playable prefixes count towards observed coverage, even if the recorded expectations no longer match.

- For the first four modes, each target in `targets` has a `kind` of `scene`, `taken`, `allowed` or `denied` and a scene or choice `id`. A target is `covered` when a current replay demonstrates it. It is `found` when a replay or the bounded search demonstrates it. Only conclude that an unseen target cannot be reached from the normal start when `complete` is true.
- In `continuity`, each target has `kind` set to `met` or `mismatch` and a nested `rule` with `kind` (`arc`, `fact` or `track`), parent `id`, `eventId` and `expected`. Resolve the event within its parent. Each rule gets a positive target even when detached. A completed search omits impossible mismatches. During a partial search, treat targets without evidence as unconfirmed.
- Continuity coverage follows the recorded scenes up to the first unavailable or redirected visit. Each owner is explored independently against the guarded player state. The planner merges common prefixes of the first paths to each outcome, then replays each selected path against every owner to find additional hits. Cycles can witness both outcomes of one rule.
- For a proposed path with conflicting visits, `mismatches` maps the decimal target index to the first `actual` value and an optional `origin` containing the prior event `id` and zero-based `step`. These indices refer to the full target array. Saving a continuity proposal returns the current `run.continuity` for the added cases. The route baseline and the live rules remain independent.
- Each proposal in `rows` includes a default-start `path` of choice IDs and `hits` containing zero-based indices of all previously uncovered targets that this path exercises. Count the union across selected rows. The parallel `visits` array gives the first zero-based visit witnessing each hit. For a taken choice this is its source menu. The cost is the path length in steps, `observations`, and `bytes` plus the UTF-8 byte length of the trimmed, JSON-escaped name excluding its enclosing quotes.
- The search keeps one shortest prefix per guard state and retains edges returning to known states for choice coverage. Greedy selection favors the greatest additional coverage, then fewer steps, then choice order. Each preview offers at most 16 recordable paths. Reachable targets can remain outside the proposals.
- Save with the same focus, revision, `stamp` and distinct `picks` of `{index,name}`, where index is zero-based in `rows`. The server recomputes the plan, checks all suite versions and captures full expectations in one transaction. A stale plan returns `conflict`. This operation leaves existing cases and the script revision unchanged.

A route contains `start` (an empty string follows the current project start), `initial` (positive flag names), `initialValues` (integer variable overrides by ID) and `path` (ordered choice IDs). Saving computes the expectation from the stored script. An explicit start is preserved even if the project's normal entry changes.

Call `storyTestCapturePreview` with the same route and revision as the eventual save. The result contains the ordered scene IDs in `trail`, the final `status`, dictionaries of `titles`, `prompts` and `cast`, and the visited `characterArcs`. Each arc includes its initial value and one record per visited point, even on loops. Start at the initial value and apply each visited point's value on departure. An optional `expected` describes the desired arrival. The save independently verifies the route and selected visits against the current revision.

To check one character turning point, include `turn` with `arcId`, `pointId`, zero-based `step` and boolean `useExpected` in `storyTestSave`. The starting visit is step 0. A point ID is local to its arc. The point must be placed in the scene reached at that step. With `useExpected: true` the point must define an expected arrival. This can create an immediately failing test. With `false` the engine takes the last earlier exit on this route, falling back to the arc's initial value. The selected point supplies the exit in both modes.

For multiple checks, send `turns` as an array of 1–2,048 such targets. Omit `turn` when using the array. An arc can appear once per step. A loop may revisit the same point, and several arcs may share a step. The engine reads all arrivals at a visit before applying any exits. Each arc tracks its own state through intermediate visits, including points without checks.

The summary and portable baseline store each check with `characterId`, `arcId`, `pointId`, `step`, `arrival` and `after`. Both scores are integers from −5 through +5.

- Tests without character checks retain the original route format. A single check uses `turn` even if supplied as a one-element array. Replay returns actual `turn.arrival` and `turn.after` when it reaches the same point, plus `turn.sourceStep` if a previous visit supplied the arrival.
- Two or more checks use `turns` ordered by ascending step, then arc ID. Each replay result has a parallel `turns` array of readings with the same fields as a single reading. A missing, moved, reassigned or unreached check occupies its original slot with `null`. A step beyond the result's `steps` or any step with status `invalid` was never reached.
- The first difference can report `arcArrival`, `arcAfter` or `arcTurn` with the recorded check in `first.turn`. Earlier route differences keep priority. Replay continues to collect all readings along the playable path.
- Reconnection moves each check to the original scene's new position. Recapture takes all actual scores together and requires every original owner and point in the same scene at the recorded step. A failed recapture leaves the complete test unchanged.

The returned test record contains `testId`, `name`, `notes`, `author`, `revision`, `version`, `route`, the ordered `scenes` array and the final `status`. Its revision identifies the local script at capture or import. The version counts changes to this test. The author is the last person to capture or import the expectation. Imported records include the original entry's `sourceRevision` until a local recapture. Renaming a test leaves these fields unchanged. Exports use the local revision and exclude workspace attribution.

For import, pass the original UTF-8 JSON string in `text` (up to 16 MiB). The preview returns `sourceId`, `revision`, `foreign`, `stamp`, `remaining` and `rows`. Each row includes the incoming `testId`, the source and proposed names in `name` and `target`, the recorded first and last scene IDs, a replay `result`, and the cost in `steps`, `observations` and `bytes`. Compare the summed costs and selection count against `remaining` before applying.

- Skip rows with `duplicate` (same recorded baseline in the project), `repeat` (same baseline earlier in the file), or `disconnected` (different project ID and no matching starting scene ID). A name match alone never replaces a local case.
- For apply, send the same text and stamp with a nonempty array of unique incoming IDs in `picks`. Set `allowCopy` to true only after confirming a transfer between different project IDs. The offline runner continues to require matching project IDs.
- The store rechecks the head, file, test IDs, versions, selection and capacity in one write transaction. A conflict requires another preview. On success `tests` is the full refreshed list and `run` covers the new local IDs only. Failed routes keep their recorded frames for comparison. No script revision is created.

The run and export commands take a nonempty `tests` array of distinct `{testId, version}` pairs. Results follow that order. Each run result has `testId`, `passed`, `steps` taken in this run, `sceneId`, `status` and an optional `first` difference. The difference contains the zero-based path position `at` (0 is the starting state), a `code`, an affected `key` when applicable, and string values `expected` and `actual`. A changed effect can precede a later locked choice. Replay retains the first difference and continues while decisions remain valid. Missing starts or invalid overrides produce `invalid` status. Other statuses are `playing`, `blocked` and `ending`.

The report's `coverage` contains distinct IDs in project order. The `scenes` array includes initial and final visits. The `taken` array records successful decisions. The `allowed` and `denied` arrays record the outcomes of each whole choice guard at visited states, including choices the player never took. An ID may appear in both. The CLI adds test names, project ID, revision, totals and `coverageTotals`. Its `plotema-tests-1` input is a regression suite for the same project ID. Preserve the exported JSON as a unit.

For a regular project, set `continuity: true` on `storyTestRun` or call `audit_story_tests(project, suite)` in Rust. For a paged export, use `run_paged_story_tests(input, suite, continuity)` with a buffered JSON Lines reader and a reader for the UTF-8 test suite. In `plotema-test`, pass `--continuity` after the suite filename for either format. The additional `continuity` field is independent of the saved baselines. The original `results`, `coverage` and CLI totals retain their existing meanings.

The paged runner accepts either JSONL format and verifies any included files before reading the declared number of scenes. It checks every scene and translation before publishing a report and retains source data for cross-scene rules. It does not open a workspace or resolve external media. The report uses revision 0 because the exported script omits workspace history. Associate the report with the exact exported file in build records.

- Each case starts with the project's initial character levels, knowledge and world states. Checks use the state immediately before the event. A failed handoff of information leaves the recipient's knowledge unchanged. An explicit object state change still takes effect after a failed check. Only points with an expected level, knowledge assertions, disclosures and world events with an expected state register checks.
- `through[i]` is the zero-based last matching visit for `results[i]`, or −1 if the starting scene could not be verified. The first missing, blocked or redirected transition ends this reading. A changed flag alone allows further checks while the same scenes remain playable. `complete` means every recorded visit was verified. It does not imply every rule was reached.
- Each entry of `checks` has a `kind` (`arc`, `fact` or `track`), parent `id`, `eventId`, `expected` and counts `passed` and `failed`. The expected and actual values are signed levels, knowledge booleans or state IDs. The top-level counts in `continuity` sum all visits. `untested` counts checks with zero visits, including detached events.
- Optional `success` and `failure` are the earliest examples in request order, then visit order. Each gives the zero-based result index `test`, visit `step` and `actual` value. An optional `origin` gives the preceding event `id` within the same parent and its visit `step`. The UI and CSV number visits from one.
- The budget is 2,000,000 event applications across all cases, including state changes without assertions, and 16 MiB for the report. On exhaustion the only continuity fields are `limited: true` and `complete: false`. In continuity mode the CLI also exits 1 for a failed check or an incomplete reading. Unreached rules alone allow success.

| Limit | Maximum |
| --- | ---: |
| Shared tests per project | 128 |
| Name and notes, in characters | 120 and 2,000 |
| Decisions per test | 10,000 |
| Initial flags, bytes per flag | 512 and 256 |
| Initial variable overrides | 1,000 |
| Observed choices per test | 100,000 |
| Encoded baseline | 1 MiB |
| Combined decisions and observed choices | 100,000 and 1,000,000 |
| Exported suite | 16 MiB |

See [graph tests](src/graph/regression/tests.rs) and [command and CLI tests](tests/story_tests.rs).

## Runtime delivery

The read-only commands `runtimeBuild` and `runtimePlay` take a project snapshot and a complete options object. The [command-line compiler](src/bin/plotema-build.rs) uses the same compiler offline.

The offline functions `plotema_core::build_paged_runtime` and `plotema_core::build_paged_responses` take a `BufRead` stream, an optional positive source revision, JSON options and a boolean `emit`. They validate either JSONL format, including any bundled files, and resolve the selected content from its original records. Up to 4 MiB of scene records stay in the in-memory spool before it spills to a temporary file. The validated source graph is held separately. A transfer has revision zero unless its original number is supplied. Use the digest from the saved editor build to confirm identity. See the [compiler tests](tests/build_cli.rs).

For saved projects use `scriptRuntimeBuild` and `scriptRuntimePlay`. Replace `project` with `id` and the current `revision`. Both require editor access. A stale revision returns `conflict`. The workspace verifies the paged manuscript, resolves the branch and reads source scenes with their original translations for the selected scope. The report can return `excerpts` for line findings, each at most 420 characters. They stay outside the package. Localized playback adds `choiceLabels` for the path and prior-choice requirements.

`runtimeUpdate` recompiles the earlier and current saved revisions with identical settings across either storage format. The supplied digest must match the current build. An earlier revision that cannot build under these settings returns `baseBlocked`. A `full` response means the complete package is the appropriate download.

```json
{
  "startSceneId": "",
  "reachableOnly": true,
  "directions": false,
  "audio": false,
  "locales": [],
  "requireFinal": true,
  "allowFallback": false
}
```

An empty entry ID uses the project's start scene or the first scene. Connected scope follows directed links without testing their conditions. The compiler preserves project order. It schedules the entire scene before filtering out non-dialogue paragraphs. The character table includes only referenced speakers and listeners. All variable definitions are included. Audio references contain a hash, MIME type and millisecond offset.

The optional `translations` field on a choice uses the same language-to-text-and-status mapping as a paragraph's `meta.translations`. Keep the original key spelling when editing. Locale matching ignores ASCII case. A build accepts up to 16 distinct tags and emits lowercase keys. Coverage counts all included nonblank source strings, including labeled choices. Unlabeled transitions do not need translations.

The `runtimeBuild` response contains a `report` with counts, per-language coverage, `blocked`, `issues` and `truncated`. Invalid flag syntax blocks delivery. Missing or ineligible translations block delivery unless fallback is allowed. Omitted scenes, empty dialogue and missing speakers are warnings. The first 500 findings are returned. Counts and blocking status cover the entire selection. Successful builds include `bytes` and `sha256` for the UTF-8 package before transport encoding. Only a successful request with `emit: true` returns the JSON string in `content`. The selected output is limited to 10,000 scenes, 100,000 lines and choices combined, and 16 MiB.

With `audio: true`, both `runtimeBuild` and `scriptRuntimeBuild` return `report.coverage[].dubbed` for each selected language. Divide this by `report.voice.total` to measure coverage of nonblank dialogue. The text coverage denominator also includes other strings such as choices. Dubs follow the same eligibility rules as [table read](#table-read). The count is informational. Only original recordings participate in the audio policy and contribute audio references to the package.

For `runtimePlay`, send an ordered array of choice IDs in `path` and an included language tag or the empty source locale in `locale`. Every step must be available when taken. The response includes the resulting scene ID, resolved lines and choices, fallback markers, enabled IDs in `available`, flags, variable values and a status of `playing`, `blocked` or `ending`. See [runtime tests](tests/runtime.rs) and the [player contract](../runtime/README.md).

To inspect a [playtest with feedback](../reader/README.md#returned-feedback), send the file's `sha256` and `notes` together in the optional `feedback` object. The runtime checks the package digest and replays each note independently. A successful response adds one entry to `contexts` per note, in order. Each entry includes the scene ID, a short title, an excerpt in the selected language and a fallback flag. A hidden choice, missing line or invalid path rejects the request. This operation never posts a comment.

## Reactive dialogue

Editors of a paged script call `scriptResponses` with `id` and the current `revision` to read events and variables. Add `linked: true` to resolve their source lines, including omitted scenes and retyped paragraphs. Optionally supply `lineIds` with up to 500 selected paragraph IDs to include alongside those links. A missing ID stays on the variant for repair. For the picker, pass a `query` instead. An empty string lists eligible dialogue. Search matches names, titles, dialogue and exact line IDs. For either list start at offset zero and increment `offset` by the length of `rows` until it reaches `total`. Keep the same revision across pages.

Use `saveScriptWorld` with the five empty world arrays and a new `requestId`. Under `responses`, supply complete `changed` events, `removed` event IDs and a `variables` object with arrays for `changed`, `removed` and `entries`. A new variable and its first use commit together. The server checks rules against all remaining events and story choices. Retry a lost receipt with the same request ID and payload.

The optional project array `responses` holds up to 1,000 events. Each requires `id`, `key`, `description` (up to 4,096 UTF-8 bytes), `policy` (`ordered`, `rotate` or `shuffle`), `cooldownMs` and `variants`. Keys match `^[A-Za-z][A-Za-z0-9._-]{0,95}$` and are unique ignoring ASCII case. Use stable event IDs in editor commands and keys when firing events at runtime.

Each event holds up to 500 variants, with a project limit of 10,000. A variant requires a project-wide unique variant `id`, ordered `lineIds` (1–16 distinct block IDs), integer `priority` (0–999), boolean `once` and `cooldownMs`. Both cooldowns use integer milliseconds from 0 to 86,400,000. Optional `logic` uses the same [typed conditions and effects](#variables-and-choice-rules) as a choice. A draft can retain an empty event or a broken line link for repair. Editable project exports and revisions keep the definitions. Reviewer snapshots and ordinary playable story builds omit them.

All three commands require editor access to an active project and its exact saved revision. A stale revision returns `conflict`. These commands leave the project unchanged.

- Dialogue tests use the current saved revision and require project editing access. A `test` is a pair of `testId` and `version` from the list. Export takes a nonempty array of distinct pairs. Operations reject a stale project revision or test version. A rename or acceptance increments the test version without writing a project revision. An unplayable recording returns an `issue` and cannot replace a baseline.
- The stored source revision supplies the original text for single-step comparisons. The [portable suite](../runtime/README.md#checking-a-response-bank) stores observations and dialogue checksums and excludes source wording and authors. The workspace allows 100 tests and 50,000 calls per project, reserving 512 bytes of the 16 MiB suite limit for wrapping the entries.
- `responseTrace` accepts the raw JSON string used by [the runtime CLI](../runtime/README.md#reactive-dialogue), up to 2 MiB. Use 1–10,000 calls, at most 100,000 candidate evaluations and nondecreasing timestamps no greater than 9,007,199,254,740,991 ms. Only referenced events must have valid linked dialogue. An override may address any variable used by a response rule in this project. Include the events defining those variables in the bank for standalone replay.
- A successful run returns the parsed `trace`, `rows` in call order and final `values`. Each row contains the runtime `decision` and an `effects` map of assigned variable IDs to their values after playback. To reconstruct a step, apply the host's `values` first, then its row's `effects`. Malformed traces and invalid calls return an `issue` with a zero-based `step` when known. Structural errors also include a blocking `report`. The 16 MiB output budget applies to the entire response.

- `responseRehearse` replays 1–200 steps for one event from initial values and a 32-bit unsigned `seed`. Each step supplies an absolute, nondecreasing `atMs` (0–17,280,000,000) and a `values` object mapping referenced variable IDs to integer overrides. Use `{}` to keep previous values. The result includes `history` entries with `atMs` and `selected` (variant ID or `null`), the final `decision` with candidate reasons, and `before` and `values` surrounding that decision's effects. Rehearsal uses source wording and allows drafts. Structural blockers return only `report`.
- `responseBuild` takes the following complete options object. Select one or more distinct existing IDs. The compiler preserves project order and includes each referenced line once. Set `locale` to `""` for source text or to a language tag for a single localized bank.

```json
{
  "eventIds": ["bell"],
  "locale": "fr",
  "requireFinal": true,
  "allowFallback": false
}
```

An empty event, missing block, omitted scene, non-dialogue paragraph, blank source or missing speaker blocks the selected bank. With `requireFinal`, every source must be final (`meta.status` overrides scene status) and any translation used must be final. A missing, blank or ineligible translation blocks the build unless `allowFallback` substitutes source wording. Source failures always block.

The `report` contains `events`, `variants`, `lines`, `fallback`, `blocked`, `issueCount`, up to 500 `issues` with blockers first, `bytes` and `sha256`. Successful builds with `emit: true` also return `content`, a UTF-8 JSON string in `plotema-responses-1` format (16 MiB maximum). Recipients can read project ID and revision, selected rules, event keys, linked lines and speaker identities, and referenced variable definitions. Event descriptions, variable descriptions, profiles, notes and media stay out of the bank.

Offline, `plotema_core::build_responses` accepts `{project, options, emit}`. The [compiler](src/bin/plotema-build.rs) uses `plotema-build PROJECT --responses --options FILE` with an optional `--check` or `--output FILE`. See the [request tests](tests/response_delivery.rs) and [runtime guide](../runtime/README.md#reactive-dialogue) for shared multi-event sessions and trace replay.

## Story chronology

The optional project fields `events` and `calendarOrigin` travel with the script. An origin is a Gregorian date in `YYYY-MM-DD` form, years 0001 through 9999. Minute 0 means midnight on Day 1, and minute -1 means 23:59 on Day 0. No time zone conversion takes place.

Each event requires `id`, `title`, `description`, `color`, `status`, `branch`, `duration`, `characterIds`, `storylineIds` and `after`. The optional links `sceneId` and `locationId` refer to project records. Omit `start` for an unscheduled event. All times are integer minutes. Starts may be up to 5,000,000 days in either direction. Durations and delays range from zero to 5,000,000 days. A branch name fits on one line of up to 128 characters. The project limit is 10,000 events and 100,000 combined cast, storyline and prerequisite references, subject to the project size limit.

Each `after` entry contains a unique prerequisite `eventId` and a minimum `delay` after that event ends. Cycles fail validation. A valid project may contain unresolved scheduling conflicts. All four chronology commands require editing access in a managed workspace and leave storage unchanged.

- `chronology` returns `issues` and `truncated` with at most 1,000 findings. Each issue includes `eventId` and `otherId`. For `order` and `undated`, they identify the dependent and prerequisite. An order issue includes the missing minutes in `delta`. An `overlap` identifies the later appearance and the earlier one, the shared `characterId` and the overlap in minutes. Adjacent spans do not overlap. An instant intersects another instant at the same time or a span containing it, including the start and excluding the end. This check requires different known locations. Distinct nonempty branch names are mutually exclusive for this check only.
- `eventReview` takes a nonempty array of changes for distinct events linked to non-omitted scenes. Each entry supplies `id`, `fields` (any of `title`, `description`, `location`, `status`) and optional ID arrays `addCast`, `removeCast`, `addStorylines`, `removeStorylines`. Every pick must correspond to a difference. Cast includes silent roles, speakers and listeners. Storylines include beat links. Apply the returned `events` by ID to the same draft. The `before` and `after` reports use the full chronology, including events outside the selection. A truncated report cannot certify the exact set of new or resolved overlaps.
- `eventShift` takes one or more distinct scheduled event IDs. It adds the signed `delta` once per selected event. With `cascade` enabled, a scheduled descendant can move further forward to meet all its scheduled prerequisites, including those outside the selection. An undated event interrupts propagation. The response lists only changed starts in `moves`, each with `id` and `start`. Apply them to the same draft and save normally.
- `eventCsv` takes a nonempty ordered selection of unique IDs. It emits a BOM, a header, CRLF row endings, relative and optional calendar times, resolved names and minimum gaps. Unscheduled time cells stay empty.

### Paged chronology

Request `scriptWorld` with `chronology: true`, `id`, `revision` and an initial `offset` of zero. Advance by the number of rows received until `total`, using that same revision. Each page contains up to 256 scene summaries in manuscript order. The first page includes `catalog.chronology` with events, the optional calendar origin, character and location labels, storylines and beat links. Scene cast includes speakers and listeners. Summaries omit dialogue, notes, choices and media. The atlas view separately supplies `catalog.locationEvents` with counts and a preferred event per location.

For previews and exports use `scriptEventCheck` with `id`, `revision`, `draft` and `query`. Set `query.kind` to one of the four commands above and include its parameters except `project`. The draft holds changed or new events in `events` and explicit removal IDs in `removeEvents`. Send two empty arrays for saved data. Omit `calendarOrigin` to keep the current value or send an empty string to remove it. Checks use all saved events plus the draft. A review reads the linked scene data for the requested events from that revision.

To commit the draft, pass it as `chronology` to `saveScriptWorld` with the standard empty world arrays and a fresh request ID. Retry a lost receipt with the same payload. Chronology edits cannot be combined with world, atlas or continuity edits. They share the 32 MiB metadata budget and retain scene contents and revision history.

## Scene timing and subtitles

An optional block `timing` object stores integer milliseconds. Set `durationMs` from 100 to 3,600,000 for a fixed span. Omit it for an estimate based on words and grapheme clusters in the source text. The estimate has a one-second floor and a one-hour ceiling. Set `gapMs` from −3,600,000 to 3,600,000 for a pause or overlap, default zero. An optional `audioId` references an audio asset in this project. The optional clip `offsetMs` can range from zero to 3,600,000 and requires an audio link.

Each cue starts at the preceding end plus its gap, bounded below by the preceding start. Both previous times begin at zero. The scene ends at the greatest end time. The `sceneTiming` response contains `durationMs` and one entry in `cues` per block in script order. Each entry contains `lineId`, `startMs`, `endMs`, `estimated`, `clamped`, `text` and `missing`. A missing translation for nonempty dialogue sets `missing` and displays the source. Times remain the same for all languages.

To audition a language, send a separate `sceneTiming` or `scriptTiming` request with a nonempty language tag in `dubLocale`. Omit `locale`, `navigation` and `storyboard` on this read. The response contains only `spoken` (the number of nonblank source dialogue lines) and `dubs` (a map from eligible line IDs to audio hashes). A line needs a nonblank final translation and a linked recorded take for that exact language, ignoring case. Omitted scenes are rejected. The saved read checks the revision, zero-based position and scene ID. The response limit is 8 MiB.

Use the existing cue boundaries with zero clip offset for each dub. Leave other dialogue silent. Non-dialogue uses the original clip and offset. The read does not alter source timing, subtitle text or the project.

For `subtitles`, send `format` as `srt` or `vtt`. Use a case-insensitive locale tag for translated text. Omit `locale` or pass an empty string for the original language. A localized export requires a nonempty translation for every spoken line. Supply a nonempty `sceneIds` array in playback order. Each ID explicitly includes its scene, even if marked omitted. Repeat IDs to include repeat visits. Each visit advances by the scene's full duration. Limits are 10,000 visits, 100,000 blocks across visits and 16 MiB of UTF-8 output. The command rejects selections without spoken text. SubRip uses sequential cue numbers and CRLF, WebVTT uses a file header and LF. Both use millisecond precision.

These commands require an editor in a managed project. Neither command changes the project. Save timing decisions through the normal project save. Per-line history records timing edits as production changes. Clip and offset are resolved together if a concurrent edit replaces the linked audio.

### Paged subtitle export

Editors can request `scriptSubtitles` with the saved project `id`, its current `revision` and a `scope`. The selection uses stable scene IDs. Omitted scenes add no dialogue or elapsed time. All other visits include their silent cues and gaps.

| Scope | Selection |
| --- | --- |
| `{"kind":"all"}` | All scenes in script order |
| `{"kind":"range","from":"pier","to":"cabin"}` | Both endpoints and all scenes between them, in script order |
| `{"kind":"path","sceneIds":["pier","cabin","pier"]}` | The supplied visits, including repeats. Pass `scriptPlay`'s `frame.trail` for the path just played. |

Omit `output` to check the selection. The result gives `scenes`, `spoken`, `estimated` and a `languages` array. The scene and line counts include repeat visits. Each language provides its `tag`, the number of nonempty translations in `translated` and the number of those still awaiting final approval in `unapproved`. Subtract `translated` from `spoken` to find missing lines. The summary supports up to 4,096 distinct language tags.

Add `"output":{"format":"vtt","speakers":true,"locale":"pt-BR"}` to request translated WebVTT with speaker names. Use `srt` for SubRip. Omit `locale` for the original language. Append each returned `text` verbatim. While `next` is non-null, pass it unchanged as the top-level `cursor` on the same request. Each response contains up to 4 MiB of subtitle text in complete cues. The server checks permissions and the current revision again on each call. If a call fails, discard all parts and restart with the current project after resolving the error.

The export supports up to 100,001 visits, 400,000 blocks across visits and 128 MiB of assembled UTF-8 output. A single scene can contain up to 16 MiB of escaped caption bodies. Use a smaller range for larger cuts.

## Storyboard reports

These read-only operations require editor access to an active managed project. Reports follow script order and retain the original scene and shot numbers. Each scene starts its own picture clock. Grouping by setup changes the presentation order only. Panel actions, camera settings, cast names and line references appear in the report. Dialogue and scene notes stay out of it. Set `notes` to true only when the recipient should see private shot notes.

For `storyboardReport`, select distinct scene IDs from the working document. Pass `format` as `csv` or `sheets` and supply both booleans `notes` and `bySetup`. A document containing just one scene may specify its original one-based `sceneNumber`. The response contains `count` panels and the report `content`.

For a saved paged project, request `scriptStoryboard` with the project ID and current revision. Without `output`, the result gives separate `included` and `omitted` totals. Each contains `scenes` with shots, `panels`, `hasArt` and `imageBytes`. A repeated image contributes its size once per placement. The client limits embedded images to 48 MiB before base64 encoding.

To preview unsaved work on a single scene, supply a `draft` containing the zero-based `position`, `sceneId` and `storyboard` from the pending timing edit. The latter holds changed `shots`, an optional complete shot ID `order` and optional newly uploaded `images`. The server validates the edit against the saved scene. It leaves the stored project and its revision unchanged.

Add `"output":{"format":"sheets","notes":false,"bySetup":true,"omitted":false,"images":true}` to generate printable boards. Set `omitted` to include omitted scenes. For CSV set `images` to false. Each response contains the page's panel `count`, `content`, `assets` and a nullable `next` cursor. Append the content verbatim and repeat the same request with `cursor` set to the previous `next` until it is null. Pages end between scenes and target 2 MiB. A single scene can cross that target. The assembled report before embedding images is limited to 64 MiB.

When images are requested, the response lists only referenced image IDs, hashes, byte counts and MIME types. Resolve each hash with `getAsset` and fill the generated image slots by ID. Every page checks access and revision again. Discard all accumulated pages if a request fails.

## Screenplay layout

An optional project `titlePage` holds `credit`, `authors`, `source`, `draftDate`, `contact` and `notes` as strings up to 512 characters each. All fields are shared with project members. API clients must remove private fields, especially `contact`, from the copy submitted for export. The encoders include supplied title details. The project title provides the title of the screenplay.

Scenes can have a `productionNumber` matching `[A-Za-z0-9][A-Za-z0-9._-]{0,15}`. These strings are unique ignoring ASCII case. A scene with `omitted: true` requires a number. The screenplay writers use a placeholder in its place. The project, graph, CSV and production workflows retain the scene. Both scenes and blocks accept `pageBreakBefore: true`.

For both print commands, set `paper` to `letter` or `a4`. Set `includeTitle` and `showNumbers` independently. If any production numbers are present in the submitted project, unnumbered scenes have no labels. Otherwise numbering starts at `firstSceneNumber` or 1. The layout uses PDF points, with the origin at the top left. Each line provides its text, kind, horizontal position and vertical baseline. Body lines may carry zero-based scene and block indices into the submitted project. Page zero is the optional title sheet. Script pages begin at one.

Omit `pages` for the whole document. Otherwise supply a nonempty, strictly increasing list of included page numbers. Selecting pages preserves their numbering. Fonts and bookmarks are built from the selection. Layout is limited to 2,000 script pages, 125,000 body lines and 12 MiB of laid-out body text. Unsupported glyphs return `spGlyphs`. A PDF exceeding 32 MiB returns `spTooLarge`. Neither command saves a revision.

## Reading a played path

A saved manuscript range uses a zero-based `start` and an exclusive `end`. For a path, send `start: 0`, `end` equal to the number of visits and an ordered `visits` list to `scriptReadingCopy` (Fountain or FDX), `scriptProof` or `scriptProofPdf`. Each visit pairs the original zero-based manuscript `position` with its `sceneId`. For example, a loop can visit positions 0, 518 and 0 again. Keep the same project ID and revision. The server checks every identity, preserves repeats and removes issued scene numbers. An empty, null, inconsistent or stale path fails. Each visit counts toward the input limits of 1 GiB and 400,000 blocks. The path can include up to 100,001 visits. Existing layout and export limits apply.

For `scriptTableRead`, build a list of distinct visited scenes in order of first appearance. Send up to 128 of these pairs as `visits` per index request. Use offsets into this distinct list, with `end` equal to `offset` plus the batch length. Resume from the returned `next` even on a short page. Reuse each cue page for every occurrence in the path. Request actual lines by original manuscript position and scene ID without `visits`.

## Table read

Use `tableRead` with a working document and ordered scene IDs for a Full rehearsal. For a saved paged manuscript, editors can call `scriptTableRead` with the project `id`, saved `revision`, zero-based `offset`, exclusive `end` and `options`. The options are `locale`, `headings`, `action`, `directions` and `transitions`. Supply an empty locale for source text.

1. Begin at the first included position. Advance to `next` until it reaches `end`. The cursor counts skipped and omitted scenes. Each page covers up to 128 scene positions. Returned rows carry the original positions, scene IDs, paragraph indices, speaking roles, clip flags, missing translation counts and duration totals. Character labels and referenced portraits accompany the rows. The index excludes script text.
2. To perform a scene, set `offset` to its original position, pass its exact `sceneId` and reuse the revision and options. The response includes spoken cue text, duration, fallback flags and source paragraph IDs. Headings have a null paragraph index. A translated performance omits source audio, including for fallback lines.
3. Rebuild the index when the options change. A stale revision or mismatched scene returns a conflict. Each call checks editor access. Preparing or navigating a rehearsal leaves saved history unchanged.

In either storage mode, a translated dialogue cue carries `dubAudioId` only when the exact language has a nonblank final translation, a `recorded` voice track and a linked audio asset. Language tags match without regard to ASCII case. Play the entire file from the beginning. Keep the cue's `ms` for the duration estimate and silent timing. In the paged index, `recorded` reports a source link and `dubbed` reports an eligible dub for the selected language. Only the scene detail includes the dub ID and its media descriptor. Missing translations, drafts and pickups never substitute the source clip.

## Actor sides

Owners and editors can use the same commands in either storage mode. Pass the active project `id` on every call. Read the source at the current saved `revision`. An intervening save returns a conflict.

- `sidesCatalog` accepts `characterId`, `offset` and optional `excerpts`. Start at zero and pass the returned `revision` and `next` offset until `next` equals `total`. Only the first call may omit the revision. The cursor includes cast members and skipped scenes. Pages contain character labels, scene summaries and resolved paragraph bounds for the requested excerpts. Missing bounds require review.
- `sidesSearch` accepts a nonblank `query` of up to 4,096 UTF-8 bytes and returns matching zero-based manuscript positions. Filter these against the catalog for the selected character.
- `sidesScene` takes `sceneId` and an optional historical `sourceRevision`. It returns one scene with speaker names and script text, or null for a missing, omitted or empty scene. It excludes line metadata, timing, choices and scene notes.
- `sidesCompare` takes the saved `sourceRevision` and a `plan`. Each entry in `changed` corresponds to one excerpt in plan order. Comparison includes paragraph content, the printed scene number and any enabled headings and cast names. Missing or reversed bounds always require review.
- `sidesList`, `sidesGet`, `sidesSave` and `sidesDelete` use the project’s shared draft library. Saving checks both the script revision and the draft version. Reuse the draft key across script revisions. `sidesPreview`, `sidesText` and `sidesPdf` take a plan and render the current saved source without modifying it.

## Script editions

Both storage modes share the archive and all edition commands. For a paged script, request `scriptEditionCover` before configuring a new edition. It checks editor access and the current revision, then returns `id`, `revision`, `title` and optional `titlePage` without contact details. No scene records are needed in the client.

The renderer verifies the saved source of the proposed edition and resolves every locked base and reprint against the storage format of its own revision. A paged revision verifies the scene records and translations while retaining only the source script for pagination. Issuing, comparing and reprinting never convert the working project. Existing print, proof and archive limits still apply.

Editors of an active project can plan, issue and reprint its saved screenplay. Supply the saved `revision` and the most recent edition sequence in `latest` (zero initially). Send `base: null` for fresh pagination or set `base` to the latest positive sequence for locked pages. A locked edition retains paper, title and numbering settings. A stale revision or sequence returns a conflict. Creation checks both values in one write transaction. A plan with no visible changes can be inspected but cannot be issued as a locked continuation.

Use a printable `name` of 1–48 characters after trimming, a valid calendar `date` in `YYYY-MM-DD` format and one of `white`, `blue`, `pink`, `yellow`, `green`, `goldenrod`, `buff`, `salmon`, `cherry` or `tan`. The service removes the title page contact before layout. Issuing records the proof separately from ordinary saves and checkpoints. Restoring a script leaves issued copies intact.

A proof has `summary`, `layout`, `changes` and `scenes`. The page and change arrays share the same order. Each page has a physical `number` and a printed `label` such as `Title`, `1` or `1A`. The optional title sheet is number zero. Each change gives the page number, its `kind` (`original`, `unchanged`, `revised`, `inserted` or `omitted`), its mark count and the `issued` sequence of its last printed stamp. A summary includes `pageCount` and `changed`, both counting the title sheet when applicable.

Omit `pages` to export everything. For a subset, pass a nonempty array of physical numbers in strictly increasing order. The UTF-8 CSV includes a byte order mark and CRLF line endings. Each row identifies the exported edition, printed page label, revision status, marks, last stamp and printed scene numbers. The PDF uses the stored layout and the matching historical screenplay for bookmarks.

The archive permits 1,000 editions per project, 2,000 sheets including the cover per edition, 48 MiB per serialized proof, 16 MiB per compressed proof and 512 MiB of compressed proofs per project. Checksums cover the summary and compressed proof. Keep the workspace database to retain this history.

## File exchange

| Format | Direction | Scope |
| --- | --- | --- |
| `json` | Both | Full project, including branches, flags, variables, rules, editorial notes and character descriptions. Import generates a fresh project ID while retaining internal IDs. History remains in SQLite. |
| `fountain` | Both | Plain-text screenplay in outline order. Supports common scene headings, action, character cues, parentheticals, dialogue and transitions. Imports standalone and inline editorial notes separately. |
| `fdx` | Both, experimental | Screenplay XML in outline order. Script paragraphs preserve [bold, italic and underline](tests/emphasis_exchange.rs) across text runs. The importer accepts UTF-8, disables DTDs and limits XML nodes. |
| `csv` | Export and translation review | A row per dialogue block, labeled choice or unlabeled continuation with variable tests or effects. Includes stable IDs, production status and branch data where applicable. |

CSV `condition` and `effect` columns and screenplay branch notes use variable names, option labels and the switch labels `on` and `off`. Legacy flag strings are preserved. These annotations are intended for readers. JSON retains the editable rule definitions.

The first dialogue block of a right-hand speech can carry `dualWith`, the ID of the last dialogue block in the adjacent left-hand speech. A speech includes its successive same-speaker paragraphs and parentheticals. A direction with an empty speaker inherits the following cue. Both speeches must have distinct assigned speakers and spoken text. No manual break may intervene except before the whole pair. The first pair in reading order wins when links compete. The ID must be well formed and different from the block's own ID. Inactive references remain in project JSON so that a restored line can resume its pairing.

Fountain writes a trailing `^` on the second cue. FDX groups the paragraphs inside `DualDialogue`. Both formats include only active pairs. A selected passage needs both anchors and spoken text on both sides. A plain transcript cannot encode the pair, so its round-trip check returns `pasteable: false`. Page layout wraps and continues the columns independently. A change to an active pairing is a production change in line history. Pairing alone leaves recording approvals and explicit timing intact.

The two screenplay formats use editorial notes for branches. Import links scenes sequentially. Original working notes stay out of these exports. Keep a JSON copy for round trips. The formats carry title fields, production numbers, omitted headings and manual page breaks. Fountain uses standalone `===` lines. FDX uses `StartsNewPage` on paragraphs. Unlabelled FDX title fields are inferred from alignment and common credit lines. Advanced typography, automatic pagination, production revisions and exact title page positioning are outside the interchange subset. Review the [Fountain syntax](https://fountain.io/syntax/) and [Final Draft's compatibility guidance](https://kb.finaldraft.com/hc/en-us/articles/15575076862228-Can-Final-Draft-import-a-file-written-in-a-Fountain-based-screenwriting-program). The test suite verifies the parser and writer together. Interoperability with a running Final Draft installation remains unverified.

Use `inspectFdx` to review the conversion before saving. Each present key in `issues` has a total `count` and up to 100 example `items`. An example has the one-based XML source `line`, an optional zero-based `scene` index in the returned project, a short `detail` such as the original paragraph type, a `text` excerpt up to 320 Unicode characters and a `truncated` flag. Counts refer to occurrences, including individual text runs. Multiple findings can point to the same source line.

- `skipped`, `omitted`, `alternates` and `notes` identify text outside the supported script, omitted scene material, alternate collections and unanchored script notes.
- `action`, `revision`, `style` and `production` identify custom paragraph types converted to action, revision marks, unsupported inline styles and selected production features such as locks, tags and images.

The response can contain private text that is absent from the project. Keep it separate from the project and shared exports. An empty report only rules out the patterns checked by the importer. It does not certify visual or semantic equivalence with Final Draft.

For a contiguous range without production numbers in Fountain or FDX, pass a valid project containing just those scenes and set `firstSceneNumber` to the original starting ordinal, an integer from 1 through 10,000. For example, a value of 9 gives the first two headings [Fountain numbers](https://fountain.io/syntax/#scene-headings) `#09#` and `#10#` or [FDX paragraph attributes](https://pkg.go.dev/github.com/LaPingvino/lexington/fdx#Paragraph) `Number="09"` and `Number="10"`. This replaces an existing Fountain number at the end of the heading in the exported text. Omit the option to keep the original heading text without adding numbers.

`export` and `scriptReadingCopy` return `spOmittedHeading` if an active scene would be read as a numbered `OMITTED` placeholder (case-insensitive, ignoring surrounding whitespace). This includes a fallback title and a legacy trailing `#number#` in Fountain. `spHeadingMarkup` rejects `[[` or `/*` in a Fountain heading because the importer removes notes and comments before recognizing scenes. Both failures return HTTP 400 without producing a partial copy or changing the project. Real omitted scenes remain numbered placeholders without their contents. An unnumbered `OMITTED` heading remains ordinary text.

With `lineIds` present the CSV includes only those dialogue blocks, once each, in outline order. An empty array yields only a header. An unknown ID or a non-dialogue ID rejects the request. The direction field combines the immediately preceding parenthetical and the block's own direction. Supplying `locale` adds `locale`, `translation` and `translation_status` columns while preserving the original text. A blank or absent dialogue translation is marked `missing`. The dialogue CSV leaves choice translation cells empty. Use XLIFF to exchange translated choice labels.

CSV uses UTF-8 with a byte order mark, quoted fields and CRLF record boundaries. Formula-like cells receive a leading tab to reduce [spreadsheet interpretation risks](https://owasp.org/www-community/attacks/CSV_Injection). This tab is part of the CSV data. Use JSON for exact source strings in automated pipelines.

### Creating a script from a table

Both table commands are stateless. The desktop app reads the file locally. Browser clients send the full source with each request. Managed workspaces allow editors and administrators to preview imports. A separate `save` creates the project from the accepted preview.

`sheetRead` takes a source object with standard Base64 `data`, a `format` of `xlsx`, `auto`, `tab`, `comma` or `semicolon`, and an optional visible worksheet name in `sheet` for XLSX. Use `auto` for delimited UTF-8 data. The response includes the resolved `format`, `sheet`, visible `sheets`, counts `hiddenSheets`, `hiddenRows` and `numeric`, zero-based `hiddenColumns`, `width` and `rows`. Each row has a one-based source number `n` and an array of `cells`. Quoted line breaks belong to the same record. Empty rows are omitted. Missing trailing cells are blank. A null cell marks a formula, error or unsupported value.

`sheetBuild` takes the same object in `source` plus `title`, `header`, `columns`, `edits`, `linear` and `fillDown`. Pass the selected sheet and resolved format to reproduce the preview. Use an existing source row number for `header` or zero for no header. Only subsequent rows contribute to the script.

- A column has a zero-based `index` and a `role`. Assign `text` once. Optional single assignments are `sceneId`, `scene`, `heading`, `location`, `lineId`, `type`, `speaker`, `listener`, `direction`, `assignee`, `tags` and `target`. Omit excluded columns. Repeat `field` with a distinct text field `name` or `translation` with a distinct locale `name`.
- Each edit has a row number `n`, column `index` and string `value`. Each visible data cell accepts at most one override. Use an empty string to clear a cell. Up to 2,000 overrides totaling 1 MiB are accepted.
- Scenes follow first appearance by trimmed, case-sensitive ID or, without an ID column, by title. `fillDown` reuses the previous scene for blank keys. Without either column, all lines belong to one scene. Each scene keeps its lines in row order followed by its outgoing choices.
- The main row types are `dialogue`, `action`, `parenthetical`, `transition` and `choice`. For a blank type, a destination implies a choice, then a speaker implies dialogue, otherwise the row becomes action. An empty choice label allows automatic passage. Choices support translations and exclude line production metadata. The importer resolves destinations after collecting the scenes, so forward references and loops work. Use `linear` only with a scene key and no destination column.
- The result contains `rows`, `skipped`, `regrouped`, `issueCount`, up to 100 `issues` and `project`. Rows with no mapped values are skipped. Interleaved scenes set `regrouped`. Each issue identifies a source `row`, column `index` and `code`. Duplicate line IDs also report the first row in `other`. Any issue makes `project` null. Invalid files, mappings and project limits can fail the command directly.

The reader bounds source data and decoded cell text separately at 8 MiB each, the grid at 128 columns and 750,000 cells, and the serialized grid at 16 MiB. The result must also fit the project limits of 8 MiB, 10,000 scenes and 100,000 blocks and choices combined.

### Pasting a range into existing dialogue

Send a tab-separated range to `gridPastePreview`. This example matches two lines in reverse order and leaves the direction for `l2` intact.

```json
{
  "id": "p",
  "revision": 8,
  "lineIds": ["l1", "l2"],
  "columns": ["ignore", "id", "text", "direction"],
  "header": true,
  "ordered": false,
  "locale": "",
  "text": "Speaker\tID\tLine\tNote\nAsh\tl2\tWait.\t\nJo\tl1\tListen.\tWhisper"
}
```

Use up to 20,000 distinct active dialogue IDs and 20,000 data records plus an optional header. The text limit is 4 MiB in UTF-8. Quote cells containing tabs or line breaks and escape a quote inside a quoted cell by doubling it. Empty or whitespace-only cells preserve the current value.

Map up to 12 columns. Use each of `text`, `direction`, `translation`, `assignee` and `tags` at most once and at least one of them overall. Repeat `ignore` as needed. Supply a target `locale` only with `translation`, otherwise use an empty string. With `ordered: false`, map `id` exactly once and use a unique in-scope ID on each nonblank row. With `ordered: true`, omit the ID column and send one row per ID in the order of `lineIds`. A blank record consumes its position.

The report contains `unchanged`, `blanks` and changed `rows`. Each row includes the one-based input record number `row`, `lineId`, `review`, `pickup` and `changes` containing `field`, `before` and `after`. The report limit is 16 MiB. An input issue returns `issue` with `code` and `row` (zero for a request-level problem). The codes are `setup`, `scope`, `limit`, `quotes`, `width`, `count`, `unknown`, `duplicate` and `value`.

To accept the changes for `l1` alone, repeat the preview payload with `"picks": ["l1"]` in `gridPasteApply`. The server recomputes all changes against the same revision. Duplicate, unchanged or unknown picks fail the request. A revision mismatch returns a conflict. Both actions require editing access.

### Pasting into a paged dialogue view

When `scriptDialogue` returns `pasteRows: true`, pass the current filters and a `pasteScope` array of checked IDs to that same action without pagination. The response includes `total` matching rows, an `omitted` count and editable `lineIds` in grid order. Check that the total matches the requested selection. A filtered-out check must be resolved first. If any row was omitted, show the exclusion and allow matching by ID only. With no selection, send `pasteScope: []`. The server returns counts for the whole view and an empty ID list.

Use `previewScriptPaste` with the grid paste payload above, the returned `lineIds` and an additional `view` object containing `query`, `omitted` and the optional `lineFilter` from the sheet. The active target language must match a mapped translation. Empty `lineIds` allows matching by ID inside the filtered view, even when the view exceeds 20,000 lines. Ordered input requires the checked IDs in grid order. The preview includes scene title, speaker and source context, with original text supplied in the change itself when the wording changes. A `sceneLimit` issue means the comparison or scene batch is too large. Narrow the range and compare again.

Send the same payload plus `picks` and a unique UUID `requestId` to `applyScriptPaste`. The server verifies the view, saved revision, permissions and scene reservations again. It publishes only the accepted rows in one revision and returns its receipt. To recover a lost response, repeat the identical write with the original request ID. Changing the content, user or current revision invalidates that retry.

### Comparing dialogue workload

Use the active project ID, exact saved revision, `includeOmitted` and a `groupBy` of `speaker`, `actor`, `scene`, `chapter`, `location`, `assignee` or `field/<id>`. Set a target `locale` for translation counts and an optional `baseline` revision at or before the current one. Both snapshots can be paged or full. A selection of `lineIds` must reference distinct current dialogue blocks. Alternatively, a paged script accepts a `view` with the same `omitted`, `query`, `lineFilter` and `production` as the Dialogue table. Each scoped comparison follows current IDs in the earlier script. Leave both scopes out to include deleted lines.

Start large reports with `summary: true`. The response contains totals, groups in manuscript order, a combined `lineCount`, an empty `lines` array, language and grouping options and portrait metadata. Without either projection the response includes every line statistic, subject to a 16 MiB response limit. Use the same options for the workbook, which has a 32 MiB limit.

For drill-down replace `summary` with a `detail` object. Send an optional zero-based group `index`, a `metric` such as `lines`, `pickup`, `missing`, `removed`, `edited`, `left` or `both`, a search `query` of up to 256 characters and a zero-based `offset`. The result includes up to 20 paired readings. Advance by the actual row count until reaching `total`. Search checks both versions. The current line count `active`, word counts `words` and `target`, and duration `ms` apply to all matching current lines. To select these, set `detail.idsOnly` to true and start at zero. Advance by the number of returned IDs until reaching `active`. Each batch has up to 32,000 IDs. Discard incomplete selections after any conflict.

### Reviewing source dialogue in a workbook

Both editors use the same export and preview actions. Files remain valid across expansion and compaction of the same project while the issuing revision is available.

For paged exports, send `scriptDialogue` at offset zero with the active view and a `workbookScope` object. Omit `lineIds` for all matching rows or pass the checked IDs in that object. Optional `sceneId` and `speaker` further narrow the selection. The response includes the pinned `revision`, active `count`, affected `scenes` count, excluded `omitted` count, speaker pairs in `people`, up to three sample lines in `sample` and ordered `lineIds`. A missing checked row requires a refresh. Above 20,000 active rows the ID list is empty. Narrow the scope before exporting.

`workbookExport` accepts 1 to 20,000 distinct active dialogue IDs in display order. Each row on the visible `Dialogue` worksheet carries its line ID, original scene title, speaker, listener, source text, direction and a review key. Keep all nine headers in order. Only `New text` (F) and `New direction` (H) accept proposals. A blank or identical value makes no proposal. Use literal text of up to 32,767 UTF-16 code units per cell. Directions also have a 16,384-byte UTF-8 limit. The decoded workbook limit is 8 MiB and the comparison limit is 16 MiB. The worksheet reader also limits expanded XML.

The return must have a header and at least one visible data row. The importer skips hidden rows and accepts reordered complete rows. It rejects duplicate or unknown IDs, mixed review keys and unavailable source snapshots. Review keys detect accidental mismatches. Workspace permissions still control access. A reviewer who sorts only one proposal column can change which line receives an edit. Always check the displayed pairing.

`workbookPreview` returns `originalRevision`, `workbook` with `total`, `returned` and `hidden` row counts, `unchanged`, scene and speaker lookup pairs, and `rows`. Each changed cell has an opaque `id`, a `cell` with `lineId`, `field` and `address`, and the values `original`, `proposed`, `state`, `context` and `recheck`. Context entries contain a field, its original value and the current value. A damaged reference produces a single diagnostic for the row. The optional `cell.invalid` is `reference`, `literal` or `invalid`. Unchanged counts refer to lines. A single line may contribute two changed cells. A paged preview also supplies current `live` entries for the affected active lines with the scene ID and title, speaker name, line text, kind and direction.

Send the opaque edit IDs in `cells`, keeping the same workbook bytes and expected head. Include every selected `context` or `conflict` ID in `overrides` and no other IDs. A `ready` edit needs no override. Edits marked `gone`, `already` or `unsupported` cannot be applied. Changes to dialogue affect the context of a direction and vice versa. Apply rechecks the comparison and selection before saving. A stale head returns a conflict. Reload the current project, compare again and discard previous selections.

Use `workbookApply` for the full editor. For paged scripts use `applyScriptWorkbook` and repeat the identical payload as the same editor to recover a lost receipt while the revision is current. The store checks reservations for the affected scenes and applies the entire selection in one revision.

### Returning translated dialogue

#### Full editor

1. Export a CSV with a target `locale`. Ask the translator to edit only `translation`, keeping identity and context columns intact. Preserve IDs as strings, including any leading zeroes. A filtered batch can be returned separately.
2. Call `translations` with the current project and the returned CSV. The preview preserves CSV order and the spelling of the first language tag. Each row contains `id`, `before` (current translation), `after` (proposed translation) and `status`.
3. Review changes against the same project snapshot. If it changed during review, request a new preview. Apply selected edits by exact dialogue ID in a copy. Preserve any existing language key's casing. Treat new text as a draft. CSV status fields cannot grant approval.
4. Call `validate` with the complete edited copy before replacing the working document. This checks aggregate limits, including project size and language count. Only `save` checks the current database revision and persists the edited project.

#### Paged script

For editor access to an existing paged manuscript send `id`, current `revision` and CSV `text` to `scriptTranslationCsvPreview`. Matched dialogue rows also provide `context` with `scene`, `speaker` and `source` from the saved script. The server bounds the extra context and existing translations to 16 MiB. Divide oversized files by row.

Call `applyScriptTranslationCsv` with the same payload plus the returned `locale`, a nonempty `selected` array of keys like `{"kind":"block","id":"line1"}` and an `overrides` array containing exactly the explicitly selected conflicts. Use an empty array for no conflicts. Supply a unique `requestId` and repeat the identical call after a lost response. The store compares the file again, validates permissions, scene reservations and limits, and records the drafts together. After a conflict request a fresh preview and discard old selections before retrying.

#### Shared comparison rules

| Status | Meaning |
| --- | --- |
| `ready` | A new translation for a matching dialogue line with no existing nonblank text |
| `conflict` | Different translation already present. Require explicit review before replacement. |
| `stale` | Scene ID, speaker ID, original text or supplied context differs from the current dialogue |
| `unknown` | Missing ID, unmatched dialogue or choice row. Never match by position or words. |
| `unchanged` | Existing and returned translations are identical |
| `empty` | Returned translation is blank. Keep the existing translation. |

Use UTF-8 with an optional BOM and a comma delimiter. The required columns are `line_id`, `scene_id`, `type`, `speaker_id`, `text`, `locale` and `translation`. Named columns can be reordered. When present, scene title, speaker name, combined direction, listener ID and listener name must also match. Preserving these fields provides the strongest context check. Quoted cells may contain line breaks and commas. Double internal quotes. The reader reverses one protective tab when the remainder meets the exporter's guard rule.

The whole preview fails for malformed records, duplicate or unrecognized headers, duplicate nonempty IDs, multiple languages, invalid locales, or files without data rows. Limits are 100,000 rows, 8 MiB per CSV and 64 KiB per translation. The server also limits the combined JSON request to 16 MiB including escaped quotes and newlines. Split large exports with `lineIds`. See [the translation tests](tests/translations.rs) for round trips and edge cases.

### Translation checks and terminology

The three localization commands require editor access. They operate on a supplied project without saving it. A translation unit has a stable `{kind,id}` key. Keep both fields because IDs can repeat across namespaces.

| Kind | Source | Translation map |
| --- | --- | --- |
| `block` | Screenplay paragraph of any kind | `meta.translations` |
| `choice` | Choice label | `translations` |
| `objective` | Objective title | `translations` |
| `stage` | Journal stage text | `translations` |

Blank sources, including unlabeled transitions, are skipped. Omit `units` to select all sources or send a nonempty array of distinct valid keys. The checks include private journal entries. Locale comparisons ignore ASCII case. Preserve the existing key spelling when editing a target.

A project may contain a `glossary` of up to 2,000 entries. Each entry requires `id`, `locale`, `source`, `target`, `alternatives`, `notes` and a boolean `caseSensitive`. Each source, target or alternative is a nonblank single line of up to 256 UTF-8 bytes. There may be up to 12 alternative forms. Notes allow up to 2,048 UTF-8 bytes. Use `[]` and `""` for empty alternatives and notes. Matching trims each term and respects the case setting for both languages. Forms must be distinct. Two spellings of a source that differ only by case can coexist in one language if both are case-sensitive. Terms merge by stable ID. JSON and revision history preserve terminology, while the runtime package and XLIFF exclude the glossary.

`localizationCheck` returns `{issues,matches,checked,truncated}`. Each match identifies a source term once per unit by `{kind,id,termId}`, even before a translation exists. Latin words match at word boundaries. Chinese, Japanese and Korean text allows embedded terms. Blank targets do not produce issues. Each issue includes `kind`, `id` and `code`.

| Code | Additional fields | Meaning |
| --- | --- | --- |
| `missingPlaceholder`, `extraPlaceholder` | `token`, `count` | Deficit or excess compared with the source, including repeated arguments |
| `placeholderOrder` | | The same unnumbered printf arguments appear in a different order |
| `length` | `actual`, `limit` | Translated grapheme count exceeds `maxDialogue` or `maxChoice`, each optionally 1–65,536 |
| `speed` | `actual`, `limit` | Dialogue with an explicit duration exceeds `maxReadingSpeed`, optionally 1–100 graphemes per second. The displayed rate rounds up to two decimals. |
| `term` | `termId` | Neither the target term nor any accepted alternative occurs in the translation |
| `inconsistent` | `other` | Another unit with the same source and context has different final wording. The other unit's key remains available on scoped checks. |

The [placeholder scanner](src/localization/placeholders.rs) recognizes common literal tokens up to 128 UTF-8 bytes, including `{name}`, `{{name}}`, `${name}`, `{0}`, `$1`, `%NAME%`, `%02d`, `%s` and `%1$s`. It ignores `%%` and permits reordering indexed arguments. Review complex formatting expressions separately. Each result list is capped at 5,000. The checker also bounds overlapping matches, repeated target scans and placeholder work. If `truncated` is true, retry smaller selections before treating a check as complete.

Compare exact source text in its original context before reusing wording. A block's context includes paragraph kind, speaker, listener and direction. A dialogue line also uses the immediately preceding trimmed parenthetical. Choices compare destinations and stages compare owning objectives. An ordinary save changes inherited final translations to `review` when their source or delivery context changes. A simple move preserves approval if that context stays the same. Restoring an entire revision preserves its approvals. See [the localization tests](tests/localization.rs).

### XLIFF 2.0 exchange

For a saved paged project, the four script commands require editor access and the current revision. `scriptXliffScope` returns `counts` in manuscript order, `objectives` including stage text and `restricted` as the private subset of those objective units. For `scriptXliffExport` set `scope` to `"project"`, `"objectives"`, `{"range":[2,5]}` (one-based scene positions including both endpoints) or `{"selection":[{"kind":"choice","id":"answer"}]}`. The two privacy switches have the same meaning in each editor. The writer streams original scene records into a single size-limited file.

After `scriptXliffPreview`, send the same XML in `text` with `applyScriptXliff`. Use arrays of typed keys in `selected` and `overrides`. The latter must contain exactly the selected conflicts. The store repeats the comparison, validates each target, checks scene reservations and records affected line history in one transaction. Retry an interrupted write with the identical request and UUID. Recheck a newer revision before making any more replacement decisions.

Both `xliffPreview` and `scriptXliffPreview` include `pickup: true` only on `ready` or `conflict` rows where importing the draft would change the target language's voice status from `recorded` to `pickup`. The language tag must match exactly, ignoring ASCII case. Count only selected rows when summarizing the impact. A recorded status can exist without a linked clip. The import keeps any linked clip, source timing and other language tracks. Recording details stay out of the XLIFF file.

1. Call `xliffExport` with different `source` and `locale` language tags. Set `context` to include relevant scene, speaker, listener, cue, direction, destination or objective names and wording in translator notes. Set `includePrivate` only when unpublished objectives may be shared. Both flags are required. The exporter omits internal stage titles and author notes.
2. Keep the file, unit and segment IDs intact and edit only target text. This UTF-8 subset uses one plain-text segment per unit and excludes inline codes and DTDs. The file ID binds the project and language pair. The segment ID fingerprints source wording and context. Neither identifier authenticates the translator.
3. Call `xliffPreview` with the current project, target `locale` and returned UTF-8 `text`. The result includes `source` language, `locale` and ordered `rows`. Each row includes the unit key, original `source` text, current `before`, proposed `after` and a `status` of `ready`, `conflict`, `stale`, `unknown`, `empty` or `unchanged`. Compare by typed identity and recheck changed context. Only an explicit reviewer decision should replace existing text.
4. Apply selected changes as drafts against the reviewed snapshot. File state cannot approve wording. Validate the entire edited project before saving. Each XLIFF file is limited to 8 MiB and each target to 64 KiB. Allow room in the 16 MiB server request for the project and JSON escaping. See [exchange tests](tests/xliff.rs).
