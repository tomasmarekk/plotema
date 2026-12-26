# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

[English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · **简体中文** · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

Plotema 是一款开源桌面编辑器，适合创作剧本、小说和分支故事。写好一个场景后，可以从头试玩，看看哪些选择会把你带到这里，再把沿途的场景连成一份完整的剧本，通读一遍。

无需注册账号，即可离线创作。要与他人合作，可以[在自己的服务器上搭建工作区](../../docs/hosting.md)，邀请作者和审阅者加入。

**[下载](https://github.com/tomasmarekk/plotema/releases)** · [用户指南](../../docs/guide.md) · [备份与恢复](../../docs/guide.md#workspace-backups) · [故事运行时](../../crates/runtime/README.md)

![剧本编辑器中的 The Night Watch，画面显示 Mara 的台词和在此交汇的故事线](../screenshots/writing.png)

## 看看同一场景如何随选择而变化

首次启动时，Plotema 会打开示例故事 *The Last Signal*。Mara 独自守着灯塔，忽然从无线电里听到一个熟悉的声音。是哥哥在叫她关掉灯塔的灯。

1. 在 **The Night Watch** 中，依次选择 **Play → Check the logbook → Continue**。到了 **Footsteps Below**，Mara 可以把那一页拿给 Ida 看（**Show Ida the page**）。
2. 回到开头，依次选择 **Answer the call → Continue**。在同一个楼梯转角，Mara 这次可以向 Eli 询问灯的事（**Ask Eli about the light**）。
3. 打开 **Inspect path**。走第一条路线，Mara 会拿到值班日志中的一页。走第二条路线，她会接到无线电呼叫，**Trust** 增加两点。选择 **Edit path in script**，就能结合上下文阅读和改写这段对白。

两条路线共用同一个 *Footsteps Below* 场景。试着改写那句描写钥匙在锁孔里刮擦声的文字。只改这一次，两条路线上的文字就会同步更新。

![剧情图中，从 The Night Watch 分出的两条路线在 Footsteps Below 重新汇合](../screenshots/story-map.png)

选择 **File → New project** 开始创作自己的故事。选择 **File → Projects → Sample project** 可以获取一份全新的示例项目。

## 从起草到录音

| 想做什么 | 可以这样做 |
| --- | --- |
| 提前揭开谜底 | 调整[场景卡](../../docs/guide.md#planning-on-scene-cards)的顺序，再检查[每个角色出场时已经知道哪些事](../../docs/guide.md#checking-what-a-character-knows)。 |
| 一口气读完整章 | [跨场景连续写作](../../docs/guide.md#writing-across-scenes)，同时保留场景结构，便于导航和导出。 |
| 检查改写后的剧情 | [将一条路线保存为剧情测试](../../docs/guide.md#testing-a-story-after-a-rewrite)。重新走一遍，找出最先发生变化的选项。 |
| 把剧本发给合作者 | [准备剧本](../../docs/guide.md#preparing-a-screenplay)并导出为 PDF 或 Fountain 文件。FDX 导入和导出仍属实验性功能，请在接收方使用的编辑器中核对结果。 |
| 更新译文 | 通过 [XLIFF 文件](../../docs/guide.md#translating-a-project)交换译文。原文对白改动后，已通过审核的译文会重新进入审阅流程。 |
| 再录一遍 | 为一位演员[准备节选剧本](../../docs/guide.md#preparing-actor-sides)。改写已录好的台词时，系统会自动将其标记为[需补录](../../docs/guide.md#preparing-a-recording-session)。 |

![对白表中列出了 Eli 的台词和录音状态，侧栏显示所选台词的表演提示](../screenshots/dialogue.png)

## 让读者亲自体验故事

选择 **File → Delivery → Build**，设置起始场景和语言，再选择 **Download HTML**。把下载的文件发给读者，他们就能用现代浏览器离线打开，无需安装 Plotema。

如果作品包含叙述性文字，请勾选 **Include action and directions**。分享前请通读这些段落，检查是否夹有私人备注。[如何进行离线试玩](../../docs/guide.md#sending-an-offline-playtest)

**Locations** 视图和剧情图关注的问题不同。如果 Mara 现在离开灯塔，下次无线电呼叫响起时，她可能身在何处？

![North Point 沿岸海图上标出了各个场景的位置和地点之间的路线](../screenshots/locations.png)

如果你正在开发游戏，可以先了解[运行时格式和播放器](../../crates/runtime/README.md)。[Godot](../../integrations/godot/README.md)、[Unity](../../integrations/unity/README.md) 和 [Unreal Engine](../../integrations/unreal/README.md) 的指南介绍了集成方法、示例和当前限制。

## 获取 Plotema

**0.1.0 RC1 是预发布版本。** 打开已有项目前，请先[备份工作区](../../docs/guide.md#workspace-backups)。在[版本发布页](https://github.com/tomasmarekk/plotema/releases)上找到适合你电脑的软件包。

| 系统 | 桌面版软件包 |
| --- | --- |
| Windows x64 | `-setup.exe` 安装程序或可独立运行的 `.exe` 文件 |
| macOS | 适用于 Apple 芯片（`arm64`）或 Intel 处理器（`x64`）的 `.dmg` 文件 |
| Linux x64 | `.deb` 或 `.AppImage` |

Windows 版本未签名。macOS 版本使用临时签名（ad hoc），未经 Apple 公证。操作系统可能会阻止应用运行。请使用 `SHA256SUMS` 校验下载的文件。

### 从源码运行

请安装稳定版 Rust、Node.js 24 LTS（24.7 或更高版本）、npm、tar 以及[当前平台所需的 Tauri 2 依赖项](https://v2.tauri.app/start/prerequisites/)。在仓库根目录下运行以下命令。

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

构建选项见[桌面应用开发](../../docs/guide.md#desktop-development)，测试方法见[架构与检查](../../docs/guide.md#architecture-and-checks)。

## 帮助改进 Plotema

遇到问题时，请[提交问题报告](https://github.com/tomasmarekk/plotema/issues)，注明操作系统、Plotema 版本、操作步骤和预期结果。用 *The Last Signal* 提供一个简短的示例，既方便他人复现问题，也能保护你的书稿隐私。

Plotema 采用 [GNU Affero General Public License v3.0](../../LICENSE) 许可协议。
