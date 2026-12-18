# Plotema for Unreal Engine

This experimental plugin targets Unreal Engine 5.9 desktop projects. It runs the Rust story player in the game process. The editor module imports a story as a content asset. Gameplay and Blueprint code use the runtime module. No server, authoring project or Rust toolchain is required on a player's machine.

## Install from source

1. In the Plotema repository, run `npm run package:unreal` with Cargo, Node and tar available. This creates a source plugin including the native player for the build host under `target/unreal`. A custom `CARGO_TARGET_DIR` moves that directory. Use `PLOTEMA_UNREAL_OUT` to override the destination.
2. Close the target Editor. Extract the trusted archive under the game's `Plugins` folder so that `Plugins/Plotema/Plotema.uplugin` exists. Keep the `ThirdParty` directory. Regenerate the project's C++ files, build its Editor target, enable **Plotema** in Plugins and restart if prompted. A source plugin needs the Unreal C++ toolchain. Blueprint gameplay works after compilation.
3. In Plotema, open **Delivery → Build → Game engine → Unreal Engine**. Resolve blocking issues before downloading. Drag the resulting `.plotemastory` into the Content Browser. The plugin checks the export in Rust before accepting it. The format contains the same bytes as the runtime JSON. Rename an existing runtime export to `.plotemastory` if necessary. Editable projects and response banks have different formats.
4. Place a **Plotema Component** on an actor, assign the imported asset to **Initial Story**, and keep **Open On Begin Play** enabled. Bind **On Frame Changed** and **On Rejected**. Read **Current** after binding in case play has already started. Alternatively, disable automatic opening and call **Open Story** after binding. Ensure a level, asset manager or explicit cooking rule references the assets you ship.

For a package containing more than one platform, supply the actual libraries built for your targets. Check the architecture of both the development host and the game. Supply one file per platform.

```sh
npm run package:unreal -- builds/win/plotema_native.dll builds/linux/libplotema_native.so builds/mac/libplotema_native.dylib
```

Windows and Linux use x86-64. The Mac library can be Intel, Apple Silicon or universal. Only package platforms present in your archive. The Rust binary is staged as a loose runtime dependency. When packaging the plugin with Unreal Automation Tool, specify the available target platforms explicitly and keep the supplied filter. Verify the imported assets and runtime library in a cooked game on every target.

## Play the ferry sample

Import `Samples/Ferry.plotemastory` as above. In the Event Graph, build the following sequence. The component is the target of each call.

1. Call **Open Story** with the ferry, then **Set Story Locale** with `fr`. Break **Current** into its fields. The opening scene is `quay`. The `cross` choice starts disabled.
2. Call **Choose** with `light`. The player stays on the quay, spends one charge and enables the crossing. Redraw after every successful transition, including loops.
3. Use **Save Position** to obtain an opaque byte array. Keep it in a SaveGame object with the frame's fingerprint. Call **Restart Story**, **Resume Position** with the saved array and **Choose** with `cross`.
4. The ending is `west`. Its first line reads “Juste à temps.” Read **Status** to distinguish an ending from a blocked scene. **Close Story** releases the session. End Play also closes it.

## Synchronize game state

Call each component on the game thread. Each session owns its own state. Read **Lines**, **Characters** and **Choices** for the current scene. Resolve the optional audio hash in your asset catalog and use the supplied timing and offset. A missing audio reference has an empty hash. A fallback line uses the source language.

Pass the choice ID to **Choose**. For a decision that also depends on game state, use **Make Plotema Turn** with **Apply Turn** instead. Supply arrays of variable and flag writes keyed by case-sensitive IDs. Leave the choice ID empty to synchronize state alone. Set **Set Locale** to change the language, including a blank locale to return to the source. Switches use 0 and 1. An enum value indexes the variable's current options.

For example, supply `charge = 5`, locale `fr` and choice `light` in one turn on a fresh ferry. Read back the resulting charge of 4. A duplicate write, invalid value or unavailable choice rejects the whole turn. Branch on the return value and inspect **Last Error** before making the next call. Use **Read Journal** with an offset to retrieve new entries. Refresh from zero after language changes, reload, restart or restore.

## Reimport and restore

Keep the same source path across revisions. In the Content Browser choose **Reimport** on the existing asset. An invalid export or a different project leaves the asset unchanged. A component with **Reload In Editor** enabled also attempts to migrate its running session. Other sessions keep playing their original revision. In a packaged game use **Reload Story** with another cooked asset explicitly.

A reload uses a complete compatible export. The Rust player checks the revision, recorded route and typed values, and preserves past effects. An incompatible migration leaves the active player on its old revision. Use **Current → Fingerprint** to identify the playing bytes even when the source asset has changed. Never discard an old export while a checkpoint still depends on it. To upgrade, open the matching original asset, resume the original bytes, reload the replacement and save separately. The player accepts at most 16 MiB per input.

## Verification

In the Editor's Automation window run `Plotema.Story.ImportAndPlay`. It creates a temporary story, compiles a Blueprint, executes a choice, checks independent sessions and atomic rollback, reimports an edited translation and restores the migrated checkpoint. A successful process exit alone does not establish a passing automation test. Check the test result and error events.

The plugin and native runtime are distributed under AGPL-3.0-only. See the included LICENSE.

## Deliver an update during play

1. In Plotema open **Delivery → Build → Game engine → Story update**. Choose the earlier revision, then compare its SHA-256 with the running frame's fingerprint. For previous builds made with different export settings, use `plotema-runtime diff` on the two shipped files instead.
2. Deliver the `.plotemaupdate` as trusted binary data through your game's content system. Verify the intended release using your own trusted manifest. The digests in the file detect mismatches and cannot establish authorship.
3. Call **Apply Story Update** with the byte array on the game thread. The component validates the exact base and target, migrates the live position and broadcasts the new frame. A successful update detaches the player from the original asset and its automatic reimports. On rejection inspect **Last Error** and keep the previous export and checkpoint.
4. Refresh the journal. Persist **Export Story** and **Save Position** together. On the next launch call **Open Story Bytes** before **Resume Position**. Keep the previous pair until the new pair has been tested.

The package includes `Samples/Ferry.plotemaupdate` for the matching sample. It changes the French greeting and advances the export from revision 4 to 5. Updates are synchronous, require working memory for both versions and contain story data only. Use a loading boundary for large changes.
