![Plotema’s screenplay editor with The Night Watch, its scene outline and two intersecting storylines](.github/screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](LICENSE)

**Open-source screenwriting software for film, TV and games.**

Draft a screenplay, outline a season or write dialogue that changes with a player’s choices. Your script, story map and dialogue table share the same scenes. Rewrite a line once and see which translations need review and which recordings need another take.

Work offline on Windows, macOS or Linux without an account. [Host a shared workspace](docs/hosting.md) for your writing team.

**[Get Plotema](#get-plotema)** · [Explore the sample](#play-the-last-signal) · [User guide](docs/guide.md) · [SDK and MCP](#control-plotema-with-the-sdk-and-mcp)

**0.1.0 RC1** is a prerelease. [Back up your workspace](docs/guide.md#workspace-backups) before launching it with existing data.

Read this page in **English** · [Español](.github/readme/es.md) · [Русский](.github/readme/ru.md) · [Français](.github/readme/fr.md) · [简体中文](.github/readme/zh-CN.md) · [日本語](.github/readme/ja.md) · [한국어](.github/readme/ko.md) · [Deutsch](.github/readme/de.md) · [Português do Brasil](.github/readme/pt-BR.md)

## Write for film and TV

In **File → New project**, choose **Feature film** for a three-act outline or **Series** to plan episodes. Start with a blank scene if you already know your opening line.

- **Try a different opening.** Rearrange [scene cards](docs/guide.md#trying-and-saving-a-different-order) and compare the new order with your draft before applying it.
- **Find the right line.** Preview [alternate dialogue](docs/guide.md#trying-alternate-lines) in context, write [two voices at once](docs/guide.md#writing-two-voices-at-once) or rehearse a part with your lines hidden in a [table read](docs/guide.md#rehearsing-a-script-or-a-played-path).
- **Plan the shoot.** Time [storyboard panels](docs/guide.md#cutting-a-storyboard) to dialogue, [see who appears in each scene](docs/guide.md#tracking-a-cast-across-scenes) and [list props and wardrobe](docs/guide.md#breaking-down-a-script-for-production).
- **Issue revised pages.** Preserve page numbers after a rewrite and [export just the changed pages](docs/guide.md#issuing-pages-to-cast-and-crew) for cast and crew.

**Try it in the sample.** In *The Last Signal*, select **The Night Watch** and open [Storyboard](docs/guide.md#cutting-a-storyboard). At `00:07.400`, the storyboard cuts to Mara’s reaction while Eli is still speaking. Move the cut earlier and see how it changes the scene.

Writing a novel? [Write across scene breaks](docs/guide.md#writing-across-scenes) with your chapter outline in view. [Project templates](docs/guide.md#starting-from-a-template) also cover stage plays and audio dramas.

## Write for games and interactive fiction

Connect scenes on the story map. Make a reply depend on a previous choice, play through the result and [edit the route as one continuous script](docs/guide.md#writing-along-a-playable-path).

![The story map branches from The Night Watch to A Familiar Voice and The Logbook, then reunites at Footsteps Below](.github/screenshots/story-map.png)

### Play The Last Signal

A voice on the radio sounds like Mara’s missing brother. Do you answer or check the lighthouse logbook? Both choices lead to the same stairwell. Each unlocks a different reply.

<details>
<summary>Try both routes and rewrite their shared scene</summary>

A new desktop workspace opens *The Last Signal*. For a fresh copy, choose **File → Projects → Sample project**.

1. In **The Night Watch**, choose **Play → Check the logbook → Continue**. At **Footsteps Below**, open **Inspect path**. **Evidence** is **Logbook**, so Mara can **Show Ida the page**.
2. Choose **Restart → Answer the call → Continue**. Back in the same scene, **Evidence** is now **Radio call**, **Trust** is **2** and Mara can **Ask Eli about the light**.
3. Choose **Edit path in script**. Change “A key scrapes in the lock” and play both routes again. One edit changes the scene for both.

</details>

[Save a route as a story test](docs/guide.md#testing-a-story-after-a-rewrite) to catch changes in available choices, story state or endings after a rewrite.

## Keep the story straight

Mara finds two coins in her coat. Did the player hear the conversation that gives them meaning? [Compare the paths](docs/guide.md#checking-setups-and-payoffs) to find the one that skips the setup.

Track [what characters know](docs/guide.md#checking-what-a-character-knows) and [who has a particular object](docs/guide.md#tracking-an-object-through-a-story) at a line of dialogue. Reuse [cast profiles](docs/guide.md#reusing-a-cast-in-another-project) and [world entries and locations](docs/guide.md#reusing-a-world-across-episodes) across episodes.

## Take dialogue into the recording studio

Eli’s first line in *The Night Watch* is marked **Final** and **Recorded**.

![Eli’s first radio call is marked Final and Recorded in the dialogue table](.github/screenshots/dialogue.png)

Change “Can you see us?” to “Can you still see us?” and open **Dialogue**. The line now reads **In review** and **Pickup**. The team can see which take needs replacing.

- **For actors**, [prepare sides](docs/guide.md#preparing-actor-sides) with selected scenes, other speakers’ cues and a note for the performer.
- **For directors**, [plan a recording session](docs/guide.md#preparing-a-recording-session), compare takes and track lines to record again.
- **For translators**, [exchange XLIFF files](docs/guide.md#exchange-translations-with-a-localization-team) and review approved translations when the original dialogue changes.

## Write with a team

[Assign scenes](docs/guide.md#assigning-scenes-to-writers), suggest changes to a specific line and [review edits](docs/guide.md#reviewing-a-script) together in a browser. Compare revisions and [recover an earlier line](docs/guide.md#tracking-versions-and-recovering-a-line) without replacing the whole draft.

## Share a script or a playable story

**Screenplays.** Choose **File → Page preview → Save PDF** for a [reading copy](docs/guide.md#preparing-a-screenplay). [Import](docs/guide.md#reviewing-a-screenplay-before-import) or [export](docs/guide.md#sending-an-editable-screenplay) Fountain and Final Draft FDX. FDX exchange is experimental. Check the result in the receiving editor.

**Offline playtests.** Readers can open a single HTML file in a modern browser and [send back their route with comments](docs/guide.md#reviewing-feedback-from-several-branches). No installation or account required.

<details>
<summary>Make an offline playtest of The Last Signal</summary>

1. Open **File → Delivery → Build**. Select the starting scene and scope. For the sample, enable **Include action and directions** so readers see the logbook page and the action in the stairwell.
2. Add translations if available, then choose **Download HTML**. Open the file offline and try both routes.

</details>

[Check the file before sharing](docs/guide.md#sending-an-offline-playtest). Readers can inspect all included branches, even locked choices, plus the source text and selected translations. Audio files stay separate.

**Games.** [Import static links from Twine](docs/guide.md#bringing-a-branching-story-from-twine) or build your own branches. Plotema doesn’t run Twine scripts or macros. See the [story runtime](crates/runtime/README.md) and guides for [Unreal Engine](integrations/unreal/README.md), [Unity](integrations/unity/README.md) and [reactive dialogue in Godot](integrations/godot/README.md).

## Get Plotema

Check [GitHub Releases](https://github.com/tomasmarekk/plotema/releases) for **0.1.0 RC1**. If packages aren’t listed yet, you can [run from source](#run-from-source). The app shows the RC1 label in **Settings**.

| System | Desktop package |
| --- | --- |
| Windows x64 | `-windows-x64-setup.exe` installer or `-windows-x64.exe` standalone app |
| macOS | `.dmg` for Apple silicon (`arm64`) or Intel (`x64`) |
| Linux x64 | `.deb` or `.AppImage` |

Windows builds are unsigned. The standalone app needs WebView2 and uses your normal workspace by default. macOS builds use an ad hoc signature and are not notarized. Your operating system may block these builds. Compare the file’s SHA-256 digest with its entry in `SHA256SUMS`.

### Run from source

<details>
<summary>Build and run the desktop editor</summary>

Install stable Rust via rustup, Node.js 24 LTS (24.7 or newer), npm, tar and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/). Run these commands from the repository root.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

See [desktop development](docs/guide.md#desktop-development) for build options and [architecture and checks](docs/guide.md#architecture-and-checks) for tests.

</details>

### Control Plotema with the SDK and MCP

Use the [Node.js SDK and MCP guide](sdk/README.md) to work with Full and Paged scripts, run story tests, review changes, exchange files or drive a desktop window. The same tools can sign in to a self-hosted team workspace. Each command runs with the connected account's permissions.

The [Main CI artifacts](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml) include an installable package for each supported platform. To run from a source checkout with Node.js 24.7+, npm and stable Rust, build the SDK and its offline reader.

```sh
npm ci
rustup target add wasm32-unknown-unknown
npm run sdk:build
```

Save this example as `demo.mjs` at the repository root and run `node demo.mjs`. It creates a separate demo workspace. For your existing library, [find the desktop workspace](sdk/README.md#select-the-workspace) with `desktopWorkspace()` and start with read-only access.

```js
import { connect, reference } from "./sdk/dist/sdk/index.js"

const plotema = await connect({ workspace: "./data/demo", write: true, create: true })
try {
  const draft = await plotema.create({
    title: "Night train",
    scenes: [{ id: "station", title: "The station", blocks: [{ id: "train", text: "A train arrives." }] }],
  })
  const scene = { ...reference(draft), sceneId: "station" }
  const saved = await plotema.editLine(scene, "train", "The last train arrives.")
  console.log(await plotema.export(saved, "fountain"))
} finally {
  await plotema.close()
}
```

For an MCP client, configure this stdio server with absolute paths. The example opens the same library in read-only mode.

```json
{
  "mcpServers": {
    "plotema": {
      "command": "node",
      "args": ["/path/to/plotema/sdk/dist/sdk/mcp.js", "--workspace", "/path/to/plotema/data/demo"]
    }
  }
}
```

Start with `plotema_projects`, `plotema_scenes` and `plotema_scene`. Add `--write` to allow changes. Use `plotema_commands` and `plotema_help` to discover commands for every area, then `plotema_query` for reads or `plotema_execute` for writes. To control a live editor, add `--desktop /absolute/path/to/plotema` and `--write`. This starts a new window with a private control channel. The [full guide](sdk/README.md) covers installation from CI artifacts, server accounts, file exchange, revisions, playtests and recovery.

### Help improve Plotema

[Report an issue](https://github.com/tomasmarekk/plotema/issues) with your OS, Plotema version, steps, expected result and what happened. An example from *The Last Signal* helps keep your manuscript private.

Plotema is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`).
