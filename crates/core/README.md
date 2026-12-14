# Plotema core

The Tauri application and the self-hosted server call the same Rust entry point, `Store::call(action, payload)`. Each workspace owns one SQLite database. The native app and remote workspace keep independent histories. For projects with media, use the `.plotema` bundle in the application to transfer the referenced files alongside Plotema JSON.

## Command contract

The payload and result are JSON values. See [the Rust model](src/model.rs) for field types and [the integration tests](tests/workflows.rs) for runnable examples.

| Action | Payload fields | Result |
| --- | --- | --- |
| `list` | Optional `archived` boolean, default false | Project summaries in descending update order |
| `get` | `id`, optionally `revision` | Latest project or exact snapshot |
| `save` | `project` | Saved project with server-assigned revision and Unix timestamp in milliseconds |
| `validate` | `project` | `null` if the complete project meets model constraints. Leaves storage unchanged. |
| `history` | `id` | Revision, title and timestamp for each snapshot, newest first |
| `restore` | `id`, current `revision`, `fromRevision` | New head containing the selected snapshot |
| `archive`, `unarchive` | `id`, current `revision` | New head with changed library visibility |
| `play` | `project`, optional `start` scene ID, optional `path` array of choice IDs and optional `initial` array of true flag names | `sceneId`, sorted active `flags`, `available` choice IDs in author order, `blocked` choices and `trail` of scene IDs |
| `analyze` | `project` | `issues`, `words`, `reachable`, `endings` and `complete` |
| `import` | `format`, `text`, optional fallback `title` | Unsaved project with a fresh ID and revision zero |
| `export` | `project`, `format`, optional `lineIds` and `locale` for CSV or `firstSceneNumber` for Fountain and FDX | UTF-8 text |
| `translations` | `project`, `text` containing a returned locale CSV | Read-only preview with `locale` and ordered `rows` |
| `putAsset` | `mime`, `base64` | Immutable file metadata with `hash`, `mime` and decoded `bytes` |
| `getAsset` | `hash` | Verified file content with `mime` and `base64` |

Create a project with a fresh ID and revision zero. Subsequent writes require the exact head revision. A stale write returns `conflict`. Keep the edited document available so the user can save a copy under a fresh ID or explicitly reload. The other error codes are `invalid`, `not_found` and `storage`.

SQLite compares and updates the head in an immediate transaction. Identical ordinary saves reuse the existing revision. Restores and archive changes preserve all previous revisions. Snapshots contain compressed JSON. History grows with use and the database is unencrypted. See [hosting and backups](../../docs/hosting.md) for operational guidance.

## Story bible and media

The [story bible types](src/bible.rs) are optional extensions. Existing documents retain their structure. IDs remain stable across renames and reordering. Each collection has unique IDs and beat IDs are unique across storylines.

| Field | References and constraints |
| --- | --- |
| Project `storylines` | Titled, colored arcs with a summary, status and ordered beats. Each beat can refer to an existing scene by `sceneId`. |
| Project `locations` | Named locations can use an image asset as `mapId` and list other files in `assetIds`. |
| Project `relationships` | Each link connects two distinct character IDs through `from` and `to`, with a label and description. |
| Project `assets` | Each entry has its own `id`, `name`, `description` and the file metadata returned by `putAsset`. Multiple entries may reference one file. |
| Character `profile` | Optional biographical, story and performance notes, ordered custom `fields` with `name` and `value`, image asset ID `portrait` and related `assetIds`. Blank custom fields are valid drafts. |
| Scene links | Optional `storylineIds`, `castIds`, `assetIds`, `locationId` and map `pin`. Both coordinates `x` and `y` range from 0 to 1 inclusive. |

Optional single references may be empty strings. Arrays of references must contain distinct, known IDs. Names and titles are single lines of 1 to 1,024 UTF-8 bytes containing at least one non-whitespace character. Colors use `#rrggbb`. The 8 MiB project size limit includes metadata and excludes media content.

1. Send each file to `putAsset` using standard padded base64 without a data URL prefix. Decoded files are limited to 6 MiB each. Accepted types are `image/png`, `image/jpeg`, `image/webp`, `audio/mpeg`, `audio/wav` and `audio/ogg`. The core checks [format signatures](https://mimesniff.spec.whatwg.org/#matching-an-image-type-pattern) and looks for Opus, Vorbis, Speex or FLAC at the start of the first [Ogg packet](https://www.rfc-editor.org/rfc/rfc3533#section-6). Playback depends on the client decoder.
2. Keep the returned file metadata in the project. Each lowercase SHA-256 hash identifies one workspace file. Projects and historical revisions reuse these bytes. Removing an entry leaves its file available to earlier revisions. Uploaded files also remain if the user abandons the edit.
3. Use `getAsset` once per distinct hash to include media in a backup. Core JSON exports include metadata only. For a transfer, import and validate the metadata, upload the files in the destination workspace and then save. The save transaction checks the hash, media type and byte count of every declared file. A missing file rejects the entire save. See the [transfer and migration tests](tests/bible.rs).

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

## Story logic

Every connection is explicit. An empty label represents a plain continuation. A scene without outbound choices is an ending.

Flags begin false by default. For a condition, `key` requires the flag to be true and `!key` requires it to be false. As an effect, `key` turns the flag on and `!key` turns it off. A blank condition always passes. A blank effect changes nothing. Names are case-sensitive and permit Unicode letters and numbers, periods, underscores and hyphens. Invalid conditions never pass. Invalid effects are ignored. Both produce a diagnostic.

To reproduce a problem, supply the project revision, optional start scene and initial state, and the exact sequence of choices. For example, `"initial":["key"]` starts with the key flag enabled. The array accepts positive names only. Playback applies the selected effects in order, rejects illegal paths and includes the starting scene and all subsequent visits in `trail`, even when a loop revisits a scene. Each unavailable choice in the current scene appears in `blocked` with its `id` and original `condition`. A run can contain up to 100,000 steps and 100,000 initial flags. The `start` and `initial` overrides affect only the current playback request. Analysis always begins at the project entry point with no active flags.

Analysis explores reachable combinations of scenes and flags that affect conditions. It follows the reverse graph from endings to find paths with no possible exit. A loop with an available exit is valid. Incomplete drafts can be saved with empty paragraphs, missing speakers, invalid flag expressions or unreachable scenes. Broken ID references and duplicate line IDs are rejected.

- Exploration stops at 50,000 states, 250,000 transition checks or a copying budget of two million flag entries. When `complete` is false, reachability and ending counts are lower bounds. The analyzer suppresses conclusions that require exhaustive exploration.
- `words` counts Unicode word segments in script blocks. It excludes titles, notes, choices and speaker names. This is an estimate, particularly for languages that require dictionary-based segmentation.
- A project may contain 1 to 10,000 scenes, up to 100,000 blocks and choices combined, and at most 8 MiB of compact UTF-8 JSON. Input files are limited to 8 MiB and generated text exports to 64 MiB. IDs use ASCII alphanumerics, periods, underscores or hyphens, up to 128 bytes. Project titles, scene titles and character names must be nonempty single lines up to 1,024 UTF-8 bytes.

## Dialogue production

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

## File exchange

| Format | Direction | Scope |
| --- | --- | --- |
| `json` | Both | Full project, including branches, flags, editorial notes and character descriptions. Import generates a fresh project ID while retaining internal IDs. History remains in SQLite. |
| `fountain` | Both | Plain-text screenplay in outline order. Supports common scene headings, action, character cues, parentheticals, dialogue and transitions. Imports standalone and inline editorial notes separately. |
| `fdx` | Both, experimental | Screenplay XML in outline order. Text runs are flattened. The importer accepts UTF-8, disables DTDs and limits XML nodes. |
| `csv` | Export and translation review | A row per dialogue block and labeled choice with stable line and scene IDs, character information, production status and branch data where applicable. |

The two screenplay formats use editorial notes for branches. Import links scenes sequentially. Original working notes stay out of these exports. Keep a JSON copy for round trips. Advanced typography, pagination, production revisions, concurrent dialogue layout and full title pages are outside the current interchange subset. Review the [Fountain syntax](https://fountain.io/syntax/) and [Final Draft's compatibility guidance](https://kb.finaldraft.com/hc/en-us/articles/15575076862228-Can-Final-Draft-import-a-file-written-in-a-Fountain-based-screenwriting-program). The test suite verifies the parser and writer together. Interoperability with a running Final Draft installation remains unverified.

For a contiguous range in Fountain or FDX, pass a valid project containing just those scenes and set `firstSceneNumber` to the original starting ordinal, an integer from 1 through 10,000. For example, a value of 9 gives the first two headings [Fountain numbers](https://fountain.io/syntax/#scene-headings) `#09#` and `#10#` or [FDX paragraph attributes](https://pkg.go.dev/github.com/LaPingvino/lexington/fdx#Paragraph) `Number="09"` and `Number="10"`. This replaces an existing Fountain number at the end of the heading in the exported text. Omit the option to keep the original heading text without adding numbers.

With `lineIds` present the CSV includes only those dialogue blocks, once each, in outline order. An empty array yields only a header. An unknown ID or a non-dialogue ID rejects the request. The direction field combines the immediately preceding parenthetical and the block's own direction. Supplying `locale` adds `locale`, `translation` and `translation_status` columns while preserving the original text. A blank or absent translation is marked `missing`. Choices have no translation fields in the current model.

CSV uses UTF-8 with a byte order mark, quoted fields and CRLF record boundaries. Formula-like cells receive a leading tab to reduce [spreadsheet interpretation risks](https://owasp.org/www-community/attacks/CSV_Injection). This tab is part of the CSV data. Use JSON for exact source strings in automated pipelines.

### Returning translated dialogue

1. Export a CSV with a target `locale`. Ask the translator to edit only `translation`, keeping identity and context columns intact. Preserve IDs as strings, including any leading zeroes. A filtered batch can be returned separately.
2. Call `translations` with the current project and the returned CSV. The preview preserves CSV order and the spelling of the first language tag. Each row contains `id`, `before` (current translation), `after` (proposed translation) and `status`.
3. Review changes against the same project snapshot. If it changed during review, request a new preview. Apply selected edits by exact dialogue ID in a copy. Preserve any existing language key's casing. Treat new text as a draft. CSV status fields cannot grant approval.
4. Call `validate` with the complete edited copy before replacing the working document. This checks aggregate limits, including project size and language count. Only `save` checks the current database revision and persists the edited project.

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
