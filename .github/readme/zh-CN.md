![Plotema 剧本编辑器中的 The Night Watch 场景，左侧是场景大纲，右侧是两条交织的故事线](../screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

**面向电影、电视剧和游戏创作的开源编剧软件。**

写一部电影剧本，构思一整季的故事大纲，或为游戏设计随玩家选择而变化的对白。剧本、剧情图和对白表共用同一组场景。改一句台词，就能看出哪些译文需要复审、哪些台词需要补录。

无需账号，即可在 Windows、macOS 或 Linux 上离线创作。也可以为编剧团队[搭建共享工作区](../../docs/hosting.md)。

**[获取 Plotema](#获取-plotema)** · [体验示例故事](#试玩-the-last-signal) · [用户指南](../../docs/guide.md)

**0.1.0 RC1** 是预发布版本。如果要用它打开已有数据，请在启动前[备份工作区](../../docs/guide.md#workspace-backups)。

选择阅读语言 · [English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · **简体中文** · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

## 创作影视剧本

打开 **File → New project**，选择 **Feature film** 从三幕式大纲起步，或选择 **Series** 规划分集剧情。如果已经想好了第一句台词，也可以直接从空白场景写起。

- **换个开场试试。** 重新排列[场景卡](../../docs/guide.md#trying-and-saving-a-different-order)，与初稿对照后再决定是否采用新顺序。
- **推敲台词。** 结合上下文预览[备选台词](../../docs/guide.md#trying-alternate-lines)，写出[两人同时说话的对白](../../docs/guide.md#writing-two-voices-at-once)，或在[剧本围读](../../docs/guide.md#rehearsing-a-script-or-a-played-path)时隐藏自己的台词，练习所饰演的角色。
- **筹备拍摄。** 配合对白安排[每格分镜](../../docs/guide.md#cutting-a-storyboard)的时长，查看[每场戏有哪些角色出场](../../docs/guide.md#tracking-a-cast-across-scenes)，再[列出所需的道具和服装](../../docs/guide.md#breaking-down-a-script-for-production)。
- **分发修订页。** 改稿后保留原页码，[只导出有改动的页面](../../docs/guide.md#issuing-pages-to-cast-and-crew)发给演员和剧组工作人员。

**在示例中试一试。** 在 *The Last Signal* 中选中 **The Night Watch**，打开 [Storyboard](../../docs/guide.md#cutting-a-storyboard)。播放到 `00:07.400` 时，Eli 还在说话，镜头已经切到 Mara 的反应。把这个切点提前，看看这场戏会有什么变化。

在写小说？你可以一边看着章节大纲，一边[跨场景连续写作](../../docs/guide.md#writing-across-scenes)。此外还有适用于舞台剧和广播剧的[项目模板](../../docs/guide.md#starting-from-a-template)。

## 创作游戏剧情和互动小说

在剧情图上连接各个场景。让先前的选择决定某句回应是否出现，亲自玩一遍看看效果，再[把整条路线当作一份连贯的剧本来编辑](../../docs/guide.md#writing-along-a-playable-path)。

![剧情图中，故事从 The Night Watch 分为 A Familiar Voice 和 The Logbook 两条支线，在 Footsteps Below 重新汇合。](../screenshots/story-map.png)

### 试玩 The Last Signal

无线电里传来一个声音，听起来很像 Mara 失踪的哥哥。你会回应呼叫，还是去查灯塔的值班日志？无论怎么选，你都会来到同一个楼梯间，但能说的话却不同。

<details>
<summary>试试两条路线，改写它们共用的场景</summary>

桌面版新建的工作区会自动打开 *The Last Signal*。选择 **File → Projects → Sample project** 可获得一份全新的示例项目。

1. 在 **The Night Watch** 中，依次选择 **Play → Check the logbook → Continue**。到了 **Footsteps Below**，打开 **Inspect path**。此时 **Evidence** 为 **Logbook**，因此 Mara 可以把那一页拿给 Ida 看（**Show Ida the page**）。
2. 依次选择 **Restart → Answer the call → Continue**。回到同一个场景，这次 **Evidence** 变成了 **Radio call**，**Trust** 为 **2**，Mara 可以向 Eli 询问灯的事（**Ask Eli about the light**）。
3. 选择 **Edit path in script**。改写“A key scrapes in the lock”这句话，再分别走一遍两条路线。只改一次，两条路线中的场景就会同步更新。

</details>

[将一条路线保存为剧情测试](../../docs/guide.md#testing-a-story-after-a-rewrite)，改稿后就能发现可用选项、剧情状态或结局有哪些变化。

## 保持剧情前后一致

Mara 在外套口袋里发现了两枚硬币。玩家听过那段揭示硬币含义的对话吗？[对比不同路线](../../docs/guide.md#checking-setups-and-payoffs)，找出哪条路线跳过了这段铺垫。

查看说到某句台词时，[角色知道哪些事](../../docs/guide.md#checking-what-a-character-knows)、[某件物品在谁手里](../../docs/guide.md#tracking-an-object-through-a-story)。创作不同集的剧本时，可以沿用[角色档案](../../docs/guide.md#reusing-a-cast-in-another-project)和[世界观设定与地点资料](../../docs/guide.md#reusing-a-world-across-episodes)。

## 把对白带进录音棚

在 *The Night Watch* 中，Eli 的第一句台词标记为 **Final** 和 **Recorded**。

![对白表中，Eli 的第一句无线电呼叫标记为 Final 和 Recorded。](../screenshots/dialogue.png)

把“Can you see us?”改成“Can you still see us?”，然后打开 **Dialogue**。这句台词的状态已变为 **In review** 和 **Pickup**。团队一眼就能看出哪段录音需要重录。

- **给演员**[准备节选剧本](../../docs/guide.md#preparing-actor-sides)，其中包括选定的场景、提示演员何时接话的对手戏台词和给演员的备注。
- **导演**可以[安排录音场次](../../docs/guide.md#preparing-a-recording-session)、比较不同录音版本，跟踪需要补录的台词。
- **译者**可以[交换 XLIFF 文件](../../docs/guide.md#exchange-translations-with-a-localization-team)，在原文对白改动后复核已批准的译文。

## 团队协作写作

在浏览器中[分派场景](../../docs/guide.md#assigning-scenes-to-writers)，针对某句台词提出修改建议，一起[审阅改动](../../docs/guide.md#reviewing-a-script)。还可以比较不同版本，[恢复某句台词的旧版措辞](../../docs/guide.md#tracking-versions-and-recovering-a-line)，无需替换整份稿件。

## 分享剧本或可试玩的故事

**影视剧本。** 选择 **File → Page preview → Save PDF**，生成[供阅读的剧本](../../docs/guide.md#preparing-a-screenplay)。还可以[导入](../../docs/guide.md#reviewing-a-screenplay-before-import)或[导出](../../docs/guide.md#sending-an-editable-screenplay) Fountain 和 Final Draft FDX 文件。FDX 导入和导出仍属实验性功能，请在接收方使用的编辑器中核对结果。

**离线试玩。** 读者只需用现代浏览器打开一个 HTML 文件，就能试玩并[将走过的路线连同评论一起发回](../../docs/guide.md#reviewing-feedback-from-several-branches)。无需安装软件或注册账号。

<details>
<summary>制作 The Last Signal 的离线试玩版</summary>

1. 打开 **File → Delivery → Build**，选择起始场景和导出范围。制作示例故事的试玩版时，请勾选 **Include action and directions**，这样读者才能看到日志那一页的内容和楼梯间的动作描写。
2. 如有译文，可以一并加入，然后选择 **Download HTML**。离线打开文件，两条路线都试一遍。

</details>

[分享前请检查文件内容](../../docs/guide.md#sending-an-offline-playtest)。读者可以查看文件包含的所有分支，甚至是尚未解锁的选项，也可以查看原文和选定的译文。音频文件单独存放。

**游戏。** 可以[从 Twine 导入静态链接](../../docs/guide.md#bringing-a-branching-story-from-twine)，也可以自行创建分支。Plotema 不运行 Twine 脚本或宏。请参阅[故事运行时](../../crates/runtime/README.md)文档，以及 [Unreal Engine](../../integrations/unreal/README.md)、[Unity](../../integrations/unity/README.md) 和 [Godot 响应式对白](../../integrations/godot/README.md)指南。

## 获取 Plotema

前往 [GitHub Releases](https://github.com/tomasmarekk/plotema/releases) 查找 **0.1.0 RC1**。如果还没有可用的软件包，可以[从源码运行](#从源码运行)。在应用的 **Settings** 中可看到 RC1 标识。

| 系统 | 桌面版软件包 |
| --- | --- |
| Windows x64 | `-windows-x64-setup.exe` 安装程序或可独立运行的 `-windows-x64.exe` |
| macOS | 适用于 Apple 芯片（`arm64`）或 Intel 处理器（`x64`）的 `.dmg` 文件 |
| Linux x64 | `.deb` 或 `.AppImage` |

Windows 版本未签名。独立运行版需要 WebView2，默认使用你平时的工作区。macOS 版本使用临时签名（ad hoc），未经 Apple 公证。操作系统可能会阻止这些版本运行。请将下载文件的 SHA-256 摘要与 `SHA256SUMS` 中的对应值进行比对。

### 从源码运行

<details>
<summary>构建并运行桌面编辑器</summary>

通过 rustup 安装稳定版 Rust，另行安装 Node.js 24 LTS（24.7 或更高版本）、npm、tar 和 [Tauri 2 所需的依赖项](https://v2.tauri.app/start/prerequisites/)。在仓库根目录下运行以下命令。

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

构建选项见[桌面应用开发](../../docs/guide.md#desktop-development)，测试方法见[架构与检查](../../docs/guide.md#architecture-and-checks)。

</details>

### 通过 SDK 和 MCP 操作 Plotema

使用 [Node.js SDK 和 MCP 服务器](../../sdk/README.md)可以编辑剧本、测试剧情分支并控制桌面编辑器。安装依赖项后，运行 `npm run sdk:build`。在 MCP 客户端中，先用 `plotema_projects` 和 `plotema_scenes` 查看项目和场景。若要允许修改，请添加 `--write`。

### 帮助改进 Plotema

[提交问题报告](https://github.com/tomasmarekk/plotema/issues)时，请注明操作系统、Plotema 版本、操作步骤、预期结果和实际情况。用 *The Last Signal* 举例，就能在不公开自己剧本的情况下说明问题。

Plotema 采用 [GNU Affero General Public License，仅限第 3 版](../../LICENSE)（`AGPL-3.0-only`）。
