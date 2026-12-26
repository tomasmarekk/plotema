# Plotema runtime

Load an exported `plotema-runtime-1` JSON file in a Rust application, a command-line host or a build pipeline. The same Rust player drives the editor's runtime preview. The crate needs no database, editor process or network connection.

The host owns the display, game clock, audio playback and storage. The library resolves dialogue and choices, checks conditions, advances the graph and preserves state.

## Run the sample

Run these commands from the repository root with a stable Rust toolchain.

```sh
cargo run --locked -p plotema-runtime --example ferry
cargo run --locked -p plotema-runtime -- validate crates/runtime/examples/ferry.json
cargo run --locked -p plotema-runtime -- play crates/runtime/examples/ferry.json --interactive
cargo build --locked --release -p plotema-runtime
```

The executable is `target/release/plotema-runtime` or `target/release/plotema-runtime.exe` on Windows. The commands below assume it is on your PATH.

```sh
plotema-runtime play crates/runtime/examples/ferry.json --locale fr --choose light --save quay.save.json
plotema-runtime play crates/runtime/examples/ferry.json --resume quay.save.json --choose cross
```

The first command lights the lantern, consumes one battery unit and stays at the quay. The second takes the newly available crossing. The final state is `ending` at scene `west`, with the French line “Juste à temps.”

## Integrate the library

In a Rust application's `Cargo.toml`, set the path relative to its manifest.

```toml
[dependencies]
plotema-runtime = { path = "../plotema/crates/runtime" }
```

```rust
use plotema_runtime::{Result, Story};

fn render(package: &[u8], locale: &str) -> Result<Vec<u8>> {
    let story = Story::from_json(package)?;
    let mut player = story.start();
    player.set_locale(locale)?;

    for line in &player.scene().lines {
        let text = player.text(&line.id).unwrap();
        println!("{} ms  {}", line.start_ms, text);
    }
    for id in player.available() {
        println!("[{id}] {}", player.text(id).unwrap());
    }
    player.save()
}
```

Load the immutable `Story` once. Each `story.start()` creates a player with its own flags, variables, locale and position. Use `story.start_at(scene_id)` to enter another scene with fresh defaults. Use `story.resume(bytes)` to continue a saved session. Cloning a player creates an independent branch for a preview or an in-memory undo stack.

Read `player.scene().lines` in order. Schedule each line at its scene-relative `start_ms` for `duration_ms`. Lines can overlap, share a start time or follow a gap left by filtered directions. Resolve character IDs with `story.character(id)`. An empty speaker is allowed. Optional `audio` gives a lowercase SHA-256 hash, MIME type and offset in milliseconds into the clip. Resolve audio in the host's own asset store. The package carries references only. Verify the file's digest and MIME type before playback.

Changing the locale changes the displayed text. The audio reference and its offset always refer to the original recording. To use separately delivered dubs, select the take in your host by line ID and language. Use the timing of the selected take for playback.

Read all choices from `player.scene().choices`, or use `player.available()` for the currently enabled IDs in author order. Send the selected stable ID to `player.choose(id)`. A missing, disabled or out-of-scene choice returns an error and leaves state unchanged. After a successful choice, render the new scene even if the route loops to the same ID.

- `playing` means at least one choice is available.
- `blocked` means there are choices and none currently pass. A game event can unlock a choice through `set_flag` or `set_variable`.
- `ending` means the scene has no outgoing choices. Its lines still play.

The [complete example](examples/ferry.rs) uses a game-supplied battery value and resumes the [sample story](examples/ferry.json) after switching on the lantern.

## Language and rules

`player.text(id)` works for both lines and choice labels anywhere in the story. It returns `None` for an unknown ID. The source string is required for every ID. A blank source stays blank. `set_locale("")` selects the source. Tags match case-insensitively, with no automatic regional substitution. For example, requesting `fr-CA` in a package that only contains `fr` uses the source. A valid but unavailable locale, a missing translation or a blank translation also uses the source. `player.is_fallback(id)` identifies a nonblank source used in place of a translation.

`player.set_flag(name, bool)` accepts positive flag names referenced in the package. A choice with condition `key` needs the flag set, and `!key` needs it clear. A flag effect sets or clears the bit using the same notation. Empty conditions and effects have no flag requirement or write. The flag condition and the typed tests must both pass.

`player.set_variable(id, value)` accepts integers inside the declared domain. Number variables have inclusive bounds. Switches use 0 and 1. Enum values are zero-based option indices. Mode `all` requires every test to pass, and `any` requires one match. An empty test list passes in both modes. Numeric comparisons support `eq`, `ne`, `lt`, `le`, `gt` and `ge`. Switches and enums support equality and inequality. A choice can set any variable, toggle a switch or add to a number with clamping to its bounds. It can write a given variable once.

## Choice history

Use `"once": true` on a choice to disable it for the rest of the run after selection. Repeatable choices remain the default. A choice can also require a prior selection, including a selection in another scene.

```json
{
  "id": "crew",
  "target": "docks",
  "condition": "",
  "effect": "",
  "prior": {
    "mode": "all",
    "tests": [
      { "choice": "ask", "taken": true },
      { "choice": "depart", "taken": false }
    ]
  }
}
```

Here the player must have asked the question and must never have departed. Each group has 1–32 tests. References must resolve to distinct choices other than the owner. Mode `any` requires one match and `all` requires every match. When a build omits a scene, the compiler replaces a test on one of its choices with `{"constant":false}` for a required selection or `{"constant":true}` for a required absence. No excluded choice ID is needed.

The player checks choice history alongside flag and variable rules. `player.taken()` contains distinct accepted IDs tracked by these predicates or by one-use limits. A fresh start has empty history. A rejected selection cannot consume a topic or alter its effects. Clone the player before a decision to support undo.

## Objective journal

The optional `objectives` array contains published objectives. Each has an `id`, a player-facing `title` and ordered `stages`. Each stage has an `id`, journal `text`, `outcome`, `trigger`, `mode` and `requires`. Objectives and stages use a separate ID namespace from lines and choices. Objective titles and stage texts can each have a `translations` object keyed by locale. The compiler applies the same language selection, approval and fallback settings as for choice labels. Internal stage names, notes and character, location and storyline links stay in the editor.

For example, adding this field to the ferry package records the moment the traveler lights the lantern and then reaches the west bank.

```json
{
  "objectives": [{
    "id": "passage",
    "title": "Cross the river",
    "translations": { "fr": "Traverser la rivière" },
    "stages": [
      {
        "id": "lit", "text": "The lantern is on.", "outcome": "active",
        "trigger": { "kind": "choice", "target": "light" },
        "mode": "all", "requires": []
      },
      {
        "id": "arrived", "text": "You reached the west bank.", "outcome": "completed",
        "translations": { "fr": "Vous avez atteint la rive ouest." },
        "trigger": { "kind": "scene", "target": "west" },
        "mode": "all", "requires": ["lit"]
      }
    ]
  }]
}
```

Entering the starting scene fires matching stages at step 0. Each accepted choice advances the step by one, fires choice stages and then processes entry into the destination at that same step. A refused choice leaves the journal unchanged. A stage fires once, in declaration order, when its trigger matches and its prerequisites hold. Each prerequisite names a distinct earlier stage of the same objective. An empty list passes in either mode. A stage can satisfy a later stage on the same trigger. An unmet stage needs another matching visit. The first `completed` or `failed` outcome closes that objective permanently for this run. Journal progress never changes game rules.

Use `story.objectives()` to inspect definitions. Use `player.journal()` for all fired entries in order and `player.journal_since(count)` for the entries after the first `count`. Each entry contains `objective_id`, `stage_id`, `outcome`, `title`, `text` and `step`. The last entry for each objective gives its current state. Changing locale updates the rendering of past entries on the next read. Title and text fall back independently.

## Reactive dialogue

A `plotema-responses-1` file holds a selected set of events in one language. Load it independently of the scene graph. The bank contains the selected dialogue, speaker IDs and names, event keys, rules and variable definitions. Every recipient can read this information. Each session has its own variable values, clock and selection history. Story choices have no effect on a response session unless the host explicitly passes updated values.

```rust
use plotema_runtime::{Result, responses::Bank};
use std::collections::BTreeMap;

fn greet(bytes: &[u8]) -> Result<Vec<u8>> {
    let bank = Bank::from_json(bytes)?;
    let mut session = bank.start(42);
    let values = BTreeMap::from([("open".to_owned(), 1)]);
    let decision = session.fire("Hall.Open", 1500, &values)?;
    if let Some(id) = decision.selected {
        for line_id in &bank.variant(&id).unwrap().line_ids {
            let line = bank.line(line_id).unwrap();
            println!("{} says {}", line.name, line.text);
        }
    }
    session.save()
}
```

Event keys match ASCII letters case-insensitively. Time is absolute in milliseconds and can stay the same or increase between calls. Unknown keys, invalid variable overrides and backwards time return an error before changing state. Valid overrides persist even if no variant plays. Only the selected variant applies its effects, increments its use count and starts the event and variant cooldowns. A cooldown expires at the exact end of its interval. A one-use variant remains spent throughout the session.

The highest eligible priority wins. Among tied variants, `ordered` picks the first, `rotate` picks the first with the fewest uses, and `shuffle` draws from the least used with a seeded sequence. Shuffle avoids the previous winner of that event whenever another equally eligible variant exists. The same seed, including zero, and input sequence reproduce the same decisions. Use `bank.resume(&saved)` to continue with the same clock, counts, variables and shuffle state. The save requires the identical bank bytes.

Replay recorded inputs with `plotema-runtime responses bank.json --trace events.json`. The authoring application's [Event sequence](../../docs/guide.md#testing-events-together) reads and writes this format. Rust hosts can parse recordings with `responses::Trace::from_json` and pass each step's key, time and values to a single session started with the recorded seed. An example `events.json` for the event above follows.

```json
{
  "seed": 42,
  "steps": [
    { "key": "Hall.Open", "atMs": 1500, "values": { "open": 1 } },
    { "key": "Hall.Open", "atMs": 2100, "values": {} }
  ]
}
```

The result contains the bank's `sha256`, ordered `decisions` and final `values`. Each decision contains a `selected` variant ID or `null`, plus `candidates` in author order. A candidate reports its ID, reason, use count after the event, remaining cooldown in milliseconds and zero-based failed test indices. Reasons are `eventCooldown`, `once`, `cooldown`, `condition`, `priority`, `tie` or `selected`. Only a failed condition group produces test indices.

A bank can contain 1,000 events and 10,000 variants, with up to 500 variants per event and 1–16 distinct line IDs per variant. Priorities range from 0 to 999 and cooldowns from 0 to 86,400,000 ms. The command accepts up to 10,000 calls and 100,000 candidate evaluations. The bank, trace and result each have a separate 16 MiB limit. A failed trace writes a JSON error to stderr and no decisions to stdout.

### Checking a response bank

Export a [dialogue test suite](../../docs/guide.md#checking-dialogue-after-a-rewrite) and a source-language response bank for the same project. The bank may come from a later revision. Run the following command in the build that produces the bank.

```sh
plotema-runtime responses bank.json --tests tests.json
```

Each test starts with its own seed and a fresh session. The JSON report on stdout includes the bank hash and revision, overall `passed`, and a `tests` array. Each result has its baseline revision and either a `comparison` or a `blocked` object. A missing event or invalid override blocks that recording and the other tests still run. Steps are zero-based. Add one for the call number shown in Plotema.

- `initialChanged` compares defaults of variables referenced by rules on recorded events. Variables exclusive to unrelated events do not affect this comparison.
- The flags in `changes` cover `selection` (event and response IDs, including silence), `dialogue` (ordered line IDs, speakers, display names and exact text) and `effects` (assigned variable IDs and their resulting values). Multiple flags may apply to the same step. Changes to unused alternatives or candidate rejection reasons alone do not fail a test.
- Exit status is zero only when all tests pass. A changed or blocked test produces a complete JSON report and a nonzero exit status. A malformed suite, a different project ID or a translated bank results in a JSON error on stderr without a test report.

Rust hosts can load the bytes with `responses::regression::Suite::from_json`, call `suite.run(&bank)` and inspect `report.passed`. The `plotema-response-tests-1` format supports 1–100 tests and at most 50,000 calls across a 16 MiB file. Each run retains the per-trace call and candidate limits. Test files include the recorded inputs and checksums of the performed dialogue. They omit the original dialogue text and author details.

## Command-line contract

| Command or option | Behavior |
| --- | --- |
| `validate FILE` | Check the package and print its SHA-256, entry scene, locale list and counts. |
| `responses FILE --trace EVENTS.json` | Replay a single sequence and print decisions and ending values. |
| `responses FILE --tests SUITE.json` | Check a source-language bank and fail the build on changed or blocked tests. |
| `play FILE` | Print the resulting scene and state as one JSON object. |
| `--scene ID` | Start at another scene with defaults. Mutually exclusive with `--resume`. |
| `--resume PATH` | Restore position, variables, flags and language from a save. |
| `--locale TAG` | Choose the language for the result, overriding a resumed locale. |
| `--set ID=N` | Override a variable before replay. Repeat for distinct variables. |
| `--flag NAME`, `--clear-flag NAME` | Set or clear a referenced flag before replay. |
| `--choose ID` | Take a choice. Repeat in route order. |
| `--path PATH` | Read a JSON array such as `["light","cross"]` instead of supplying `--choose`. |
| `--interactive` | Continue from the scripted result by entering choice numbers. Quit with `q` or EOF. |
| `--save PATH` | Write the final save to a new file. Existing files are protected. |
| `--version`, `--help` | Print the program version or command syntax. |

A successful `validate` or `play` exits with code 0. Both `blocked` and `ending` are valid results. A failed operation exits with code 1 and prints a JSON error to stderr. Interactive prompts also go to stderr. Only the final result goes to stdout.

Playback fields include `sha256`, `sceneId`, `locale`, `status`, `flags`, `values`, `available`, `lines` and `choices`. The two arrays contain resolved `text` and a `fallback` boolean. `choices` includes disabled choices. Use `available` to decide which IDs the user can activate. A nonempty remembered set is returned as `taken`. Remembered IDs, flags and variable keys are sorted for repeatable output.

For a package with objectives, `validate` reports `objectives` and `stages` counts. The `play` result includes a chronological `journal` array with `objectiveId`, `stageId`, `outcome`, `title`, `text` and `step`. The array is empty until a stage fires. Interactive mode displays each new entry before the lines of the destination scene.

## Package and save boundaries

- Packages, saves and CLI path files are each limited to 16 MiB. A package supports 1–10,000 scenes, 100,000 combined lines and choices, 1,000 variables and 128 locales. A scripted route supports up to 100,000 steps.
- A package supports 1,000 objectives, 10,000 stages overall and 64 prerequisites per stage. The total size of titles repeated once per stage must fit in 8 MiB for each language, including the source.
- Every scene target, cast reference, rule operand and source string is checked before playback. Line and choice IDs share one namespace. Self-loops, disconnected scenes, overlapping lines and scenes without dialogue are valid. Validation checks structure and references. Use the editor's story checks to inspect reachability and continuity.
- `plotema-save-1` stores a SHA-256 fingerprint of the original package bytes. Even reformatting the JSON changes that fingerprint. Keep the matching package with its saves. Resume checks the fingerprint, scene, locale, variable domains and flag names. The fingerprint identifies a package. A host that needs tamper resistance must authenticate its own saves.
- With objectives or tracked selections, the save's `journal` field stores the initial scene and up to 100,000 accepted choice indices in the current run. Each index refers to the full choice list of its scene. Resume verifies the route, history predicates and destination and reconstructs both the journal and selection history. Host code can override flags or variables between decisions, so resume validates their final domains without rechecking historical flag or variable tests. Packages without objectives or tracked selections retain no route in the save.
- The package contains player-visible text and story logic. Treat the full file as readable by anyone receiving it.

## Migrating a saved position

Keep the exact previous export with each save. First call `previous.resume(&bytes)?`, then explicitly call `player.migrate(&next)?`. Persist the returned player's new save under the new build only after success. A failed conversion leaves the previous player and save untouched. Checkpoint or authenticate user-supplied saves separately in the host.

The target must be an export of the same project at an equal or higher revision. Existing variables must keep their IDs and types. Numeric values must still fit. An enum selection follows its exact option name across reordering. Added variables start at their declared defaults. Active flags must still exist. The locale is carried forward, with the usual fallback behavior.

When a route is present, migration maps each accepted choice by stable ID, verifies its source, target and history guards, then rebuilds the journal. Previously recorded objective IDs, stage IDs, outcomes and steps must survive. Title, dialogue, translation and ordering changes can be compatible. Game state is carried forward without running choice effects twice. Migration refuses to invent or discard route history. A save without a route can move only to another build without a route, using its current scene ID.

## Verification

```sh
cargo test --locked -p plotema-runtime
cargo clippy --locked -p plotema-runtime --all-targets -- -D warnings
cargo fmt -p plotema-runtime --check
```

Licensed under [AGPL-3.0-only](../../LICENSE).

## Streaming responses

```sh
plotema-runtime responses bank.json --stream 42 --capture playtest.plotema-live
```

Start one child process per session. The unsigned 32-bit seed controls randomized selection. The optional capture path must be new. Read stdout and send stdin as UTF-8 JSON objects terminated by LF. Read one reply for each request, starting with the initial `ready` message. Use a separate stream for stderr. The [Godot example](../../integrations/godot) handles this on a worker.

1. `ready` includes `bank` with the recording format, project ID, revision, locale, SHA-256 and seed.
2. Send one trace step such as `{"key":"Train.Arrival","atMs":1200,"values":{}}`. Timestamps are nondecreasing integers from zero through 2⁵³ − 1. Each request including LF may use up to 256 KiB.
3. `played` contains the zero-based accepted `step`, `selected` variant ID or null, ordered `lines` with `id`, `speaker`, `name` and `text`, and the resulting assignments in `effects`. A silent call still applies its incoming values.
4. An `error` returns a code of `size`, `format`, `time`, `event` or `values`. Correct the request or skip it. The simulation and accepted step number remain unchanged.
5. Send `{"finish":true}` or close stdin. The `finished` reply gives the accepted event count. Startup failures exit without a ready message.

Every reply has a `type` and a `capture` status. Recording is `off` by default. A new capture starts as `recording`, then ends as `finished`, `limit` or `failed`. Recording stops before exceeding 10,000 events, 100,000 evaluated variants, 2 MiB of trace input or 6 MiB of capture data, reserving room for envelope fields. Play continues after a limit or a write failure.

The append-only capture records the header, accepted inputs, event and response IDs, effects and a digest of the lines delivered. It excludes script text and speaker names. Keep these files private. Inputs may reveal game state and story structure. The digest allows comparison with a revised script and does not authenticate the capture. Rust tools can use `responses::live::Capture::parse` on a snapshot. An unfinished last line is ignored until LF arrives. An absent end marker indicates an open or interrupted recording.

## Delivering a story update

Keep the original exported bytes. In the editor open Build, choose the engine export menu and select an earlier saved revision with the same export settings. For a previously shipped file, use the actual artifacts instead. This works across compiler versions as long as both packages validate.

```sh
plotema-runtime diff shipped.json approved.json --output change.plotemaupdate
plotema-runtime apply shipped.json change.plotemaupdate --output staged.json
```

Both commands require a new output path and report the target revision, SHA-256 and output size. The target must have the same project ID and a higher revision. Prefer a full export when a small or extensively edited script produces a larger update. Compare the target digest with your approved release before activation. Distribute only through a trusted channel. A checksum alone cannot authenticate a publisher. Updates can include readable dialogue. Audio and external assets ship separately.

The UTF-8 JSON object uses `format` equal to `plotema-update-1`, `projectId`, `fromRevision`, `toRevision`, `baseSha256`, `sha256`, `bytes` and `parts`. Both lowercase hex digests cover exact export bytes, including whitespace. Concatenate the parts in order. Each is either `{"copy":[offset,length]}` in zero-based bytes of the original file, or `{"insert":"text"}` in UTF-8. Every part must be nonempty and copy ranges must end and start at character boundaries. The limit is 100,000 parts and 16 MiB each for the base, update and reconstructed export. The player verifies length, hashes, project, revisions and the complete target story. Building and validating both exports still requires the complete stories in memory.

`plotema_runtime::update::create` generates the change file, returning `None` if it exceeds the wire limits. `update::apply` returns exact bytes and a validated story. For a running game follow [the migration rules](#migrating-a-saved-position) before switching versions. Persist the new export and its matching save as a pair and retain the originals until recovery is verified.
