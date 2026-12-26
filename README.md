# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](LICENSE)

**English** · [Español](.github/readme/es.md) · [Русский](.github/readme/ru.md) · [Français](.github/readme/fr.md) · [简体中文](.github/readme/zh-CN.md) · [日本語](.github/readme/ja.md) · [한국어](.github/readme/ko.md) · [Deutsch](.github/readme/de.md) · [Português do Brasil](.github/readme/pt-BR.md)

Plotema is an open-source desktop editor for screenplays, novels and branching stories. Write a scene, play through the choices that lead to it, then read the whole route as one continuous script.

Work offline without an account. For a shared project, [run a workspace on your own server](docs/hosting.md) and invite writers and reviewers.

**[Downloads](https://github.com/tomasmarekk/plotema/releases)** · [User guide](docs/guide.md) · [Backups and recovery](docs/guide.md#workspace-backups) · [Story runtime](crates/runtime/README.md)

![The Night Watch in the script editor, with Mara’s dialogue and the storylines that meet in the scene](.github/screenshots/writing.png)

## Try two versions of the same scene

On first launch, Plotema opens *The Last Signal*. Mara is alone in a lighthouse when a familiar voice comes over the radio. Her brother wants her to turn off the light.

1. In **The Night Watch**, choose **Play → Check the logbook → Continue**. At **Footsteps Below**, Mara can **Show Ida the page**.
2. Go back to the opening and choose **Answer the call → Continue**. At the same landing, Mara can now **Ask Eli about the light**.
3. Open **Inspect path**. The first route gives Mara a page from the logbook. The second gives her a radio call and two points of **Trust**. Select **Edit path in script** to read the conversation in context and rewrite it.

Both routes lead to one copy of *Footsteps Below*. Change the sound of the key in the lock once and the new line appears on both routes.

![Story map showing the two branches from The Night Watch converging at Footsteps Below](.github/screenshots/story-map.png)

Open **File → New project** to start your own story. **File → Projects → Sample project** gives you a fresh copy of the example.

## From draft to recording

| When you need to… | Try this |
| --- | --- |
| Move a reveal earlier | Rearrange [scene cards](docs/guide.md#planning-on-scene-cards), then check [what each character knows](docs/guide.md#checking-what-a-character-knows) when they enter the scene. |
| Read a chapter without interruptions | [Write across scene boundaries](docs/guide.md#writing-across-scenes). Keep the scene structure for navigation and export. |
| Check a rewrite | [Save a route as a story test](docs/guide.md#testing-a-story-after-a-rewrite). Replay it to find the first choice that changed. |
| Send a script to a collaborator | [Prepare a screenplay](docs/guide.md#preparing-a-screenplay) for PDF or Fountain. FDX exchange is experimental. Check the result in the receiving editor. |
| Update a translation | Exchange [XLIFF files](docs/guide.md#translating-a-project). When the source dialogue changes, approved translations return to review. |
| Record a second take | [Prepare actor sides](docs/guide.md#preparing-actor-sides) for one performer. Rewriting a recorded line flags it for a [pickup](docs/guide.md#preparing-a-recording-session). |

![Dialogue table with Eli’s lines, recording status and direction for the selected line](.github/screenshots/dialogue.png)

## Let someone play the story

Choose **File → Delivery → Build**, select a starting scene and language, then **Download HTML**. Send the file to a reader. They can open it offline in a modern browser without installing Plotema.

For prose, check **Include action and directions**. Read those paragraphs for private notes before sharing. [How to run an offline playtest](docs/guide.md#sending-an-offline-playtest)

The **Locations** view answers a different question from the story map. If Mara leaves the lighthouse now, where could she be when the next call comes in?

![Scenes pinned to a coastal chart of North Point, with routes between locations](.github/screenshots/locations.png)

For games, start with the [runtime format and player](crates/runtime/README.md). The [Godot](integrations/godot/README.md), [Unity](integrations/unity/README.md) and [Unreal Engine](integrations/unreal/README.md) guides cover integration, examples and current limits.

## Get Plotema

**0.1.0 RC1 is a prerelease.** [Back up your workspace](docs/guide.md#workspace-backups) before opening an existing project. On the [Releases page](https://github.com/tomasmarekk/plotema/releases), look for the package matching your computer.

| System | Desktop package |
| --- | --- |
| Windows x64 | `-setup.exe` installer or standalone `.exe` |
| macOS | `.dmg` for Apple silicon (`arm64`) or Intel (`x64`) |
| Linux x64 | `.deb` or `.AppImage` |

Windows builds are unsigned. macOS builds use an ad hoc signature and are not notarized. The operating system may block them. Use `SHA256SUMS` to check the downloaded file.

### Run from source

Install stable Rust, Node.js 24 LTS (24.7 or newer), npm, tar and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. From the repository root, run

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

See [desktop development](docs/guide.md#desktop-development) for build options and [architecture and checks](docs/guide.md#architecture-and-checks) for tests.

## Help improve Plotema

If something breaks, [open an issue](https://github.com/tomasmarekk/plotema/issues) with your OS, Plotema version, the steps you took and what you expected to happen. A short example using *The Last Signal* helps others reproduce the problem while keeping your manuscript private.

Plotema is licensed under the [GNU Affero General Public License v3.0](LICENSE).
