# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

[English](../../README.md) · [Español](es.md) · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · **日本語** · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

Plotema は、脚本や小説、選択肢で展開が変わる物語を書くためのオープンソースのデスクトップエディターです。シーンを書いたら、そこに至るまでの選択肢を実際にたどり、そのルート全体を一本の脚本として通して読めます。

アカウントを作らずにオフラインで執筆できます。共同作業には、[自分のサーバーにワークスペースを用意して](../../docs/hosting.md)、執筆者やレビュアーを招待しましょう。

**[ダウンロード](https://github.com/tomasmarekk/plotema/releases)** · [ユーザーガイド](../../docs/guide.md) · [バックアップと復元](../../docs/guide.md#workspace-backups) · [ストーリーランタイム](../../crates/runtime/README.md)

![脚本エディターで The Night Watch を開いたところ。Mara のセリフと、このシーンで交わるストーリーラインが表示されている](../screenshots/writing.png)

## 選択次第で同じシーンがどう変わるか試してみる

初めて起動すると、サンプル作品 *The Last Signal* が開きます。Mara が一人で灯台の番をしていると、無線から聞き覚えのある声が流れてきます。灯りを消してほしいと頼む兄の声です。

1. **The Night Watch** で **Play → Check the logbook → Continue** の順に選びます。**Footsteps Below** に着くと、Mara は日誌のページを Ida に見せられます（**Show Ida the page**）。
2. 冒頭に戻って **Answer the call → Continue** を選びます。同じ階段の踊り場で、今度は Mara が Eli に灯りのことを尋ねられます（**Ask Eli about the light**）。
3. **Inspect path** を開きます。最初のルートで Mara が手に入れたのは、当直日誌の 1 ページです。もう一方のルートでは無線の呼びかけに応じ、**Trust** が 2 ポイント上がりました。**Edit path in script** を選ぶと、前後の流れを読みながら会話を書き直せます。

2 つのルートは *Footsteps Below* というひとつのシーンで合流します。鍵穴で鍵がこすれる音の描写を一度書き換えれば、両方のルートに反映されます。

![The Night Watch から分岐した 2 つのルートが Footsteps Below で合流するストーリーマップ](../screenshots/story-map.png)

自分の物語を書き始めるには **File → New project** を開きます。**File → Projects → Sample project** を選ぶと、サンプル作品の新しいコピーを作れます。

## 下書きから収録まで

| やりたいこと | 試してみること |
| --- | --- |
| 物語の謎をもっと早く明かす | [シーンカード](../../docs/guide.md#planning-on-scene-cards)を並べ替え、それぞれの登場人物が[シーンに登場した時点で何を知っているか](../../docs/guide.md#checking-what-a-character-knows)を確認します。 |
| 章を途中で区切らずに読む | [シーンをまたいで執筆](../../docs/guide.md#writing-across-scenes)できます。シーンの区切りは、移動や書き出しのために残ります。 |
| 書き直した箇所の影響を調べる | [ルートをストーリーテストとして保存](../../docs/guide.md#testing-a-story-after-a-rewrite)してから再生し、どの選択肢で最初に違いが出たかを確認します。 |
| 共同制作者に脚本を送る | [脚本を整えて](../../docs/guide.md#preparing-a-screenplay) PDF または Fountain 形式で書き出します。FDX の読み込みと書き出しは試験的な機能です。受け取る側のエディターで結果を確認してください。 |
| 翻訳を更新する | [XLIFF ファイル](../../docs/guide.md#translating-a-project)で訳文をやり取りします。原文のセリフが変わると、承認済みの訳文も再び確認の対象になります。 |
| もう 1 テイク収録する | 役者一人分の[抜粋台本を用意](../../docs/guide.md#preparing-actor-sides)します。収録済みのセリフを書き換えると、[再収録](../../docs/guide.md#preparing-a-recording-session)が必要なセリフとしてマークされます。 |

![Eli のセリフと収録状況を一覧にしたセリフ表。選択したセリフの演技指示が右側に表示されている](../screenshots/dialogue.png)

## 読者に物語をプレイしてもらう

**File → Delivery → Build** を開き、開始シーンと言語を指定して **Download HTML** を選びます。ダウンロードしたファイルを読者に送ってください。読者は Plotema をインストールしなくても、最近のブラウザーでオフラインのまま開けます。

地の文を含めるには **Include action and directions** にチェックを入れます。共有する前に、該当する段落に自分用のメモが残っていないか確認してください。[オフラインでプレイテストを行う方法](../../docs/guide.md#sending-an-offline-playtest)

ストーリーマップとは違う角度から物語を見られるのが **Locations** ビューです。Mara が今、灯台を出たら、次の無線が入る頃にはどこにいるでしょうか。

![North Point 沿岸の海図に各シーンの位置を示し、地点間のルートを線で結んだ画面](../screenshots/locations.png)

ゲームを開発する場合は、まず[ランタイムのデータ形式とプレイヤー](../../crates/runtime/README.md)をご覧ください。[Godot](../../integrations/godot/README.md)、[Unity](../../integrations/unity/README.md)、[Unreal Engine](../../integrations/unreal/README.md) の各ガイドでは、組み込み方や実装例、現時点での制限事項を紹介しています。

## Plotema を入手する

**0.1.0 RC1 はプレリリース版です。** 既存のプロジェクトを開く前に、[ワークスペースをバックアップ](../../docs/guide.md#workspace-backups)してください。[リリースページ](https://github.com/tomasmarekk/plotema/releases)でお使いのパソコンに合ったパッケージを選びます。

| 環境 | デスクトップ版のパッケージ |
| --- | --- |
| Windows x64 | インストーラー（`-setup.exe`）または単体で実行できる `.exe` |
| macOS | Apple シリコン（`arm64`）用または Intel（`x64`）用の `.dmg` |
| Linux x64 | `.deb` または `.AppImage` |

Windows 版は未署名です。macOS 版はアドホック署名を使用しており、Apple の公証を受けていません。OS によっては起動がブロックされることがあります。`SHA256SUMS` を使ってダウンロードしたファイルを検証してください。

### ソースコードから実行する

安定版の Rust、Node.js 24 LTS（24.7 以降）、npm、tar と、[お使いの環境で Tauri 2 に必要なツール](https://v2.tauri.app/start/prerequisites/)をインストールします。リポジトリのルートで次のコマンドを実行してください。

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

ビルドオプションは[デスクトップ版の開発](../../docs/guide.md#desktop-development)、テストは[アーキテクチャと検証](../../docs/guide.md#architecture-and-checks)をご覧ください。

## Plotema の改善にご協力ください

不具合があれば、OS、Plotema のバージョン、操作手順、期待した結果を添えて [Issue を作成](https://github.com/tomasmarekk/plotema/issues)してください。*The Last Signal* を使った短い例があると、ご自身の原稿を公開せずに、ほかの人にも問題を再現してもらえます。

Plotema のライセンスは [GNU Affero General Public License v3.0](../../LICENSE) です。
