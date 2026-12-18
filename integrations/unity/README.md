# Plotema Runtime for Unity

Play a standalone `plotema-runtime-1` story through the Rust player. The game supplies UI, the clock, audio clips and persistence. Each session has independent choices, flags, journal, language and variables. There is no network service to run in the game.

This integration targets Unity 6 desktop and uses the Unity Newtonsoft Json package. It is experimental. Validate the target Editor, player backend, architecture and signing setup with your build before distribution. Only install a package from a trusted build. The native code runs inside the Unity process.

## Build and install

1. From the Plotema repository root, run `npm run package:unity` with Rust and Node installed. This builds the native library for your host and writes a Unity package tarball to `target/unity`. With a custom Cargo target directory, look under that directory. Set `PLOTEMA_UNITY_OUT` to change the archive destination.
2. In Unity Package Manager, select **Install package from tarball** and choose the generated `.tgz`. The build step supplies the platform plug-ins, importer settings and sample assets. The source directory alone is incomplete.
3. Under **Samples**, import **The Last Ferry**. Add `FerryDemo` to an empty GameObject. Assign the imported `Ferry.json` to **Ferry** and enter Play Mode. Watch the Console for the French arrival line “Juste à temps.” This path switches on the lamp, saves, restarts, restores and crosses the river.
4. For your own story, add **Plotema → Story Player** to a GameObject. Assign the JSON created by Plotema's runtime build to **Story**. Keep **Open On Enable** selected, or call `Open(TextAsset)` yourself. Use the runtime story export. Project archives and reactive response banks have different formats.

To make a multi-platform package, build the native crate on each target and pass the actual library paths together. Supply one binary per operating system. Include the architecture of both the machine running the Editor and the machines that will run your game.

```sh
npm run package:unity -- builds/win/plotema_native.dll builds/linux/libplotema_native.so builds/mac/libplotema_native.dylib
```

Windows and Linux builds target x86-64. A macOS library may be Intel, Apple Silicon or universal. Build both Darwin targets on a Mac and use `lipo -create` for a universal library. The package tool reads the CPU type from the binaries and creates platform-specific importer records. Restart the Editor when replacing the native library. Story data can be reimported without replacing code.

## Exchanging game state

Register a listener on `FrameChanged` to receive successful transitions, including loops back to the same scene. Read `Current` after subscribing if the component already opened the story. The inspector event **On Frame** supplies the scene ID. Release subscriptions when your view closes. Keep the component enabled throughout the run. Disabling it releases the session. Save before disabling it or changing scenes.

```csharp
using Plotema;

// player is an enabled PlotemaPlayer loaded with the sample.
player.Apply(new StoryTurn()
    .SetVariable("charge", 5)
    .SetLocale("fr")
    .Choose("light"));

StoryFrame frame = player.Current;
foreach (var variable in frame.Variables)
    UnityEngine.Debug.Log($"{variable.Id} = {variable.Value}");
foreach (var choice in frame.Choices)
    if (choice.Enabled) UnityEngine.Debug.Log($"{choice.Id} · {choice.Text}");
```

Send stable choice and variable IDs. A switch uses 0 or 1. An enum uses the index in its current options. A game flag uses `SetFlag(name, true)`. Send changed values only and read back the resulting values after effects. If an input or the choice fails, the whole turn fails. Catch `StoryException` and use its `Code` for game UI. The runtime accepts at most 16 MiB per input, including a story export or checkpoint. A larger input returns `inputTooLarge` and leaves the session unchanged. A failed transport requires a fresh session. Treat snapshots as read-only game input.

Render scene lines in order, using `StartMs` and `DurationMs` relative to scene entry. Resolve speaker and listener IDs against the frame's characters. Match each optional `Audio.Hash` to a verified game clip and use `Audio.OffsetMs`. The package does not distribute recordings. `Journal(after)` returns entries following an existing count. Request all entries again after changing locale, restoring a save or reimporting.

For plain C# hosts, use `using var session = new StorySession(packageBytes)`. The same operations return frames synchronously. Avoid loading a large package or requesting frames on every Update. Use the component on the main thread.

## Revising a running story

Enable **Reload In Play Mode** on the player. Overwrite its assigned JSON asset with a compatible build and let Unity import the change. The player migrates the current position, variables, flags and tracked route. New dialogue and choice text become available on the next frame event. Incompatible revisions produce a warning and leave the existing player intact. Automatic watching is Editor-only. In a built game call `Reimport(replacement)` explicitly.

Store the exact original export alongside the bytes from `Save()`. To upgrade a checkpoint, open the matching export, call `Resume(save)`, then `Reimport(newExport)`. Write a fresh checkpoint only after both operations succeed. Reimport requires the same project, an equal or newer revision, compatible variable domains and the same destinations along a recorded route. Existing enum selections follow the exact option name. Keep the old checkpoint and export available for rollback.

## Engine verification

From the repository root, run `node tests/engine/verify.mjs` to build, extract and exercise the package on the current host. Optionally pass a trusted package path to skip the build. Windows requires .NET 10 and downloads the pinned Unity JSON dependency for the C# test. Linux and macOS use a C++17 compiler. These checks run outside the Editor.

Install the Unity Test Framework and include `"testables": ["com.plotema.runtime"]` in the Unity project's `Packages/manifest.json`, preserving other testable packages. Run the `Plotema.Editor.Tests` assembly from the Test Runner's Edit Mode tab. It includes a test that enters Play Mode and reimports a temporary asset. Repeat the sample in each target player build. The package includes the AGPL-3.0-only license in `LICENSE.md`.

## Deliver an update during play

In Plotema choose **Delivery → Build → Game engine → Story update**. Match the selected revision's SHA-256 to the loaded export. Use the files from the same release and a trusted distribution channel. Verify your release manifest separately. A checksum inside the file cannot authenticate its publisher.

Pass the downloaded bytes to `PlotemaPlayer.ApplyUpdateBytes` or `StorySession.ApplyUpdate`. To assign a Unity TextAsset, keep the bytes unchanged, rename the file to end in `.bytes` and call `ApplyStoryUpdate`. The sample includes `FerryUpdate.bytes` for `Ferry.json`. It updates the French greeting at revision 5. Older native binaries reject update commands. Upgrade the managed and native package together.

```cs
player.ApplyUpdateBytes(update);
var storyBytes = player.ExportStory();
var position = player.Save();
// Persist these together. Restore both after enabling the player.
player.OpenBytes(storyBytes);
player.Resume(position);
```

A successful update clears the original TextAsset reference, preventing automatic reimport or reopening an obsolete asset on enable. Refresh the journal after migration. Handle a rejected update via `StoryException` and retain the previous pair. Keep a backup until you have tested the new pair. The work is synchronous and can require both versions in memory. Schedule larger updates between scenes. Deliver external audio separately.
