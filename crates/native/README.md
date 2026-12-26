# Plotema native runtime

Build the engine library with `cargo build --locked --release -p plotema-native`. The library is `plotema_native.dll` on Windows, `libplotema_native.so` on Linux and `libplotema_native.dylib` on macOS. Link the matching target with [plotema.h](plotema.h). This component uses the [Rust story player](../runtime), including its validation, rule evaluation, localization and save format.

## Calling convention

Require `plotema_abi() == 1`. Create a handle with `plotema_create()`. Calls are synchronous. Serialize access to each handle and destroy it exactly once with `plotema_destroy()`. Separate handles are independent, including when they use the same export.

`plotema_call(handle, command, input, size, &length)` reads up to 16 MiB. Use UTF-8 without a terminator. Pass a null input only for a zero-length request. The reply points to exactly `length` bytes of UTF-8 JSON owned by the handle. Copy them before calling again or destroying the handle. Never pass the borrowed pointer as an input. A null result indicates a transport error. Retire the handle and restore the last checkpoint on a fresh one.

| Command | Input | Successful result |
| --- | --- | --- |
| 1 OPEN | Original runtime package bytes | New frame at the entry scene |
| 2 STEP | Update object | Updated frame |
| 3 SAVE | Empty | `save` containing the complete save JSON as a string |
| 4 RESUME | Original save bytes | Frame restored against the exact current package |
| 5 REIMPORT | Replacement runtime package bytes | Migrated frame, subject to the [migration rules](../runtime/README.md#migrating-a-saved-position) |
| 6 RESTART | Scene ID, or empty for the entry scene | Fresh frame with reset state |
| 7 JOURNAL | JSON unsigned integer | Localized `entries` after skipping this many entries |
| 8 FRAME | Empty | Current frame |
| 9 UPDATE | Trusted `.plotemaupdate` bytes | Migrated frame after [verification](../runtime/README.md#delivering-a-story-update) |
| 10 PACKAGE | Empty | `package` containing the exact current export as a UTF-8 string |

Each handle retains a copy of the export. UPDATE validates the reconstructed package and migrates the player before replacing either. After success, refresh the journal and save PACKAGE and SAVE together for the next launch. Preserve whitespace when encoding either string. Earlier ABI 1 libraries reject these two additional commands. Distribute the matching runtime with your adapter.

A successful reply has `ok: true`. Rejected commands have `ok: false`, a stable `code` and a diagnostic `message`. The previous player remains available. Handle rejection before updating game state. The codes are `invalidJson`, `invalid`, `unknownScene`, `unknownChoice`, `unavailable`, `unknownVariable`, `invalidValue`, `unknownFlag`, `invalidLocale`, `wrongPackage` and `invalidState`.

## Synchronizing a turn

Send only changed inputs. The following step supplies a battery reading, selects French and tries a stable choice ID atomically.

```json
{"variables":[{"id":"charge","value":5}],"locale":"fr","choice":"light"}
```

All fields are optional. A `flags` array accepts entries such as `{"id":"ready","value":true}`. The engine applies the locale, variables and flags before testing the choice. It rejects duplicate writes in either list and rolls back all changes if any part fails. Treat the returned values as authoritative after choice effects, including a loop back to the same scene.

The `frame` contains `projectId`, `revision`, `fingerprint`, `title`, `sceneId`, `sceneTitle`, `status` and `locale`. It also includes these arrays.

- `lines` have an ID, kind, localized text, fallback bit, speaker and listener IDs, start and duration in milliseconds, and optional audio with hash, MIME type and offset. Changing the locale leaves the original audio reference and offset unchanged. Resolve media against a trusted game asset catalog. Use the line ID and locale to select a separately delivered dub.
- `characters` gives IDs and names of the speakers and listeners in this scene.
- `choices` gives every ID in author order, its target scene, localized text, fallback bit and enabled state. Submit the ID only.
- `variables` gives each declared ID, display name, kind, current integer value, numeric bounds and enum options where applicable.
- `flags` lists currently true names. `taken` lists remembered choices.

After a locale change, restore, restart or reimport, refresh the journal from zero. When upgrading an old save, open the original package, resume the save, reimport the new package and write a separate checkpoint. Preserve the original pair until the upgrade succeeds.

[The C++ host](../../tests/engine/host.cpp) exercises the shared library using [the ferry example](../runtime/examples/ferry.json). On Linux with the default Cargo output directory run the following commands from the repository root.

```sh
c++ -std=c++17 -Icrates/native tests/engine/host.cpp -Ltarget/release -lplotema_native -o target/host
LD_LIBRARY_PATH=target/release target/host crates/runtime/examples/ferry.json
```
