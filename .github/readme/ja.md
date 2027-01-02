![Plotema の脚本エディターで開いた The Night Watch。左にシーン構成、右に 2 つのストーリーラインが表示されている。](../screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

**映画、テレビ、ゲームの脚本を書くためのオープンソースソフトウェアです。**

映画の脚本を起こす。シリーズの 1 シーズン分の構成を練る。プレイヤーの選択で変わるセリフを書く。脚本、ストーリーマップ、セリフ表は同じシーンを共有しています。セリフを一度書き直せば、どの訳文に再確認が必要か、どのセリフを録り直す必要があるかがわかります。

Windows、macOS、Linux で、アカウントを作らずにオフラインで執筆できます。チームで執筆するなら、[共有ワークスペースを自分のサーバーに設置](../../docs/hosting.md)できます。

**[Plotema を入手](#plotema-を入手する)** · [サンプルを試す](#the-last-signal-をプレイする) · [ユーザーガイド](../../docs/guide.md)

**0.1.0 RC1** はプレリリース版です。既存のデータを使う場合は、起動前に[ワークスペースをバックアップ](../../docs/guide.md#workspace-backups)してください。

表示言語 · [English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · **日本語** · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

## 映画やテレビの脚本を書く

**File → New project** で **Feature film** を選ぶと、三幕構成のアウトラインから始められます。各話の構成を練るなら **Series** を選びます。最初のセリフがすでに浮かんでいるなら、空のシーンから書き始めましょう。

- **別の幕開けを試す。** [シーンカード](../../docs/guide.md#trying-and-saving-a-different-order)を並べ替え、今の原稿と見比べてから新しい順序を採用するか決められます。
- **ぴったりのセリフを探す。** [セリフの別案](../../docs/guide.md#trying-alternate-lines)を前後の流れの中で試したり、[二人が同時に話すセリフ](../../docs/guide.md#writing-two-voices-at-once)を書いたりできます。[読み合わせ](../../docs/guide.md#rehearsing-a-script-or-a-played-path)では、自分のセリフを隠して役の練習ができます。
- **撮影に備える。** セリフに合わせて[絵コンテの各コマ](../../docs/guide.md#cutting-a-storyboard)の尺を決め、[シーンごとの出演者を確認](../../docs/guide.md#tracking-a-cast-across-scenes)し、[小道具と衣装をリストアップ](../../docs/guide.md#breaking-down-a-script-for-production)します。
- **改訂ページを配る。** 書き直した後もページ番号を維持し、[変更のあったページだけを書き出して](../../docs/guide.md#issuing-pages-to-cast-and-crew)キャストとスタッフに配れます。

**サンプルで試してみましょう。** *The Last Signal* で **The Night Watch** を選び、[Storyboard](../../docs/guide.md#cutting-a-storyboard) を開きます。`00:07.400` で、Eli がまだ話しているうちに画面が Mara のリアクションに切り替わります。カットのタイミングを早めて、シーンの印象がどう変わるか見てみましょう。

小説なら、章立てを見ながら[シーンの区切りをまたいで書く](../../docs/guide.md#writing-across-scenes)ことができます。舞台劇やオーディオドラマ向けの[プロジェクトテンプレート](../../docs/guide.md#starting-from-a-template)もあります。

## ゲームやインタラクティブフィクションを書く

ストーリーマップでシーンをつなぎます。前の選択によって返答が変わるように設定し、実際にプレイして確かめたら、[そのルートを一本の脚本として編集](../../docs/guide.md#writing-along-a-playable-path)できます。

![The Night Watch から A Familiar Voice と The Logbook に分岐し、Footsteps Below で再び合流するストーリーマップ。](../screenshots/story-map.png)

### The Last Signal をプレイする

無線から聞こえるのは、行方不明になった Mara の兄によく似た声。呼びかけに応じますか、それとも灯台の当直日誌を調べますか。どちらを選んでも同じ階段室にたどり着きますが、そこで選べる返答が変わります。

<details>
<summary>両方のルートを試して、共通のシーンを書き直す</summary>

デスクトップ版の新しいワークスペースでは *The Last Signal* が開きます。新しいコピーを作るには **File → Projects → Sample project** を選びます。

1. **The Night Watch** で **Play → Check the logbook → Continue** の順に選びます。**Footsteps Below** に着いたら **Inspect path** を開きます。**Evidence** が **Logbook** なので、Mara は日誌のページを Ida に見せられます（**Show Ida the page**）。
2. **Restart → Answer the call → Continue** を選びます。同じシーンに戻ると、今度は **Evidence** が **Radio call**、**Trust** が **2** です。Mara は Eli に灯りのことを尋ねられます（**Ask Eli about the light**）。
3. **Edit path in script** を選びます。「A key scrapes in the lock」を書き換えて、もう一度両方のルートをプレイしてみましょう。一度の編集で、どちらのルートでもシーンが変わります。

</details>

[ルートをストーリーテストとして保存](../../docs/guide.md#testing-a-story-after-a-rewrite)しておくと、書き直した後に、選択肢や物語の状態、結末の変化を検出できます。

## 物語のつじつまを確かめる

Mara がコートの中に硬貨を 2 枚見つけます。その硬貨の意味を知る手がかりになる会話を、プレイヤーは聞いているでしょうか。[ルートを比較](../../docs/guide.md#checking-setups-and-payoffs)して、伏線を通らずにここまで来られるのはどのルートか探してみましょう。

あるセリフを口にした時点で、[登場人物が何を知っているか](../../docs/guide.md#checking-what-a-character-knows)、[特定の物を誰が持っているか](../../docs/guide.md#tracking-an-object-through-a-story)を追えます。[登場人物のプロフィール](../../docs/guide.md#reusing-a-cast-in-another-project)や[世界設定とロケーション](../../docs/guide.md#reusing-a-world-across-episodes)を別のエピソードでも活用できます。

## セリフを収録スタジオへ

*The Night Watch* の Eli の最初のセリフには **Final** と **Recorded** の印が付いています。

![セリフ表で、Eli の最初の無線の呼びかけに Final と Recorded の印が付いている。](../screenshots/dialogue.png)

「Can you see us?」を「Can you still see us?」に書き換え、**Dialogue** を開いてみましょう。セリフの状態が **In review** と **Pickup** に変わり、どのテイクを差し替える必要があるかをチームで確認できます。

- **役者向けに**、選んだシーン、出番の合図になる相手役のセリフ、本人へのメモをまとめた[抜粋台本を用意](../../docs/guide.md#preparing-actor-sides)できます。
- **演出担当者は**、[収録の予定を立て](../../docs/guide.md#preparing-a-recording-session)、テイクを聴き比べ、再収録が必要なセリフを管理できます。
- **翻訳者は**、[XLIFF ファイルをやり取り](../../docs/guide.md#exchange-translations-with-a-localization-team)し、原文のセリフが変わったら承認済みの訳文を見直せます。

## チームで執筆する

ブラウザーで[シーンの担当を割り当て](../../docs/guide.md#assigning-scenes-to-writers)、特定のセリフに修正案を出し、[変更点を一緒に確認](../../docs/guide.md#reviewing-a-script)できます。改訂前後を比較して、原稿全体を差し替えずに[セリフを以前の表現に戻す](../../docs/guide.md#tracking-versions-and-recovering-a-line)こともできます。

## 脚本やプレイできる物語を共有する

**脚本。** **File → Page preview → Save PDF** で[閲読用の脚本](../../docs/guide.md#preparing-a-screenplay)を作成します。Fountain 形式と Final Draft の FDX 形式で[読み込み](../../docs/guide.md#reviewing-a-screenplay-before-import)と[書き出し](../../docs/guide.md#sending-an-editable-screenplay)ができます。FDX の入出力は試験的な機能です。受け取る側のエディターで結果を確認してください。

**オフラインでのプレイテスト。** 読者は HTML ファイルを 1 つ、最近のブラウザーで開くだけでプレイでき、[たどったルートにコメントを添えて返信](../../docs/guide.md#reviewing-feedback-from-several-branches)できます。インストールもアカウントも不要です。

<details>
<summary>The Last Signal のオフラインプレイテストを用意する</summary>

1. **File → Delivery → Build** を開き、開始シーンと対象範囲を選びます。サンプルでは、日誌のページや階段室での動きが読者に伝わるよう、**Include action and directions** をオンにします。
2. 訳文があれば追加し、**Download HTML** を選びます。オフラインでファイルを開き、両方のルートを試してください。

</details>

[共有する前にファイルの内容を確認](../../docs/guide.md#sending-an-offline-playtest)してください。読者は、ロックされた選択肢も含めてファイル内のすべての分岐を調べられます。原文と選択した訳文も閲覧できます。音声ファイルは別扱いです。

**ゲーム。** [Twine から静的リンクを読み込む](../../docs/guide.md#bringing-a-branching-story-from-twine)か、自分で分岐を作成します。Plotema は Twine のスクリプトやマクロを実行しません。[ストーリーランタイム](../../crates/runtime/README.md)と、[Unreal Engine](../../integrations/unreal/README.md)、[Unity](../../integrations/unity/README.md)、[Godot でイベントに応じてセリフを返す仕組み](../../integrations/godot/README.md)の各ガイドをご覧ください。

## Plotema を入手する

[GitHub Releases](https://github.com/tomasmarekk/plotema/releases) で **0.1.0 RC1** を探してください。パッケージがまだ掲載されていない場合は、[ソースコードから実行](#ソースコードから実行する)できます。アプリの **Settings** に RC1 と表示されます。

| 環境 | デスクトップ版のパッケージ |
| --- | --- |
| Windows x64 | インストーラー（`-windows-x64-setup.exe`）または単体で実行できるアプリ（`-windows-x64.exe`） |
| macOS | Apple シリコン（`arm64`）用または Intel（`x64`）用の `.dmg` |
| Linux x64 | `.deb` または `.AppImage` |

Windows 版は未署名です。単体で実行できるアプリには WebView2 が必要で、既定では普段のワークスペースを使います。macOS 版はアドホック署名を使用しており、Apple の公証を受けていません。OS によっては起動がブロックされることがあります。ダウンロードしたファイルの SHA-256 ハッシュ値を、`SHA256SUMS` の該当する値と照合してください。

### ソースコードから実行する

<details>
<summary>デスクトップエディターをビルドして実行する</summary>

rustup で安定版の Rust を導入し、Node.js 24 LTS（24.7 以降）、npm、tar と [Tauri 2 の前提条件に挙げられているツール](https://v2.tauri.app/start/prerequisites/)をインストールします。リポジトリのルートで次のコマンドを実行してください。

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

ビルドオプションは[デスクトップ版の開発](../../docs/guide.md#desktop-development)、テストは[アーキテクチャと検証](../../docs/guide.md#architecture-and-checks)をご覧ください。

</details>

### SDK と MCP で Plotema を操作する

[Node.js SDK と MCP サーバー](../../sdk/README.md)を使って、脚本の編集、分岐のテスト、デスクトップ版エディターの操作ができます。依存関係をインストールしたら、`npm run sdk:build` を実行します。MCP クライアントでは、まず `plotema_projects` と `plotema_scenes` で内容を確認してください。変更を許可するには `--write` を追加します。

### Plotema の改善にご協力ください

[不具合を報告](https://github.com/tomasmarekk/plotema/issues)する際は、OS、Plotema のバージョン、操作手順、期待した結果、実際の結果をお知らせください。*The Last Signal* での例を添えれば、ご自身の原稿を公開せずに問題を説明できます。

Plotema には [GNU Affero General Public License バージョン 3 のみ](../../LICENSE)（`AGPL-3.0-only`）が適用されます。
